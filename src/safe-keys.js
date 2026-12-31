// @ts-check
// [Neuro-Weaver] Names taken from routine files are used as object keys
// (player state, sub-routine names). These three reach an object's prototype
// chain instead of naming an entry, so they are never accepted.

export const RESERVED_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);

/** @param {unknown} key */
export function isReservedKey(key) {
    return typeof key === 'string' && RESERVED_KEYS.includes(key);
}

/**
 * The entry `map` itself holds under `name`, never one it inherits.
 * @template T
 * @param {Record<string, T>} map
 * @param {unknown} name
 * @returns {T|undefined}
 */
export function ownEntry(map, name) {
    return typeof name === 'string' && !isReservedKey(name) && Object.hasOwn(map, name)
        ? map[name]
        : undefined;
}
