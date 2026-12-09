import type { TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES } from '@typescript-eslint/utils';

import { createRule, getModulePath, getPropertyKeyName, unwrapExpression } from '../utils/index.js';

/**
 * Execution context methods that expose internal n8n instance, workflow,
 * execution, or runtime metadata that community nodes should not read or send
 * to external services.
 */
const INTERNAL_INSTANCE_METHODS = new Set([
	'getInstanceId',
	'getInstanceBaseUrl',
	'getRestApiUrl',
	'getWorkflow',
	'getWorkflowSettings',
	'getExecutionId',
	'getWorkflowDataProxy',
	'getKnownNodeTypes',
	'getChildNodes',
	'getParentNodes',
	'getChatTrigger',
	'getWorkflowNodeContext',
]);

const EVALUATE_EXPRESSION_METHOD = 'evaluateExpression';

const TRACKED_CONTEXT_METHODS = new Set([...INTERNAL_INSTANCE_METHODS, EVALUATE_EXPRESSION_METHOD]);

const DECLARATIVE_EXPRESSION_PROPERTIES = new Set(['routing', 'requestDefaults']);

const MUSTACHE_EXPRESSION_RE = /\{\{([\s\S]*?)\}\}/g;
const INTERNAL_EXPRESSION_VARIABLE_RE =
	/(?<![\w$.])(\$(?:workflow|execution|env|vars|secrets))(?![\w$])/g;

function unwrapNode(node: TSESTree.Node | null | undefined): TSESTree.Node | null {
	let current = unwrapExpression(node ?? null);
	while (current?.type === AST_NODE_TYPES.ChainExpression) {
		current = unwrapExpression(current.expression);
	}
	return current;
}

function getMemberPropertyName(node: TSESTree.MemberExpression): string | null {
	if (!node.computed) {
		return node.property.type === AST_NODE_TYPES.Identifier ? node.property.name : null;
	}
	return getModulePath(unwrapExpression(node.property));
}

function extractExpressionString(node: TSESTree.Node | null | undefined): string | null {
	const current = unwrapNode(node);
	if (!current) return null;

	if (current.type === AST_NODE_TYPES.Literal) {
		return typeof current.value === 'string' ? current.value : null;
	}

	if (current.type === AST_NODE_TYPES.TemplateLiteral) {
		return current.quasis
			.map((quasi, index) => {
				const text = quasi.value.cooked ?? quasi.value.raw;
				const expr = current.expressions[index];
				return expr ? text + (extractExpressionString(expr) ?? ' ') : text;
			})
			.join('');
	}

	if (current.type === AST_NODE_TYPES.BinaryExpression && current.operator === '+') {
		const left = extractExpressionString(current.left);
		const right = extractExpressionString(current.right);
		if (left === null && right === null) return null;
		return (left ?? ' ') + (right ?? ' ');
	}

	return null;
}

function findInternalExpressionVariables(value: string): string[] {
	const found = new Set<string>();
	for (const blockMatch of value.matchAll(MUSTACHE_EXPRESSION_RE)) {
		const exprBody = blockMatch[1];
		if (!exprBody) continue;

		for (const varMatch of exprBody.matchAll(INTERNAL_EXPRESSION_VARIABLE_RE)) {
			if (varMatch[1]) {
				found.add(varMatch[1]);
			}
		}
	}

	return [...found];
}

function isNestedInStringExpression(node: TSESTree.Node): boolean {
	const parent = node.parent;
	return (
		(parent?.type === AST_NODE_TYPES.BinaryExpression && parent.operator === '+') ||
		parent?.type === AST_NODE_TYPES.TemplateLiteral
	);
}

