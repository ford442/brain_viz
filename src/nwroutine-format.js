// [Neuro-Weaver] Neuro-Script Exchange: .nwroutine package format + validation.
//
// A .nwroutine package is a single JSON document wrapping a routine (the
// flat event-array format already consumed by RoutinePlayer.loadRoutine)
// together with a manifest describing it for sharing/discovery. This module
// defines the format, validates it, and forks it (`manifest.id` /
// `manifest.parentId` carry the lineage). The gallery of built-in routines
// lives in src/nwroutine-gallery.js and the import/export UI in
// src/ui-nwroutine-gallery.js. Human-readable reference: docs/nwroutine.md.

import { listKnownEventTypes } from './routine-handlers.js';
import { DEFAULT_RENDERER_PARAMS } from './renderer-params.js';
import { PHENOMENON_PRESETS } from './phenomena/index.js';
import { validatePhenomenon } from './phenomena/schema.js';
import { isReservedKey, RESERVED_KEYS } from './safe-keys.js';

export const NWROUTINE_FORMAT = 'nwroutine';
export const NWROUTINE_FORMAT_VERSION = '1.0.0';

// Every event type RoutinePlayer handles: the built-in handler registry
// (src/routine-handlers.js, including one type per phenomenon preset), the
// aliases in src/routine-registry.js, and the integration types the app
// registers at startup. Derived, so it cannot drift from the engine. Types
// a host registers beyond those must be passed to validateRoutine's
// `extraAllowedTypes` option rather than silently passing.
export const KNOWN_EVENT_TYPES = new Set(listKnownEventTypes());

// Inline `phenomenon` events may only animate params the renderer has.
const KNOWN_PARAMS = Object.keys(DEFAULT_RENDERER_PARAMS);
const PHENOMENON_IDS = new Set(PHENOMENON_PRESETS.map((preset) => preset.id));

// Event types that are structurally valid but disallowed in imported
// community packages by default: they can pause/redirect playback in ways
// that let a routine surprise the host page (e.g. hijack signals it doesn't
// own) or that only make sense for locally-authored content. Callers that
// trust the source (e.g. loading their own timeline-editor export) can pass
// `allowSandboxedTypes: true` to validateRoutine to skip this check.
export const SANDBOX_DISALLOWED_TYPES = new Set([
  'bci_connect',   // opens a hardware/websocket connection
  'drug_delivery', // simulates external device actuation
]);

const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;
// Package ids are opaque: a UUID for packages made in the app, or a
// `builtin:<name>` id for the shipped gallery (src/nwroutine-gallery.js).
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;

/**
 * A fresh package id. crypto.randomUUID() only exists in secure contexts, so
 * a dev server opened over a LAN IP falls back to getRandomValues().
 * @returns {string}
 */
export function generatePackageId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Longest accepted value of each event field the app shows as text. Missing and
 * null are fine (an empty `message` clears the caption).
 */
export const TEXT_FIELD_LIMITS = Object.freeze({
  message: 1000,
  content: 5000,
  buttonText: 80,
  caption: 1000,
  label: 200,
  sourceInfo: 200,
});
export const MAX_CHOICES = 12;
export const MAX_CHOICE_TEXT = 200;

// Text is never parsed as HTML (src/ui/rich-text.js), so markup is shown as
// written. Worth telling whoever wrote the file.
const MARKUP = /<(?:\/?[a-z][a-z0-9-]*(?=[\s/>])|!--|!doctype)/i;

// Event fields whose string value becomes an object key: a param, a state
// variable or a sub-routine name.
const KEY_FIELDS = ['key', 'targetParam', 'routine', 'branch', 'trueBranch', 'falseBranch', 'autoBranchSuccess', 'autoBranchFail'];
// Fields that may name a state variable as `state.<name>`.
const STATE_REF_FIELDS = ['target', 'var1', 'var2', 'condition'];

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @param {number} limit
 * @param {string} where
 * @param {string[]} errors
 * @param {string[]} warnings
 */
function checkText(value, limit, where, errors, warnings) {
  if (value === undefined || value === null) return;
  if (typeof value !== 'string') {
    errors.push(`${where} must be a string`);
    return;
  }
  if (value.length > limit) errors.push(`${where} is ${value.length} characters; the limit is ${limit}`);
  if (MARKUP.test(value)) warnings.push(`${where} contains HTML markup, which is shown as plain text`);
}

/**
 * Text types and lengths, and names that must not be used as object keys.
 * @param {Record<string, any>} event
 * @param {string} where
 * @param {string[]} errors
 * @param {string[]} warnings
 */
