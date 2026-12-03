import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { AST_NODE_TYPES, parse, simpleTraverse } from '@typescript-eslint/typescript-estree';
import type { TSESLint } from '@typescript-eslint/utils';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
	createRule,
	findJsonProperty,
	findObjectProperty,
	findPackageJson,
	getPropertyKeyName,
	getStringLiteralValue,
	getTopLevelObjectInJson,
	isContainedWithin,
	readJsonObject,
	readPackageJsonN8n,
} from '../utils/index.js';

/** The only codex version the codex files documentation describes */
const CODEX_VERSION = '1.0';

/** The fields that the codex files documentation describes */
const ALLOWED_CODEX_FIELDS = new Set([
	'node',
	'nodeVersion',
	'codexVersion',
	'categories',
	'resources',
	'alias',
]);

type AllowedFieldsMessageId = 'unsupportedCodexField';
type CodexVersionMessageId = 'wrongCodexVersion';
type NodeNameMessageId = 'missingNode' | 'wrongNode';
type NodeVersionMessageId = 'missingNodeVersion' | 'wrongNodeVersion';

export const ValidCodexFileRule = createRule({
	name: 'valid-codex-file',
	meta: {
		type: 'suggestion',
		docs: {
			description:
				'Require .node.json codex files to use only supported fields, and to name and version the node correctly',
		},
		messages: {
			unsupportedCodexField:
				'"{{ field }}" is not a supported field in a codex file. Remove it. Only "node", "nodeVersion", "codexVersion", "categories", "resources" and "alias" are supported.',
			wrongCodexVersion:
				'"codexVersion" is "{{ actual }}" but the current codex version is "{{ expected }}".',
			missingNode:
				'Add a "node" field set to "{{ expected }}", the package name and the node\'s "name" joined by a dot.',
			wrongNode:
				'"node" is "{{ actual }}" but should be "{{ expected }}", the package name and the node\'s "name" joined by a dot, so a node and its trigger get different values.',
			missingNodeVersion:
				'Add a "nodeVersion" field set to "{{ expected }}", the current version of the node.',
			wrongNodeVersion:
				'"nodeVersion" is "{{ actual }}" but the current version of the node is {{ version }}. Set it to "{{ expected }}".',
		},
		fixable: 'code',
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		if (!context.filename.endsWith('.node.json')) {
			return {};
		}

		return {
			ObjectExpression(node: TSESTree.ObjectExpression) {
				const root = getTopLevelObjectInJson(node);
				if (!root) {
					return;
				}

				const { filename, sourceCode } = context;
				for (const problem of [
					...checkAllowedFields(root),
					...checkCodexVersion(root, sourceCode),
					...checkNodeName(root, filename, sourceCode),
					...checkNodeVersion(root, filename, sourceCode),
				]) {
					context.report(problem);
				}
			},
		};
	},
});

/** Reports every top-level field that the codex files documentation does not describe */
function checkAllowedFields(
	root: TSESTree.ObjectExpression,
): Array<TSESLint.ReportDescriptor<AllowedFieldsMessageId>> {
	const problems: Array<TSESLint.ReportDescriptor<AllowedFieldsMessageId>> = [];
	for (const property of root.properties) {
		if (property.type !== AST_NODE_TYPES.Property) {
			continue;
		}

		const field = getPropertyKeyName(property);
		if (field === null || ALLOWED_CODEX_FIELDS.has(field)) {
			continue;
		}

		problems.push({
			node: property.key,
			messageId: 'unsupportedCodexField',
			data: { field },
		});
	}
	return problems;
}

/** Checks that "codexVersion", when set, is the current codex version */
function checkCodexVersion(
	root: TSESTree.ObjectExpression,
	sourceCode: TSESLint.SourceCode,
): Array<TSESLint.ReportDescriptor<CodexVersionMessageId>> {
	const property = findJsonProperty(root, 'codexVersion');
	if (!property || getStringLiteralValue(property.value) === CODEX_VERSION) {
		return [];
	}

	return [
		{
			node: property.value,
			messageId: 'wrongCodexVersion',
			data: {
				actual: getStringLiteralValue(property.value) ?? sourceCode.getText(property.value),
				expected: CODEX_VERSION,
			},
			fix: (fixer) => fixer.replaceText(property.value, JSON.stringify(CODEX_VERSION)),
		},
	];
}

