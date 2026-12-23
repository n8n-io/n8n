import { isRecord } from '@n8n/utils/is-record';
import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { parse, simpleTraverse, AST_NODE_TYPES } from '@typescript-eslint/typescript-estree';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import * as path from 'node:path';
import { dirname, parse as parsePath } from 'node:path';

import {
	isCredentialTypeClass,
	isNodeTypeClass,
	findClassProperty,
	getStringLiteralValue,
	findArrayLiteralProperty,
	extractCredentialInfoFromArray,
	findSimilarStrings,
} from './ast-utils.js';

/**
 * Checks if the given childPath is contained within the parentPath. Resolves
 * the paths before comparing them, so that relative paths are also supported.
 */
export function isContainedWithin(parentPath: string, childPath: string): boolean {
	parentPath = path.resolve(parentPath);
	childPath = path.resolve(childPath);

	if (parentPath === childPath) {
		return true;
	}

	return childPath.startsWith(parentPath + path.sep);
}

/** The source of a registered file: `dist/nodes/Slack/Slack.node.js` → `nodes/Slack/Slack.node.ts`, `.cjs` → `.cts` */
export function sourcePathOf(registeredPath: string): string {
	return registeredPath.replace(/^dist\//, '').replace(/js$/, 'ts');
}

/** n8n reads the codex of `nodes/Slack/Slack.node.js` from `nodes/Slack/Slack.node.json` */
export function codexPathOf(nodePath: string): string {
	const { dir, name } = path.parse(nodePath);
	return path.format({ dir, name, ext: '.json' });
}

/**
 * Joins the given paths to the parentPath, ensuring that the resulting path
 * is still contained within the parentPath. If not, it throws an error to
 * prevent path traversal vulnerabilities.
 *
 * @throws {UnexpectedError} If the resulting path is not contained within the parentPath.
 */
export function safeJoinPath(parentPath: string, ...paths: string[]): string {
	const candidate = path.join(parentPath, ...paths);

	if (!isContainedWithin(parentPath, candidate)) {
		throw new Error(
			`Path traversal detected, refusing to join paths: ${parentPath} and ${JSON.stringify(paths)}`,
		);
	}

	return candidate;
}

export function findPackageJson(startPath: string): string | null {
	let currentDir = path.dirname(startPath);

	while (parsePath(currentDir).dir !== parsePath(currentDir).root) {
		const testPath = safeJoinPath(currentDir, 'package.json');
		if (fileExistsWithCaseSync(testPath)) {
			return testPath;
		}

		currentDir = dirname(currentDir);
	}

	return null;
}

type PackageJsonN8n = {
	readonly credentials: readonly string[];
	readonly nodes: readonly string[];
};

export function readJsonObject(filePath: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

/** Keeps only the string entries, so a malformed list cannot crash a rule */
function readStringList(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];
}

export function readPackageJsonN8n(packageJsonPath: string): PackageJsonN8n {
	const n8n = readJsonObject(packageJsonPath)?.n8n;
	if (!isRecord(n8n)) {
		return { nodes: [], credentials: [] };
	}
	return { nodes: readStringList(n8n.nodes), credentials: readStringList(n8n.credentials) };
}

/**
 * Returns the set of package names listed under `devDependencies` in the given
 * package.json. Dev dependencies are never installed at runtime on n8n Cloud
 * (only the built `dist/` is shipped), so importing them is not a runtime
 * dependency concern and is permitted by `no-restricted-imports`.
 */
export function readPackageJsonDevDependencies(packageJsonPath: string | null): Set<string> {
	if (!packageJsonPath) return new Set();
	const parsed = readJsonObject(packageJsonPath);
	if (!parsed) return new Set();
	const devDeps = parsed.devDependencies;
	if (typeof devDeps !== 'object' || devDeps === null) return new Set();
	return new Set(Object.keys(devDeps));
}

function resolveN8nFilePaths(packageJsonPath: string, filePaths: readonly string[]): string[] {
	const packageDir = dirname(packageJsonPath);
	const resolvedFiles: string[] = [];

	for (const filePath of filePaths) {
		const sourcePath = filePath.replace(/^dist\//, '').replace(/\.js$/, '.ts');
		const fullSourcePath = safeJoinPath(packageDir, sourcePath);

		if (existsSync(fullSourcePath)) {
			resolvedFiles.push(fullSourcePath);
		}
	}

	return resolvedFiles;
}

export interface RegisteredFile {
	/** The path as written in "n8n.nodes" or "n8n.credentials", e.g. `dist/nodes/Foo/Foo.node.js`. */
	registeredPath: string;
	/** Absolute path of the file that was found on disk for it. */
	filePath: string;
}

/**
 * Resolves every entry of "n8n.nodes" and "n8n.credentials" to a file on disk.
 * A published package ships the registered (compiled) file itself, while a
 * source checkout only has the source, so the registered path is tried first,
 * then its TypeScript source, then a JavaScript source that the build copies.
 * Entries found in none of these forms are skipped.
 */
export function readPackageJsonRegisteredFiles(packageJsonPath: string): RegisteredFile[] {
	const n8nConfig = readPackageJsonN8n(packageJsonPath);
	const packageDir = dirname(packageJsonPath);
	const registeredPaths = [...n8nConfig.nodes, ...n8nConfig.credentials];
	const registeredFiles: RegisteredFile[] = [];

	for (const registeredPath of registeredPaths) {
		const copiedSourcePath = registeredPath.replace(/^dist\//, '');
		const filePath = [registeredPath, sourcePathOf(registeredPath), copiedSourcePath]
			.map((candidate) => safeJoinPath(packageDir, candidate))
			.find((candidate) => existsSync(candidate));

		if (filePath) {
			registeredFiles.push({ registeredPath, filePath });
		}
	}

	return registeredFiles;
}

export function readPackageJsonCredentials(packageJsonPath: string): Set<string> {
	const credentialFiles = resolveN8nFilePaths(
		packageJsonPath,
		readPackageJsonN8n(packageJsonPath).credentials,
	);
	const credentialNames: string[] = [];

	for (const credentialFile of credentialFiles) {
		try {
			const credentialName = extractCredentialNameFromFile(credentialFile);
			if (credentialName) {
				credentialNames.push(credentialName);
			}
		} catch {
			// Silently continue if file can't be parsed
		}
	}

	return new Set(credentialNames);
}

export function extractCredentialNameFromFile(credentialFilePath: string): string | null {
	try {
		const sourceCode = readFileSync(credentialFilePath, 'utf8');
		const ast = parse(sourceCode, {
			jsx: false,
			range: true,
		});

		let credentialName: string | null = null;

		simpleTraverse(ast, {
			enter(node: TSESTree.Node) {
				if (node.type === AST_NODE_TYPES.ClassDeclaration && isCredentialTypeClass(node)) {
					const nameProperty = findClassProperty(node, 'name');
					if (nameProperty) {
						const nameValue = getStringLiteralValue(nameProperty.value);
						if (nameValue) {
							credentialName = nameValue;
						}
					}
				}
			},
		});

		return credentialName;
	} catch {
		return null;
	}
}

export function validateIconPath(
	iconPath: string,
	baseDir: string,
): {
	isValid: boolean;
	isFile: boolean;
	exists: boolean;
} {
	const isFile = iconPath.startsWith('file:');
	const relativePath = iconPath.replace(/^file:/, '');
	// Should not use safeJoinPath here because iconPath can be outside of the node class folder
	const fullPath = path.join(baseDir, relativePath);
	const exists = fileExistsWithCaseSync(fullPath);

	return {
		isValid: isFile && exists,
		isFile,
		exists,
	};
}

export function readPackageJsonNodes(packageJsonPath: string): string[] {
	return resolveN8nFilePaths(packageJsonPath, readPackageJsonN8n(packageJsonPath).nodes);
}

function findFilesRecursively(dir: string, matches: (fileName: string) => boolean): string[] {
	const results: string[] = [];

	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return results;
	}

	for (const entry of entries) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...findFilesRecursively(fullPath, matches));
		} else if (entry.isFile() && matches(entry.name)) {
			results.push(fullPath);
		}
	}

	return results;
}