function checkEventFields(event, where, errors, warnings) {
  for (const [field, limit] of Object.entries(TEXT_FIELD_LIMITS)) {
    checkText(event[field], limit, `${where}.${field}`, errors, warnings);
  }

  const reserved = (/** @type {string} */ name, /** @type {string} */ field) => {
    errors.push(`${where}.${field} uses the reserved name "${name}" (${RESERVED_KEYS.join(', ')} are not allowed)`);
  };
  for (const field of KEY_FIELDS) {
    if (isReservedKey(event[field])) reserved(event[field], field);
  }
  for (const field of STATE_REF_FIELDS) {
    const value = event[field];
    if (typeof value === 'string' && value.startsWith('state.') && isReservedKey(value.slice(6))) {
      reserved(value.slice(6), field);
    }
  }
  const checkStateUpdates = (/** @type {unknown} */ updates, /** @type {string} */ field) => {
    if (!isPlainObject(updates)) return;
    for (const name of Object.keys(/** @type {object} */ (updates))) {
      if (isReservedKey(name)) reserved(name, field);
    }
  };
  checkStateUpdates(event.stateUpdates, 'stateUpdates');

  if (event.choices === undefined) return;
  if (!Array.isArray(event.choices)) {
    errors.push(`${where}.choices must be an array`);
    return;
  }
  if (event.choices.length > MAX_CHOICES) {
    errors.push(`${where}.choices has ${event.choices.length} entries; the limit is ${MAX_CHOICES}`);
    return;
  }
  event.choices.forEach((choice, j) => {
    const at = `${where}.choices[${j}]`;
    if (!isPlainObject(choice)) {
      errors.push(`${at} must be an object`);
      return;
    }
    checkText(choice.text, MAX_CHOICE_TEXT, `${at}.text`, errors, warnings);
    if (isReservedKey(choice.branch)) reserved(choice.branch, `choices[${j}].branch`);
    checkStateUpdates(choice.stateUpdates, `choices[${j}].stateUpdates`);
  });
}

/**
 * Validate a package manifest. Returns { valid, errors }.
 * Required: title (non-empty string), author (non-empty string).
 * Optional but type-checked: id, tags (array of lowercase-kebab strings),
 * minEngineVersion (semver-ish "x.y.z"), description, parentId, created.
 * `id` names this package; `parentId` is the id of the package it was forked
 * from (null for an original).
 */