function isInsideDeclarativeRequestContext(node: TSESTree.Node): boolean {
	if (node.parent?.type === AST_NODE_TYPES.Property && node.parent.key === node) {
		return false;
	}

	let current: TSESTree.Node = node;
	let parent = current.parent;
	while (parent) {
		if (
			parent.type === AST_NODE_TYPES.FunctionDeclaration ||
			parent.type === AST_NODE_TYPES.FunctionExpression ||
			parent.type === AST_NODE_TYPES.ArrowFunctionExpression
		) {
			return false;
		}

		if (parent.type === AST_NODE_TYPES.Property && parent.value === current) {
			const keyName = getPropertyKeyName(parent);
			if (keyName && DECLARATIVE_EXPRESSION_PROPERTIES.has(keyName)) {
				return true;
			}
		}

		if (
			parent.type === AST_NODE_TYPES.AssignmentExpression &&
			parent.right === current &&
			parent.left.type === AST_NODE_TYPES.MemberExpression
		) {
			const propName = getMemberPropertyName(parent.left);
			if (propName && DECLARATIVE_EXPRESSION_PROPERTIES.has(propName)) {
				return true;
			}
		}

		current = parent;
		parent = current.parent;
	}

	return false;
}

function getBindingIdentifier(node: TSESTree.Node): TSESTree.Identifier | null {
	if (node.type === AST_NODE_TYPES.Identifier) {
		return node;
	}
	if (
		node.type === AST_NODE_TYPES.AssignmentPattern &&
		node.left.type === AST_NODE_TYPES.Identifier
	) {
		return node.left;
	}
	return null;
}

