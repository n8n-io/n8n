import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree';
import type { TSESLint } from '@typescript-eslint/utils';

import {
	createRule,
	findCodexOwner,
	findJsonProperty,
	findPackageJson,
	getPropertyKeyName,
	getStringLiteralValue,
	getTopLevelObjectInJson,
	readJsonObject,
	readNodeIdentity,
} from '../utils/index.js';
import type { CodexOwner, NodeIdentity } from '../utils/index.js';

const CODEX_VERSION = '1.0';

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

				const { sourceCode } = context;
				const packageJsonPath = findPackageJson(context.filename);
				const owner: CodexOwner = packageJsonPath
					? findCodexOwner(packageJsonPath, context.filename)
					: { status: 'unregistered' };
				const codexNode: NodeIdentity =
					owner.status === 'found'
						? readNodeIdentity(owner.nodeFile)
						: { name: null, version: null };
				const packageName = packageJsonPath ? readPackageName(packageJsonPath) : null;

				for (const problem of [
					...checkAllowedFields(root),
					...checkCodexVersion(root, sourceCode),
					// n8n only reads the codex of a node registered in "n8n.nodes"
					...(owner.status === 'unregistered' || !packageName
						? []
						: checkNodeName(root, packageName, codexNode.name, sourceCode)),
					...(codexNode.version === null
						? []
						: checkNodeVersion(root, codexNode.version, sourceCode)),
				]) {
					context.report(problem);
				}
			},
		};
	},
});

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

function checkNodeVersion(
	root: TSESTree.ObjectExpression,
	nodeVersion: number,
	sourceCode: TSESLint.SourceCode,
): Array<TSESLint.ReportDescriptor<NodeVersionMessageId>> {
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

/** `nodeName` is null when the node's file is missing or has no readable name */
function checkNodeName(
	root: TSESTree.ObjectExpression,
	packageName: string,
	nodeName: string | null,
	sourceCode: TSESLint.SourceCode,
): Array<TSESLint.ReportDescriptor<NodeNameMessageId>> {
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
