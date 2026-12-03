import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree';
import type { TSESLint } from '@typescript-eslint/utils';

import {
	checkNodeName,
	findRegisteredNodeFile,
	readFromNodeDescription,
} from './codex-node-name.js';
import {
	createRule,
	findJsonProperty,
	findObjectProperty,
	findPackageJson,
	getPropertyKeyName,
	getStringLiteralValue,
	getTopLevelObjectInJson,
} from '../utils/index.js';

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
			// eslint-disable-next-line eslint-plugin/no-unused-message-ids -- reported by checkNodeName, which codex-node-name shares
			missingNode:
				'Add a "node" field set to "{{ expected }}", the package name and the node\'s "name" joined by a dot.',
			// eslint-disable-next-line eslint-plugin/no-unused-message-ids -- reported by checkNodeName, which codex-node-name shares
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
