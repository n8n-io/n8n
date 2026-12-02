import type { TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES } from '@typescript-eslint/utils';

import { createRule, getPropertyKeyName, getTopLevelObjectInJson } from '../utils/index.js';

/** The fields that the codex files documentation describes */
const ALLOWED_CODEX_FIELDS = new Set([
	'node',
	'nodeVersion',
	'codexVersion',
	'categories',
	'resources',
	'alias',
]);

export const CodexAllowedFieldsRule = createRule({
	name: 'codex-allowed-fields',
	meta: {
		type: 'suggestion',
		docs: {
			description:
				'Disallow fields in .node.json codex files that the codex files documentation does not describe',
		},
		messages: {
			unsupportedCodexField:
				'"{{ field }}" is not a supported field in a codex file. Remove it. Only "node", "nodeVersion", "codexVersion", "categories", "resources" and "alias" are supported.',
		},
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

				for (const property of root.properties) {
					if (property.type !== AST_NODE_TYPES.Property) {
						continue;
					}

					const field = getPropertyKeyName(property);
					if (field === null || ALLOWED_CODEX_FIELDS.has(field)) {
						continue;
					}

					context.report({
						node: property.key,
						messageId: 'unsupportedCodexField',
						data: { field },
					});
				}
			},
		};
	},
});
