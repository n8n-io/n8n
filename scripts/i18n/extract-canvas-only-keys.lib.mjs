import { existsSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import {
	findImports,
	findPackages,
	listMatchingPaths,
	matchesPattern,
	resolveImport,
	toPosix,
} from './find-imports.mjs';
import { addLinkedKeys, checkKeyUsage, collectKeys } from './keys.mjs';
import { createConstantLookup, findOpenedModals, readModalList } from './modals.mjs';
import { readSourceFile } from './read-source.mjs';

/**
 * Finds the keys of `en.json` that a user of the canvas-only editor can see.
 *
 * 1. Start with the files in `config.entries`, such as the canvas and the error pages.
 * 2. Read each file. Then read the files that it imports, and so on.
 * 3. Do not read the files in `config.skip`, such as the parts that canvas-only mode hides. For the files in
 *    `config.doNotFollowImports`, read the file but not the files that it imports.
 * 4. When a file opens a modal with `openModal(KEY)`, read the files of that modal too.
 * 5. Keep each key of `en.json` that a text in quotes in these files names.
 * 6. Keep the keys that the kept values link to with `@:key`.
 * 7. Return the kept keys in the order of `en.json`.
 */
export function extractCanvasOnlyKeys({ root: rootPath, catalog, config }) {
	const root = resolve(rootPath);
	const warnings = createWarnings(root);

	const sources = readFilesForCanvasOnly(root, config, warnings);

	const keys = new Set();
	for (const [file, source] of sources) {
		collectKeys(source, catalog, keys);
		checkKeyUsage(source, catalog, (position, message) =>
			warnings.add(file, source.lineOf(position), message),
		);
	}
	addLinkedKeys(catalog, keys);

	const keysInCatalogOrder = Object.fromEntries(
		Object.entries(catalog).filter(([key]) => keys.has(key)),
	);
	return { keys: keysInCatalogOrder, warnings: warnings.list() };
}

/** Steps 1 to 4: reads the files that the canvas-only editor uses. Returns file → source. */
function readFilesForCanvasOnly(root, config, warnings) {
	const packages = findPackages(root, config.packageRoots ?? []);
	const modals = readModalList(root, config.modals, packages);
	const findConstantsWithValue = createConstantLookup(packages);

	// A skip entry is a file, a folder, or a pattern such as `src/features/agents/**`
	const skipped = new Set();
	const skippedPatterns = [];
	for (const { path } of config.skip ?? []) {
		const fullPath = resolve(root, path);
		if (path.includes('*')) {
			if (listMatchingPaths(root, path).length > 0) skippedPatterns.push(path);
			else warnings.add(fullPath, 0, 'skip path does not exist');
		} else if (!existsSync(fullPath)) {
			warnings.add(fullPath, 0, 'skip path does not exist');
		} else if (statSync(fullPath).isDirectory()) {
			skippedPatterns.push(`${path.replace(/\/$/, '')}/**`);
		} else {
			skipped.add(fullPath);
		}
	}
	const isSkipped = (file) =>
		skipped.has(file) ||
		skippedPatterns.some((pattern) => matchesPattern(toPosix(relative(root, file)), pattern));
	// These files list every modal. A modal is read only when a file opens it.
	for (const path of [config.modals?.registry, config.modals?.loaders]) {
		if (path) skipped.add(resolve(root, path));
	}

	const toRead = [];
	const openedModals = new Set();
	const openModal = (key) => {
		if (openedModals.has(key)) return;
		openedModals.add(key);
		toRead.push(...(modals.files.get(key) ?? []));
	};

	for (const key of config.extraModals ?? []) openModal(key);
	for (const entry of config.entries) {
		const file = resolve(root, entry);
		if (!existsSync(file)) throw new Error(`Entry point does not exist: ${entry}`);
		toRead.push(file);
	}

	const sources = new Map();
	while (toRead.length > 0) {
		const file = toRead.pop();
		if (sources.has(file) || isSkipped(file)) continue;

		const source = readSourceFile(file);
		sources.set(file, source);

		for (const opened of findOpenedModals(source, findConstantsWithValue)) {
			const knownKeys = opened.keys.filter((key) => modals.files.has(key));
			if (knownKeys.length === 0) {
				const message = `cannot resolve the modal of ${opened.call}(${opened.argument})`;
				warnings.add(file, source.lineOf(opened.position), message);
			}
			knownKeys.forEach(openModal);
		}

		const path = toPosix(relative(root, file));
		const followImports =
			!modals.listFiles.has(file) &&
			!(config.doNotFollowImports ?? []).some((pattern) => matchesPattern(path, pattern));
		if (!followImports) continue;

		for (const importPath of findImports(source.code)) {
			const target = resolveImport(packages, importPath, file);
			if (target) toRead.push(target);
		}
	}
	return sources;
}

/** Collects warnings as `path:line: message`, sorted by file and line, without duplicates. */
function createWarnings(root) {
	const warnings = [];
	return {
		add(file, line, message) {
			warnings.push({ path: toPosix(relative(root, file)), line, message });
		},
		list() {
			return warnings
				.sort(
					(a, b) =>
						a.path.localeCompare(b.path) || a.line - b.line || a.message.localeCompare(b.message),
				)
				.map(({ path, line, message }) =>
					line ? `${path}:${line}: ${message}` : `${path}: ${message}`,
				)
				.filter((warning, index, all) => all.indexOf(warning) === index);
		},
	};
}
