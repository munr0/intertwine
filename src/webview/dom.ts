export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
	return document.getElementById(id) as T;
}

/** Makes an element, with text or children. Text is never read as HTML. */
export function el(tag: string, className = '', ...content: (string | Node)[]): HTMLElement {
	const element = document.createElement(tag);
	element.className = className;
	element.append(...content);
	return element;
}