/** Checks that "nodeVersion" matches the version of the node the codex belongs to */
function checkNodeVersion(
	root: TSESTree.ObjectExpression,
	filename: string,
	sourceCode: TSESLint.SourceCode,
): Array<TSESLint.ReportDescriptor<NodeVersionMessageId>> {
	const packageJsonPath = findPackageJson(filename);
	if (!packageJsonPath) {
		return [];
	}

	// n8n only reads the codex of a node registered in "n8n.nodes"
	const nodeFile = findRegisteredNodeFile(packageJsonPath, filename);
	if (!nodeFile) {
		return [];
	}

	const nodeVersion = readFromNodeDescription(nodeFile, readNodeVersion)?.version;
	if (nodeVersion === null || nodeVersion === undefined) {
		return [];
	}

	const expected = formatCodexVersion(nodeVersion);
	const property = findJsonProperty(root, 'nodeVersion');

	if (!property) {
		return [{ node: root, messageId: 'missingNodeVersion', data: { expected } }];
	}

	const { value } = property;
	const actual = readCodexVersion(value);
	if (actual === nodeVersion) {
		return [];
	}

	return [
		{
			node: value,
			messageId: 'wrongNodeVersion',
			data: {
				actual: getStringLiteralValue(value) ?? sourceCode.getText(value),
				version: String(nodeVersion),
				expected,
			},
			fix: (fixer) => fixer.replaceText(value, JSON.stringify(expected)),
		},
	];
}

/**
 * The current version of a node: `defaultVersion` when the description sets
 * it, otherwise the highest entry of `version`. The version is null when it is
 * not a number literal, so the rule skips the node
 */
function readNodeVersion(
	description: TSESTree.ObjectExpression,
): { version: number | null } | null {
	const defaultVersion = findObjectProperty(description, 'defaultVersion');
	if (defaultVersion) {
		return { version: numberLiteral(defaultVersion.value) };
	}

	const version = findObjectProperty(description, 'version');
	if (!version) {
		return null;
	}

	if (version.value.type === AST_NODE_TYPES.ArrayExpression) {
		const versions: number[] = [];
		for (const element of version.value.elements) {
			const entry = numberLiteral(element);
			if (entry === null) {
				return { version: null };
			}
			versions.push(entry);
		}
		return { version: versions.length > 0 ? Math.max(...versions) : null };
	}

	return { version: numberLiteral(version.value) };
}

function numberLiteral(node: TSESTree.Node | null): number | null {
	return node?.type === AST_NODE_TYPES.Literal && typeof node.value === 'number'
		? node.value
		: null;
}

/** The version a codex `nodeVersion` stands for, as a string like "1.0" or a number */
function readCodexVersion(value: TSESTree.Node): number | null {
	if (value.type !== AST_NODE_TYPES.Literal) {
		return null;
	}
	if (typeof value.value === 'number') {
		return value.value;
	}
	return typeof value.value === 'string' && /^\d+(\.\d+)?$/.test(value.value)
		? Number(value.value)
		: null;
}

/** The codex docs write the version as a string with a decimal, like "1.0" */
function formatCodexVersion(version: number): string {
	return Number.isInteger(version) ? `${version}.0` : String(version);
}

/** Checks that "node" is "<package-name>.<node-name>" */
function checkNodeName(
	root: TSESTree.ObjectExpression,
	filename: string,
	sourceCode: TSESLint.SourceCode,
): Array<TSESLint.ReportDescriptor<NodeNameMessageId>> {
	const packageJsonPath = findPackageJson(filename);
	const packageName = packageJsonPath ? readPackageName(packageJsonPath) : null;
	if (!packageJsonPath || !packageName) {
		return [];
	}

	// n8n only reads the codex of a node registered in "n8n.nodes"
	const nodeFile = findRegisteredNodeFile(packageJsonPath, filename);
	if (nodeFile === undefined) {
		return [];
	}

	const nodeName = nodeFile ? findNodeName(nodeFile) : null;
	const expected = `${packageName}.${nodeName ?? '<node-name>'}`;
	const property = findJsonProperty(root, 'node');

	if (!property) {
		const field = `"node": ${JSON.stringify(expected)}`;
		const [firstProperty] = root.properties;
		return [
			{
				node: root,
				messageId: 'missingNode',
				data: { expected },
				fix: nodeName
					? (fixer) =>
							firstProperty
								? fixer.insertTextBefore(
										firstProperty,
										`${field},${whitespaceBefore(sourceCode.text, firstProperty)}`,
									)
								: fixer.insertTextAfterRange([root.range[0], root.range[0] + 1], field)
					: null,
			},
		];
	}

	const { value } = property;
	const actual = getStringLiteralValue(value);

	const isValid = nodeName
		? actual === expected
		: actual !== null &&
			actual.startsWith(`${packageName}.`) &&
			actual.length > packageName.length + 1;
	if (isValid) {
		return [];
	}

	return [
		{
			node: value,
			messageId: 'wrongNode',
			data: { actual: actual ?? sourceCode.getText(value), expected },
			fix: nodeName ? (fixer) => fixer.replaceText(value, JSON.stringify(expected)) : null,
		},
	];
}

