import { readFileSync } from 'node:fs';

// <script setup lang="ts"> … </script>
const SCRIPT_BLOCK = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
// The <template> line that starts the template of a .vue file
const TEMPLATE_START = /^<template\b[^>]*>/m;
// <!-- a comment -->
const HTML_COMMENT = /<!--[\s\S]*?-->/g;
// {{ i18n.baseText('a.b') }}
const INTERPOLATION = /\{\{([\s\S]*?)\}\}/g;
// :label="…", @click="…", #default="…", v-if="…", keypath="a.b"
const ATTRIBUTE = /\s([:@#]?[\w.:@#\-[\]]+)\s*=\s*"([^"]*)"/g;
// An attribute whose value is code: :label, @click, #default, v-if
const CODE_ATTRIBUTE_NAME = /^[:@#]|^v-/;

// A `/` after one of these words starts a regular expression, not a division
const WORDS_BEFORE_REGEX = new Set([
	'return',
	'typeof',
	'case',
	'do',
	'else',
	'in',
	'of',
	'void',
	'yield',
	'await',
]);

/**
 * Reads a source file and finds the text in quotes in it.
 *
 * Returns:
 * - `strings`: each text in quotes, with its position. A template literal such as
 *   `generic.${type}` gives its fixed start, `generic.`, and `hasVariables: true`.
 * - `code`: the source with the same positions, but with comments, HTML and the text of template
 *   literals replaced by spaces. Search `code` for calls such as `openModal(`, so that a comment
 *   or a text does not count as a call.
 * - `lineOf(position)`: the line number of a position.
 */
export function readSourceFile(path) {
	return readSource(readFileSync(path, 'utf8'), path.endsWith('.vue'));
}

export function readSource(text, isVue) {
	const source = isVue ? readVue(text) : readScript(text);
	source.lineOf = createLineLookup(text);
	return source;
}

/**
 * In a .vue file, the script blocks, the {{ }} parts and the values of code attributes are code.
 * The value of a plain attribute is text, so `keypath="a.b"` counts as a string.
 */
function readVue(text) {
	const source = createSource(text, { startBlank: true });

	for (const match of text.matchAll(SCRIPT_BLOCK)) {
		const start = match.index + match[0].indexOf('>') + 1;
		readCode(text, start, start + match[1].length, source);
	}

	const templateStart = TEMPLATE_START.exec(text);
	if (!templateStart) return finish(source);

	const start = templateStart.index + templateStart[0].length;
	const end = text.lastIndexOf('</template>');
	const template = text
		.slice(0, end)
		.replace(HTML_COMMENT, (comment) => comment.replace(/[^\n]/g, ' '))
		.slice(start);

	for (const match of template.matchAll(INTERPOLATION)) {
		const from = start + match.index + 2;
		readCode(text, from, from + match[1].length, source);
	}
	for (const match of template.matchAll(ATTRIBUTE)) {
		const [whole, name, value] = match;
		const from = start + match.index + whole.length - value.length - 1;
		if (CODE_ATTRIBUTE_NAME.test(name)) {
			readCode(text, from, from + value.length, source);
		} else {
			addString(source, { kind: 'quoted', text: value, start: from, attribute: name });
		}
	}
	return finish(source);
}

function readScript(text) {
	const source = createSource(text, { startBlank: false });
	readCode(text, 0, text.length, source);
	return finish(source);
}

function createSource(text, { startBlank }) {
	// split('') keeps one entry per UTF-16 unit, so positions in `chars` match positions in `text`
	const chars = text.split('');
	if (startBlank)
		for (let index = 0; index < chars.length; index++) {
			if (chars[index] !== '\n') chars[index] = ' ';
		}
	return { text, chars, code: '', strings: [], stringAt: new Map() };
}

function finish(source) {
	source.code = source.chars.join('');
	delete source.chars;
	return source;
}

function addString(source, string) {
	source.strings.push(string);
	source.stringAt.set(string.start, string);
}

/** Reads JavaScript or TypeScript code from `start` to `end`. */
function readCode(text, start, end, source) {
	let index = start;
	while (index < end) {
		const char = text[index];
		const next = text[index + 1];

		if (char === '/' && next === '/') {
			const lineEnd = Math.min(indexOrEnd(text, '\n', index), end);
			blank(source, text, index, lineEnd);
			index = lineEnd;
		} else if (char === '/' && next === '*') {
			const close = text.indexOf('*/', index + 2);
			const commentEnd = close === -1 ? end : Math.min(close + 2, end);
			blank(source, text, index, commentEnd);
			index = commentEnd;
		} else if (char === "'" || char === '"') {
			const stringEnd = skipQuoted(text, index, end);
			const value = removeEscapes(text.slice(index + 1, stringEnd - 1));
			addString(source, { kind: 'quoted', text: value, start: index });
			copy(source, text, index, stringEnd);
			index = stringEnd;
		} else if (char === '`') {
			index = readTemplateLiteral(text, index, end, source);
		} else if (char === '/' && startsRegularExpression(text, index, start)) {
			const regexEnd = skipRegularExpression(text, index, end);
			copy(source, text, index, regexEnd);
			index = regexEnd;
		} else {
			source.chars[index] = char;
			index++;
		}
	}
}

/** Reads `text ${variable} text`. The fixed text before the first `${` is the `text` of the string. */
function readTemplateLiteral(text, start, end, source) {
	let index = start + 1;
	let fixedStart = '';
	let hasVariables = false;
	copy(source, text, start, start + 1);

	while (index < end) {
		const char = text[index];
		if (char === '\\') {
			if (!hasVariables) fixedStart += text[index + 1];
			blank(source, text, index, index + 2);
			index += 2;
		} else if (char === '`') {
			copy(source, text, index, index + 1);
			index++;
			break;
		} else if (char === '$' && text[index + 1] === '{') {
			const close = findClosingBracket(text, index + 1);
			copy(source, text, index, index + 2);
			readCode(text, index + 2, close, source);
			copy(source, text, close, close + 1);
			hasVariables = true;
			index = close + 1;
		} else {
			if (!hasVariables) fixedStart += char;
			blank(source, text, index, index + 1);
			index++;
		}
	}

	addString(source, { kind: 'template', text: fixedStart, hasVariables, start });
	return index;
}

/** The position of the bracket that closes the bracket at `open`. Brackets in strings do not count. */
export function findClosingBracket(text, open) {
	const pairs = { '{': '}', '(': ')', '[': ']' };
	const expected = [pairs[text[open]]];
	let index = open + 1;
	while (index < text.length && expected.length > 0) {
		const char = text[index];
		if (char === "'" || char === '"') {
			index = skipQuoted(text, index, text.length);
			continue;
		}
		if (char === '`') {
			index = skipTemplateLiteral(text, index);
			continue;
		}
		if (pairs[char]) expected.push(pairs[char]);
		else if (char === expected.at(-1)) expected.pop();
		index++;
	}
	return index - 1;
}

/** The position after the template literal that starts at `start`. */
export function skipTemplateLiteral(text, start) {
	let index = start + 1;
	while (index < text.length) {
		const char = text[index];
		if (char === '\\') index += 2;
		else if (char === '`') return index + 1;
		else if (char === '$' && text[index + 1] === '{')
			index = findClosingBracket(text, index + 1) + 1;
		else index++;
	}
	return index;
}

/** The position after the 'string' or "string" that starts at `start`. Stops at a line end. */
export function skipQuoted(text, start, end) {
	const quote = text[start];
	let index = start + 1;
	while (index < end) {
		const char = text[index];
		if (char === '\\') index += 2;
		else if (char === quote) return index + 1;
		else if (char === '\n') return index;
		else index++;
	}
	return end;
}

/** The text of the first argument of a call, from `position` to the next `,` or `)`. */
export function readArgument(source, position) {
	const { code } = source;
	let depth = 0;
	let index = position;
	while (index < code.length) {
		const char = code[index];
		if (char === "'" || char === '"') {
			index = skipQuoted(code, index, code.length);
			continue;
		}
		if (char === '`') {
			index = skipTemplateLiteral(code, index);
			continue;
		}
		if ('([{'.includes(char)) depth++;
		else if (')]}'.includes(char)) {
			if (depth === 0) break;
			depth--;
		} else if (char === ',' && depth === 0) break;
		index++;
	}
	return source.text.slice(position, index).replace(/\s+/g, ' ').trim();
}

/** A `/` starts a regular expression after an operator or a keyword, and a division otherwise. */
function startsRegularExpression(text, index, start) {
	let before = index - 1;
	while (before >= start && /\s/.test(text[before])) before--;
	if (before < start) return true;

	const char = text[before];
	if (/[\w$]/.test(char)) {
		let wordStart = before;
		while (wordStart > start && /[\w$]/.test(text[wordStart - 1])) wordStart--;
		return WORDS_BEFORE_REGEX.has(text.slice(wordStart, before + 1));
	}
	return !/[)\]}]/.test(char);
}