/**
 * Finds all `*.node.ts` source files in the package's `nodes/` directory,
 * returning their absolute paths. Returns an empty array if there is no
 * `nodes/` directory.
 */
export function findNodeSourceFilesOnDisk(packageJsonPath: string): string[] {
	const packageDir = dirname(packageJsonPath);
	const nodesDir = safeJoinPath(packageDir, 'nodes');

	if (!existsSync(nodesDir)) {
		return [];
	}

	return findFilesRecursively(nodesDir, (fileName) => fileName.endsWith('.node.ts'));
}

/**
 * Recursively finds files matching `matches` within the given subdirectories of
 * the package (relative to its `package.json`). Missing subdirectories are
 * skipped. Returns absolute paths.
 */
export function findFilesInPackageDirs(
	packageJsonPath: string,
	dirs: string[],
	matches: (fileName: string) => boolean,
): string[] {
	const packageDir = dirname(packageJsonPath);
	const results: string[] = [];

	for (const dir of dirs) {
		const fullPath = safeJoinPath(packageDir, dir);
		if (existsSync(fullPath)) {
			results.push(...findFilesRecursively(fullPath, matches));
		}
	}

	return results;
}

export function areAllCredentialUsagesTestedByNodes(
	credentialName: string,
	packageDir: string,
): boolean {
	const packageJsonPath = safeJoinPath(packageDir, 'package.json');
	if (!existsSync(packageJsonPath)) {
		return false;
	}

	const nodeFiles = readPackageJsonNodes(packageJsonPath);
	let hasAnyCredentialUsage = false;

	for (const nodeFile of nodeFiles) {
		const result = checkCredentialUsageInFile(nodeFile, credentialName);
		if (result.hasUsage) {
			hasAnyCredentialUsage = true;
			if (!result.allTestedBy) {
				return false; // Found usage without testedBy
			}
		}
	}

	return hasAnyCredentialUsage;
}

