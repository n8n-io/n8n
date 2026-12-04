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
type CodexVersionMessageId = 'missingCodexVersion' | 'wrongCodexVersion';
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
			missingCodexVersion:
				'Add a "codexVersion" field set to "{{ expected }}", the current version of the codex format.',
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

				const problems = [
					...checkAllowedFields(root),
					checkCodexVersion(root, sourceCode),
					// n8n only reads the codex of a node registered in "n8n.nodes"
					owner.status !== 'unregistered' && packageName
						? checkNodeName(root, packageName, codexNode.name, sourceCode)
						: null,
					codexNode.version !== null ? checkNodeVersion(root, codexNode.version, sourceCode) : null,
				];
				for (const problem of problems) {
					if (problem) {
						context.report(problem);
					}
				}
			},
		};
	},
});

type Problem<MessageId extends string> = TSESLint.ReportDescriptor<MessageId>;

function checkAllowedFields(
	root: TSESTree.ObjectExpression,
): Array<Problem<AllowedFieldsMessageId>> {
	const problems: Array<Problem<AllowedFieldsMessageId>> = [];
	for (const property of root.properties) {
		const field = property.type === AST_NODE_TYPES.Property ? getPropertyKeyName(property) : null;
		if (field !== null && !ALLOWED_CODEX_FIELDS.has(field)) {
			problems.push({ node: property, messageId: 'unsupportedCodexField', data: { field } });
		}
	}
	return problems;
}

function checkCodexVersion(
	root: TSESTree.ObjectExpression,
	sourceCode: TSESLint.SourceCode,
): Problem<CodexVersionMessageId> | null {
	const value = findJsonProperty(root, 'codexVersion')?.value;
	if (!value) {
		return {
			node: root,
			messageId: 'missingCodexVersion',
			data: { expected: CODEX_VERSION },
			fix: (fixer) => insertFirstField(fixer, root, sourceCode, 'codexVersion', CODEX_VERSION),
		};
	}
	if (getStringLiteralValue(value) === CODEX_VERSION) {
		return null;
	}

	return {
		node: value,
		messageId: 'wrongCodexVersion',
		data: { actual: displayValue(value, sourceCode), expected: CODEX_VERSION },
		fix: (fixer) => fixer.replaceText(value, JSON.stringify(CODEX_VERSION)),
	};
}

function checkNodeVersion(
	root: TSESTree.ObjectExpression,
	nodeVersion: number,
	sourceCode: TSESLint.SourceCode,
): Problem<NodeVersionMessageId> | null {
	// The codex docs write the version as a string with a decimal, like "1.0"
	const expected = Number.isInteger(nodeVersion) ? `${nodeVersion}.0` : String(nodeVersion);
	const value = findJsonProperty(root, 'nodeVersion')?.value;
	if (!value) {
		return { node: root, messageId: 'missingNodeVersion', data: { expected } };
	}

	const actual = value.type === AST_NODE_TYPES.Literal ? value.value : null;
	if ([expected, String(nodeVersion), nodeVersion].some((accepted) => accepted === actual)) {
		return null;
	}

	return {
		node: value,
		messageId: 'wrongNodeVersion',
		data: { actual: displayValue(value, sourceCode), version: String(nodeVersion), expected },
		fix: (fixer) => fixer.replaceText(value, JSON.stringify(expected)),
	};
}

/** `nodeName` is null when the node's file is missing or has no readable name */
function checkNodeName(
	root: TSESTree.ObjectExpression,
	packageName: string,
	nodeName: string | null,
	sourceCode: TSESLint.SourceCode,
): Problem<NodeNameMessageId> | null {
	const prefix = `${packageName}.`;
	const expected = `${prefix}${nodeName ?? '<node-name>'}`;
	const value = findJsonProperty(root, 'node')?.value;

	if (!value) {
		return {
			node: root,
			messageId: 'missingNode',
			data: { expected },
			fix: nodeName ? (fixer) => insertFirstField(fixer, root, sourceCode, 'node', expected) : null,
		};
	}

	const actual = getStringLiteralValue(value) ?? '';
	const isValid = nodeName
		? actual === expected
		: actual.startsWith(prefix) && actual.length > prefix.length;
	if (isValid) {
		return null;
	}

	return {
		node: value,
		messageId: 'wrongNode',
		data: { actual: displayValue(value, sourceCode), expected },
		fix: nodeName ? (fixer) => fixer.replaceText(value, JSON.stringify(expected)) : null,
	};
}

function insertFirstField(
	fixer: TSESLint.RuleFixer,
	root: TSESTree.ObjectExpression,
	sourceCode: TSESLint.SourceCode,
	key: string,
	value: string,
): TSESLint.RuleFix {
	const [firstProperty] = root.properties;
	const afterBrace = root.range[0] + 1;
	// Repeat the whitespace after "{", so the new field lines up with the others
	const indent = firstProperty ? sourceCode.text.slice(afterBrace, firstProperty.range[0]) : '';
	const field = `${indent}"${key}": ${JSON.stringify(value)}${firstProperty ? ',' : ''}`;
	return fixer.insertTextAfterRange([root.range[0], afterBrace], field);
}

/** A string without its quotes, any other value as written */
function displayValue(value: TSESTree.Node, sourceCode: TSESLint.SourceCode): string {
	return getStringLiteralValue(value) ?? sourceCode.getText(value);
}

function readPackageName(packageJsonPath: string): string | null {
	const name = readJsonObject(packageJsonPath)?.name;
	return typeof name === 'string' && name.length > 0 ? name : null;
}