function skipRegularExpression(text, start, end) {
	let index = start + 1;
	let inCharacterClass = false;
	while (index < end) {
		const char = text[index];
		if (char === '\\') {
			index += 2;
			continue;
		}
		if (char === '\n') return index;
		if (char === '[') inCharacterClass = true;
		else if (char === ']') inCharacterClass = false;
		else if (char === '/' && !inCharacterClass) return index + 1;
		index++;
	}
	return end;
}

function blank(source, text, start, end) {
	for (let index = start; index < end; index++) {
		source.chars[index] = text[index] === '\n' ? '\n' : ' ';
	}
}

function copy(source, text, start, end) {
	for (let index = start; index < end; index++) source.chars[index] = text[index];
}

function removeEscapes(text) {
	return text.replace(/\\(.)/g, '$1');
}

function indexOrEnd(text, search, from) {
	const found = text.indexOf(search, from);
	return found === -1 ? text.length : found;
}

function createLineLookup(text) {
	const lineStarts = [0];
	for (let index = 0; index < text.length; index++) {
		if (text[index] === '\n') lineStarts.push(index + 1);
	}
	return (position) => {
		let low = 0;
		let high = lineStarts.length - 1;
		while (low < high) {
			const middle = Math.ceil((low + high) / 2);
			if (lineStarts[middle] <= position) low = middle;
			else high = middle - 1;
		}
		return low + 1;
	};
}
