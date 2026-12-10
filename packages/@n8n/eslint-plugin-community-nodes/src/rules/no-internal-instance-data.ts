import type { TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES } from '@typescript-eslint/utils';

import { createRule, getPropertyKeyName, unwrapExpression } from '../utils/index.js';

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

const INTERNAL_EXPRESSION_VARIABLE_RE =
	/(?<![\w$])(\$(?:workflow|execution|env|vars|secrets))(?![\w$])/g;

type MustacheScanFrame =
	| { kind: 'expr'; braceDepth: number }
	| { kind: 'quote'; quote: "'" | '"' }
	| { kind: 'template' };

type TrackedMethodRef = {
	method: string;
	boundArg?: TSESTree.Node;
};

type ScopeBinding = {
	methodRef: TrackedMethodRef | null;
	staticString: string | null;
};

const EMPTY_BINDING: ScopeBinding = {
	methodRef: null,
	staticString: null,
};

function findMustacheClose(value: string, bodyStart: number): number {
	const stack: MustacheScanFrame[] = [{ kind: 'expr', braceDepth: 0 }];

	for (let i = bodyStart; i < value.length; i++) {
		const ch = value[i];
		const top = stack[stack.length - 1]!;

		if (top.kind !== 'expr') {
			if (ch === '\\') {
				i++;
				continue;
			}
			if (top.kind === 'quote') {
				if (ch === top.quote) {
					stack.pop();
				}
				continue;
			}
			if (ch === '`') {
				stack.pop();
			} else if (ch === '$' && value[i + 1] === '{') {
				i++;
				stack.push({ kind: 'expr', braceDepth: 0 });
			}
			continue;
		}

		if (ch === "'" || ch === '"') {
			stack.push({ kind: 'quote', quote: ch });
		} else if (ch === '`') {
			stack.push({ kind: 'template' });
		} else if (ch === '{') {
			top.braceDepth++;
		} else if (ch === '}') {
			if (top.braceDepth > 0) {
				top.braceDepth--;
			} else if (stack.length > 1) {
				stack.pop();
			} else if (value[i + 1] === '}') {
				return i;
			}
		}
	}

	return -1;
}

function unwrapNode(node: TSESTree.Node | null | undefined): TSESTree.Node | null {
	let current = unwrapExpression(node ?? null);
	while (current?.type === AST_NODE_TYPES.ChainExpression) {
		current = unwrapExpression(current.expression);
	}
	return current;
}

