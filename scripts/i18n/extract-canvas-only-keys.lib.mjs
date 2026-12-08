import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const SOURCE_FILE = /\.(vue|[cm]?[jt]sx?)$/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|\/__tests__\//;
const RESOLVE_SUFFIXES = ['', '.ts', '.vue', '.js', '.tsx', '/index.ts', '/index.js'];
const IGNORED_DIRECTORIES = new Set(['node_modules', 'dist', '__tests__']);
const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/;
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
 * Lists the keys of an `en.json` catalog that the canvas-only editor can show.
 *
 * Walks the imports from the entry points of the config, reads each string literal of each
 * reachable file, and keeps the catalog keys it finds. See README.md for the rules.
 */
export function extractCanvasOnlyKeys({ root: rootPath, catalog, config }) {
	const root = resolve(rootPath);
	const context = createContext(root, catalog, config);
	const modals = readModalMap(context);

	for (const modalKey of config.extraModals ?? []) openModal(context, modals, modalKey);
	for (const entry of config.entries) {
		const file = resolve(root, entry);
		if (!existsSync(file)) throw new Error(`Entry point does not exist: ${entry}`);
		context.queue.push(file);
	}

	while (context.queue.length > 0) {
		const file = context.queue.pop();
		if (context.visited.has(file) || context.skipped.has(file)) continue;
		context.visited.add(file);
		visitFile(context, modals, file);
	}

	addLinkedKeys(catalog, context.usedKeys);

	const keys = {};
	for (const [key, value] of Object.entries(catalog)) {
		if (context.usedKeys.has(key)) keys[key] = value;
	}

	return { keys, warnings: sortWarnings(context.warnings) };
}

function createContext(root, catalog, config) {
	const packages = findPackages(root, config.packageRoots ?? []);
	const skipped = new Set();
	const warnings = new Set();

	for (const { path } of config.skip ?? []) {
		const file = resolve(root, path);
		if (existsSync(file)) skipped.add(file);
		else warnings.add({ file: path, line: 0, message: 'skip path does not exist' });
	}
	// The modal registry imports every modal. Modals enter the walk through `openModal` calls.
	for (const path of [config.modals?.registry, config.modals?.loaders]) {
		if (path) skipped.add(resolve(root, path));
	}

	return {
		root,
		catalog,
		catalogKeys: Object.keys(catalog),
		config,
		packages,
		skipped,
		deadEnds: (config.deadEnds ?? []).map(globToRegExp),
		definitionFiles: new Set(),
		queue: [],
		visited: new Set(),
		usedKeys: new Set(),
		openedModals: new Set(),
		warnings,
		constantValues: null,
	};
}

function visitFile(context, modals, file) {
	const relativePath = toPosix(relative(context.root, file));
	const source = readFileSync(file, 'utf8');
	const scan = file.endsWith('.vue') ? scanVue(source) : scanScript(source);
	const lineOf = createLineLookup(source);
	const warn = (offset, message) =>
		context.warnings.add({ file: relativePath, line: lineOf(offset), message });

	for (const token of scan.tokens) collectKey(context, token);
	checkTranslateCalls(context, scan, warn);
	checkModalCalls(context, modals, scan, warn);

	const isDeadEnd =
		context.definitionFiles.has(file) ||
		context.deadEnds.some((pattern) => pattern.test(relativePath));
	if (isDeadEnd) return;

	for (const specifier of findImports(scan.code)) {
		const target = resolveImport(context, specifier, file);
		if (target) context.queue.push(target);
	}
}

function collectKey(context, token) {
	if (token.type === 'string' || !token.hasExpressions) {
		if (Object.hasOwn(context.catalog, token.value)) context.usedKeys.add(token.value);
		return;
	}
	for (const key of keysWithPrefix(context, token.value)) context.usedKeys.add(key);
}

/** Keys that a template literal can produce. A prefix needs one full segment, such as `generic.`. */
function keysWithPrefix(context, prefix) {
	if (!prefix.includes('.')) return [];
	return context.catalogKeys.filter((key) => key.startsWith(prefix));
}

