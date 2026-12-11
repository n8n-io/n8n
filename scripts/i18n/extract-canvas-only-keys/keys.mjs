import { readArgument, skipQuoted, skipTemplateLiteral } from './read-source.mjs';

const BASE_TEXT_CALL = /\bbaseText\s*\(\s*/g;
// baseText(key: BaseTextKey) in the declaration of the function, not a call
const TYPED_PARAMETER = /^[\w$]+\??\s*:/;
const QUOTED_TEXT = /^(['"])((?:\\.|(?!\1).)*)\1$/;
// `a.b` or `a.${x}`. Group 1 is the fixed start. Group 2 is set when there is a variable.
const TEMPLATE_LITERAL = /^`([^`$\\]*)(\$\{)?[^`]*`$/;
// @:other.key, @.lower:other.key or @:{'other.key'}
const LINKED_KEY = /@(?:\.\w+)?:(?:\{'([^']+)'\}|([\w.-]*\w))/g;

// For `generic.${type}`, adds each key that starts with `generic.`
export function collectKeys(source, catalog, keys) {
	for (const string of source.strings) {
		if (string.kind === 'quoted' || !string.hasVariables) {
			if (Object.hasOwn(catalog, string.text)) keys.add(string.text);
		} else {
			for (const key of keysThatStartWith(catalog, string.text)) keys.add(key);
		}
	}
}

// The start needs one full part, such as `generic.`, so that a text such as `a` matches nothing
export function keysThatStartWith(catalog, start) {
	if (!start.includes('.')) return [];
	if (!catalogKeys.has(catalog)) catalogKeys.set(catalog, Object.keys(catalog));
	return catalogKeys.get(catalog).filter((key) => key.startsWith(start));
}

const catalogKeys = new WeakMap();

export function checkKeyUsage(source, catalog, warn) {
	for (const match of source.code.matchAll(BASE_TEXT_CALL)) {
		const position = match.index + match[0].length;
		const string = source.stringAt.get(position);

		// baseText('a.b'), also with more after it, such as baseText('a.b' as BaseTextKey)
		if (string && (string.kind === 'quoted' || !string.hasVariables)) {
			if (!Object.hasOwn(catalog, string.text))
				warn(position, `key "${string.text}" is not in the input`);
			continue;
		}
		if (string && keysThatStartWith(catalog, string.text).length > 0) continue;

		const argument = readArgument(source, position);
		if (TYPED_PARAMETER.test(argument)) continue;

		const { known, keys } = readKeyArgument(argument, catalog);
		if (!known) {
			warn(position, `cannot resolve the key of baseText(${argument})`);
			continue;
		}
		for (const key of keys) {
			if (!Object.hasOwn(catalog, key)) warn(position, `key "${key}" is not in the input`);
		}
	}

	for (const string of source.strings) {
		if (string.attribute === 'keypath' && !Object.hasOwn(catalog, string.text)) {
			warn(string.start, `key "${string.text}" is not in the input`);
		}
	}
}

// `known`: the argument is a text, a template literal with a known start, or a ternary of these
function readKeyArgument(argument, catalog) {
	const branches = splitTernary(argument);
	if (branches) {
		const results = branches.map((branch) => readKeyArgument(branch, catalog));
		return {
			known: results.every((result) => result.known),
			keys: results.flatMap((result) => result.keys),
		};
	}

	const quoted = QUOTED_TEXT.exec(argument);
	if (quoted) return { known: true, keys: [quoted[2].replace(/\\(.)/g, '$1')] };

	const template = TEMPLATE_LITERAL.exec(argument);
	if (template && !template[2]) return { known: true, keys: [template[1]] };
	if (template) return { known: keysThatStartWith(catalog, template[1]).length > 0, keys: [] };

	return { known: false, keys: [] };
}

// `?.` and `??` are not a ternary
function splitTernary(text) {
	let questionMark = -1;
	let depth = 0;
	let nestedTernaries = 0;
	let index = 0;
	while (index < text.length) {
		const char = text[index];
		if (char === "'" || char === '"') {
			index = skipQuoted(text, index, text.length);
			continue;
		}
		if (char === '`') {
			index = skipTemplateLiteral(text, index);
			continue;
		}
		if ('([{'.includes(char)) depth++;
		else if (')]}'.includes(char)) depth--;
		else if (depth === 0 && char === '?') {
			const isOtherOperator =
				text[index + 1] === '.' || text[index + 1] === '?' || text[index - 1] === '?';
			if (!isOtherOperator) {
				if (questionMark === -1) questionMark = index;
				else nestedTernaries++;
			}
		} else if (depth === 0 && char === ':' && questionMark !== -1) {
			if (nestedTernaries === 0) {
				return [text.slice(questionMark + 1, index).trim(), text.slice(index + 1).trim()];
			}
			nestedTernaries--;
		}
		index++;
	}
	return null;
}

export function addLinkedKeys(catalog, keys) {
	const toCheck = [...keys];
	while (toCheck.length > 0) {
		const value = catalog[toCheck.pop()];
		if (typeof value !== 'string') continue;
		for (const match of value.matchAll(LINKED_KEY)) {
			const linkedKey = match[1] ?? match[2];
			if (Object.hasOwn(catalog, linkedKey) && !keys.has(linkedKey)) {
				keys.add(linkedKey);
				toCheck.push(linkedKey);
			}
		}
	}
}
