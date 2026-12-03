import type { TSESTree } from '@typescript-eslint/typescript-estree';
import { AST_NODE_TYPES, simpleTraverse } from '@typescript-eslint/typescript-estree';
import { basename } from 'node:path';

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
	if (
		statement.type !== AST_NODE_TYPES.ExpressionStatement ||
		statement.expression.type !== AST_NODE_TYPES.AssignmentExpression
	) {
		return null;
	}
	const { left } = statement.expression;
	return left.type === AST_NODE_TYPES.MemberExpression &&
		left.object.type === AST_NODE_TYPES.ThisExpression &&
		!left.computed &&
		left.property.type === AST_NODE_TYPES.Identifier
		? left.property.name
		: null;
}

/** The members of a class, including the fields its constructor assigns */
function classMemberNames(body: TSESTree.ClassBody): Set<string> {
	const names = new Set<string>();
	for (const member of body.body) {
		if (
			member.type !== AST_NODE_TYPES.MethodDefinition &&
			member.type !== AST_NODE_TYPES.PropertyDefinition
		) {
			continue;
		}
		const name = getPropertyKeyName(member);
		if (name !== null) {
			names.add(name);
		}
		if (member.type === AST_NODE_TYPES.MethodDefinition && member.kind === 'constructor') {
			for (const statement of member.value.body?.body ?? []) {
				const assigned = thisAssignmentName(statement);
				if (assigned !== null) {
					names.add(assigned);
				}
			}
		}
	}
	return names;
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
 * nor an AI node. A trigger is named like `FooTrigger.node.ts`, is described
 * as one, or implements `trigger()`, `poll()` or `webhookMethods`. An AI node
 * imports `@n8n/ai-node-sdk`, or has no inputs and a non-main output. Returns
 * null when the file cannot be read or has no node description to classify
 */
function isRegularNode(nodeFile: string): boolean | null {
	if (/Trigger\.node\.(ts|js)$/.test(basename(nodeFile))) {
		return false;
	}

	const signals = readNodeFileSignals(nodeFile);
	if (!signals) {
		return null;
	}
	if (signals.usesAiNodeSdk || signals.hasTriggerMembers) {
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