function checkCredentialUsageInFile(
	nodeFile: string,
	credentialName: string,
): { hasUsage: boolean; allTestedBy: boolean } {
	try {
		const sourceCode = readFileSync(nodeFile, 'utf8');
		const ast = parse(sourceCode, { jsx: false, range: true });

		let hasUsage = false;
		let allTestedBy = true;

		simpleTraverse(ast, {
			enter(node: TSESTree.Node) {
				if (node.type === AST_NODE_TYPES.ClassDeclaration && isNodeTypeClass(node)) {
					const descriptionProperty = findClassProperty(node, 'description');
					if (descriptionProperty?.value?.type !== AST_NODE_TYPES.ObjectExpression) {
						return;
					}

					const credentialsArray = findArrayLiteralProperty(
						descriptionProperty.value,
						'credentials',
					);
					if (!credentialsArray) {
						return;
					}

					for (const element of credentialsArray.elements) {
						const credentialInfo = extractCredentialInfoFromArray(element);
						if (credentialInfo?.name === credentialName) {
							hasUsage = true;
							if (!credentialInfo.testedBy) {
								allTestedBy = false;
							}
						}
					}
				}
			},
		});

		return { hasUsage, allTestedBy };
	} catch {
		return { hasUsage: false, allTestedBy: true };
	}
}

function fileExistsWithCaseSync(filePath: string): boolean {
	try {
		const dir = path.dirname(filePath);
		const file = path.basename(filePath);
		const files = new Set(readdirSync(dir));

		return files.has(file);
	} catch {
		return false;
	}
}

const ICON_EXTENSIONS = ['.svg', '.png'];

export function findSimilarIconFiles(targetPath: string, baseDir: string): string[] {
	try {
		const targetFileName = path.basename(targetPath, path.extname(targetPath));
		const targetDir = path.dirname(targetPath);
		// Should not use safeJoinPath here because iconPath can be outside of the node class folder
		const searchDir = path.join(baseDir, targetDir);

		if (!existsSync(searchDir)) {
			return [];
		}

		const files = readdirSync(searchDir).filter((file) =>
			ICON_EXTENSIONS.includes(path.extname(file).toLowerCase()),
		);

		// Map icon base names to their actual filenames so suggestions keep their extension.
		const baseNameToFiles = new Map<string, string[]>();
		for (const file of files) {
			const baseName = path.basename(file, path.extname(file));
			const existing = baseNameToFiles.get(baseName) ?? [];
			existing.push(file);
			baseNameToFiles.set(baseName, existing);
		}

		const candidateNames = new Set(baseNameToFiles.keys());
		const similarNames = findSimilarStrings(targetFileName, candidateNames);

		return similarNames.flatMap((name) =>
			(baseNameToFiles.get(name) ?? []).map((file) => path.join(targetDir, file)),
		);
	} catch {
		return [];
	}
}
