// tests/fake-dom.js
// [Neuro-Weaver] Just enough DOM for headless checks of code that builds nodes.
// It has no HTML parser on purpose: touching innerHTML, outerHTML or
// insertAdjacentHTML throws, so a check that passes on it proves the code
// under test never asked for one.

class FakeNode {
    constructor() {
        /** @type {FakeNode[]} */
        this.childNodes = [];
        /** @type {FakeNode|null} */
        this.parentNode = null;
    }

    appendChild(node) {
        node.parentNode?.removeChild(node);
        node.parentNode = this;
        this.childNodes.push(node);
        return node;
    }

    removeChild(node) {
        this.childNodes.splice(this.childNodes.indexOf(node), 1);
        node.parentNode = null;
        return node;
    }

    remove() {
        this.parentNode?.removeChild(this);
    }

    append(...items) {
        for (const item of items) this.appendChild(typeof item === 'string' ? new FakeText(item) : item);
    }

    replaceChildren(...items) {
        for (const child of [...this.childNodes]) this.removeChild(child);
        this.append(...items);
    }

    get textContent() {
        return this.childNodes.map((child) => child.textContent).join('');
    }

    set textContent(value) {
        this.replaceChildren(...(value === '' || value === null ? [] : [String(value)]));
    }
}

class FakeText extends FakeNode {
    constructor(value) {
        super();
        this.data = value;
    }

    get textContent() { return this.data; }
    set textContent(value) { this.data = String(value); }
}

class FakeElement extends FakeNode {
    constructor(tagName, ownerDocument) {
        super();
        this.tagName = tagName.toUpperCase();
        this.ownerDocument = ownerDocument;
        this.style = {};
        this.dataset = {};
        this.attributes = new Map();
        this.listeners = new Map();
        this.id = '';
    }

    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }

    addEventListener(type, listener) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }

    /** Every element below this one, depth first. */
    descendants() {
        return this.childNodes
            .filter((child) => child instanceof FakeElement)
            .flatMap((child) => [child, ...child.descendants()]);
    }

    get innerHTML() { throw new Error('innerHTML was used'); }
    set innerHTML(value) { throw new Error('innerHTML was used'); }
    get outerHTML() { throw new Error('outerHTML was used'); }
    set outerHTML(value) { throw new Error('outerHTML was used'); }
    insertAdjacentHTML() { throw new Error('insertAdjacentHTML was used'); }
}

export function createFakeDocument() {
    const document = {
        /** @type {FakeElement} */
        body: /** @type {any} */ (null),
        createElement: (tagName) => new FakeElement(tagName, document),
        createTextNode: (value) => new FakeText(String(value)),
        getElementById: (id) => document.body.descendants().find((el) => el.id === id) ?? null,
        addEventListener() {},
    };
    document.body = document.createElement('body');
    return document;
}
