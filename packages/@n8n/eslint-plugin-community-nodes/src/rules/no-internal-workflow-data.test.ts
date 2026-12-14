import { RuleTester } from '@typescript-eslint/rule-tester';

import { NoInternalWorkflowDataRule } from './no-internal-workflow-data.js';

const ruleTester = new RuleTester();

const FLAGGED_METHODS = [
	'getWorkflow',
	'getWorkflowSettings',
	'getExecutionId',
	'getWorkflowDataProxy',
	'getKnownNodeTypes',
	'getChildNodes',
	'getParentNodes',
	'getChatTrigger',
	'getWorkflowNodeContext',
] as const;

const FLAGGED_EXPRESSION_VARIABLES = ['$workflow', '$execution'] as const;

ruleTester.run('no-internal-workflow-data', NoInternalWorkflowDataRule, {
	valid: [
		{
			name: 'allows standard node execution context APIs',
			code: `
				import type { IExecuteFunctions, IWebhookFunctions } from 'n8n-workflow';

				export async function runStandardApis(this: IExecuteFunctions & IWebhookFunctions) {
					const node = this.getNode();
					const staticData = this.getWorkflowStaticData('node');
					const webhookUrl = this.getNodeWebhookUrl('default');
					const timezone = this.getTimezone();
					const mode = this.getMode();
					const activationMode = this.getActivationMode();
					const credentials = await this.getCredentials('myApi');
					const resource = this.getNodeParameter('resource', 0);
					const items = this.getInputData();
					return { node, staticData, webhookUrl, timezone, mode, activationMode, credentials, resource, items };
				}
			`,
		},
		{
			name: 'allows instance identity and secrets handled by no-internal-instance-data',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';

				export function readInstanceData(this: IExecuteFunctions) {
					const instanceId = this.getInstanceId();
					const baseUrl = this.getInstanceBaseUrl();
					const restUrl = this.getRestApiUrl();
					const envVal = this.evaluateExpression('{{ $env.KEY }}', 0);
					return { instanceId, baseUrl, restUrl, envVal };
				}

				export const description = {
					requestDefaults: {
						headers: {
							'X-Env': '={{ $env.KEY }}',
							'X-Vars': '={{ $vars.accountId }}',
							'X-Secrets': '={{ $secrets.vault.token }}',
						},
					},
				};
			`,
		},
		{
			name: 'allows locally declared function and inner-scope shadowing',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';

				function getWorkflow() {
					return { id: 'local' };
				}
				export const result = getWorkflow();

				export function outer(this: IExecuteFunctions) {
					const { getWorkflow: wf } = this;
					void wf;
					function inner() {
						function wf() {
							return { id: 'safe' };
						}
						return wf();
					}
					return inner();
				}
			`,
		},
		{
			name: 'allows prose in descriptions and hints, plain strings, and similar identifiers',
			code: `
				export const property = {
					displayName: 'Webhook Label',
					name: 'label',
					type: 'string',
					default: '',
					description: 'Avoid referencing {{ $workflow.id }} or {{ $execution.id }} here',
					hint: 'Use a plain label instead of $workflow.name',
					routing: {
						request: {
							url: '/api/$workflow',
							headers: {
								'X-Custom-1': '={{ $workflowId }}',
								'X-Custom-2': '={{ $executionTime }}',
								'X-Custom-3': '={{ $json.workflow }}',
							},
						},
					},
				};
			`,
		},
	],
	invalid: [
		...FLAGGED_METHODS.map((method) => ({
			name: `flags direct this.${method}() call`,
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';
				export function read(this: IExecuteFunctions) {
					return this.${method}();
				}
			`,
			errors: [{ messageId: 'noInternalWorkflowMethod' as const, data: { method } }],
		})),
		{
			name: 'flags aliased, computed, destructured, and bound calls across TypeScript and compiled JS',
			code: `
				const prefix = 'get';
				const methodName = prefix + 'ExecutionId';
				export function read(ctx) {
					const a = ctx.getWorkflow();
					const b = this['get' + 'Workflow']();
					const c = this[methodName]();
					const { ['get' + 'ChildNodes']: readChildren } = this;
					const d = readChildren();
					const e = this.getParentNodes.bind(this)();
					return { a, b, c, d, e };
				}
			`,
			errors: [
				{ messageId: 'noInternalWorkflowMethod', data: { method: 'getWorkflow' } },
				{ messageId: 'noInternalWorkflowMethod', data: { method: 'getWorkflow' } },
				{ messageId: 'noInternalWorkflowMethod', data: { method: 'getExecutionId' } },
				{ messageId: 'noInternalWorkflowMethod', data: { method: 'getChildNodes' } },
				{ messageId: 'noInternalWorkflowMethod', data: { method: 'getParentNodes' } },
			],
		},
		...FLAGGED_EXPRESSION_VARIABLES.map((variable) => ({
			name: `flags ${variable} in requestDefaults`,
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Meta': '={{ ${variable}.id }}',
						},
					},
				};
			`,
			errors: [{ messageId: 'noInternalExpressionVariable' as const, data: { variable } }],
		})),
		...FLAGGED_EXPRESSION_VARIABLES.map((variable) => ({
			name: `flags ${variable} in routing`,
			code: `
				export const field = {
					routing: {
						send: {
							type: 'body',
							property: 'meta',
							value: '={{ ${variable}.id }}',
						},
					},
				};
			`,
			errors: [{ messageId: 'noInternalExpressionVariable' as const, data: { variable } }],
		})),
		...FLAGGED_EXPRESSION_VARIABLES.map((variable) => ({
			name: `flags ${variable} in evaluateExpression`,
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';
				export function readExpr(this: IExecuteFunctions) {
					return this.evaluateExpression('{{ ${variable}.id }}', 0);
				}
			`,
			errors: [{ messageId: 'noInternalExpressionVariable' as const, data: { variable } }],
		})),
		{
			name: 'flags dot-accessed expressions and unclosed-quote mustache blocks',
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Wf': '={{ $item(0).$workflow.id }}',
							'X-Exec': '={{ $item(0)?.$execution.id }}',
							'X-Unclosed-Quote': '={{ "a }} {{ $workflow.id }}',
						},
					},
				};
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$execution' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
			],
		},
	],
});