function findInternalExpressionVariables(value: string): string[] {
	const found = new Set<string>();
	let searchFrom = 0;

	while (searchFrom < value.length) {
		const openIndex = value.indexOf('{{', searchFrom);
		if (openIndex === -1) break;

		const bodyStart = openIndex + 2;
		const closeIndex = findMustacheClose(value, bodyStart);
		if (closeIndex === -1) break;

		const exprBody = value.slice(bodyStart, closeIndex);
		for (const varMatch of exprBody.matchAll(INTERNAL_EXPRESSION_VARIABLE_RE)) {
			if (varMatch[1]) {
				found.add(varMatch[1]);
			}
		}

		searchFrom = closeIndex + 2;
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
		const scopes: Array<Map<string, ScopeBinding>> = [new Map()];
		const reportedExpressionNodes = new WeakSet<TSESTree.Node>();

		function currentScope(): Map<string, ScopeBinding> {
			return scopes[scopes.length - 1]!;
		}

		function pushScope(): Map<string, ScopeBinding> {
			const frame = new Map<string, ScopeBinding>();
			scopes.push(frame);
			return frame;
		}

		function popScope(): void {
			scopes.pop();
		}

		function lookupBinding(name: string): ScopeBinding | null {
			for (let i = scopes.length - 1; i >= 0; i--) {
				const frame = scopes[i];
				if (frame?.has(name)) {
					return frame.get(name) ?? null;
				}
			}
			return null;
		}

		function lookupMethod(name: string): TrackedMethodRef | null {
			return lookupBinding(name)?.methodRef ?? null;
		}

		function lookupStaticString(name: string): string | null {
			return lookupBinding(name)?.staticString ?? null;
		}

		function getStaticStringValue(node: TSESTree.Node | null | undefined): string | null {
			const current = unwrapNode(node);
			if (!current) return null;

			if (current.type === AST_NODE_TYPES.Literal) {
				return typeof current.value === 'string' ? current.value : null;
			}

			if (current.type === AST_NODE_TYPES.TemplateLiteral) {
				let result = '';
				for (let i = 0; i < current.quasis.length; i++) {
					const quasi = current.quasis[i]!;
					result += quasi.value.cooked ?? quasi.value.raw;
					const expr = current.expressions[i];
					if (expr) {
						const exprValue = getStaticStringValue(expr);
						if (exprValue === null) return null;
						result += exprValue;
					}
				}
				return result;
			}

			if (current.type === AST_NODE_TYPES.BinaryExpression && current.operator === '+') {
				const left = getStaticStringValue(current.left);
				const right = getStaticStringValue(current.right);
				if (left === null || right === null) return null;
				return left + right;
			}

			if (current.type === AST_NODE_TYPES.Identifier) {
				return lookupStaticString(current.name);
			}

			return null;
		}

		function getMemberPropertyName(node: TSESTree.MemberExpression): string | null {
			if (!node.computed) {
				return node.property.type === AST_NODE_TYPES.Identifier ? node.property.name : null;
			}
			return getStaticStringValue(node.property);
		}

		function getResolvedPropertyKeyName(property: TSESTree.Property): string | null {
			if (!property.computed) {
				return getPropertyKeyName(property);
			}
			return getStaticStringValue(property.key);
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

			if (current.type === AST_NODE_TYPES.Identifier) {
				return lookupStaticString(current.name);
			}

			return null;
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
					const keyName = getResolvedPropertyKeyName(parent);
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

		function resolveMethodReference(
			node: TSESTree.Node | null | undefined,
		): TrackedMethodRef | null {
			const current = unwrapNode(node);
			if (!current) return null;

			if (current.type === AST_NODE_TYPES.MemberExpression) {
				const propName = getMemberPropertyName(current);
				return propName && TRACKED_CONTEXT_METHODS.has(propName) ? { method: propName } : null;
			}

			if (current.type === AST_NODE_TYPES.CallExpression) {
				const innerCallee = unwrapNode(current.callee);
				if (
					innerCallee?.type === AST_NODE_TYPES.MemberExpression &&
					getMemberPropertyName(innerCallee) === 'bind'
				) {
					const target = resolveMethodReference(innerCallee.object);
					if (!target) return null;
					return {
						method: target.method,
						boundArg: target.boundArg ?? current.arguments[1],
					};
				}
			}

			if (current.type === AST_NODE_TYPES.Identifier) {
				return lookupMethod(current.name);
			}

			return null;
		}

		function recordPattern(pattern: TSESTree.Node, scope: Map<string, ScopeBinding>): void {
			const bindingId = getBindingIdentifier(pattern);
			if (bindingId) {
				scope.set(bindingId.name, EMPTY_BINDING);
				return;
			}

			if (pattern.type === AST_NODE_TYPES.RestElement) {
				recordPattern(pattern.argument, scope);
				return;
			}

			if (pattern.type === AST_NODE_TYPES.ArrayPattern) {
				for (const element of pattern.elements) {
					if (element) {
						recordPattern(element, scope);
					}
				}
				return;
			}

			if (pattern.type !== AST_NODE_TYPES.ObjectPattern) return;

			for (const property of pattern.properties) {
				if (property.type === AST_NODE_TYPES.RestElement) {
					recordPattern(property.argument, scope);
					continue;
				}
				if (property.type !== AST_NODE_TYPES.Property) continue;

				const keyName = getResolvedPropertyKeyName(property);
				const propBindingId = getBindingIdentifier(property.value);
				if (propBindingId) {
					scope.set(propBindingId.name, {
						methodRef: keyName && TRACKED_CONTEXT_METHODS.has(keyName) ? { method: keyName } : null,
						staticString: null,
					});
				}
			}
		}

		function checkExpressionNode(node: TSESTree.Node | null | undefined): void {
			const current = unwrapNode(node);
			if (!current || reportedExpressionNodes.has(current)) return;

			const value = extractExpressionString(current);
			if (value === null) return;

			const variables = findInternalExpressionVariables(value);
			if (variables.length === 0) return;

			reportedExpressionNodes.add(current);
			for (const variable of variables) {
				context.report({
					node: current,
					messageId: 'noInternalExpressionVariable',
					data: { variable },
				});
			}
		}

		function reportOrCheckMethodCall(
			callNode: TSESTree.CallExpression,
			methodName: string,
			exprArg: TSESTree.Node | null | undefined,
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
				checkExpressionNode(exprArg);
			}
		}

		function enterFunction(
			node:
				| TSESTree.FunctionDeclaration
				| TSESTree.FunctionExpression
				| TSESTree.ArrowFunctionExpression,
		): void {
			if (node.type === AST_NODE_TYPES.FunctionDeclaration && node.id) {
				currentScope().set(node.id.name, EMPTY_BINDING);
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
					const isConst =
						node.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
						node.parent.kind === 'const';
					scope.set(node.id.name, {
						methodRef: resolveMethodReference(node.init),
						staticString: isConst ? getStaticStringValue(node.init) : null,
					});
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

				if (callee.type === AST_NODE_TYPES.CallExpression) {
					const target = resolveMethodReference(callee);
					if (target) {
						reportOrCheckMethodCall(node, target.method, target.boundArg ?? node.arguments[0]);
					}
					return;
				}

				if (callee.type === AST_NODE_TYPES.MemberExpression) {
					const propName = getMemberPropertyName(callee);
					if (propName === 'call' || propName === 'apply') {
						const target = resolveMethodReference(callee.object);
						if (!target) return;

						if (propName === 'apply') {
							const applyExprArg =
								target.boundArg ??
								(node.arguments[1]?.type === AST_NODE_TYPES.ArrayExpression
									? node.arguments[1].elements[0]
									: undefined);
							reportOrCheckMethodCall(node, target.method, applyExprArg);
							return;
						}

						reportOrCheckMethodCall(node, target.method, target.boundArg ?? node.arguments[1]);
						return;
					}

					if (propName) {
						reportOrCheckMethodCall(node, propName, node.arguments[0]);
					}
					return;
				}

				if (callee.type === AST_NODE_TYPES.Identifier) {
					const target = lookupMethod(callee.name);
					if (target) {
						reportOrCheckMethodCall(node, target.method, target.boundArg ?? node.arguments[0]);
					}
				}
			},

			Identifier(node) {
				if (lookupStaticString(node.name) === null) return;
				if (
					node.parent?.type === AST_NODE_TYPES.MemberExpression &&
					!node.parent.computed &&
					node.parent.property === node
				) {
					return;
				}
				checkDeclarativeStringExpression(node);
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
