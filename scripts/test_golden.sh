#!/usr/bin/env bash
# scripts/test_golden.sh
# [Tensor Physics] Compiles and runs the cross-implementation golden test:
# the C++ BrainTensorEngine against the fixture produced by the JavaScript
# reference stepper. No Emscripten required — a host C++17 compiler is enough,
# which is what makes this runnable in CI.
#
#   bash scripts/test_golden.sh        # or: npm run test:golden
#       builds the host test once per thread count (-DBTE_THREADS=N for N in
#       GOLDEN_THREADS, default "1 2 3 4"), checks each against the fixtures,
#       and requires every build to print the SAME hashes: the Phase D z-slab
#       step must be bit-identical at any thread count (wasm/src/thread_pool.h).
#       3 is there because 48 planes do not split evenly into 3 slabs.
#   BTE_SANITIZE=address,undefined bash scripts/test_golden.sh
#   BTE_SANITIZE=thread bash scripts/test_golden.sh
#       the same builds under ASan+UBSan or TSan; `npm run test:golden:sanitize`
#       runs both. A report aborts the test. TSan on a kernel with high-entropy
#       ASLR may stop with "unexpected memory mapping": lower it with
#       `sudo sysctl vm.mmap_rnd_bits=28`.
#   GOLDEN_WASM=1 bash scripts/test_golden.sh
#       additionally builds the same test with em++ three ways — the release
#       target flags (-O3 -flto -msimd128), the same without -msimd128, and with
#       -msimd128 plus the pthread flags — and runs them under node (the
#       pthreads build at 1, 2 and 4 threads). The host build can only exercise
#       the scalar paths of src/stencil.cpp and src/gather.cpp; this runs the
#       SIMD ones, with Emscripten's libm, against the same fixtures and
#       epsilon, and requires all wasm runs to print the same hashes (one libm,
#       so SIMD vs scalar vs threads must agree bit for bit). Host and wasm
#       hashes differ legitimately (libm, spec §8.3) and are not compared.
#       Needs em++ on PATH; skips loudly without it.
#
# Sources and flags come from scripts/wasm_flags.sh (BTE_SRCS, BTE_HOST_FLAGS),
# the same definitions the release build and the clangd compile graph use.
#
# If the JS side of the contract changed on purpose, regenerate the fixture
# first: node scripts/gen_tensor_fixture.mjs

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
FIXTURE_DIR="${REPO_ROOT}/tests/fixtures"

export REPO_ROOT
# shellcheck disable=SC1091
source "${SCRIPT_DIR}/wasm_flags.sh"

for fixture in tensor-field-golden.bin tensor-field-golden-neuromod.bin tensor-field-golden-atlas.bin \
               region-atlas-procedural-32.nwra region-atlas-shells-v1-32.nwra; do
    if [[ ! -f "${FIXTURE_DIR}/${fixture}" ]]; then
        echo "[test_golden] Fixture ${fixture} missing. Run: node scripts/gen_tensor_fixture.mjs" >&2
        exit 2
    fi
done

CXX_BIN="${CXX:-}"
if [[ -z "${CXX_BIN}" ]]; then
    for candidate in c++ clang++ g++; do
        if command -v "${candidate}" >/dev/null 2>&1; then CXX_BIN="${candidate}"; break; fi
    done
fi
if [[ -z "${CXX_BIN}" ]]; then
    echo "[test_golden] SKIP: no C++ compiler found (set \$CXX to run this check)." >&2
    exit 0
fi

BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "${BUILD_DIR}"' EXIT

# "name hash" per run line, for comparing builds that must agree bit for bit.
hash_lines() {
    sed -n 's/^\[golden\] \([^ ]*\) .*hash=\([0-9a-f]*\).*/\1 \2/p'
}

# require_same_hashes <label> <reference-label> <reference-hashes> <hashes>
require_same_hashes() {
    if [[ "$4" != "$3" ]]; then
        echo "[test_golden] FAIL: ${1} is not bit-identical to ${2}:" >&2
        diff <(echo "$3") <(echo "$4") >&2 || true
        echo "[test_golden] The step must not depend on thread count or SIMD — see wasm/src/thread_pool.h" >&2
        echo "[test_golden] and the bit-identity notes in wasm/src/stencil.cpp / gather.cpp." >&2
        exit 1
    fi
}

# A loaded parcellation at 32³, 48³ and 64³: the reference fields are made here,
# from the shipped cortex, rather than committed. The 0 below keeps the build's
# own thread count.
PARCELLATION_ARGS=()
if command -v node >/dev/null 2>&1 && [[ -d "${REPO_ROOT}/node_modules/@gltf-transform" ]]; then
    node "${SCRIPT_DIR}/gen_parcellation_fixture.mjs" "${BUILD_DIR}"
    PARCELLATION_ARGS=("${BUILD_DIR}")
else
    echo "[test_golden] No node or node_modules — SKIPPING the loaded parcellation." >&2
fi

