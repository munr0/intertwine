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

/** A line drawing, 16 by 16, in the colour of the text around it. */
export function icon(path: string): SVGSVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	for (const [name, value] of Object.entries({ class: 'icon', viewBox: '0 0 16 16', 'aria-hidden': 'true' })) svg.setAttribute(name, value);
	const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
	line.setAttribute('d', path);
	svg.append(line);
	return svg;
}