function checkTranslateCalls(context, scan, warn) {
	for (const match of scan.code.matchAll(/\bbaseText\s*\(\s*/g)) {
		const offset = match.index + match[0].length;
		const token = scan.tokenAt.get(offset);
		if (token?.type === 'string') {
			if (!Object.hasOwn(context.catalog, token.value)) {
				warn(offset, `key "${token.value}" is not in the input`);
			}
		} else if (token?.type === 'template' && !token.hasExpressions) {
			if (!Object.hasOwn(context.catalog, token.value)) {
				warn(offset, `key "${token.value}" is not in the input`);
			}
		} else if (!token || keysWithPrefix(context, token.value).length === 0) {
			const argument = readArgument(scan, offset);
			// A declaration such as `baseText(key: BaseTextKey)` is not a call.
			if (/^[\w$]+\??\s*:/.test(argument)) continue;
			const { resolved, keys } = resolveKeyArgument(context, argument);
			if (!resolved) {
				warn(offset, `cannot resolve the key of baseText(${argument})`);
				continue;
			}
			for (const key of keys) {
				if (!Object.hasOwn(context.catalog, key)) warn(offset, `key "${key}" is not in the input`);
			}
		}
	}
	for (const token of scan.tokens) {
		if (token.attribute === 'keypath' && !Object.hasOwn(context.catalog, token.value)) {
			warn(token.start, `key "${token.value}" is not in the input`);
		}
	}
}

/** Resolves a key argument that is a string, a template literal with a known prefix, or a ternary of these. */
function resolveKeyArgument(context, argument) {
	const branches = splitTernary(argument);
	if (branches) {
		const results = branches.map((branch) => resolveKeyArgument(context, branch));
		return {
			resolved: results.every((result) => result.resolved),
			keys: results.flatMap((result) => result.keys),
		};
	}
	const literal = /^(['"])((?:\\.|(?!\1).)*)\1$/.exec(argument);
	if (literal) return { resolved: true, keys: [unescape(literal[2])] };
	const template = /^`([^`$\\]*)(\$\{)?[^`]*`$/.exec(argument);
	if (template && !template[2]) return { resolved: true, keys: [template[1]] };
	if (template) return { resolved: keysWithPrefix(context, template[1]).length > 0, keys: [] };
	return { resolved: false, keys: [] };
}

/** The two branches of a top-level `condition ? a : b`, or `null`. Skips `?.` and `??`. */
function splitTernary(text) {
	let question = -1;
	let depth = 0;
	let nested = 0;
	let index = 0;
	while (index < text.length) {
		const char = text[index];
		if (char === "'" || char === '"') {
			index = skipQuoted(text, index, text.length);
			continue;
		}
		if (char === '`') {
			index = skipTemplate(text, index);
			continue;
		}
		if ('([{'.includes(char)) depth++;
		else if (')]}'.includes(char)) depth--;
		else if (depth === 0 && char === '?') {
			const isOperator =
				text[index + 1] === '.' || text[index + 1] === '?' || text[index - 1] === '?';
			if (!isOperator) {
				if (question === -1) question = index;
				else nested++;
			}
		} else if (depth === 0 && char === ':' && question !== -1) {
			if (nested === 0) {
				return [text.slice(question + 1, index).trim(), text.slice(index + 1).trim()];
			}
			nested--;
		}
		index++;
	}
	return null;
}

function checkModalCalls(context, modals, scan, warn) {
	for (const match of scan.code.matchAll(/\b(openModal(?:WithData)?)\s*\(\s*/g)) {
		const call = match[1];
		let offset = match.index + match[0].length;
		if (scan.code[offset] === ')') continue;
		if (scan.code[offset] === '{') {
			const objectEnd = findClosing(scan.code, offset);
			const name = /\bname\s*:\s*/.exec(scan.code.slice(offset, objectEnd));
			if (!name) {
				warn(offset, `cannot resolve the modal of ${call}(${readArgument(scan, offset)})`);
				continue;
			}
			offset += name.index + name[0].length;
		}

		const token = scan.tokenAt.get(offset);
		const identifier = /^[A-Za-z_$][\w$]*(?![\w$.(])/.exec(scan.code.slice(offset));
		let modalKeys = [];
		if (token?.type === 'string') modalKeys = constantNamesForValue(context, token.value);
		else if (identifier && CONSTANT_NAME.test(identifier[0])) modalKeys = [identifier[0]];

		const known = modalKeys.filter((key) => modals.has(key));
		if (known.length === 0) {
			warn(offset, `cannot resolve the modal of ${call}(${readArgument(scan, offset)})`);
		}
		for (const key of known) openModal(context, modals, key);
	}
}

function openModal(context, modals, modalKey) {
	if (context.openedModals.has(modalKey)) return;
	context.openedModals.add(modalKey);
	for (const file of modals.get(modalKey) ?? []) context.queue.push(file);
}

/** Maps each modal key name to the component files that render the modal. */
function readModalMap(context) {
	const { root, config } = context;
	const modals = new Map();
	const add = (key, file) => {
		if (!file) return;
		if (!modals.has(key)) modals.set(key, new Set());
		modals.get(key).add(file);
	};

	const loaders = new Map();
	if (config.modals?.loaders) {
		const file = resolve(root, config.modals.loaders);
		const { code } = scanScript(readFileSync(file, 'utf8'));
		const loaderVariables = readLazyBindings(code);
		const entries = [...code.matchAll(/\[\s*([A-Z][A-Z0-9_]*)\s*\]\s*:/g)];
		entries.forEach((entry, index) => {
			const value = code.slice(
				entry.index + entry[0].length,
				entries[index + 1]?.index ?? code.length,
			);
			const specifier =
				/\bimport\s*\(\s*(['"])(.+?)\1/.exec(value)?.[2] ??
				loaderVariables.get(/^\s*(\w+)/.exec(value)?.[1]);
			const target = specifier && resolveImport(context, specifier, file);
			if (target) loaders.set(entry[1], target);
		});
		for (const [key, target] of loaders) add(key, target);
	}

	if (config.modals?.registry) {
		const file = resolve(root, config.modals.registry);
		const source = readFileSync(file, 'utf8');
		const { code } = scanVue(source);
		const components = readLazyBindings(code);
		for (const match of code.matchAll(/\bimport\s+(\w+)\s+from\s*(['"])(.+?)\2/g))
			components.set(match[1], match[3]);
		const loaderComponents = new Map();
		for (const match of code.matchAll(
			/\bconst\s+(\w+)\s*=\s*defineAsyncComponent\(\s*lazyModalLoaders\[\s*(\w+)\s*\]/g,
		)) {
			loaderComponents.set(match[1], match[2]);
		}
		for (const match of source.matchAll(
			/<ModalRoot\b[^>]*?:name="([A-Z][A-Z0-9_]*)"[^>]*>([\s\S]*?)<\/ModalRoot>/g,
		)) {
			for (const child of match[2].matchAll(/<([A-Z][A-Za-z0-9]*)/g)) {
				const name = child[1];
				if (loaderComponents.has(name)) add(match[1], loaders.get(loaderComponents.get(name)));
				else if (components.has(name))
					add(match[1], resolveImport(context, components.get(name), file));
			}
		}
	}

	// Files with `ModalDefinition` entries: module descriptors and the `modals.ts` of features
	// and experiments. A module descriptor keeps its modals in a `modals: [...]` list.
	for (const pattern of config.modals?.definitions ?? []) {
		for (const file of expandGlob(root, pattern)) {
			context.definitionFiles.add(file);
			const { code } = scanScript(readFileSync(file, 'utf8'));
			const components = readLazyBindings(code);
			for (const match of code.matchAll(/\bimport\s+(\w+)\s+from\s*(['"])(.+?)\2/g))
				components.set(match[1], match[3]);
			const modalList = /\bmodals\s*:\s*\[/.exec(code);
			const listStart = modalList ? modalList.index + modalList[0].length - 1 : 0;
			const list = modalList ? code.slice(listStart, findClosing(code, listStart)) : code;
			const entries = [...list.matchAll(/\bkey\s*:\s*([A-Z][A-Z0-9_]*)/g)];
			entries.forEach((entry, index) => {
				const value = list.slice(entry.index, entries[index + 1]?.index ?? list.length);
				const component = /\bcomponent\s*:\s*(\w+)/.exec(value)?.[1];
				const specifier =
					/\bimport\s*\(\s*(['"])(.+?)\1/.exec(value)?.[2] ?? components.get(component);
				if (specifier) add(entry[1], resolveImport(context, specifier, file));
			});
		}
	}

	return new Map([...modals].map(([key, files]) => [key, [...files]]));
}

/** `const X = async () => await import('…')` and `defineAsyncComponent(… import('…'))` bindings. */
function readLazyBindings(code) {
	const bindings = new Map();
	for (const match of code.matchAll(
		/\bconst\s+(\w+)\s*=\s*([^;]*?)\bimport\s*\(\s*(['"])(.+?)\3/g,
	)) {
		bindings.set(match[1], match[4]);
	}
	return bindings;
}

/** The names of the exported constants with this string value, such as `'about'` → `ABOUT_MODAL_KEY`. */
function constantNamesForValue(context, value) {
	if (!context.constantValues) {
		context.constantValues = new Map();
		for (const dir of context.packages.values()) {
			for (const file of listSourceFiles(dir)) {
				if (file.endsWith('.vue')) continue;
				const source = readFileSync(file, 'utf8');
				for (const match of source.matchAll(
					/\bexport\s+const\s+([A-Z][A-Z0-9_]*)\s*=\s*(['"])(.+?)\2/g,
				)) {
					const names = context.constantValues.get(match[3]) ?? [];
					context.constantValues.set(match[3], [...names, match[1]]);
				}
			}
		}
	}
	return context.constantValues.get(value) ?? [];
}

/** Adds the target of each `@:key` link of an included key, until no key is added. */
function addLinkedKeys(catalog, usedKeys) {
	const pending = [...usedKeys];
	while (pending.length > 0) {
		const value = catalog[pending.pop()];
		if (typeof value !== 'string') continue;
		for (const match of value.matchAll(/@(?:\.\w+)?:(?:\{'([^']+)'\}|([\w.-]*\w))/g)) {
			const target = match[1] ?? match[2];
			if (Object.hasOwn(catalog, target) && !usedKeys.has(target)) {
				usedKeys.add(target);
				pending.push(target);
			}
		}
	}
}

// ---------------------------------------------------------------------------------------------
// Module resolution

function findPackages(root, patterns) {
	const packages = new Map();
	for (const pattern of patterns) {
		for (const dir of expandGlob(root, pattern, { directories: true })) {
			const manifest = join(dir, 'package.json');
			if (!existsSync(manifest)) continue;
			const { name } = JSON.parse(readFileSync(manifest, 'utf8'));
			if (name) packages.set(name, dir);
		}
	}
	return packages;
}

function resolveImport(context, specifier, fromFile) {
	const path = specifier.split('?')[0];
	let candidates = [];

	if (path.startsWith('.')) {
		candidates = [resolve(dirname(fromFile), path)];
	} else if (path.startsWith('@/')) {
		const owner = owningPackage(context, fromFile);
		if (owner) candidates = [join(owner, 'src', path.slice(2))];
	} else {
		const name = [...context.packages.keys()]
			.filter((packageName) => path === packageName || path.startsWith(`${packageName}/`))
			.sort((a, b) => b.length - a.length)[0];
		if (!name) return null;
		const dir = context.packages.get(name);
		const subpath = path.slice(name.length + 1);
		candidates = subpath
			? [join(dir, 'src', subpath), join(dir, subpath)]
			: [join(dir, 'src', 'index')];
	}

	for (const candidate of candidates) {
		for (const suffix of RESOLVE_SUFFIXES) {
			const file = candidate + suffix;
			if (SOURCE_FILE.test(file) && !TEST_FILE.test(toPosix(file)) && isFile(file)) return file;
		}
	}
	return null;
}

function owningPackage(context, file) {
	return [...context.packages.values()]
		.filter((dir) => file.startsWith(dir + sep))
		.sort((a, b) => b.length - a.length)[0];
}

function findImports(code) {
	const specifiers = [];
	const patterns = [
		/\b(?:import|export)\s+(?!type\b)[\w*{}\s,$]*?\bfrom\s*(['"])(.+?)\1/g,
		/\bimport\s*(['"])(.+?)\1/g,
		/\bimport\s*\(\s*(['"])(.+?)\1\s*\)/g,
	];
	for (const pattern of patterns) {
		for (const match of code.matchAll(pattern)) specifiers.push(match[2]);
	}
	return specifiers;
}

// ---------------------------------------------------------------------------------------------
// Source scanning

/**
 * Scans a `.vue` file. Script blocks, template interpolations and bound attributes are read as
 * code. A plain attribute value is read as a string, so `keypath="…"` counts.
 */
function scanVue(source) {
	const scan = createScan(source, true);

	for (const match of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
		const start = match.index + match[0].indexOf('>') + 1;
		lexCode(source, start, start + match[1].length, scan);
	}

	const templateStart = /^<template\b[^>]*>/m.exec(source);
	if (templateStart) {
		const start = templateStart.index + templateStart[0].length;
		const end = source.lastIndexOf('</template>');
		const template = source
			.slice(0, end)
			.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));

		for (const match of template.slice(start).matchAll(/\{\{([\s\S]*?)\}\}/g)) {
			const from = start + match.index + 2;
			lexCode(source, from, from + match[1].length, scan);
		}
		for (const match of template
			.slice(start)
			.matchAll(/\s([:@#]?[\w.:@#\-[\]]+)\s*=\s*"([^"]*)"/g)) {
			const name = match[1];
			const from = start + match.index + match[0].length - match[2].length - 1;
			if (/^[:@#]|^v-/.test(name)) {
				lexCode(source, from, from + match[2].length, scan);
			} else {
				addToken(scan, { type: 'string', value: match[2], start: from, attribute: name });
			}
		}
	}

	scan.code = scan.chars.join('');
	return scan;
}

function scanScript(source) {
	const scan = createScan(source, false);
	lexCode(source, 0, source.length, scan);
	scan.code = scan.chars.join('');
	return scan;
}

/** `code` keeps the offsets of the source, with comments and markup replaced by spaces. */
function createScan(source, blank) {
	const chars = blank
		? Array.from(source, (char) => (char === '\n' ? '\n' : ' '))
		: source.split('');
	return { source, chars, code: '', tokens: [], tokenAt: new Map() };
}

function addToken(scan, token) {
	scan.tokens.push(token);
	scan.tokenAt.set(token.start, token);
}

/** A small JavaScript lexer: strings, template literals, comments and regular expressions. */
function lexCode(source, start, end, scan) {
	let index = start;
	while (index < end) {
		const char = source[index];
		const next = source[index + 1];

		if (char === '/' && next === '/') {
			const stop = Math.min(indexOrEnd(source, '\n', index), end);
			blankRange(scan, source, index, stop);
			index = stop;
		} else if (char === '/' && next === '*') {
			const close = source.indexOf('*/', index + 2);
			const stop = close === -1 ? end : Math.min(close + 2, end);
			blankRange(scan, source, index, stop);
			index = stop;
		} else if (char === "'" || char === '"') {
			const stop = skipQuoted(source, index, end);
			addToken(scan, {
				type: 'string',
				value: unescape(source.slice(index + 1, stop - 1)),
				start: index,
			});
			copyRange(scan, source, index, stop);
			index = stop;
		} else if (char === '`') {
			index = lexTemplate(source, index, end, scan);
		} else if (char === '/' && isRegExpStart(source, index, start)) {
			const stop = skipRegExp(source, index, end);
			copyRange(scan, source, index, stop);
			index = stop;
		} else {
			scan.chars[index] = char;
			index++;
		}
	}
}

function lexTemplate(source, start, end, scan) {
	let index = start + 1;
	let prefix = '';
	let hasExpressions = false;
	copyRange(scan, source, start, start + 1);

	while (index < end) {
		const char = source[index];
		if (char === '\\') {
			if (!hasExpressions) prefix += source[index + 1];
			blankRange(scan, source, index, index + 2);
			index += 2;
		} else if (char === '`') {
			copyRange(scan, source, index, index + 1);
			index++;
			break;
		} else if (char === '$' && source[index + 1] === '{') {
			const close = findClosing(source, index + 1);
			copyRange(scan, source, index, index + 2);
			lexCode(source, index + 2, close, scan);
			copyRange(scan, source, close, close + 1);
			hasExpressions = true;
			index = close + 1;
		} else {
			if (!hasExpressions) prefix += char;
			blankRange(scan, source, index, index + 1);
			index++;
		}
	}

	addToken(scan, { type: 'template', value: prefix, hasExpressions, start });
	return index;
}

/** The offset of the bracket that closes the bracket at `open`. Skips strings and templates. */
function findClosing(source, open) {
	const pairs = { '{': '}', '(': ')', '[': ']' };
	const stack = [pairs[source[open]]];
	let index = open + 1;
	while (index < source.length && stack.length > 0) {
		const char = source[index];
		if (char === "'" || char === '"') {
			index = skipQuoted(source, index, source.length);
			continue;
		}
		if (char === '`') {
			index = skipTemplate(source, index);
			continue;
		}
		if (pairs[char]) stack.push(pairs[char]);
		else if (char === stack.at(-1)) stack.pop();
		index++;
	}
	return index - 1;
}

function skipTemplate(source, start) {
	let index = start + 1;
	while (index < source.length) {
		const char = source[index];
		if (char === '\\') index += 2;
		else if (char === '`') return index + 1;
		else if (char === '$' && source[index + 1] === '{') index = findClosing(source, index + 1) + 1;
		else index++;
	}
	return index;
}

function skipQuoted(source, start, end) {
	const quote = source[start];
	let index = start + 1;
	while (index < end) {
		const char = source[index];
		if (char === '\\') index += 2;
		else if (char === quote) return index + 1;
		else if (char === '\n') return index;
		else index++;
	}
	return end;
}

function isRegExpStart(source, index, start) {
	let before = index - 1;
	while (before >= start && /\s/.test(source[before])) before--;
	if (before < start) return true;
	const char = source[before];
	if (/[\w$]/.test(char)) {
		let wordStart = before;
		while (wordStart > start && /[\w$]/.test(source[wordStart - 1])) wordStart--;
		return WORDS_BEFORE_REGEX.has(source.slice(wordStart, before + 1));
	}
	return !/[)\]}]/.test(char);
}

function skipRegExp(source, start, end) {
	let index = start + 1;
	let inClass = false;
	while (index < end) {
		const char = source[index];
		if (char === '\\') index += 2;
		else if (char === '\n') return index;
		else {
			if (char === '[') inClass = true;
			else if (char === ']') inClass = false;
			else if (char === '/' && !inClass) return index + 1;
			index++;
		}
	}
	return end;
}

function readArgument(scan, offset) {
	const { code } = scan;
	let depth = 0;
	let index = offset;
	while (index < code.length) {
		const char = code[index];
		if (char === "'" || char === '"') {
			index = skipQuoted(code, index, code.length);
			continue;
		}
		if (char === '`') {
			index = skipTemplate(code, index);
			continue;
		}
		if ('([{'.includes(char)) depth++;
		else if (')]}'.includes(char)) {
			if (depth === 0) break;
			depth--;
		} else if (char === ',' && depth === 0) break;
		index++;
	}
	return scan.source.slice(offset, index).replace(/\s+/g, ' ').trim();
}

function blankRange(scan, source, start, end) {
	for (let index = start; index < end; index++)
		scan.chars[index] = source[index] === '\n' ? '\n' : ' ';
}

function copyRange(scan, source, start, end) {
	for (let index = start; index < end; index++) scan.chars[index] = source[index];
}

function unescape(text) {
	return text.replace(/\\(.)/g, '$1');
}

function indexOrEnd(source, search, from) {
	const found = source.indexOf(search, from);
	return found === -1 ? source.length : found;
}

function createLineLookup(source) {
	const lineStarts = [0];
	for (let index = 0; index < source.length; index++) {
		if (source[index] === '\n') lineStarts.push(index + 1);
	}
	return (offset) => {
		let low = 0;
		let high = lineStarts.length - 1;
		while (low < high) {
			const middle = Math.ceil((low + high) / 2);
			if (lineStarts[middle] <= offset) low = middle;
			else high = middle - 1;
		}
		return low + 1;
	};
}

// ---------------------------------------------------------------------------------------------
// Files and globs

function globToRegExp(pattern) {
	const regExp = pattern
		.split('/')
		.map((segment) =>
			segment === '**'
				? '(?:.*/)?'
				: `${segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}/`,
		)
		.join('')
		.replace(/\/$/, '');
	return new RegExp(`^${regExp}$`);
}

function expandGlob(root, pattern, { directories = false } = {}) {
	const segments = pattern.split('/');
	let current = [root];
	segments.forEach((segment, index) => {
		const isLast = index === segments.length - 1;
		const matcher = new RegExp(
			`^${segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`,
		);
		current = current.flatMap((dir) => {
			if (segment === '**') return [dir, ...listDirectories(dir)];
			if (!segment.includes('*')) {
				const path = join(dir, segment);
				return existsSync(path) ? [path] : [];
			}
			if (!isDirectory(dir)) return [];
			return readdirSync(dir, { withFileTypes: true })
				.filter((entry) => matcher.test(entry.name))
				.filter((entry) => (isLast && !directories ? entry.isFile() : entry.isDirectory()))
				.map((entry) => join(dir, entry.name));
		});
	});
	return current.sort();
}

function listDirectories(dir) {
	if (!isDirectory(dir)) return [];
	return readdirSync(dir, { withFileTypes: true })
		.filter(
			(entry) =>
				entry.isDirectory() && !IGNORED_DIRECTORIES.has(entry.name) && !entry.name.startsWith('.'),
		)
		.flatMap((entry) => [join(dir, entry.name), ...listDirectories(join(dir, entry.name))]);
}

function listSourceFiles(dir) {
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (IGNORED_DIRECTORIES.has(entry.name) || entry.name.startsWith('.')) continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...listSourceFiles(path));
		else if (SOURCE_FILE.test(entry.name) && !TEST_FILE.test(toPosix(path))) files.push(path);
	}
	return files;
}

function isFile(path) {
	return existsSync(path) && statSync(path).isFile();
}

function isDirectory(path) {
	return existsSync(path) && statSync(path).isDirectory();
}

function toPosix(path) {
	return path.split(sep).join('/');
}

function sortWarnings(warnings) {
	return [...warnings]
		.sort(
			(a, b) =>
				a.file.localeCompare(b.file) || a.line - b.line || a.message.localeCompare(b.message),
		)
		.map(({ file, line, message }) =>
			line ? `${file}:${line}: ${message}` : `${file}: ${message}`,
		)
		.filter((warning, index, all) => all.indexOf(warning) === index);
}
