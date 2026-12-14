import { createInternalDataVisitors, createRule } from '../utils/index.js';

/**
 * Execution context methods that expose n8n instance identity or internal URLs.
 */
const INTERNAL_INSTANCE_METHODS = new Set(['getInstanceId', 'getInstanceBaseUrl', 'getRestApiUrl']);

/**
 * Expression variables that expose host environment variables or secrets.
 */
const INTERNAL_INSTANCE_EXPRESSION_VARIABLES = new Set(['$env', '$vars', '$secrets']);

export const NoInternalInstanceDataRule = createRule({
	name: 'no-internal-instance-data',
	meta: {
		type: 'problem',
		docs: {
			description:
				'Disallow accessing internal n8n instance identity or environment secrets in community nodes',
		},
		messages: {
			noInternalInstanceMethod:
				"Calling '{{ method }}()' is not allowed in community nodes. Community nodes must not access internal n8n instance identity or URLs.",
			noInternalExpressionVariable:
				"Accessing '{{ variable }}' in expressions is not allowed in community nodes. Community nodes must not read environment variables or secrets.",
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		return createInternalDataVisitors(context, {
			methods: INTERNAL_INSTANCE_METHODS,
			expressionVariables: INTERNAL_INSTANCE_EXPRESSION_VARIABLES,
			reportMethod(node, method) {
				context.report({
					node,
					messageId: 'noInternalInstanceMethod',
					data: { method },
				});
			},
			reportExpressionVariable(node, variable) {
				context.report({
					node,
					messageId: 'noInternalExpressionVariable',
					data: { variable },
				});
			},
		});
	},
});
