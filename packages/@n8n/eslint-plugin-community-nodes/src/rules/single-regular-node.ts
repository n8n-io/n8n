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
	isMainConnection,
	parseNodeFile,
	readFromNodeDescription,
	readPackageJsonN8n,
	readPackageJsonRegisteredFiles,
} from '../utils/index.js';

const AI_NODE_SDK_PACKAGE = '@n8n/ai-node-sdk';

const TRIGGER_MEMBERS = ['trigger', 'poll', 'webhookMethods'];

type NodeKind = 'regular' | 'trigger' | 'ai' | 'unknown';

type NodeFileSignals = {
	usesAiNodeSdk: boolean;
	hasTriggerNodeClass: boolean;
};

function isAiNodeSdkRequire(node: TSESTree.CallExpression): boolean {
	return (
		node.callee.type === AST_NODE_TYPES.Identifier &&
		node.callee.name === 'require' &&
		getStringLiteralValue(node.arguments[0] ?? null) === AI_NODE_SDK_PACKAGE
	);
}

function importsAiNodeSdk(node: TSESTree.Node): boolean {
	switch (node.type) {
		case AST_NODE_TYPES.ImportDeclaration:
		case AST_NODE_TYPES.ExportAllDeclaration:
		case AST_NODE_TYPES.ExportNamedDeclaration:
			return node.source?.value === AI_NODE_SDK_PACKAGE;
		case AST_NODE_TYPES.ImportExpression:
			return getStringLiteralValue(node.source) === AI_NODE_SDK_PACKAGE;
		case AST_NODE_TYPES.CallExpression:
			return isAiNodeSdkRequire(node);
		default:
			return false;
	}
}

/** A class field compiles to an assignment like `this.description = {}` in the constructor */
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

function isTriggerNodeClass(body: TSESTree.ClassBody): boolean {
	const members = classMemberNames(body);
	return members.has('description') && TRIGGER_MEMBERS.some((name) => members.has(name));
}

function readNodeFileSignals(nodeFile: string): NodeFileSignals | null {
	const program = parseNodeFile(nodeFile);
	if (!program) {
		return null;
	}

	const signals: NodeFileSignals = { usesAiNodeSdk: false, hasTriggerNodeClass: false };
	simpleTraverse(program, {
		enter(node) {
			signals.usesAiNodeSdk ||= importsAiNodeSdk(node);
			signals.hasTriggerNodeClass ||=
				node.type === AST_NODE_TYPES.ClassBody && isTriggerNodeClass(node);
		},
	});
	return signals;
}

function hasMainInput(description: TSESTree.ObjectExpression): boolean {
	const inputs = findArrayLiteralProperty(description, 'inputs')?.elements ?? [];
	return inputs.some((input) => isMainConnection(input) === true);
}

function hasOnlyAiOutputs(description: TSESTree.ObjectExpression): boolean {
	const outputs = findArrayLiteralProperty(description, 'outputs')?.elements ?? [];
	return outputs.length > 0 && outputs.every((output) => isMainConnection(output) === false);
}

function isTriggerDescription(description: TSESTree.ObjectExpression): boolean {
	const groups = findArrayLiteralProperty(description, 'group')?.elements ?? [];
	const polling = findObjectProperty(description, 'polling')?.value ?? null;
	return (
		groups.some((group) => getStringLiteralValue(group) === 'trigger') ||
		getBooleanLiteralValue(polling) === true ||
		(findObjectProperty(description, 'webhooks') !== null && !hasMainInput(description))
	);
}

function isNamedLikeTrigger(nodeFile: string): boolean {
	return path.basename(nodeFile, path.extname(nodeFile)).endsWith('Trigger.node');
}

function classifyDescription(description: TSESTree.ObjectExpression): NodeKind {
	if (isTriggerDescription(description)) {
		return 'trigger';
	}
	return hasOnlyAiOutputs(description) ? 'ai' : 'regular';
}

function classifyNode(nodeFile: string): NodeKind {
	if (isNamedLikeTrigger(nodeFile)) {
		return 'trigger';
	}

	const signals = readNodeFileSignals(nodeFile);
	if (!signals) {
		return 'unknown';
	}
	if (signals.hasTriggerNodeClass) {
		return 'trigger';
	}
	if (signals.usesAiNodeSdk) {
		return 'ai';
	}
	return readFromNodeDescription(nodeFile, classifyDescription) ?? 'unknown';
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
				'This package registers {{ count }} regular nodes, but a package that is verified by n8n can only have one regular node. Triggers and AI nodes do not count. Combine the nodes into one node and offer each of them as a "resource".',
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
						registeredNodes.has(registeredPath) && classifyNode(filePath) === 'regular',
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