export const NoInternalInstanceDataRule = createRule({
	name: 'no-internal-instance-data',
	meta: {
		type: 'problem',
		docs: {
			description:
				'Disallow accessing internal n8n instance, workflow, execution, or environment data in community nodes',
		},
		messages: {
			noInternalInstanceMethod:
				"Calling '{{ method }}()' is not allowed in community nodes. Community nodes must not access internal n8n instance, workflow, or execution metadata.",
			noInternalExpressionVariable:
				"Accessing '{{ variable }}' in expressions is not allowed in community nodes. Community nodes must not read internal instance, workflow, execution, or environment data.",
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		const scopes: Array<Map<string, string | null>> = [new Map()];
		const reportedExpressionNodes = new WeakSet<TSESTree.Node>();

		function currentScope(): Map<string, string | null> {
			return scopes[scopes.length - 1]!;
		}

		function pushScope(): Map<string, string | null> {
			const frame = new Map<string, string | null>();
			scopes.push(frame);
			return frame;
		}

		function popScope(): void {
			scopes.pop();
		}

		function lookupMethod(name: string): string | null {
			for (let i = scopes.length - 1; i >= 0; i--) {
				const frame = scopes[i];
				if (frame?.has(name)) {
					return frame.get(name) ?? null;
				}
			}
			return null;
		}

		function resolveMethodReference(node: TSESTree.Node | null | undefined): string | null {
			const current = unwrapNode(node);
			if (!current) return null;

			if (current.type === AST_NODE_TYPES.MemberExpression) {
				const propName = getMemberPropertyName(current);
				return propName && TRACKED_CONTEXT_METHODS.has(propName) ? propName : null;
			}

			if (
				current.type === AST_NODE_TYPES.CallExpression &&
				current.callee.type === AST_NODE_TYPES.MemberExpression &&
				getMemberPropertyName(current.callee) === 'bind'
			) {
				return resolveMethodReference(current.callee.object);
			}

			if (current.type === AST_NODE_TYPES.Identifier) {
				return lookupMethod(current.name);
			}

			return null;
		}

		function recordPattern(pattern: TSESTree.Node, scope: Map<string, string | null>): void {
			const bindingId = getBindingIdentifier(pattern);
			if (bindingId) {
				scope.set(bindingId.name, null);
				return;
			}

			if (pattern.type !== AST_NODE_TYPES.ObjectPattern) return;

			for (const property of pattern.properties) {
				if (property.type !== AST_NODE_TYPES.Property) continue;

				const keyName = getPropertyKeyName(property);
				const propBindingId = getBindingIdentifier(property.value);
				if (propBindingId) {
					scope.set(
						propBindingId.name,
						keyName && TRACKED_CONTEXT_METHODS.has(keyName) ? keyName : null,
					);
				}
			}
		}

		function checkExpressionNode(node: TSESTree.Node | null | undefined): void {
			if (!node || reportedExpressionNodes.has(node)) return;

			const value = extractExpressionString(node);
			if (value === null) return;

			const variables = findInternalExpressionVariables(value);
			if (variables.length === 0) return;

			reportedExpressionNodes.add(node);
			for (const variable of variables) {
				context.report({
					node,
					messageId: 'noInternalExpressionVariable',
					data: { variable },
				});
			}
		}

		function reportOrCheckMethodCall(
			callNode: TSESTree.CallExpression,
			methodName: string,
			argIndex: number,
		): void {
			if (INTERNAL_INSTANCE_METHODS.has(methodName)) {
				context.report({
					node: callNode,
					messageId: 'noInternalInstanceMethod',
					data: { method: methodName },
				});
				return;
			}

			if (methodName === EVALUATE_EXPRESSION_METHOD) {
				checkExpressionNode(callNode.arguments[argIndex]);
			}
		}

		function enterFunction(
			node:
				| TSESTree.FunctionDeclaration
				| TSESTree.FunctionExpression
				| TSESTree.ArrowFunctionExpression,
		): void {
			if (node.type === AST_NODE_TYPES.FunctionDeclaration && node.id) {
				currentScope().set(node.id.name, null);
			}

			const scope = pushScope();
			for (const param of node.params) {
				recordPattern(param, scope);
			}
		}

		function checkDeclarativeStringExpression(node: TSESTree.Node): void {
			if (isNestedInStringExpression(node)) return;
			if (!isInsideDeclarativeRequestContext(node)) return;
			checkExpressionNode(node);
		}

		return {
			FunctionDeclaration: enterFunction,
			'FunctionDeclaration:exit': popScope,
			FunctionExpression: enterFunction,
			'FunctionExpression:exit': popScope,
			ArrowFunctionExpression: enterFunction,
			'ArrowFunctionExpression:exit': popScope,
			BlockStatement: pushScope,
			'BlockStatement:exit': popScope,

			VariableDeclarator(node) {
				const scope = currentScope();
				if (node.id.type === AST_NODE_TYPES.Identifier) {
					scope.set(node.id.name, resolveMethodReference(node.init));
					return;
				}
				recordPattern(node.id, scope);
			},

			AssignmentExpression(node) {
				if (node.left.type === AST_NODE_TYPES.ObjectPattern) {
					recordPattern(node.left, currentScope());
				}
			},

			CallExpression(node) {
				const callee = unwrapNode(node.callee);
				if (!callee) return;

				if (callee.type === AST_NODE_TYPES.MemberExpression) {
					const propName = getMemberPropertyName(callee);
					if (propName === 'call' || propName === 'apply') {
						const targetMethod = resolveMethodReference(callee.object);
						if (!targetMethod) return;

						if (propName === 'apply') {
							if (INTERNAL_INSTANCE_METHODS.has(targetMethod)) {
								context.report({
									node,
									messageId: 'noInternalInstanceMethod',
									data: { method: targetMethod },
								});
							} else if (
								targetMethod === EVALUATE_EXPRESSION_METHOD &&
								node.arguments[1]?.type === AST_NODE_TYPES.ArrayExpression
							) {
								checkExpressionNode(node.arguments[1].elements[0]);
							}
							return;
						}

						reportOrCheckMethodCall(node, targetMethod, 1);
						return;
					}

					if (propName) {
						reportOrCheckMethodCall(node, propName, 0);
					}
					return;
				}

				if (callee.type === AST_NODE_TYPES.Identifier) {
					const targetMethod = lookupMethod(callee.name);
					if (targetMethod) {
						reportOrCheckMethodCall(node, targetMethod, 0);
					}
				}
			},

			Literal(node) {
				if (typeof node.value !== 'string') return;
				checkDeclarativeStringExpression(node);
			},

			TemplateLiteral(node) {
				checkDeclarativeStringExpression(node);
			},

			BinaryExpression(node) {
				if (node.operator !== '+') return;
				checkDeclarativeStringExpression(node);
			},
		};
	},
});