function readPackageName(packageJsonPath: string): string | null {
	const name = readJsonObject(packageJsonPath)?.name;
	return typeof name === 'string' && name.length > 0 ? name : null;
}

/** The whitespace that separates a node from the token before it, so an inserted sibling lines up */
function whitespaceBefore(text: string, node: TSESTree.Node): string {
	return /\s*$/.exec(text.slice(0, node.range[0]))?.[0] ?? '';
}

function resolveInPackage(packageDir: string, relativePath: string): string | null {
	const resolved = path.resolve(packageDir, relativePath);
	return isContainedWithin(packageDir, resolved) ? resolved : null;
}

/**
 * Finds the node in "n8n.nodes" that a codex file belongs to. n8n reads the
 * codex at `${filePath}on` of the registered file (`dist/nodes/Foo/Foo.node.js`
 * → `Foo.node.json`), and a source checkout keeps it next to the TypeScript
 * source. The node file next to the codex wins, so a stale `dist/` does not
 * shadow the source. Returns the node file on disk, `null` when the node is
 * registered but its file is missing, or `undefined` when no registered node
 * uses this codex
 */
export function findRegisteredNodeFile(
	packageJsonPath: string,
	codexPath: string,
): string | null | undefined {
	const packageDir = path.dirname(packageJsonPath);
	const codex = path.resolve(codexPath);

	for (const registeredPath of readPackageJsonN8n(packageJsonPath).nodes ?? []) {
		const sourcePath = registeredPath.replace(/^dist\//, '');
		const nodeFiles = [
			{ codexOwner: registeredPath, nodePath: registeredPath },
			{ codexOwner: sourcePath, nodePath: sourcePath.replace(/\.js$/, '.ts') },
		];
		const nextToCodex = nodeFiles.find(
			({ codexOwner }) => resolveInPackage(packageDir, `${codexOwner}on`) === codex,
		);
		if (!nextToCodex) {
			continue;
		}

		return (
			[nextToCodex, ...nodeFiles.filter((nodeFile) => nodeFile !== nextToCodex)]
				.map(({ nodePath }) => resolveInPackage(packageDir, nodePath))
				.find((nodeFile) => nodeFile !== null && existsSync(nodeFile)) ?? null
		);
	}
	return undefined;
}

/**
 * Reads a value from the first node description in a node file that `read`
 * returns a value for. Returns null when the file cannot be parsed
 */
export function readFromNodeDescription<T>(
	nodeFile: string,
	read: (description: TSESTree.ObjectExpression) => T | null,
): T | null {
	let program: TSESTree.Program;
	try {
		program = parse(readFileSync(nodeFile, 'utf8'), { jsx: false });
	} catch {
		return null;
	}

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
 * A node description: an object with a `displayName`, and a `version`,
 * `defaultVersion` or `properties`
 */
function isNodeDescription(object: TSESTree.ObjectExpression): boolean {
	return (
		findObjectProperty(object, 'displayName') !== null &&
		['version', 'defaultVersion', 'properties'].some(
			(key) => findObjectProperty(object, key) !== null,
		)
	);
}

/** Reads the `name` from a node file's description */
export function findNodeName(nodeFile: string): string | null {
	return readFromNodeDescription(nodeFile, (description) => {
		const name = getStringLiteralValue(findObjectProperty(description, 'name')?.value ?? null);
		return name === '' ? null : name;
	});
}
