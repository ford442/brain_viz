// @ts-check
// [Neuro-Weaver] Safe rich text for routine-supplied strings.
//
// Overlay, choice, caption and training-history text can come from a file
// somebody else wrote (docs/nwroutine.md), so it is never handed to an HTML
// parser. This module understands a small subset and builds DOM nodes for it;
// everything else, HTML included, stays literal text.
//
//   # Heading        (also ## and ###, at the start of a line)
//   **bold**         *italic*
//   [label](url)     http:, https: and mailto: only
//   line breaks      a newline is a <br>; with `paragraphs`, a blank line
//                    starts a new <p>

/**
 * @typedef {{ type: 'text', value: string }
 *   | { type: 'strong' | 'em', children: Inline[] }
 *   | { type: 'link', href: string, children: Inline[] }} Inline
 *
 * @typedef {{ heading: 0 | 1 | 2 | 3, inline: Inline[] }} RichLine
 *   `heading` 0 is an ordinary line; a blank line has no `inline` nodes.
 *
 * @typedef {Object} ParseOptions
 * @property {boolean} [links] - false leaves `[label](url)` as literal text
 *   (button labels cannot contain a link).
 */

/** Longer strings are shown unformatted rather than scanned. */
export const RICH_TEXT_PARSE_LIMIT = 20000;

const HEADING = /^(#{1,3})[ \t]+(.*)$/;
// Alternation order matters: `**bold**` must win over `*italic*` at one spot.
// Bold may contain whole *italic* spans.
const INLINE = /\[([^[\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|\*\*((?:[^*]|\*[^*]+\*)+?)\*\*|\*([^*]+)\*/;
const SAFE_SCHEME = /^(?:https?:\/\/|mailto:)/i;
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * The href to use for a link target, or null when it is not an absolute
 * http:, https: or mailto: URL.
 * @param {string} url
 * @returns {string|null}
 */
export function safeLinkHref(url) {
    if (!SAFE_SCHEME.test(url)) return null;
    // URL() silently strips tabs, newlines and leading spaces; refuse them.
    for (const char of url) {
        const code = char.charCodeAt(0);
        if (code <= 0x20 || code === 0x7f) return null;
    }
    try {
        const parsed = new URL(url);
        return SAFE_PROTOCOLS.has(parsed.protocol) ? parsed.href : null;
    } catch {
        return null;
    }
}

/**
 * @param {string} text
 * @param {boolean} links
 * @returns {Inline[]}
 */
function parseInline(text, links) {
    /** @type {Inline[]} */
    const nodes = [];
    /** @param {string} value */
    const pushText = (value) => {
        if (!value) return;
        const last = nodes[nodes.length - 1];
        if (last && last.type === 'text') last.value += value;
        else nodes.push({ type: 'text', value });
    };

    let rest = text;
    while (rest) {
        const match = INLINE.exec(rest);
        if (!match) break;
        const [source, label, url, bold, italic] = match;
        pushText(rest.slice(0, match.index));
        rest = rest.slice(match.index + source.length);

        if (label !== undefined) {
            const href = links ? safeLinkHref(url) : null;
            if (href) nodes.push({ type: 'link', href, children: parseInline(label, false) });
            else pushText(source);
        } else if (bold !== undefined) {
            nodes.push({ type: 'strong', children: parseInline(bold, links) });
        } else {
            nodes.push({ type: 'em', children: parseInline(italic, links) });
        }
    }
    pushText(rest);
    return nodes;
}

/**
 * @param {unknown} source
 * @param {ParseOptions} [options]
 * @returns {RichLine[]}
 */
export function parseRichText(source, { links = true } = {}) {
    const text = source === null || source === undefined ? '' : String(source);
    if (text.length > RICH_TEXT_PARSE_LIMIT) {
        return [{ heading: 0, inline: [{ type: 'text', value: text }] }];
    }
    return text.split(/\r\n|\r|\n/).map((line) => {
        const heading = HEADING.exec(line);
        const level = /** @type {0|1|2|3} */ (heading ? heading[1].length : 0);
        return { heading: level, inline: parseInline(heading ? heading[2] : line, links) };
    });
}

/**
 * @param {Inline[]} nodes
 * @returns {string}
 */
function inlineText(nodes) {
    return nodes.map((node) => node.type === 'text' ? node.value : inlineText(node.children)).join('');
}

/**
 * What the formatted text reads as, with the markers removed.
 * @param {unknown} source
 * @param {ParseOptions} [options]
 * @returns {string}
 */
export function richTextToPlainText(source, options) {
    return parseRichText(source, options).map((line) => inlineText(line.inline)).join('\n');
}

/**
 * @param {Document} doc
 * @param {Node} parent
 * @param {Inline[]} nodes
 */
function appendInline(doc, parent, nodes) {
    for (const node of nodes) {
        if (node.type === 'text') {
            parent.appendChild(doc.createTextNode(node.value));
            continue;
        }
        let element;
        if (node.type === 'link') {
            const anchor = doc.createElement('a');
            anchor.href = node.href;
            anchor.target = '_blank';
            anchor.rel = 'noopener noreferrer';
            anchor.style.color = '#00aaff';
            element = anchor;
        } else {
            element = doc.createElement(node.type);
        }
        appendInline(doc, element, node.children);
        parent.appendChild(element);
    }
}

/**
 * Replace `container`'s content with `source`, formatted.
 *
 * @param {HTMLElement} container
 * @param {unknown} source
 * @param {ParseOptions & { paragraphs?: boolean }} [options] - `paragraphs`
 *   wraps each block of lines in a <p> (overlays); without it lines flow
 *   inline with <br> between them (captions, labels).
 */
export function renderRichText(container, source, { paragraphs = false, links = true } = {}) {
    const doc = container.ownerDocument;
    container.textContent = '';

    /** @type {HTMLElement|null} */
    let paragraph = null;
    let breakBeforeNext = false;

    for (const line of parseRichText(source, { links })) {
        if (line.heading) {
            const heading = doc.createElement(`h${line.heading}`);
            appendInline(doc, heading, line.inline);
            container.appendChild(heading);
            paragraph = null;
            breakBeforeNext = false;
        } else if (paragraphs) {
            if (line.inline.length === 0) {
                paragraph = null;
            } else {
                if (paragraph) {
                    paragraph.appendChild(doc.createElement('br'));
                } else {
                    paragraph = doc.createElement('p');
                    container.appendChild(paragraph);
                }
                appendInline(doc, paragraph, line.inline);
            }
        } else {
            if (breakBeforeNext) container.appendChild(doc.createElement('br'));
            appendInline(doc, container, line.inline);
            breakBeforeNext = true;
        }
    }
}
