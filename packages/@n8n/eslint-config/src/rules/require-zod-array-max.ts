import type { TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES, ESLintUtils } from '@typescript-eslint/utils';

const BOUNDING_METHODS = new Set(['max', 'length']);

function isMethodCall(
	node: TSESTree.Node,
	name: string,
): node is TSESTree.CallExpression & {
	callee: TSESTree.MemberExpression;
} {
	return (
		node.type === AST_NODE_TYPES.CallExpression &&
		node.callee.type === AST_NODE_TYPES.MemberExpression &&
		node.callee.property.type === AST_NODE_TYPES.Identifier &&
		node.callee.property.name === name
	);
}

/**
 * Walks up `<call>.a().b().c()` and reports whether a link is `.max()` or `.length()`. The walk stops
 * at an outer `.array()`, because a bound after it applies to the outer array only.
 */
function chainHasBound(call: TSESTree.CallExpression): boolean {
	let current: TSESTree.Node = call;
	while (
		current.parent?.type === AST_NODE_TYPES.MemberExpression &&
		current.parent.object === current &&
		current.parent.parent?.type === AST_NODE_TYPES.CallExpression &&
		current.parent.parent.callee === current.parent
	) {
		const { property } = current.parent;
		if (property.type === AST_NODE_TYPES.Identifier) {
			if (property.name === 'array') return false;
			if (BOUNDING_METHODS.has(property.name)) return true;
		}
		current = current.parent.parent;
	}
	return false;
}

export const RequireZodArrayMaxRule = ESLintUtils.RuleCreator.withoutDocs({
	meta: {
		type: 'problem',
		docs: {
			description: 'Require a maximum length on zod array schemas.',
		},
		messages: {
			missingMax:
				'Give this array schema a maximum length with `.max(n)` or `.length(n)`. Zod validates every element, so an array without a maximum lets one request use a lot of memory.',
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		return {
			CallExpression(node) {
				if (!isMethodCall(node, 'array')) return;
				const receiver = node.callee.object;

				const isFactory =
					receiver.type === AST_NODE_TYPES.Identifier &&
					receiver.name === 'z' &&
					node.arguments.length > 0;
				// `z.string().array()` is the method form of `z.array(z.string())`.
				const isMethodForm =
					receiver.type === AST_NODE_TYPES.CallExpression && node.arguments.length === 0;

				if ((isFactory || isMethodForm) && !chainHasBound(node)) {
					context.report({ node, messageId: 'missingMax' });
				}
			},
		};
	},
});
