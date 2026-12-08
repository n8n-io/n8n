import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

// import X from 'a', import { X } from 'a', export * from 'a'. Not `import type` or `export type`.
const IMPORT_FROM = /\b(?:import|export)\s+(?!type\b)[\w*{}\s,$]*?\bfrom\s*(['"])(.+?)\1/g;
// import './styles.css'
const SIDE_EFFECT_IMPORT = /\bimport\s*(['"])(.+?)\1/g;
// import('./View.vue')
const DYNAMIC_IMPORT = /\bimport\s*\(\s*(['"])(.+?)\1\s*\)/g;

// .vue, .ts, .tsx, .js, .mjs, .cjs …
const SOURCE_FILE = /\.(vue|[cm]?[jt]sx?)$/;
// Button.test.ts, Button.spec.ts, __tests__/Button.ts
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$|\/__tests__\//;
// An import can leave out the extension or point to a folder with an index file
const IMPORT_SUFFIXES = ['', '.ts', '.vue', '.js', '.tsx', '/index.ts', '/index.js'];
const IGNORED_FOLDERS = new Set(['node_modules', 'dist', '__tests__']);

/** The paths in all import statements and `import()` calls of the code. */
export function findImports(code) {
	const paths = [];
	for (const pattern of [IMPORT_FROM, SIDE_EFFECT_IMPORT, DYNAMIC_IMPORT]) {
		for (const match of code.matchAll(pattern)) paths.push(match[2]);
	}
	return paths;
}

/** Maps the name of each workspace package to its folder, for example `@n8n/stores`. */
export function findPackages(root, patterns) {
	const packages = new Map();
	for (const pattern of patterns) {
		for (const folder of listMatchingPaths(root, pattern, { folders: true })) {
			const manifest = join(folder, 'package.json');
			if (!existsSync(manifest)) continue;
			const { name } = JSON.parse(readFileSync(manifest, 'utf8'));
			if (name) packages.set(name, folder);
		}
	}
	return packages;
}

/**
 * The file that an import path points to, or `null` for a package outside the workspace, such as
 * `vue`. Knows relative paths, the `@/` alias of a package, and workspace packages.
 */
export function resolveImport(packages, importPath, fromFile) {
	const path = importPath.split('?')[0];
	let candidates = [];

	if (path.startsWith('.')) {
		candidates = [resolve(dirname(fromFile), path)];
	} else if (path.startsWith('@/')) {
		const owner = packageFolderOf(packages, fromFile);
		if (owner) candidates = [join(owner, 'src', path.slice(2))];
	} else {
		const name = [...packages.keys()]
			.filter((packageName) => path === packageName || path.startsWith(`${packageName}/`))
			.sort((a, b) => b.length - a.length)[0];
		if (!name) return null;
		const folder = packages.get(name);
		const subpath = path.slice(name.length + 1);
		candidates = subpath
			? [join(folder, 'src', subpath), join(folder, subpath)]
			: [join(folder, 'src', 'index')];
	}

	for (const candidate of candidates) {
		for (const suffix of IMPORT_SUFFIXES) {
			const file = candidate + suffix;
			if (isSourceFile(file) && isFile(file)) return file;
		}
	}
	return null;
}

function packageFolderOf(packages, file) {
	return [...packages.values()]
		.filter((folder) => file.startsWith(folder + sep))
		.sort((a, b) => b.length - a.length)[0];
}

// `true` if the path matches a pattern such as `**/router.ts` or `src/agents/**`
export function matchesPattern(path, pattern) {
	// `**` stands for any folders. At the end, it stands for everything below the folder.
	const regex = pattern
		.split('/')
		.map((segment, index, segments) => {
			const isLast = index === segments.length - 1;
			if (segment === '**') return isLast ? '.*' : '(?:.*/)?';
			return `${escapeForRegex(segment).replace(/\*/g, '[^/]*')}${isLast ? '' : '/'}`;
		})
		.join('');
	return new RegExp(`^${regex}$`).test(path);
}

// The files, or with `folders: true` the folders, that match a pattern such as `packages/*/src`
export function listMatchingPaths(root, pattern, { folders = false } = {}) {
	const segments = pattern.split('/');
	let paths = [root];
	segments.forEach((segment, index) => {
		const isLast = index === segments.length - 1;
		const matcher = new RegExp(`^${escapeForRegex(segment).replace(/\*/g, '.*')}$`);
		paths = paths.flatMap((folder) => {
			if (segment === '**') return [folder, ...listFoldersBelow(folder)];
			if (!segment.includes('*')) {
				const path = join(folder, segment);
				return existsSync(path) ? [path] : [];
			}
			if (!isFolder(folder)) return [];
			return readdirSync(folder, { withFileTypes: true })
				.filter((entry) => matcher.test(entry.name))
				.filter((entry) => (isLast && !folders ? entry.isFile() : entry.isDirectory()))
				.map((entry) => join(folder, entry.name));
		});
	});
	return paths.sort();
}

/** All source files in a folder and its subfolders, without tests. */
export function listSourceFiles(folder) {
	const files = [];
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		if (IGNORED_FOLDERS.has(entry.name) || entry.name.startsWith('.')) continue;
		const path = join(folder, entry.name);
		if (entry.isDirectory()) files.push(...listSourceFiles(path));
		else if (isSourceFile(path)) files.push(path);
	}
	return files;
}

export function toPosix(path) {
	return path.split(sep).join('/');
}

function listFoldersBelow(folder) {
	if (!isFolder(folder)) return [];
	return readdirSync(folder, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.filter((entry) => !IGNORED_FOLDERS.has(entry.name) && !entry.name.startsWith('.'))
		.flatMap((entry) => [join(folder, entry.name), ...listFoldersBelow(join(folder, entry.name))]);
}

function isSourceFile(path) {
	return SOURCE_FILE.test(path) && !TEST_FILE.test(toPosix(path));
}

function isFile(path) {
	return existsSync(path) && statSync(path).isFile();
}

function isFolder(path) {
	return existsSync(path) && statSync(path).isDirectory();
}

function escapeForRegex(text) {
	return text.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}
