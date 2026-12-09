import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { AST_NODE_TYPES, parse, simpleTraverse } from '@typescript-eslint/typescript-estree';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
	findObjectProperty,
	getPropertyKeyName,
	getStringLiteralValue,
	unwrapExpression,
} from './ast-utils.js';
import { codexPathOf, isContainedWithin, readPackageJsonN8n } from './file-utils.js';

export type CodexOwner =
	| { readonly status: 'unregistered' }
	| { readonly status: 'nodeFileMissing' }
	| { readonly status: 'found'; readonly nodeFile: string };

function resolveInPackage(packageDir: string, relativePath: string): string | null {
	const resolved = path.resolve(packageDir, relativePath);
	return isContainedWithin(packageDir, resolved) ? resolved : null;
}

/**
 * Finds the node in "n8n.nodes" that a codex file belongs to. n8n reads the
 * codex next to the registered file, with a `.json` extension
 * (`dist/nodes/Slack/Slack.node.js` → `Slack.node.json`), and a source checkout
 * keeps it next to the TypeScript source (`.ts`, or `.cts` for a `.cjs` node).
 * The node file next to the codex wins, so a stale `dist/` does not shadow the
 * source.
 */
export function findCodexOwner(packageJsonPath: string, codexPath: string): CodexOwner {
	const packageDir = path.dirname(packageJsonPath);
	const codex = path.resolve(codexPath);

	for (const registeredPath of readPackageJsonN8n(packageJsonPath).nodes) {
		const sourcePath = registeredPath.replace(/^dist\//, '').replace(/js$/, 'ts');
		const nodeFiles = [registeredPath, sourcePath];
		const nextToCodex = nodeFiles.find(
			(nodePath) => resolveInPackage(packageDir, codexPathOf(nodePath)) === codex,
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

type ObjectBindings = ReadonlyMap<string, TSESTree.ObjectExpression>;

/** Object literals bound to a name that the file declares only once */
function collectObjectBindings(program: TSESTree.Program): ObjectBindings {
	const bindings = new Map<string, TSESTree.ObjectExpression | null>();
	simpleTraverse(program, {
		enter(node) {
			if (
				node.type !== AST_NODE_TYPES.VariableDeclarator ||
				node.id.type !== AST_NODE_TYPES.Identifier
			) {
				return;
			}
			const init = unwrapExpression(node.init);
			const isOnlyBinding = !bindings.has(node.id.name);
			bindings.set(
				node.id.name,
				isOnlyBinding && init?.type === AST_NODE_TYPES.ObjectExpression ? init : null,
			);
		},
	});

	const objects = new Map<string, TSESTree.ObjectExpression>();
	for (const [name, object] of bindings) {
		if (object) objects.set(name, object);
	}
	return objects;
}

function expandSpreads(
	object: TSESTree.ObjectExpression,
	bindings: ObjectBindings,
	expanding: ReadonlySet<TSESTree.ObjectExpression>,
): TSESTree.ObjectLiteralElement[] {
	return object.properties.flatMap((property) => {
		if (
			property.type !== AST_NODE_TYPES.SpreadElement ||
			property.argument.type !== AST_NODE_TYPES.Identifier
		) {
			return [property];
		}
		const source = bindings.get(property.argument.name);
		return source && !expanding.has(source)
			? expandSpreads(source, bindings, new Set([...expanding, source]))
			: [property];
	});
}

/**
 * The object with the properties of spread variables in place, keeping the
 * last property for each key, as JavaScript does
 */
function withSpreadSources(
	object: TSESTree.ObjectExpression,
	bindings: ObjectBindings,
): TSESTree.ObjectExpression {
	const seenKeys = new Set<string>();
	const properties = expandSpreads(object, bindings, new Set([object]))
		.reverse()
		.filter((property) => {
			const key = property.type === AST_NODE_TYPES.Property ? getPropertyKeyName(property) : null;
			if (key === null) return true;
			if (seenKeys.has(key)) return false;
			seenKeys.add(key);
			return true;
		})
		.reverse();
	return { ...object, properties };
}

/** Reads a value from the first node description that `read` returns a value for */
function findInDescriptions<T>(
	program: TSESTree.Program,
	read: (description: TSESTree.ObjectExpression) => T | null,
): T | null {
	const bindings = collectObjectBindings(program);
	let result: T | null = null;
	simpleTraverse(program, {
		enter(node) {
			if (result === null && node.type === AST_NODE_TYPES.ObjectExpression) {
				const description = withSpreadSources(node, bindings);
				result = isNodeDescription(description) ? read(description) : null;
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
