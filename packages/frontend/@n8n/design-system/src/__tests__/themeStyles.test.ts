import { getPseudoElementProperty } from './themeStyles';

describe('getPseudoElementProperty', () => {
	let style: HTMLStyleElement;
	let element: HTMLElement;

	beforeEach(() => {
		style = document.createElement('style');
		style.textContent = '.title::first-letter { text-transform: uppercase; }';
		document.head.append(style);
		element = document.createElement('h2');
		element.className = 'title';
	});

	afterEach(() => {
		style.remove();
	});

	it.each([
		['::first-letter', ':first-letter'],
		[':first-letter', '::first-letter'],
	])('reads a double-colon rule with the suffixes %s and %s', (...pseudoElements) => {
		expect(getPseudoElementProperty(element, style.sheet!, pseudoElements, 'text-transform')).toBe(
			'uppercase',
		);
	});
});