read -r -a THREAD_COUNTS <<< "${GOLDEN_THREADS:-1 2 3 4}"
HOST_REF=""
HOST_REF_LABEL=""
for n in "${THREAD_COUNTS[@]}"; do
    echo "[test_golden] Compiling ${#BTE_SRCS[@]} engine TUs with ${CXX_BIN} (${BTE_HOST_FLAGS[*]} -DBTE_THREADS=${n})…"
    "${CXX_BIN}" "${BTE_HOST_FLAGS[@]}" -DBTE_THREADS="${n}" \
        "${BTE_SRCS[@]}" "${BTE_GOLDEN_SRC}" \
        -o "${BUILD_DIR}/golden_step_test_t${n}"
    out="$("${BUILD_DIR}/golden_step_test_t${n}" "${FIXTURE_DIR}" 0 "${PARCELLATION_ARGS[@]}")" && status=0 || status=$?
    echo "${out}"
    [[ ${status} -eq 0 ]] || exit "${status}"
    hashes="$(echo "${out}" | hash_lines)"
    if [[ -z "${HOST_REF}" ]]; then
        HOST_REF="${hashes}"
        HOST_REF_LABEL="BTE_THREADS=${n}"
    else
        require_same_hashes "BTE_THREADS=${n}" "${HOST_REF_LABEL}" "${HOST_REF}" "${hashes}"
    fi
done
echo "[test_golden] PASS: bit-identical at BTE_THREADS=${THREAD_COUNTS[*]}."

if [[ "${GOLDEN_WASM:-0}" == "1" ]]; then
    if ! command -v em++ >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; then
        echo "[test_golden] GOLDEN_WASM=1 but em++ or node is not on PATH — SKIPPING the wasm SIMD run." >&2
        exit 0
    fi
    # NODERAWFS lets the unmodified test fopen() the fixtures from disk.
    WASM_NODE_FLAGS=(-s ENVIRONMENT=node -s NODERAWFS=1 -s ALLOW_MEMORY_GROWTH=1)
    echo "[test_golden] Compiling the wasm SIMD build (${BTE_RELEASE_FLAGS[*]} ${BTE_TARGET_FLAGS[*]})…"
    em++ "${BTE_CLANG_FLAGS[@]}" "${BTE_TARGET_FLAGS[@]}" "${BTE_RELEASE_FLAGS[@]}" "${WASM_NODE_FLAGS[@]}" \
        "${BTE_SRCS[@]}" "${BTE_GOLDEN_SRC}" \
        -o "${BUILD_DIR}/golden_step_test.cjs"
    echo "[test_golden] Compiling the wasm scalar build (no -msimd128) and the pthreads build…"
    em++ "${BTE_CLANG_FLAGS[@]}" "${BTE_RELEASE_FLAGS[@]}" "${WASM_NODE_FLAGS[@]}" \
        "${BTE_SRCS[@]}" "${BTE_GOLDEN_SRC}" \
        -o "${BUILD_DIR}/golden_step_test_scalar.cjs"
    em++ "${BTE_CLANG_FLAGS[@]}" "${BTE_TARGET_FLAGS[@]}" "${BTE_RELEASE_FLAGS[@]}" "${WASM_NODE_FLAGS[@]}" \
        "${BTE_PTHREAD_FLAGS[@]}" -Wno-pthreads-mem-growth \
        "${BTE_SRCS[@]}" "${BTE_GOLDEN_SRC}" \
        -o "${BUILD_DIR}/golden_step_test_pthreads.cjs"

    out="$(node "${BUILD_DIR}/golden_step_test.cjs" "${FIXTURE_DIR}" 0 "${PARCELLATION_ARGS[@]}")" && status=0 || status=$?
    echo "${out}"
    [[ ${status} -eq 0 ]] || exit "${status}"
    WASM_REF="$(echo "${out}" | hash_lines)"
    # Exit 0 with no output means main() never ran; equal empty hash lists must
    # not count as agreement. (Debian's emsdk 3.1.6 with a newer LLVM does this.)
    if [[ -z "${WASM_REF}" ]]; then
        echo "[test_golden] FAIL: the wasm SIMD build printed no golden hashes." >&2
        exit 1
    fi

    out="$(node "${BUILD_DIR}/golden_step_test_scalar.cjs" "${FIXTURE_DIR}" 0 "${PARCELLATION_ARGS[@]}")" || { echo "${out}"; exit 1; }
    require_same_hashes "wasm scalar" "wasm SIMD" "${WASM_REF}" "$(echo "${out}" | hash_lines)"
    for n in 1 2 4; do
        out="$(node "${BUILD_DIR}/golden_step_test_pthreads.cjs" "${FIXTURE_DIR}" "${n}" "${PARCELLATION_ARGS[@]}")" || { echo "${out}"; exit 1; }
        require_same_hashes "wasm pthreads (${n} threads)" "wasm SIMD" "${WASM_REF}" "$(echo "${out}" | hash_lines)"
    done
    echo "[test_golden] PASS: wasm SIMD, scalar and pthreads (1/2/4 threads) are bit-identical."
fi
