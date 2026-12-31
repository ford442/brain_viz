// @ts-check
// [Neuro-Weaver] Writes for values that are refreshed every frame: the DOM is
// touched only when the value changes, so an idle frame invalidates nothing.
//
// The element may store something other than what it was given (a range input
// clamps, a style rounds), so each write remembers both: it is skipped while
// the wanted value is the same and nothing else has changed the element since.

/** @type {WeakMap<object, Map<string, { wanted: string, stored: unknown }>>} */
const written = new WeakMap();

/**
 * @param {any} target An element or its style object.
 * @param {string} property
 * @param {string} wanted
 */
function write(target, property, wanted) {
    let properties = written.get(target);
    if (!properties) written.set(target, properties = new Map());
    const last = properties.get(property);
    if (last && last.wanted === wanted && target[property] === last.stored) return;
    target[property] = wanted;
    properties.set(property, { wanted, stored: target[property] });
}

/** @param {Node|null|undefined} element @param {unknown} value */
export function setText(element, value) {
    if (element) write(element, 'textContent', String(value));
}

/** @param {HTMLInputElement|HTMLSelectElement|null|undefined} input @param {unknown} value */
export function setValue(input, value) {
    if (input) write(input, 'value', String(value));
}

/** @param {HTMLInputElement|null|undefined} input @param {unknown} max */
export function setMax(input, max) {
    if (input) write(input, 'max', String(max));
}

/** @param {HTMLElement|null|undefined} element @param {'width'|'left'|'background'} property @param {string} value */
export function setStyle(element, property, value) {
    if (element) write(element.style, property, value);
}

/** @param {HTMLInputElement|null|undefined} input @param {boolean} checked */
export function setChecked(input, checked) {
    if (input && input.checked !== checked) input.checked = checked;
}

/** @param {HTMLInputElement|HTMLButtonElement|null|undefined} element @param {boolean} disabled */
export function setDisabled(element, disabled) {
    if (element && element.disabled !== disabled) element.disabled = disabled;
}
