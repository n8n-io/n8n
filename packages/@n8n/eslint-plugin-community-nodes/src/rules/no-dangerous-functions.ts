import { ASTUtils, TSESLint, TSESTree } from '@typescript-eslint/utils';

import {
	createRule,
	getModulePath,
	isDirectRequireCall,
	isRequireMemberCall,
} from '../utils/index.js';

const { AST_NODE_TYPES } = TSESTree;

const CHILD_PROCESS_MODULES = new Set(['child_process', 'node:child_process']);

/**
 * `child_process` functions that spawn OS processes and are therefore
 * vulnerable to command injection when fed untrusted input.
 */
const DANGEROUS_CHILD_PROCESS_FUNCTIONS = new Set([
	'exec',
	'execSync',
	'execFile',
	'execFileSync',
	'spawn',
	'spawnSync',
	'fork',
]);

/** Helpers that tsc emits around `require` for namespace and default imports. */
const TSC_IMPORT_HELPERS = new Set(['__importStar', '__importDefault']);

const isChildProcessModule = (node: TSESTree.Node | null): boolean => {
	const modulePath = getModulePath(node);
	return modulePath !== null && CHILD_PROCESS_MODULES.has(modulePath);
};

export const NoDangerousFunctionsRule = createRule({
	name: 'no-dangerous-functions',
	meta: {
		type: 'problem',
		docs: {
			description:
				'Disallow `eval`, the `Function` constructor, and `child_process` process-spawning functions (`exec`, `spawn`, etc.) in community nodes.',
		},
		messages: {
			noEval:
				'Use of `eval` is not allowed. It executes arbitrary code and is a common source of remote code execution vulnerabilities.',
			noFunctionConstructor:
				'Use of the `Function` constructor is not allowed. Like `eval`, it executes arbitrary code from strings.',
			noChildProcess:
				'Use of `{{ name }}` from `child_process` is not allowed. Spawning OS processes is not permitted in community nodes and can lead to command injection.',
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		const { sourceCode } = context;

		// Resolve each binding through scope at the call. A shadowing binding is
		// then a different variable, and the declaration order does not matter.
		const findDefinition = (identifier: TSESTree.Identifier) =>
			ASTUtils.findVariable(sourceCode.getScope(identifier), identifier.name)?.defs[0];

		/** `require('child_process')`, `await import('child_process')` and the tsc wrappers of `require`. */
		const isChildProcessModuleExpression = (node: TSESTree.Node | null | undefined): boolean => {
			if (node?.type === AST_NODE_TYPES.AwaitExpression) {
				return (
					node.argument.type === AST_NODE_TYPES.ImportExpression &&
					isChildProcessModule(node.argument.source)
				);
			}

			if (node?.type !== AST_NODE_TYPES.CallExpression) return false;

			if (
				node.callee.type === AST_NODE_TYPES.Identifier &&
				TSC_IMPORT_HELPERS.has(node.callee.name)
			) {
				return isChildProcessModuleExpression(node.arguments[0]);
			}

			return (
				(isDirectRequireCall(node) || isRequireMemberCall(node)) &&
				isChildProcessModule(node.arguments[0] ?? null)
			);
		};

		/** Whether an expression is the whole module, e.g. `cp` in `import * as cp` or `const cp = require(...)`. */
		const isChildProcessModuleReference = (node: TSESTree.Expression): boolean => {
			if (node.type === AST_NODE_TYPES.MemberExpression) {
				// `__importDefault(require(...)).default` is the module.
				return (
					ASTUtils.getPropertyName(node) === 'default' && isChildProcessModuleReference(node.object)
				);
			}

			if (node.type !== AST_NODE_TYPES.Identifier) return isChildProcessModuleExpression(node);

			const definition = findDefinition(node);

			if (definition?.type === TSESLint.Scope.DefinitionType.ImportBinding) {
				return (
					definition.parent.type === AST_NODE_TYPES.ImportDeclaration &&
					CHILD_PROCESS_MODULES.has(definition.parent.source.value) &&
					definition.node.type !== AST_NODE_TYPES.ImportSpecifier
				);
			}

			return (
				definition?.type === TSESLint.Scope.DefinitionType.Variable &&
				definition.node.id === definition.name &&
				isChildProcessModuleExpression(definition.node.init)
			);
		};

		/** The module member an identifier is bound to, e.g. `exec` for `run` in `import { exec as run }`. */
		const getChildProcessMemberName = (identifier: TSESTree.Identifier): string | null => {
			const definition = findDefinition(identifier);
			let name: string | null = null;

			if (
				definition?.type === TSESLint.Scope.DefinitionType.ImportBinding &&
				definition.parent.type === AST_NODE_TYPES.ImportDeclaration &&
				CHILD_PROCESS_MODULES.has(definition.parent.source.value) &&
				definition.node.type === AST_NODE_TYPES.ImportSpecifier &&
				definition.node.imported.type === AST_NODE_TYPES.Identifier
			) {
				name = definition.node.imported.name;
			} else if (
				definition?.type === TSESLint.Scope.DefinitionType.Variable &&
				definition.node.id.type === AST_NODE_TYPES.ObjectPattern &&
				isChildProcessModuleExpression(definition.node.init)
			) {
				// A default value, as in `{ exec: run = fallback }`, wraps the binding in an `AssignmentPattern`.
				const property = definition.node.id.properties.find(
					(candidate) =>
						candidate.type === AST_NODE_TYPES.Property &&
						(candidate.value === definition.name ||
							(candidate.value.type === AST_NODE_TYPES.AssignmentPattern &&
								candidate.value.left === definition.name)),
				);
				name =
					property?.type === AST_NODE_TYPES.Property ? ASTUtils.getPropertyName(property) : null;
			}

			return name;
		};

		return {
			NewExpression(node) {
				if (node.callee.type === AST_NODE_TYPES.Identifier && node.callee.name === 'Function') {
					context.report({ node, messageId: 'noFunctionConstructor' });
				}
			},

			CallExpression(node) {
				const { callee } = node;

				if (callee.type === AST_NODE_TYPES.Identifier) {
					if (callee.name === 'eval') {
						context.report({ node, messageId: 'noEval' });
						return;
					}

					if (callee.name === 'Function') {
						context.report({ node, messageId: 'noFunctionConstructor' });
						return;
					}
				}

				// tsc compiles a call of a named import to `(0, child_process_1.exec)(...)`.
				const target =
					callee.type === AST_NODE_TYPES.SequenceExpression ? callee.expressions.at(-1) : callee;

				let name: string | null = null;
				if (target?.type === AST_NODE_TYPES.Identifier) {
					name = getChildProcessMemberName(target);
				} else if (target?.type === AST_NODE_TYPES.MemberExpression) {
					const memberName = ASTUtils.getPropertyName(target);
					if (
						memberName !== null &&
						DANGEROUS_CHILD_PROCESS_FUNCTIONS.has(memberName) &&
						isChildProcessModuleReference(target.object)
					) {
						name = memberName;
					}
				}

				if (name !== null && DANGEROUS_CHILD_PROCESS_FUNCTIONS.has(name)) {
					context.report({ node, messageId: 'noChildProcess', data: { name } });
				}
			},
		};
	},
});
