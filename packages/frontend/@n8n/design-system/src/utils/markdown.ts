import { safeAttrValue } from 'xss';

const checkedRegEx = /(\*|-) \[x\]/;
const uncheckedRegEx = /(\*|-) \[\s\]/;

/**
 * Toggles the checkbox at the specified index in the given markdown string.
 *
 * @param markdown - The markdown string containing checkboxes.
 * @param index - The index of the checkbox to toggle.
 * @returns The updated markdown string with the checkbox toggled.
 */
export const toggleCheckbox = (markdown: string, index: number) => {
	let cursor = 0;
	const lines = markdown.split('\n');

	for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
		const line = lines[lineNumber];
		const checked = checkedRegEx.test(line);
		const unchecked = uncheckedRegEx.test(line);

		if (checked || unchecked) {
			if (cursor === index) {
				const regExp = checked ? checkedRegEx : uncheckedRegEx;
				const replacement = checked ? '[ ]' : '[x]';
				lines[lineNumber] = line.replace(regExp, `$1 ${replacement}`);
				break;
			}
			cursor++;
		}
	}

	return lines.join('\n');
};

export function serializeAttr(tag: string, name: string, value: string) {
	const safe = safeAttrValue(tag, name, value, { process: (v) => v });
	return safe ? `${name}="${safe}"` : '';
}

// A fence is 3+ backticks or tildes; the closing fence uses the same char,
// is at least as long and has no info string.
const fenceRegEx = /^\s*(`{3,}|~{3,})(.*)$/;

const findFencedLines = (lines: string[]) => {
	const fenced = new Set<number>();
	let openFence: { char: string; length: number } | null = null;

	lines.forEach((line, lineNumber) => {
		const match = fenceRegEx.exec(line);
		if (openFence) {
			fenced.add(lineNumber);
			if (
				match &&
				match[1][0] === openFence.char &&
				match[1].length >= openFence.length &&
				match[2].trim() === ''
			) {
				openFence = null;
			}
		} else if (match) {
			fenced.add(lineNumber);
			openFence = { char: match[1][0], length: match[1].length };
		}
	});

	return fenced;
};

/**
 * Keeps extra blank lines visible: markdown collapses them, so each blank line
 * after the first becomes a `&nbsp;` spacer. Blank lines inside fenced code
 * blocks stay literal.
 */
export const addMultiBreakSpacers = (markdown: string) => {
	const fencedLines = findFencedLines(markdown.split('\n'));
	let cursor = 0;
	let lineNumber = 0;

	return markdown.replace(/\n{3,}/g, (match: string, offset: number) => {
		for (; cursor < offset; cursor++) {
			if (markdown[cursor] === '\n') lineNumber++;
		}
		// The match starts at the end of `lineNumber`, so the next line is the first blank one
		if (fencedLines.has(lineNumber + 1)) return match;
		// Keep \n\n for the paragraph break, add &nbsp;\n for each extra blank line
		return '\n\n' + '&nbsp;\n'.repeat(match.length - 2);
	});
};
