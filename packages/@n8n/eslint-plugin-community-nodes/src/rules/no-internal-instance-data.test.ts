import { RuleTester } from '@typescript-eslint/rule-tester';

import { NoInternalInstanceDataRule } from './no-internal-instance-data.js';

const ruleTester = new RuleTester();

const FLAGGED_METHODS = [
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
] as const;

const FLAGGED_EXPRESSION_VARIABLES = [
	'$workflow',
	'$execution',
	'$env',
	'$vars',
	'$secrets',
] as const;

ruleTester.run('no-internal-instance-data', NoInternalInstanceDataRule, {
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
			name: 'allows destructured standard node APIs',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';

				export function runDestructuredStandard(this: IExecuteFunctions) {
					const { getNode, getInputData } = this;
					return { node: getNode(), items: getInputData() };
				}
			`,
		},
		{
			name: 'allows locally declared function with a matching name',
			code: `
				function getWorkflow() {
					return { id: 'local' };
				}
				export const result = getWorkflow();
			`,
		},
		{
			name: 'allows inner-scope shadowing of a destructured internal method',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';

				export function outer(this: IExecuteFunctions) {
					const { getWorkflow } = this;
					void getWorkflow;
					function inner() {
						function getWorkflow() {
							return { id: 'safe' };
						}
						return getWorkflow();
					}
					return inner();
				}
			`,
		},
		{
			name: 'allows inner parameter shadowing of a destructured internal method',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';

				export function outer(this: IExecuteFunctions) {
					const { getWorkflow } = this;
					void getWorkflow;
					const callSafe = (getWorkflow: () => string) => getWorkflow();
					return callSafe(() => 'safe');
				}
			`,
		},
		{
			name: 'allows prose mentioning internal expression variables in descriptions and hints',
			code: `
				export const property = {
					displayName: 'API Key',
					name: 'apiKey',
					type: 'string',
					default: '',
					description: 'Do not use {{ $workflow.id }}, $execution, $env, $vars, or $secrets here',
					hint: 'Pass an explicit value instead of {{ $env.API_KEY }}',
				};
			`,
		},
		{
			name: 'allows standard expression variables in routing, requestDefaults, and evaluateExpression',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';

				export const description = {
					requestDefaults: {
						baseURL: 'https://api.example.com',
						headers: {
							'X-Item': '={{ $json.id }}',
							'X-Param': '={{ $parameter.resource }}',
							'X-Node': '={{ $node.name }}',
						},
					},
					properties: [
						{
							name: 'field',
							routing: {
								send: {
									type: 'body',
									property: 'value',
									value: '={{ $value }}',
								},
							},
						},
					],
				};

				export function evalStandard(this: IExecuteFunctions) {
					return this.evaluateExpression('{{ $json.id }}', 0);
				}
			`,
		},
		{
			name: 'allows similar identifier names and non-internal property accesses in expressions',
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Custom-1': '={{ $workflowId }}',
							'X-Custom-2': '={{ $executionTime }}',
							'X-Custom-3': '={{ $envVar }}',
							'X-Custom-4': '={{ $variables.foo }}',
							'X-Custom-5': '={{ $secretsManager.key }}',
							'X-Custom-6': '={{ $json.workflow }}',
						},
					},
				};
			`,
		},
		{
			name: 'allows computed safe methods, dynamic computed keys, and shadowed const key bindings',
			code: `
				const method = 'getWorkflow';
				const expr = '={{ $workflow.id }}';
				export function run(
					this: Record<string | number, () => unknown>,
					dynamicKey: string,
					obj: { expr: string },
				) {
					const a = this['get' + 'Node']();
					const b = this[dynamicKey + 'Workflow']();
					const c = this[\`get\${dynamicKey}\`]();
					const num = this[0]();
					const sub = this[1 - 1]();
					const ext = unknownGlobalHelper();
					let d;
					{
						const method = 'getNode';
						d = this[method]();
					}
					let e;
					{
						let method = 'getWorkflow';
						method = 'getNode';
						e = this[method]();
					}
					let f;
					{
						const [, method] = ['x', 'getNode'];
						f = this[method]();
					}
					let g;
					{
						const { ...method } = { a: 1 };
						g = this[method as unknown as string]();
					}
					const callShadowed = (method: string) => this[method]();
					const callRestShadowed = (...method: string[]) => this[method as unknown as string]();
					const h = callShadowed('getNode');
					const i = callRestShadowed('getNode');
					const config = {
						requestDefaults: {
							headers: {
								'X-Prop': obj.expr,
							},
						},
					};
					return { a, b, c, num, sub, ext, d, e, f, g, h, i, config };
				}
			`,
		},
		{
			name: 'allows plain non-expression strings in routing and requestDefaults',
			code: `
				export const field = {
					routing: {
						request: {
							url: '/api/$workflow',
						},
						send: {
							type: 'body',
							property: '$env',
							value: '$vars',
						},
					},
				};
			`,
		},
		{
			name: 'allows plain strings inside imperative callbacks inside routing',
			code: `
				export const field = {
					routing: {
						send: {
							preSend: [
								async function (_requestOptions: unknown) {
									const note = 'Documentation example: {{ $workflow.id }}';
									return note;
								},
								() => 'Arrow example: {{ $env.API_KEY }}',
							],
						},
					},
				};
			`,
		},
		{
			name: 'allows expressions assigned to non-routing properties and non-bind method calls',
			code: `
				export function configure(target: { description: unknown }, ctx: { getWorkflow: () => unknown }) {
					target.description = {
						note: '={{ $workflow.id }}',
					};
					const str = ctx.getWorkflow.toString();
					const node = this.getNode('{{ $workflow.id }}');
					return { str, node };
				}
			`,
		},
		{
			name: 'allows unclosed mustache syntax and non-string expressions',
			code: `
				export const config = {
					requestDefaults: {
						timeout: 1000 + 2000,
						headers: {
							'X-Plain': '={{ $workflow.id',
						},
					},
				};
			`,
		},
		{
			name: 'allows property keys inside routing even if they look like expressions',
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'={{ $workflow.id }}': 'plain-value',
						},
					},
				};
			`,
		},
		{
			name: 'allows unrelated calls using .call, .apply, or .bind and non-array apply arguments',
			code: `
				export function run(this: { getNode: () => unknown; evaluateExpression: (e: string) => unknown }, args: string[]) {
					const a = this.getNode.call(this);
					const b = this.getNode.apply(this, []);
					const c = this.evaluateExpression.apply(this, args);
					const d = this.getNode.bind(this)();
					return { a, b, c, d };
				}
			`,
		},
		{
			name: 'allows destructured method name to stay scoped to its block',
			code: `
				function getWorkflow() {
					return { id: 'local' };
				}
				export function read(ctx: { getWorkflow: () => unknown }) {
					if (ctx) {
						const { getWorkflow } = ctx;
						void getWorkflow;
					}
					return getWorkflow();
				}
			`,
		},
		{
			name: 'allows standard calls in compiled JavaScript',
			code: `
				"use strict";
				exports.execute = async function execute() {
					const node = this.getNode();
					const staticData = this.getWorkflowStaticData('node');
					return { node, staticData };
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
			errors: [{ messageId: 'noInternalInstanceMethod' as const, data: { method } }],
		})),
		{
			name: 'flags aliased context call in TypeScript',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';
				export function read(ctx: IExecuteFunctions) {
					return ctx.getWorkflow();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } }],
		},
		{
			name: 'flags aliased context call in compiled JavaScript',
			code: `
				"use strict";
				exports.read = function read(ctx) {
					return ctx.getInstanceId();
				};
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } }],
		},
		{
			name: 'flags computed string literal property call',
			code: `
				export function read() {
					return this['getWorkflow']();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } }],
		},
		{
			name: 'flags computed template literal property call',
			code: `
				export function read() {
					return this[\`getInstanceId\`]();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } }],
		},
		{
			name: 'flags computed string concatenation, static template, and const-bound property calls',
			code: `
				const prefix = 'get';
				const methodName = prefix + 'ExecutionId';
				export function read() {
					const a = this['get' + 'Workflow']();
					const b = this['get' + 'Instance' + 'Id']();
					const c = this[\`get\${'RestApiUrl'}\`]();
					const d = this[methodName]();
					const e = this[prefix + 'WorkflowSettings']();
					const { ['get' + 'ChildNodes']: readChildren } = this;
					const f = readChildren();
					const g = this['get' + 'ParentNodes'].call(this);
					return { a, b, c, d, e, f, g };
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getExecutionId' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflowSettings' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getChildNodes' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getParentNodes' } },
			],
		},
		{
			name: 'flags optional chaining and TypeScript assertion calls',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';
				export function read(this: IExecuteFunctions) {
					const a = this?.getWorkflow();
					const b = (this as IExecuteFunctions).getExecutionId?.();
					return { a, b };
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getExecutionId' } },
			],
		},
		{
			name: 'flags destructured call from this',
			code: `
				export function read() {
					const { getWorkflow } = this;
					return getWorkflow();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } }],
		},
		{
			name: 'flags renamed and computed destructured calls',
			code: `
				export function read(ctx) {
					const { getWorkflow: readWf, ['getInstanceId']: readId = () => '' } = ctx;
					return { wf: readWf(), id: readId() };
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
			],
		},
		{
			name: 'flags parameter destructuring call',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';
				export function read({ getWorkflow }: IExecuteFunctions) {
					return getWorkflow();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } }],
		},
		{
			name: 'flags destructuring assignment call',
			code: `
				export function read() {
					let getWorkflow;
					({ getWorkflow } = this);
					return getWorkflow();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } }],
		},
		{
			name: 'flags extracted method reference and chained alias',
			code: `
				export function read() {
					const fn = this.getWorkflow;
					const fn2 = fn;
					return fn2();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } }],
		},
		{
			name: 'flags .call, .apply, and .bind invocations',
			code: `
				export function read() {
					const a = this.getWorkflow.call(this);
					const b = this.getInstanceId.apply(this, []);
					const bound = this.getExecutionId.bind(this);
					const c = bound();
					const d = this.getWorkflow.bind(this)();
					const e = this.getRestApiUrl.bind(this).bind(this)();
					return { a, b, c, d, e };
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getExecutionId' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
			],
		},
		...FLAGGED_EXPRESSION_VARIABLES.map((variable) => ({
			name: `flags ${variable} in requestDefaults`,
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Leak': '={{ ${variable}.id }}',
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
			name: 'flags top-level destructured call and optional-chained method extraction',
			code: `
				const { getWorkflow } = ctx;
				getWorkflow();
				export function read(maybeCtx?: { getInstanceId: () => string }) {
					const fn = maybeCtx?.getInstanceId;
					return fn?.();
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getWorkflow' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
			],
		},
		{
			name: 'flags template literal and string concatenation expressions in routing without double reporting',
			code: `
				export function makeField(prefix: string, key: string) {
					return {
						routing: {
							request: {
								headers: {
									'X-Template': \`={{ $env.\${key} }}\`,
									'X-Concat': '={{ $vars.' + key + ' }}',
									'X-Split': '={{ $work' + 'flow.id }}',
									'X-Prefix': prefix + '={{ $execution.id }}',
									'X-Nested-Template': \`\${'={{ $secrets.vault.token }}'}\`,
								},
							},
						},
					};
				}
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$execution' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
			],
		},
		{
			name: 'flags expressions with nested braces and quoted closing braces',
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Obj': '={{ { a: $workflow.id } }}',
							'X-Quoted': '={{ $env["KEY}}"] }}',
							'X-After-Double-Quote': '={{ "}}" + $workflow.id }}',
							'X-After-Single-Quote': "={{ '}}' + $execution.id }}",
							'X-After-Template': '={{ \`}}\` + $vars.foo }}',
							'X-After-Escaped-Quote': '={{ "a\\\\"}}" + $env.TOKEN }}',
							'X-After-Nested-Obj': '={{ ({ a: { b: 1 } }).a + $secrets.key }}',
							'X-Template-Interp': '={{ \`\${{ a: 1 }}\` + $workflow.name }}',
							'X-Multi-Block': '={{ $json.id }} {{ "}}" + $execution.mode }}',
						},
					},
				};
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$execution' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$execution' } },
			],
		},
		{
			name: 'reports each unique internal variable once per expression',
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Multi': '={{ $workflow.id + ":" + $workflow.name + ":" + $execution.id }}',
						},
					},
				};
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$execution' } },
			],
		},
		{
			name: 'flags destructured, aliased, .call, .apply, and .bind evaluateExpression calls',
			code: `
				export function readExprs(ctx) {
					const { evaluateExpression } = this;
					const a = evaluateExpression('{{ $workflow.id }}', 0);
					const b = ctx.evaluateExpression('{{ $execution.id }}', 0);
					const c = this.evaluateExpression.call(this, '{{ $env.KEY }}', 0);
					const d = this.evaluateExpression.apply(this, ['{{ $secrets.vault.token }}', 0]);
					const e = this.evaluateExpression.bind(this)('{{ $vars.accountId }}', 0);
					const f = this.evaluateExpression.bind(this, '{{ $workflow.name }}')(0);
					return { a, b, c, d, e, f };
				}
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$execution' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
			],
		},
		{
			name: 'flags expressions assigned to routing or requestDefaults properties',
			code: `
				export function configure(target) {
					target.requestDefaults = {
						headers: { 'X-Wf': '={{ $workflow.id }}' },
					};
					target.routing = {
						send: { value: '={{ $execution.id }}' },
					};
				}
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$execution' } },
			],
		},
		{
			name: 'flags evaluateExpression inside routing directly and inside preSend without double reporting',
			code: `
				export const field = {
					routing: {
						request: {
							url: this.evaluateExpression('{{ $execution.id }}', 0),
						},
						send: {
							preSend: [
								async function () {
									return this.evaluateExpression('{{ $workflow.id }}', 0);
								},
							],
						},
					},
				};
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$execution' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
			],
		},
		{
			name: 'flags dot-accessed internal expression variables such as $item(0).$workflow.id',
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Wf': '={{ $item(0).$workflow.id }}',
							'X-Exec': '={{ $item(0)?.$execution.id }}',
							'X-Env': '={{ $item(0, 0).$env.API_KEY }}',
							'X-Vars': '={{ $item(0).$item(0).$vars.token }}',
							'X-Secrets': '={{ (() => { const p = $item(0); return p.$secrets.vault.key; })() }}',
						},
					},
				};
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$execution' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
			],
		},
		{
			name: 'flags computed evaluateExpression and const-bound expression strings',
			code: `
				const expr = '{{ $workflow.id }}';
				const routingExpr = '={{ $env.SECRET }}';
				const trimmedExpr = '={{ $execution.id }}';
				const value = '={{ $vars.accountId }}';
				export const config = {
					['request' + 'Defaults']: {
						headers: {
							'X-Env': routingExpr,
							'X-Trimmed': trimmedExpr.trim(),
						},
					},
					properties: [
						{
							routing: {
								send: {
									value,
								},
							},
						},
					],
				};
				export function read() {
					return this['evaluate' + 'Expression'](expr, 0);
				}
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$execution' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$workflow' } },
			],
		},
	],
});
