import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { AST_NODE_TYPES, parse, simpleTraverse } from '@typescript-eslint/typescript-estree';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { findObjectProperty, getStringLiteralValue } from './ast-utils.js';
import { isContainedWithin, readPackageJsonN8n, replaceExtension } from './file-utils.js';

export type CodexOwner =
	| { readonly status: 'unregistered' }
	| { readonly status: 'nodeFileMissing' }
	| { readonly status: 'found'; readonly nodeFile: string };

function resolveInPackage(packageDir: string, relativePath: string): string | null {
	const resolved = path.resolve(packageDir, relativePath);
	return isContainedWithin(packageDir, resolved) ? resolved : null;
}

function readRegisteredNodes(packageJsonPath: string): string[] {
	const nodes: unknown = readPackageJsonN8n(packageJsonPath).nodes;
	if (!Array.isArray(nodes)) {
		return [];
	}
	return nodes.filter((entry): entry is string => typeof entry === 'string');
}

/**
 * Finds the node in "n8n.nodes" that a codex file belongs to. n8n reads the
 * codex next to the registered file, with a `.json` extension
 * (`dist/nodes/Foo/Foo.node.js` → `Foo.node.json`), and a source checkout keeps
 * it next to the TypeScript source. The node file next to the codex wins, so a
 * stale `dist/` does not shadow the source.
 */
export function findCodexOwner(packageJsonPath: string, codexPath: string): CodexOwner {
	const packageDir = path.dirname(packageJsonPath);
	const codex = path.resolve(codexPath);

	for (const registeredPath of readRegisteredNodes(packageJsonPath)) {
		// n8n appends "on" to the node file path, so only a `.js` node gets a `.json`
		// codex. A `.cjs` node gets `.cjson`
		if (path.extname(registeredPath) !== '.js') {
			continue;
		}

		const sourcePath = replaceExtension(registeredPath.replace(/^dist\//, ''), '.ts');
		const nodeFiles = [registeredPath, sourcePath];
		const nextToCodex = nodeFiles.find(
			(nodePath) => resolveInPackage(packageDir, replaceExtension(nodePath, '.json')) === codex,
		);
		if (!nextToCodex) {
			continue;
		}

		const nodeFile = [nextToCodex, ...nodeFiles.filter((nodePath) => nodePath !== nextToCodex)]
			.map((nodePath) => resolveInPackage(packageDir, nodePath))
			.find((candidate) => candidate !== null && existsSync(candidate));
		return nodeFile ? { status: 'found', nodeFile } : { status: 'nodeFileMissing' };
	}
	return { status: 'unregistered' };
}

/** An object with a `displayName`, and a `version`, `defaultVersion` or `properties` */
function isNodeDescription(object: TSESTree.ObjectExpression): boolean {
	return (
		findObjectProperty(object, 'displayName') !== null &&
		['version', 'defaultVersion', 'properties'].some(
			(key) => findObjectProperty(object, key) !== null,
		)
	);
}

/** Null when the file cannot be read or parsed */
export function parseNodeFile(nodeFile: string): TSESTree.Program | null {
	try {
		return parse(readFileSync(nodeFile, 'utf8'), { jsx: false });
	} catch {
		return null;
	}
}

/** Reads a value from the first node description that `read` returns a value for */
function findInDescriptions<T>(
	program: TSESTree.Program,
	read: (description: TSESTree.ObjectExpression) => T | null,
): T | null {
	let result: T | null = null;
	simpleTraverse(program, {
		enter(node) {
			if (result === null && node.type === AST_NODE_TYPES.ObjectExpression) {
				result = isNodeDescription(node) ? read(node) : null;
			}
		},
	});
	return result;
}

/**
 * Reads a value from the first node description in a node file that `read`
 * returns a value for. Returns null when the file cannot be parsed
 */
export function readFromNodeDescription<T>(
	nodeFile: string,
	read: (description: TSESTree.ObjectExpression) => T | null,
): T | null {
	const program = parseNodeFile(nodeFile);
	return program ? findInDescriptions(program, read) : null;
}

export type NodeIdentity = { readonly name: string | null; readonly version: number | null };

/**
 * The `name` and current version of the node a file describes, each from the
 * first description that has it, so a helper object that looks like a
 * description does not hide them. The version is `defaultVersion` when the
 * description sets it, otherwise the highest entry of `version`, and null when
 * it is not a number literal
 */
export function readNodeIdentity(nodeFile: string): NodeIdentity {
	const program = parseNodeFile(nodeFile);
	if (!program) {
		return { name: null, version: null };
	}
	return {
		name: findInDescriptions(program, readNodeName),
		version: findInDescriptions(program, readNodeVersion)?.version ?? null,
	};
}

function readNodeName(description: TSESTree.ObjectExpression): string | null {
	const name = getStringLiteralValue(findObjectProperty(description, 'name')?.value ?? null);
	return name === '' ? null : name;
}

/** Wraps the version, so a description whose version cannot be read still ends the search */
function readNodeVersion(
	description: TSESTree.ObjectExpression,
): { readonly version: number | null } | null {
	const defaultVersion = findObjectProperty(description, 'defaultVersion');
	if (defaultVersion) {
		return { version: numberLiteral(defaultVersion.value) };
	}

	const version = findObjectProperty(description, 'version');
	if (!version) {
		return null;
	}

	const { value } = version;
	const versions =
		value.type === AST_NODE_TYPES.ArrayExpression
			? value.elements.map(numberLiteral)
			: [numberLiteral(value)];
	return {
		version:
			versions.length > 0 && versions.every((entry) => entry !== null)
				? Math.max(...versions)
				: null,
	};
}

function numberLiteral(node: TSESTree.Node | null): number | null {
	return node?.type === AST_NODE_TYPES.Literal && typeof node.value === 'number'
		? node.value
		: null;
}
