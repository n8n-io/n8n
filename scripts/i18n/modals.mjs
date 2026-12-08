import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { listMatchingPaths, listSourceFiles, resolveImport } from './find-imports.mjs';
import { findClosingBracket, readArgument, readSource, readSourceFile } from './read-source.mjs';

// ABOUT_MODAL_KEY
const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/;
// import AboutModal from './AboutModal.vue'
const DEFAULT_IMPORT = /\bimport\s+(\w+)\s+from\s*(['"])(.+?)\2/g;
// const AboutModal = async () => await import('./AboutModal.vue')
const LAZY_IMPORT = /\bconst\s+(\w+)\s*=\s*([^;]*?)\bimport\s*\(\s*(['"])(.+?)\3/g;
// import('./AboutModal.vue')
const IMPORT_CALL_PATH = /\bimport\s*\(\s*(['"])(.+?)\1/;
// The first word of a value, for example `loadAbout` in `loadAbout,`
const FIRST_WORD = /^\s*(\w+)/;

// In lazyModals.ts: [ABOUT_MODAL_KEY]: async () => await import('…')
const LOADER_ENTRY = /\[\s*([A-Z][A-Z0-9_]*)\s*\]\s*:/g;
// In Modals.vue: const AboutModal = defineAsyncComponent(lazyModalLoaders[ABOUT_MODAL_KEY])
const LOADER_COMPONENT =
	/\bconst\s+(\w+)\s*=\s*defineAsyncComponent\(\s*lazyModalLoaders\[\s*(\w+)\s*\]/g;
// In Modals.vue: <ModalRoot :name="ABOUT_MODAL_KEY"> … </ModalRoot>
const MODAL_ROOT = /<ModalRoot\b[^>]*?:name="([A-Z][A-Z0-9_]*)"[^>]*>([\s\S]*?)<\/ModalRoot>/g;
// <AboutModal
const COMPONENT_TAG = /<([A-Z][A-Za-z0-9]*)/g;
// In a module file: modals: [
const MODALS_LIST = /\bmodals\s*:\s*\[/;
// key: ABOUT_MODAL_KEY
const KEY_FIELD = /\bkey\s*:\s*([A-Z][A-Z0-9_]*)/g;
// component: AboutModal
const COMPONENT_FIELD = /\bcomponent\s*:\s*(\w+)/;

// uiStore.openModal(…) or uiStore.openModalWithData(…)
const OPEN_MODAL_CALL = /\b(openModal(?:WithData)?)\s*\(\s*/g;
// name: in openModalWithData({ name: ABOUT_MODAL_KEY, data })
const NAME_FIELD = /\bname\s*:\s*/;
// A plain name such as ABOUT_MODAL_KEY, not props.modalName or getKey()
const PLAIN_NAME = /^[A-Za-z_$][\w$]*(?![\w$.(])/;
// export const ABOUT_MODAL_KEY = 'about'
const EXPORTED_TEXT_CONSTANT = /\bexport\s+const\s+([A-Z][A-Z0-9_]*)\s*=\s*(['"])(.+?)\2/g;

/**
 * Finds the component files of each modal, by the name of its key constant.
 *
 * Modals are listed in three kinds of files, which `config.modals` names:
 * - `loaders`: lazyModals.ts, with `[ABOUT_MODAL_KEY]: async () => await import('…')`.
 * - `registry`: Modals.vue, with `<ModalRoot :name="ABOUT_MODAL_KEY"><AboutModal /></ModalRoot>`.
 * - `definitions`: module files and modals.ts files, with `{ key: ABOUT_MODAL_KEY, component }`.
 *
 * Returns `files`: modal key name → component files, and `listFiles`: the definition files.
 */
export function readModalList(root, modalsConfig, packages) {
	const files = new Map();
	const add = (key, file) => {
		if (!file) return;
		if (!files.has(key)) files.set(key, new Set());
		files.get(key).add(file);
	};

	const loaders = modalsConfig?.loaders
		? readLoaders(resolve(root, modalsConfig.loaders), packages)
		: new Map();
	for (const [key, file] of loaders) add(key, file);

	if (modalsConfig?.registry) {
		for (const [key, file] of readRegistry(
			resolve(root, modalsConfig.registry),
			loaders,
			packages,
		)) {
			add(key, file);
		}
	}

	const listFiles = new Set();
	for (const pattern of modalsConfig?.definitions ?? []) {
		for (const definitionFile of listMatchingPaths(root, pattern)) {
			listFiles.add(definitionFile);
			for (const [key, file] of readDefinitions(definitionFile, packages)) add(key, file);
		}
	}

	return { files: new Map([...files].map(([key, set]) => [key, [...set]])), listFiles };
}

/** lazyModals.ts: `[KEY]: async () => await import('…')` or `[KEY]: loadSomething`. */
function readLoaders(file, packages) {
	const { code } = readSourceFile(file);
	const lazyImports = readLazyImports(code);
	const entries = [...code.matchAll(LOADER_ENTRY)];
	const loaders = new Map();
	entries.forEach((entry, index) => {
		const value = code.slice(
			entry.index + entry[0].length,
			entries[index + 1]?.index ?? code.length,
		);
		const importPath =
			IMPORT_CALL_PATH.exec(value)?.[2] ?? lazyImports.get(FIRST_WORD.exec(value)?.[1]);
		const target = importPath && resolveImport(packages, importPath, file);
		if (target) loaders.set(entry[1], target);
	});
	return loaders;
}

/** Modals.vue: each `<ModalRoot :name="KEY">` and the components inside it. */
function readRegistry(file, loaders, packages) {
	const text = readFileSync(file, 'utf8');
	const { code } = readSource(text, true);
	const importPaths = readComponentImports(code);
	const componentLoaders = new Map();
	for (const match of code.matchAll(LOADER_COMPONENT)) componentLoaders.set(match[1], match[2]);

	const result = [];
	for (const [, key, content] of text.matchAll(MODAL_ROOT)) {
		for (const [, component] of content.matchAll(COMPONENT_TAG)) {
			if (componentLoaders.has(component)) {
				result.push([key, loaders.get(componentLoaders.get(component))]);
			} else if (importPaths.has(component)) {
				result.push([key, resolveImport(packages, importPaths.get(component), file)]);
			}
		}
	}
	return result;
}

/** A module file or a modals.ts file: `{ key: KEY, component: X }` entries. */
function readDefinitions(file, packages) {
	const { code } = readSourceFile(file);
	const importPaths = readComponentImports(code);

	// A module file lists modals next to routes and settings, so read only its `modals: [...]`.
	const listStart = MODALS_LIST.exec(code);
	const listOpen = listStart ? listStart.index + listStart[0].length - 1 : 0;
	const list = listStart ? code.slice(listOpen, findClosingBracket(code, listOpen)) : code;

	const entries = [...list.matchAll(KEY_FIELD)];
	return entries.map((entry, index) => {
		const value = list.slice(entry.index, entries[index + 1]?.index ?? list.length);
		const component = COMPONENT_FIELD.exec(value)?.[1];
		const importPath = IMPORT_CALL_PATH.exec(value)?.[2] ?? importPaths.get(component);
		return [entry[1], importPath && resolveImport(packages, importPath, file)];
	});
}

/** Component name → import path, from default imports and lazy imports. */
function readComponentImports(code) {
	const importPaths = readLazyImports(code);
	for (const match of code.matchAll(DEFAULT_IMPORT)) importPaths.set(match[1], match[3]);
	return importPaths;
}

function readLazyImports(code) {
	const importPaths = new Map();
	for (const match of code.matchAll(LAZY_IMPORT)) importPaths.set(match[1], match[4]);
	return importPaths;
}

/**
 * Finds the modals that a file opens with `openModal(…)` or `openModalWithData({ name: … })`.
 *
 * Returns one entry for each call: `keys`, the key names of the modal, and `argument`, the text of
 * the argument for a warning. `keys` is empty when the argument is a variable.
 */
export function findOpenedModals(source, findConstantsWithValue) {
	const calls = [];
	for (const match of source.code.matchAll(OPEN_MODAL_CALL)) {
		const call = match[1];
		let position = match.index + match[0].length;
		if (source.code[position] === ')') continue;

		if (source.code[position] === '{') {
			const objectEnd = findClosingBracket(source.code, position);
			const nameField = NAME_FIELD.exec(source.code.slice(position, objectEnd));
			if (!nameField) {
				calls.push({ call, position, keys: [], argument: readArgument(source, position) });
				continue;
			}
			position += nameField.index + nameField[0].length;
		}

		const string = source.stringAt.get(position);
		const name = PLAIN_NAME.exec(source.code.slice(position))?.[0];
		let keys = [];
		if (string?.kind === 'quoted') keys = findConstantsWithValue(string.text);
		else if (name && CONSTANT_NAME.test(name)) keys = [name];

		calls.push({ call, position, keys, argument: readArgument(source, position) });
	}
	return calls;
}

/**
 * Finds the constant names for a text value, such as 'about' → ABOUT_MODAL_KEY, so that
 * `openModal('about')` works. Reads the packages only on the first call.
 */
export function createConstantLookup(packages) {
	let namesByValue = null;
	return (value) => {
		if (!namesByValue) {
			namesByValue = new Map();
			for (const folder of packages.values()) {
				for (const file of listSourceFiles(folder)) {
					if (file.endsWith('.vue')) continue;
					for (const match of readFileSync(file, 'utf8').matchAll(EXPORTED_TEXT_CONSTANT)) {
						namesByValue.set(match[3], [...(namesByValue.get(match[3]) ?? []), match[1]]);
					}
				}
			}
		}
		return namesByValue.get(value) ?? [];
	};
}
