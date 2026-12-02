import type { TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

import { readFromNodeDescription } from './codex-node-name.js';
import {
	createRule,
	findArrayLiteralProperty,
	findJsonProperty,
	findObjectProperty,
	getBooleanLiteralValue,
	getTopLevelObjectInJson,
	isAiOnlyNode,
	readPackageJsonN8n,
	readPackageJsonRegisteredFiles,
} from '../utils/index.js';

const AI_NODE_SDK_PACKAGE = '@n8n/ai-node-sdk';

/**
 * Whether a description is a trigger node's: it is in the `trigger` group, or
 * it receives webhooks or polls
 */
function isTriggerDescription(description: TSESTree.ObjectExpression): boolean {
	const group = findArrayLiteralProperty(description, 'group');
	const isInTriggerGroup = group?.elements.some(
		(element) => element?.type === AST_NODE_TYPES.Literal && element.value === 'trigger',
	);
	const isPolling =
		getBooleanLiteralValue(findObjectProperty(description, 'polling')?.value ?? null) === true;

	return (
		isInTriggerGroup === true || isPolling || findObjectProperty(description, 'webhooks') !== null
	);
}

/**
 * Whether a registered node file is a regular node, which is neither a trigger
 * nor an AI node. A trigger is named like `FooTrigger.node.ts` or described
 * as one, and an AI node uses `@n8n/ai-node-sdk` or only has non-main
 * connections. Returns null when the file cannot be read or has no node
 * description to classify
 */
function isRegularNode(nodeFile: string): boolean | null {
	if (/Trigger\.node\.(ts|js)$/.test(basename(nodeFile))) {
		return false;
	}

	let content: string;
	try {
		content = readFileSync(nodeFile, 'utf8');
	} catch {
		return null;
	}
	if (content.includes(AI_NODE_SDK_PACKAGE)) {
		return false;
	}

	const classification = readFromNodeDescription(nodeFile, (description) => ({
		isRegular: !isTriggerDescription(description) && !isAiOnlyNode(description),
	}));
	return classification?.isRegular ?? null;
}

export const SingleRegularNodeRule = createRule({
	name: 'single-regular-node',
	meta: {
		type: 'problem',
		docs: {
			description:
				'Require a community node package to register only one regular node, next to its trigger and AI nodes',
		},
		messages: {
			multipleRegularNodes:
				'This package registers {{ count }} regular nodes, but a node that is verified by n8n can only have one regular node. Triggers and AI nodes do not count. Combine the nodes into one node and offer each of them as a "resource".',
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		if (!context.filename.endsWith('package.json')) {
			return {};
		}

		return {
			ObjectExpression(node: TSESTree.ObjectExpression) {
				const root = getTopLevelObjectInJson(node);
				if (!root) {
					return;
				}

				const n8n = findJsonProperty(root, 'n8n')?.value;
				const nodes =
					n8n?.type === AST_NODE_TYPES.ObjectExpression ? findJsonProperty(n8n, 'nodes') : null;
				if (!nodes) {
					return;
				}

				const registeredNodes = new Set(readPackageJsonN8n(context.filename).nodes ?? []);
				const count = readPackageJsonRegisteredFiles(context.filename)
					.filter(({ registeredPath }) => registeredNodes.has(registeredPath))
					.filter(({ filePath }) => isRegularNode(filePath) === true).length;

				if (count > 1) {
					context.report({
						node: nodes.value,
						messageId: 'multipleRegularNodes',
						data: { count: String(count) },
					});
				}
			},
		};
	},
});
