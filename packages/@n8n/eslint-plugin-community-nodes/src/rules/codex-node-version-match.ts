import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { AST_NODE_TYPES } from '@typescript-eslint/typescript-estree';

import { findRegisteredNodeFile, readFromNodeDescription } from './codex-node-name.js';
import {
	createRule,
	findJsonProperty,
	findObjectProperty,
	findPackageJson,
	getStringLiteralValue,
	getTopLevelObjectInJson,
} from '../utils/index.js';

export const CodexNodeVersionMatchRule = createRule({
	name: 'codex-node-version-match',
	meta: {
		type: 'suggestion',
		docs: {
			description:
				'Require the "nodeVersion" field in .node.json codex files to match the version of the node',
		},
		messages: {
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

				const packageJsonPath = findPackageJson(context.filename);
				if (!packageJsonPath) {
					return;
				}

				// n8n only reads the codex of a node registered in "n8n.nodes"
				const nodeFile = findRegisteredNodeFile(packageJsonPath, context.filename);
				if (!nodeFile) {
					return;
				}

				const nodeVersion = readFromNodeDescription(nodeFile, readNodeVersion)?.version;
				if (nodeVersion === null || nodeVersion === undefined) {
					return;
				}

				const expected = formatCodexVersion(nodeVersion);
				const property = findJsonProperty(root, 'nodeVersion');

				if (!property) {
					context.report({
						node: root,
						messageId: 'missingNodeVersion',
						data: { expected },
					});
					return;
				}

				const { value } = property;
				const actual = readCodexVersion(value);
				if (actual === nodeVersion) {
					return;
				}

				context.report({
					node: value,
					messageId: 'wrongNodeVersion',
					data: {
						actual: getStringLiteralValue(value) ?? context.sourceCode.getText(value),
						version: String(nodeVersion),
						expected,
					},
					fix: (fixer) => fixer.replaceText(value, JSON.stringify(expected)),
				});
			},
		};
	},
});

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
