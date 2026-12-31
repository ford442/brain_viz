// @ts-check
/** One CSV cell, quoted when it has to be. @param {unknown} value */
export function csvCell(value) {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
