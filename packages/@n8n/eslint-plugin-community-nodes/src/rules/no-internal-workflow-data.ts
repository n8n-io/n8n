import { createInternalDataVisitors, createRule } from '../utils/index.js';

/**
 * Execution context methods that expose n8n workflow, execution, or graph metadata.
 */
const INTERNAL_WORKFLOW_METHODS = new Set([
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

/**
 * Expression variables that expose workflow or execution metadata.
 */
const INTERNAL_WORKFLOW_EXPRESSION_VARIABLES = new Set(['$workflow', '$execution']);

export const NoInternalWorkflowDataRule = createRule({
	name: 'no-internal-workflow-data',
	meta: {
		type: 'suggestion',
		docs: {
			description:
				'Warn when accessing internal n8n workflow, execution, or graph metadata in community nodes',
		},
		messages: {
			noInternalWorkflowMethod:
				"Avoid calling '{{ method }}()' in community nodes. Community nodes should not expose internal n8n workflow, execution, or graph metadata to external services.",
			noInternalExpressionVariable:
				"Avoid accessing '{{ variable }}' in expressions in community nodes. Community nodes should not expose internal workflow or execution metadata to external services.",
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		return createInternalDataVisitors(context, {
			methods: INTERNAL_WORKFLOW_METHODS,
			expressionVariables: INTERNAL_WORKFLOW_EXPRESSION_VARIABLES,
			reportMethod(node, method) {
				context.report({
					node,
					messageId: 'noInternalWorkflowMethod',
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
