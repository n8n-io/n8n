import { ESLintUtils, TSESTree } from '@typescript-eslint/utils';

const RESTRICTED_NAMES = new Set(['sleep', 'sleepWithAbort']);
const CANONICAL_FILE = /\/@n8n\/utils\/src\/sleep\.ts$/;
const EXEMPT_PACKAGES = [/\/@n8n\/typeorm\//, /\/@n8n\/node-cli\//];

export const NoRestrictedSleepDefinitionRule = ESLintUtils.RuleCreator.withoutDocs({
	meta: {
		type: 'problem',
		docs: {
			description: 'Disallow local definitions of `sleep` and `sleepWithAbort`.',
		},
		messages: {
			noRestrictedSleepDefinition:
				'Do not define your own `{{ name }}`. Import `sleep` from `@n8n/utils/sleep` instead.',
			noInlineSleepPromise:
				'Do not hand-roll `new Promise((resolve) => setTimeout(resolve, ...))`. Import `sleep` from `@n8n/utils/sleep` instead.',
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		const filename = context.filename.replace(/\\/g, '/');
		if (CANONICAL_FILE.test(filename) || EXEMPT_PACKAGES.some((re) => re.test(filename))) {
			return {};
		}

		const isTestFile =
			/(?:^|\/)(?:__tests__|test)\//.test(filename) || /\.(?:test|spec)\.ts$/.test(filename);

		return {
			FunctionDeclaration(node) {
				if (node.id && RESTRICTED_NAMES.has(node.id.name)) {
					context.report({
						node: node.id,
						messageId: 'noRestrictedSleepDefinition',
						data: { name: node.id.name },
					});
				}
			},

			VariableDeclarator(node) {
				if (
					node.id.type === TSESTree.AST_NODE_TYPES.Identifier &&
					RESTRICTED_NAMES.has(node.id.name)
				) {
					context.report({
						node: node.id,
						messageId: 'noRestrictedSleepDefinition',
						data: { name: node.id.name },
					});
				}
			},

			NewExpression(node) {
				if (isTestFile) return;
				if (
					node.callee.type !== TSESTree.AST_NODE_TYPES.Identifier ||
					node.callee.name !== 'Promise' ||
					node.arguments.length !== 1
				) {
					return;
				}

				const executor = node.arguments[0];
				if (
					executor.type !== TSESTree.AST_NODE_TYPES.ArrowFunctionExpression &&
					executor.type !== TSESTree.AST_NODE_TYPES.FunctionExpression
				) {
					return;
				}

				if (executor.params.length !== 1) return;
				const resolveParam = executor.params[0];
				if (resolveParam.type !== TSESTree.AST_NODE_TYPES.Identifier) return;

				const resolveName = resolveParam.name;
				let callExpr: TSESTree.CallExpression | undefined;

				if (executor.body.type === TSESTree.AST_NODE_TYPES.CallExpression) {
					callExpr = executor.body;
				} else if (
					executor.body.type === TSESTree.AST_NODE_TYPES.BlockStatement &&
					executor.body.body.length === 1
				) {
					const stmt = executor.body.body[0];
					if (
						stmt.type === TSESTree.AST_NODE_TYPES.ExpressionStatement &&
						stmt.expression.type === TSESTree.AST_NODE_TYPES.CallExpression
					) {
						callExpr = stmt.expression;
					} else if (
						stmt.type === TSESTree.AST_NODE_TYPES.ReturnStatement &&
						stmt.argument?.type === TSESTree.AST_NODE_TYPES.CallExpression
					) {
						callExpr = stmt.argument;
					}
				}

				if (!callExpr) return;
				if (
					callExpr.callee.type !== TSESTree.AST_NODE_TYPES.Identifier ||
					callExpr.callee.name !== 'setTimeout' ||
					callExpr.arguments.length < 1
				) {
					return;
				}

				const firstArg = callExpr.arguments[0];
				const resolvesDirectly =
					firstArg.type === TSESTree.AST_NODE_TYPES.Identifier && firstArg.name === resolveName;
				const resolvesViaThunk =
					(firstArg.type === TSESTree.AST_NODE_TYPES.ArrowFunctionExpression ||
						firstArg.type === TSESTree.AST_NODE_TYPES.FunctionExpression) &&
					firstArg.body.type === TSESTree.AST_NODE_TYPES.CallExpression &&
					firstArg.body.callee.type === TSESTree.AST_NODE_TYPES.Identifier &&
					firstArg.body.callee.name === resolveName;

				if (resolvesDirectly || resolvesViaThunk) {
					context.report({
						node,
						messageId: 'noInlineSleepPromise',
					});
				}
			},
		};
	},
});