export function validateManifest(manifest) {
  const errors = [];

  if (!isPlainObject(manifest)) {
    return { valid: false, errors: ['manifest must be an object'] };
  }

  if (typeof manifest.title !== 'string' || manifest.title.trim() === '') {
    errors.push('manifest.title is required and must be a non-empty string');
  }
  if (typeof manifest.author !== 'string' || manifest.author.trim() === '') {
    errors.push('manifest.author is required and must be a non-empty string');
  }

  if (manifest.tags !== undefined) {
    if (!Array.isArray(manifest.tags)) {
      errors.push('manifest.tags must be an array of strings');
    } else {
      manifest.tags.forEach((tag, i) => {
        if (typeof tag !== 'string' || !TAG_PATTERN.test(tag)) {
          errors.push(`manifest.tags[${i}] must be lowercase kebab-case (e.g. "biofeedback"), got ${JSON.stringify(tag)}`);
        }
      });
    }
  }

  if (manifest.minEngineVersion !== undefined) {
    if (typeof manifest.minEngineVersion !== 'string' || !SEMVER_PATTERN.test(manifest.minEngineVersion)) {
      errors.push('manifest.minEngineVersion must be a semver string like "0.1.0"');
    }
  }

  if (manifest.description !== undefined && typeof manifest.description !== 'string') {
    errors.push('manifest.description must be a string');
  }

  if (manifest.id !== undefined && (typeof manifest.id !== 'string' || !ID_PATTERN.test(manifest.id))) {
    errors.push('manifest.id must be 1-128 characters of letters, digits, ":", ".", "_" or "-"');
  }

  if (manifest.parentId !== undefined && manifest.parentId !== null && typeof manifest.parentId !== 'string') {
    errors.push('manifest.parentId must be a string or null');
  }
  if (typeof manifest.parentId === 'string' && manifest.parentId === manifest.id) {
    errors.push('manifest.parentId must not equal manifest.id');
  }

  if (manifest.created !== undefined) {
    if (typeof manifest.created !== 'string' || Number.isNaN(Date.parse(manifest.created))) {
      errors.push('manifest.created must be an ISO-8601 date string');
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validate a routine event array (the same shape RoutinePlayer.loadRoutine
 * consumes). Returns { valid, errors, warnings }.
 *
 * options:
 *   allowSandboxedTypes  - skip the SANDBOX_DISALLOWED_TYPES check (default false)
 *   extraAllowedTypes    - iterable of additional type strings to accept as known
 *                          (for host-registered custom handlers)
 */
export function validateRoutine(routine, options = {}) {
  const errors = [];
  const warnings = [];
  const allowedTypes = options.extraAllowedTypes
    ? new Set([...KNOWN_EVENT_TYPES, ...options.extraAllowedTypes])
    : KNOWN_EVENT_TYPES;

  if (!Array.isArray(routine)) {
    return { valid: false, errors: ['routine must be an array of events'], warnings };
  }

  const subRoutineNames = new Set();
  routine.forEach((event, i) => {
    if (!isPlainObject(event)) {
      errors.push(`routine[${i}] must be an object`);
      return;
    }
    if (typeof event.time !== 'number' || Number.isNaN(event.time) || event.time < 0) {
      errors.push(`routine[${i}].time must be a non-negative number`);
    }
    if (typeof event.type !== 'string' || event.type.trim() === '') {
      errors.push(`routine[${i}].type must be a non-empty string`);
      return;
    }
    if (!allowedTypes.has(event.type)) {
      warnings.push(`routine[${i}].type "${event.type}" is not a recognized event type (may be a custom handler)`);
    }
    if (!options.allowSandboxedTypes && SANDBOX_DISALLOWED_TYPES.has(event.type)) {
      errors.push(`routine[${i}].type "${event.type}" is disallowed in imported packages (pass allowSandboxedTypes to override)`);
    }
    checkEventFields(event, `routine[${i}]`, errors, warnings);
    if (event.type === 'phenomenon') {
      if (event.envelopes !== undefined) {
        const result = validatePhenomenon(event, { requireId: false, knownParams: KNOWN_PARAMS });
        result.errors.forEach((e) => errors.push(`routine[${i}]: ${e}`));
      } else if (!PHENOMENON_IDS.has(event.id)) {
        errors.push(`routine[${i}] ("phenomenon") must name a preset in "id" (src/phenomena/presets/) or carry inline "envelopes"`);
      }
    }
    if (event.type === 'call') {
      if (typeof event.routine !== 'string') {
        errors.push(`routine[${i}] ("call") must have a string "routine" field naming the sub-routine`);
      } else {
        subRoutineNames.add(event.routine);
      }
    }
    if (event.type === 'branch') {
      if (typeof event.trueBranch !== 'string' && typeof event.falseBranch !== 'string') {
        errors.push(`routine[${i}] ("branch") must have a "trueBranch" and/or "falseBranch" string field`);
      }
      if (typeof event.trueBranch === 'string') subRoutineNames.add(event.trueBranch);
      if (typeof event.falseBranch === 'string') subRoutineNames.add(event.falseBranch);
    }
  });

  return { valid: errors.length === 0, errors, warnings, referencedSubRoutines: [...subRoutineNames] };
}

/**
 * Build a manifest object with sane defaults for the optional fields. A new
 * manifest gets a fresh id unless one is passed.
 * @param {{id?: string, title: string, author: string, tags?: string[], description?: string, minEngineVersion?: string, parentId?: string|null}} fields
 */
export function createManifest({ id = generatePackageId(), title, author, tags = [], description = '', minEngineVersion, parentId = null }) {
  return {
    id,
    title,
    author,
    tags,
    description,
    minEngineVersion,
    parentId,
    created: new Date().toISOString(),
  };
}

/**
 * Wrap a manifest + routine (+ optional sub-routines/assets) into a
 * .nwroutine package object. Does not validate — call validatePackage()
 * (or validateManifest/validateRoutine) on the result before publishing.
 */
export function createPackage(manifest, routine, { subRoutines = {}, assets = {} } = {}) {
  return {
    format: NWROUTINE_FORMAT,
    formatVersion: NWROUTINE_FORMAT_VERSION,
    manifest,
    routine,
    subRoutines,
    assets,
  };
}

/**
 * Validate a full .nwroutine package object (as produced by createPackage
 * or parsed from an uploaded/imported file). Returns
 * { valid, errors, warnings }, aggregating manifest + routine (+
 * sub-routine) checks.
 */
export function validatePackage(pkg, options = {}) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(pkg)) {
    return { valid: false, errors: ['package must be a JSON object'], warnings };
  }

  if (pkg.format !== NWROUTINE_FORMAT) {
    errors.push(`package.format must be "${NWROUTINE_FORMAT}", got ${JSON.stringify(pkg.format) ?? "nothing"}`);
  }
  if (typeof pkg.formatVersion !== 'string' || !SEMVER_PATTERN.test(pkg.formatVersion)) {
    errors.push('package.formatVersion must be a semver string like "1.0.0" or "1.0"');
  } else {
    const [major] = pkg.formatVersion.split('.');
    const [supportedMajor] = NWROUTINE_FORMAT_VERSION.split('.');
    if (major !== supportedMajor) {
      warnings.push(`package.formatVersion major "${major}" differs from supported "${supportedMajor}"; some fields may not be understood`);
    }
  }

  const manifestResult = validateManifest(pkg.manifest);
  errors.push(...manifestResult.errors);

  const routineResult = validateRoutine(pkg.routine, options);
  errors.push(...routineResult.errors);
  warnings.push(...(routineResult.warnings || []));

  const declaredSubRoutines = isPlainObject(pkg.subRoutines) ? pkg.subRoutines : {};
  if (pkg.subRoutines !== undefined && !isPlainObject(pkg.subRoutines)) {
    errors.push('package.subRoutines must be an object mapping name -> routine array');
  } else {
    for (const [name, subRoutine] of Object.entries(declaredSubRoutines)) {
      if (isReservedKey(name)) {
        errors.push(`package.subRoutines uses the reserved name "${name}"`);
        continue;
      }
      const subResult = validateRoutine(subRoutine, options);
      subResult.errors.forEach(e => errors.push(`subRoutines.${name}: ${e}`));
      (subResult.warnings || []).forEach(w => warnings.push(`subRoutines.${name}: ${w}`));
    }
  }

  (routineResult.referencedSubRoutines || []).forEach(name => {
    if (!Object.hasOwn(declaredSubRoutines, name)) {
      warnings.push(`routine references sub-routine "${name}" which is not included in package.subRoutines`);
    }
  });

  if (pkg.assets !== undefined && !isPlainObject(pkg.assets)) {
    errors.push('package.assets must be an object (e.g. { audio: [...], tensors: [...] })');
  }

  return { valid: errors.length === 0, errors, warnings };
}

/**
 * Parse and validate a raw JSON string/object as a .nwroutine package.
 * Also accepts a bare legacy routine array (no manifest wrapper) for
 * backward compatibility with existing public/routines/*.json files,
 * returning it wrapped with a minimal placeholder manifest and a warning.
 */
export function parsePackage(raw, options = {}) {
  let data;
  try {
    data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (e) {
    return { valid: false, errors: [`invalid JSON: ${/** @type {Error} */ (e).message}`], warnings: [], package: null };
  }

  if (Array.isArray(data)) {
    const pkg = createPackage(
      createManifest({ title: 'Untitled routine', author: 'unknown' }),
      data,
    );
    const result = validatePackage(pkg, options);
    result.warnings = ['input is a bare routine array, not an .nwroutine package; wrapped with a placeholder manifest', ...result.warnings];
    return { ...result, package: pkg };
  }

  const result = validatePackage(data, options);
  return { ...result, package: data };
}

/**
 * Fork a package: a deep copy with a fresh id whose `parentId` is the
 * source's id, so lineage survives being passed around as a file. Anything
 * in `overrides` replaces the copied value (e.g. the edited routine from the
 * timeline editor). A source without an id (a legacy file) forks with
 * `parentId: null` — there is nothing to point back to.
 *
 * @param {any} pkg - the package being forked (assumed valid)
 * @param {{title?: string, author?: string, tags?: string[], description?: string, routine?: any[], subRoutines?: Record<string, any[]>}} [overrides]
 */
export function forkPackage(pkg, overrides = {}) {
  const source = JSON.parse(JSON.stringify(pkg));
  const parent = source.manifest || {};
  const manifest = createManifest({
    title: overrides.title ?? `${parent.title || 'Untitled routine'} (fork)`,
    author: overrides.author ?? parent.author ?? 'unknown',
    tags: overrides.tags ?? parent.tags ?? [],
    description: overrides.description ?? parent.description ?? '',
    minEngineVersion: parent.minEngineVersion,
    parentId: typeof parent.id === 'string' ? parent.id : null,
  });
  return createPackage(
    manifest,
    overrides.routine ? JSON.parse(JSON.stringify(overrides.routine)) : source.routine,
    {
      subRoutines: overrides.subRoutines ? JSON.parse(JSON.stringify(overrides.subRoutines)) : (source.subRoutines || {}),
      assets: source.assets || {},
    },
  );
}

/**
 * The text written to disk for a package. Drops `undefined` manifest fields
 * (JSON.stringify does) so a round trip through parsePackage is lossless.
 * @param {any} pkg
 * @returns {string}
 */
export function serializePackage(pkg) {
  return JSON.stringify(pkg, null, 2) + '\n';
}

/**
 * A safe download filename for a package: the title, kebab-cased, with the
 * `.nwroutine` extension.
 * @param {any} manifest
 * @returns {string}
 */
export function packageFileName(manifest) {
  const slug = String(manifest?.title || 'routine')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${slug || 'routine'}.nwroutine`;
}
