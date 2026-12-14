import type { TSESLint, TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES, ASTUtils } from '@typescript-eslint/utils';

import { unwrapExpression } from './ast-utils.js';

const EVALUATE_EXPRESSION_METHOD = 'evaluateExpression';
const DECLARATIVE_EXPRESSION_PROPERTIES = new Set(['routing', 'requestDefaults']);
const MUSTACHE_ENVELOPE_RE = /\{\{([\s\S]*)\}\}/;
const EXPRESSION_VARIABLE_RE = /(?<![\w$])(\$[\w$]+)(?![\w$])/g;

type TrackedMethodRef = {
	method: string;
	boundArg?: TSESTree.Node;
};

export type InternalDataRuleConfig = {
	methods: ReadonlySet<string>;
	expressionVariables: ReadonlySet<string>;
	reportMethod: (node: TSESTree.CallExpression, method: string) => void;
	reportExpressionVariable: (node: TSESTree.Node, variable: string) => void;
};

function unwrapNode(node: TSESTree.Node | null | undefined): TSESTree.Node | null {
	let current = unwrapExpression(node ?? null);
	while (current?.type === AST_NODE_TYPES.ChainExpression) {
		current = unwrapExpression(current.expression);
	}
	return current;
}

function findExpressionVariables(value: string, variables: ReadonlySet<string>): string[] {
	const match = MUSTACHE_ENVELOPE_RE.exec(value);
	if (!match?.[1]) return [];

	const found = new Set<string>();
	for (const varMatch of match[1].matchAll(EXPRESSION_VARIABLE_RE)) {
		const variable = varMatch[1];
		if (variable && variables.has(variable)) {
			found.add(variable);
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

function getPropertyName(
	node: TSESTree.MemberExpression | TSESTree.Property,
	sourceCode: TSESLint.SourceCode,
): string | null {
	const name = ASTUtils.getPropertyName(node, sourceCode.getScope(node));
	if (name !== null) return name;

	// ASTUtils.getPropertyName does not unwrap TypeScript assertions in computed keys.
	if (node.computed) {
		const key = unwrapNode(
			node.type === AST_NODE_TYPES.MemberExpression ? node.property : node.key,
		);
		if (key) {
			const evaluated = ASTUtils.getStaticValue(key, sourceCode.getScope(key))?.value;
			return typeof evaluated === 'string' ? evaluated : null;
		}
	}

	return null;
}

function getDestructuredPropertyName(
	identifier: TSESTree.Identifier,
	sourceCode: TSESLint.SourceCode,
): string | null {
	const parent = identifier.parent;
	const propValue =
		parent?.type === AST_NODE_TYPES.AssignmentPattern && parent.left === identifier
			? parent
			: identifier;
	const prop = propValue.parent;
	if (
		prop?.type === AST_NODE_TYPES.Property &&
		prop.value === propValue &&
		prop.parent?.type === AST_NODE_TYPES.ObjectPattern
	) {
		return getPropertyName(prop, sourceCode);
	}
	return null;
}

function extractExpressionString(
	node: TSESTree.Node | null | undefined,
	sourceCode: TSESLint.SourceCode,
): string | null {
	const current = unwrapNode(node);
	if (!current) return null;

	const staticValue = ASTUtils.getStaticValue(current, sourceCode.getScope(current));
	if (staticValue) {
		return typeof staticValue.value === 'string' ? staticValue.value : null;
	}

	if (current.type === AST_NODE_TYPES.TemplateLiteral) {
		return current.quasis
			.map((quasi, index) => {
				const text = quasi.value.cooked ?? quasi.value.raw;
				const expr = current.expressions[index];
				return expr ? text + (extractExpressionString(expr, sourceCode) ?? ' ') : text;
			})
			.join('');
	}

	if (current.type === AST_NODE_TYPES.BinaryExpression && current.operator === '+') {
		const left = extractExpressionString(current.left, sourceCode);
		const right = extractExpressionString(current.right, sourceCode);
		if (left === null && right === null) return null;
		return (left ?? ' ') + (right ?? ' ');
	}

	return null;
}

function isInsideDeclarativeRequestContext(
	node: TSESTree.Node,
	sourceCode: TSESLint.SourceCode,
): boolean {
	if (node.parent?.type === AST_NODE_TYPES.Property && node.parent.key === node) {
		return false;
	}

	let current: TSESTree.Node = node;
	let parent = current.parent;
	while (parent) {
		if (ASTUtils.isFunction(parent)) {
			return false;
		}

		if (parent.type === AST_NODE_TYPES.Property && parent.value === current) {
			const keyName = getPropertyName(parent, sourceCode);
			if (keyName && DECLARATIVE_EXPRESSION_PROPERTIES.has(keyName)) {
				return true;
			}
		}

		if (
			parent.type === AST_NODE_TYPES.AssignmentExpression &&
			parent.right === current &&
			parent.left.type === AST_NODE_TYPES.MemberExpression
		) {
			const propName = getPropertyName(parent.left, sourceCode);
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
	sourceCode: TSESLint.SourceCode,
	trackedMethods: ReadonlySet<string>,
	visited: Set<TSESLint.Scope.Variable> = new Set(),
): TrackedMethodRef | null {
	const current = unwrapNode(node);
	if (!current) return null;

	if (current.type === AST_NODE_TYPES.MemberExpression) {
		const propName = getPropertyName(current, sourceCode);
		return propName && trackedMethods.has(propName) ? { method: propName } : null;
	}

	if (current.type === AST_NODE_TYPES.CallExpression) {
		const innerCallee = unwrapNode(current.callee);
		if (
			innerCallee?.type === AST_NODE_TYPES.MemberExpression &&
			getPropertyName(innerCallee, sourceCode) === 'bind'
		) {
			const target = resolveMethodReference(
				innerCallee.object,
				sourceCode,
				trackedMethods,
				visited,
			);
			if (!target) return null;
			return {
				method: target.method,
				boundArg: target.boundArg ?? current.arguments[1],
			};
		}
	}

	if (current.type === AST_NODE_TYPES.Identifier) {
		const variable = ASTUtils.findVariable(sourceCode.getScope(current), current);
		if (!variable || visited.has(variable)) return null;
		visited.add(variable);

		for (const def of variable.defs) {
			if (def.name.type === AST_NODE_TYPES.Identifier) {
				const destructured = getDestructuredPropertyName(def.name, sourceCode);
				if (destructured && trackedMethods.has(destructured)) {
					return { method: destructured };
				}
			}
			if (
				def.node.type === AST_NODE_TYPES.VariableDeclarator &&
				def.node.id === def.name &&
				def.node.init
			) {
				const resolved = resolveMethodReference(def.node.init, sourceCode, trackedMethods, visited);
				if (resolved) return resolved;
			}
		}

		for (const ref of variable.references) {
			if (!ref.isWrite() || ref.init) continue;
			if (ref.identifier.type === AST_NODE_TYPES.Identifier) {
				const destructured = getDestructuredPropertyName(ref.identifier, sourceCode);
				if (destructured && trackedMethods.has(destructured)) {
					return { method: destructured };
				}
			}
			if (ref.writeExpr) {
				const resolved = resolveMethodReference(ref.writeExpr, sourceCode, trackedMethods, visited);
				if (resolved) return resolved;
			}
		}
	}

	return null;
}

export function createInternalDataVisitors<
	TMessageIds extends string,
	TOptions extends readonly unknown[],
>(
	context: Readonly<TSESLint.RuleContext<TMessageIds, TOptions>>,
	config: InternalDataRuleConfig,
): TSESLint.RuleListener {
	const { sourceCode } = context;
	const { methods, expressionVariables, reportMethod, reportExpressionVariable } = config;
	const trackedMethods = new Set([...methods, EVALUATE_EXPRESSION_METHOD]);
	const reportedExpressionNodes = new WeakSet<TSESTree.Node>();

	function checkExpressionNode(node: TSESTree.Node | null | undefined): void {
		const current = unwrapNode(node);
		if (!current || reportedExpressionNodes.has(current)) return;

		const value = extractExpressionString(current, sourceCode);
		if (value === null) return;

		const variables = findExpressionVariables(value, expressionVariables);
		if (variables.length === 0) return;

		reportedExpressionNodes.add(current);
		for (const variable of variables) {
			reportExpressionVariable(current, variable);
		}
	}

	function reportOrCheckMethodCall(
		callNode: TSESTree.CallExpression,
		methodName: string,
		exprArg: TSESTree.Node | null | undefined,
	): void {
		if (methods.has(methodName)) {
			reportMethod(callNode, methodName);
			return;
		}

		if (methodName === EVALUATE_EXPRESSION_METHOD) {
			checkExpressionNode(exprArg);
		}
	}

	function checkDeclarativeStringExpression(node: TSESTree.Node): void {
		if (isNestedInStringExpression(node)) return;
		if (!isInsideDeclarativeRequestContext(node, sourceCode)) return;
		checkExpressionNode(node);
	}

	return {
		CallExpression(node) {
			const callee = unwrapNode(node.callee);
			if (!callee) return;

			if (callee.type === AST_NODE_TYPES.CallExpression) {
				const target = resolveMethodReference(callee, sourceCode, trackedMethods);
				if (target) {
					reportOrCheckMethodCall(node, target.method, target.boundArg ?? node.arguments[0]);
				}
				return;
			}

			if (callee.type === AST_NODE_TYPES.MemberExpression) {
				const propName = getPropertyName(callee, sourceCode);
				if (propName === 'call' || propName === 'apply') {
					const target = resolveMethodReference(callee.object, sourceCode, trackedMethods);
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
				const target = resolveMethodReference(callee, sourceCode, trackedMethods);
				if (target) {
					reportOrCheckMethodCall(node, target.method, target.boundArg ?? node.arguments[0]);
				}
			}
		},

		Identifier(node) {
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
}
