import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { AST_NODE_TYPES, simpleTraverse } from '@typescript-eslint/typescript-estree';
import path from 'node:path';

import {
	createRule,
	findArrayLiteralProperty,
	findJsonProperty,
	findObjectProperty,
	getBooleanLiteralValue,
	getPropertyKeyName,
	getStringLiteralValue,
	getTopLevelObjectInJson,
	isAiOnlyNode,
	parseNodeFile,
	readFromNodeDescription,
	readPackageJsonN8n,
	readPackageJsonRegisteredFiles,
} from '../utils/index.js';

const AI_NODE_SDK_PACKAGE = '@n8n/ai-node-sdk';

/** Members that only a trigger node has */
const TRIGGER_MEMBERS = ['trigger', 'poll', 'webhookMethods'];

type NodeFileSignals = {
	usesAiNodeSdk: boolean;
	/** The node implements `trigger()` or `poll()`, or has `webhookMethods` */
	hasTriggerMembers: boolean;
};

function isAiNodeSdkRequire(node: TSESTree.CallExpression): boolean {
	return (
		node.callee.type === AST_NODE_TYPES.Identifier &&
		node.callee.name === 'require' &&
		getStringLiteralValue(node.arguments[0] ?? null) === AI_NODE_SDK_PACKAGE
	);
}

/** The field a constructor statement like `this.description = {}` assigns, which is how a class field compiles */
function thisAssignmentName(statement: TSESTree.Statement): string | null {
	const expression =
		statement.type === AST_NODE_TYPES.ExpressionStatement ? statement.expression : null;
	const target = expression?.type === AST_NODE_TYPES.AssignmentExpression ? expression.left : null;
	return target?.type === AST_NODE_TYPES.MemberExpression &&
		target.object.type === AST_NODE_TYPES.ThisExpression &&
		target.property.type === AST_NODE_TYPES.Identifier &&
		!target.computed
		? target.property.name
		: null;
}

/** The members of a class, including the fields its constructor assigns */
function classMemberNames(body: TSESTree.ClassBody): ReadonlySet<string | null> {
	return new Set(
		body.body.flatMap((member) => {
			if (member.type === AST_NODE_TYPES.PropertyDefinition) {
				return [getPropertyKeyName(member)];
			}
			if (member.type !== AST_NODE_TYPES.MethodDefinition) {
				return [];
			}
			const assigned =
				member.kind === 'constructor'
					? (member.value.body?.body ?? []).map(thisAssignmentName)
					: [];
			return [getPropertyKeyName(member), ...assigned];
		}),
	);
}

/**
 * Whether a node file imports `@n8n/ai-node-sdk`, in TypeScript or compiled to
 * `require()`, and whether its node class, the one with a `description`, has
 * the members of a trigger node. These come from the code, so a mention in a
 * comment or a string, or a `poll()` of a helper class, does not count. Returns
 * null when the file cannot be read or parsed
 */
function readNodeFileSignals(nodeFile: string): NodeFileSignals | null {
	const program = parseNodeFile(nodeFile);
	if (!program) {
		return null;
	}

	const signals: NodeFileSignals = { usesAiNodeSdk: false, hasTriggerMembers: false };
	simpleTraverse(program, {
		enter(node) {
			switch (node.type) {
				case AST_NODE_TYPES.ImportDeclaration:
				case AST_NODE_TYPES.ExportAllDeclaration:
				case AST_NODE_TYPES.ExportNamedDeclaration:
					signals.usesAiNodeSdk ||= node.source?.value === AI_NODE_SDK_PACKAGE;
					break;
				case AST_NODE_TYPES.ImportExpression:
					signals.usesAiNodeSdk ||= getStringLiteralValue(node.source) === AI_NODE_SDK_PACKAGE;
					break;
				case AST_NODE_TYPES.CallExpression:
					signals.usesAiNodeSdk ||= isAiNodeSdkRequire(node);
					break;
				case AST_NODE_TYPES.ClassBody: {
					const members = classMemberNames(node);
					signals.hasTriggerMembers ||=
						members.has('description') && TRIGGER_MEMBERS.some((name) => members.has(name));
					break;
				}
			}
		},
	});
	return signals;
}

/**
 * Whether a description is a trigger node's: it is in the `trigger` group, or
 * it receives webhooks or polls
 */
function isTriggerDescription(description: TSESTree.ObjectExpression): boolean {
	const groups = findArrayLiteralProperty(description, 'group')?.elements ?? [];
	const polling = findObjectProperty(description, 'polling')?.value ?? null;
	return (
		groups.some((group) => getStringLiteralValue(group) === 'trigger') ||
		getBooleanLiteralValue(polling) === true ||
		findObjectProperty(description, 'webhooks') !== null
	);
}

/**
 * Whether a registered node file is a regular node, which is neither a trigger
 * nor an AI node. A trigger is named like `SlackTrigger.node.ts`, is described
 * as one, or implements `trigger()`, `poll()` or `webhookMethods`. An AI node
 * imports `@n8n/ai-node-sdk`, or has no inputs and a non-main output. Returns
 * null when the file cannot be read or has no node description to classify
 */
function isRegularNode(nodeFile: string): boolean | null {
	if (path.basename(nodeFile, path.extname(nodeFile)).endsWith('Trigger.node')) {
		return false;
	}

	const signals = readNodeFileSignals(nodeFile);
	if (!signals) {
		return null;
	}
	if (signals.usesAiNodeSdk || signals.hasTriggerMembers) {
		return false;
	}

	return readFromNodeDescription(
		nodeFile,
		(description) => !isTriggerDescription(description) && !isAiOnlyNode(description),
	);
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
				const count = readPackageJsonRegisteredFiles(context.filename).filter(
					({ registeredPath, filePath }) =>
						registeredNodes.has(registeredPath) && isRegularNode(filePath) === true,
				).length;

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
