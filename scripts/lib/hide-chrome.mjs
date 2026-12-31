// scripts/lib/hide-chrome.mjs
// Hide everything but the canvas for a pixel capture. A constructed stylesheet,
// not page.addStyleTag(): the Content-Security-Policy blocks injected <style>.

/**
 * @param {import('playwright').Page} page
 * @returns {Promise<() => Promise<void>>} puts the page back
 */
export async function hideAllButCanvas(page) {
    await page.evaluate(() => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('body > *:not(canvas), body > *:not(canvas) * { visibility: hidden !important; }');
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        /** @type {any} */ (window).__hideChromeSheet = sheet;
    });
    return () => page.evaluate(() => {
        const sheet = /** @type {any} */ (window).__hideChromeSheet;
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
    });
}
