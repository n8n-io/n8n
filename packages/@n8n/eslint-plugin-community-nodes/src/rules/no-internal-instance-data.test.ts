import { RuleTester } from '@typescript-eslint/rule-tester';

import { NoInternalInstanceDataRule } from './no-internal-instance-data.js';

const ruleTester = new RuleTester();

const FLAGGED_METHODS = ['getInstanceId', 'getInstanceBaseUrl', 'getRestApiUrl'] as const;

const FLAGGED_EXPRESSION_VARIABLES = ['$env', '$vars', '$secrets'] as const;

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
			name: 'allows workflow and execution metadata handled by no-internal-workflow-data',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';

				export function readWorkflowMetadata(this: IExecuteFunctions) {
					const wf = this.getWorkflow();
					const execId = this.getExecutionId();
					const settings = this.getWorkflowSettings();
					const expr = this.evaluateExpression('{{ $workflow.timezone }}', 0);
					return { wf, execId, settings, expr };
				}

				export const description = {
					requestDefaults: {
						headers: {
							'X-Timezone': '={{ $workflow.timezone }}',
							'Idempotency-Key': '={{ $execution.id }}',
						},
					},
				};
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
				function getInstanceId() {
					return 'local';
				}
				export const result = getInstanceId();
			`,
		},
		{
			name: 'allows inner-scope shadowing of a destructured internal method',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';

				export function outer(this: IExecuteFunctions) {
					const { getInstanceId } = this;
					void getInstanceId;
					function inner() {
						function getInstanceId() {
							return 'safe';
						}
						return getInstanceId();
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
					const { getInstanceId } = this;
					void getInstanceId;
					const callSafe = (getInstanceId: () => string) => getInstanceId();
					return callSafe(() => 'safe');
				}
			`,
		},
		{
			name: 'allows cyclic variable assignments without infinite recursion',
			code: `
				export function cyclic() {
					let a: () => void = () => {};
					let b: () => void = () => {};
					a = b;
					b = a;
					return a();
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
					description: 'Do not use {{ $env.API_KEY }}, $vars, or $secrets here',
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
							'X-Custom-1': '={{ $envVar }}',
							'X-Custom-2': '={{ $variables.foo }}',
							'X-Custom-3': '={{ $secretsManager.key }}',
							'X-Custom-4': '={{ $json.env }}',
						},
					},
				};
			`,
		},
		{
			name: 'allows computed safe methods, dynamic computed keys, and shadowed const key bindings',
			code: `
				const method = 'getInstanceId';
				const expr = '={{ $env.SECRET }}';
				export function run(
					this: Record<string | number, () => unknown>,
					dynamicKey: string,
					obj: { expr: string },
				) {
					const a = this['get' + 'Node']();
					const b = this[dynamicKey + 'InstanceId']();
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
						let method = 'getInstanceId';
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
							url: '/api/$env',
						},
						send: {
							type: 'body',
							property: '$secrets',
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
									const note = 'Documentation example: {{ $env.API_KEY }}';
									return note;
								},
								() => 'Arrow example: {{ $secrets.vault.key }}',
							],
						},
					},
				};
			`,
		},
		{
			name: 'allows expressions assigned to non-routing properties and non-bind method calls',
			code: `
				export function configure(target: { description: unknown }, ctx: { getInstanceId: () => unknown }) {
					target.description = {
						note: '={{ $env.API_KEY }}',
					};
					const str = ctx.getInstanceId.toString();
					const node = this.getNode('{{ $env.API_KEY }}');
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
							'X-Plain': '={{ $env.API_KEY',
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
							'={{ $env.API_KEY }}': 'plain-value',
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
				function getInstanceId() {
					return 'local';
				}
				export function read(ctx: { getInstanceId: () => unknown }) {
					if (ctx) {
						const { getInstanceId } = ctx;
						void getInstanceId;
					}
					return getInstanceId();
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
					return ctx.getInstanceBaseUrl();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceBaseUrl' } }],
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
					return this['getInstanceId']();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } }],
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
				const methodName = prefix + 'RestApiUrl';
				export function read() {
					const a = this['get' + 'Instance' + 'Id']();
					const b = this[\`get\${'RestApiUrl'}\`]();
					const c = this[methodName]();
					const d = this[prefix + 'InstanceBaseUrl']();
					const { ['get' + 'InstanceId']: readId } = this;
					const e = readId();
					const f = this['get' + 'RestApiUrl'].call(this);
					const g = this[('get' + 'InstanceId') as string]();
					return { a, b, c, d, e, f, g };
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceBaseUrl' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
			],
		},
		{
			name: 'flags optional chaining and TypeScript assertion calls',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';
				export function read(this: IExecuteFunctions) {
					const a = this?.getInstanceId();
					const b = (this as IExecuteFunctions).getRestApiUrl?.();
					return { a, b };
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
			],
		},
		{
			name: 'flags destructured call from this',
			code: `
				export function read() {
					const { getInstanceId } = this;
					return getInstanceId();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } }],
		},
		{
			name: 'flags renamed and computed destructured calls',
			code: `
				export function read(ctx) {
					const { getRestApiUrl: readUrl, ['getInstanceId']: readId = () => '' } = ctx;
					return { url: readUrl(), id: readId() };
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
			],
		},
		{
			name: 'flags parameter destructuring call',
			code: `
				import type { IExecuteFunctions } from 'n8n-workflow';
				export function read({ getInstanceId }: IExecuteFunctions) {
					return getInstanceId();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } }],
		},
		{
			name: 'flags destructuring assignment and reassigned variable calls',
			code: `
				export function read() {
					let getInstanceId;
					({ getInstanceId } = this);
					let readUrl;
					readUrl = this.getRestApiUrl;
					return { id: getInstanceId(), url: readUrl() };
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
			],
		},
		{
			name: 'flags extracted method reference and chained alias',
			code: `
				export function read() {
					const fn = this.getInstanceId;
					const fn2 = fn;
					return fn2();
				}
			`,
			errors: [{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } }],
		},
		{
			name: 'flags .call, .apply, and .bind invocations',
			code: `
				export function read() {
					const a = this.getInstanceId.call(this);
					const b = this.getInstanceBaseUrl.apply(this, []);
					const bound = this.getRestApiUrl.bind(this);
					const c = bound();
					const d = this.getInstanceId.bind(this)();
					const e = this.getRestApiUrl.bind(this).bind(this)();
					return { a, b, c, d, e };
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceBaseUrl' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getInstanceId' } },
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
			],
		},
		...FLAGGED_EXPRESSION_VARIABLES.map((variable) => ({
			name: `flags ${variable} in requestDefaults`,
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Leak': '={{ ${variable}.key }}',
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
							value: '={{ ${variable}.key }}',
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
					return this.evaluateExpression('{{ ${variable}.key }}', 0);
				}
			`,
			errors: [{ messageId: 'noInternalExpressionVariable' as const, data: { variable } }],
		})),
		{
			name: 'flags top-level destructured call and optional-chained method extraction',
			code: `
				const { getRestApiUrl } = ctx;
				getRestApiUrl();
				export function read(maybeCtx?: { getInstanceId: () => string }) {
					const fn = maybeCtx?.getInstanceId;
					return fn?.();
				}
			`,
			errors: [
				{ messageId: 'noInternalInstanceMethod', data: { method: 'getRestApiUrl' } },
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
									'X-Split': '={{ $sec' + 'rets.vault.key }}',
									'X-Prefix': prefix + '={{ $env.TOKEN }}',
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
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
			],
		},
		{
			name: 'flags expressions with nested braces, quoted closing braces, and unclosed quotes before another block',
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Obj': '={{ { a: $env.TOKEN } }}',
							'X-Quoted': '={{ $env["KEY}}"] }}',
							'X-After-Double-Quote': '={{ "}}" + $vars.key }}',
							'X-After-Single-Quote': "={{ '}}' + $secrets.key }}",
							'X-After-Template': '={{ \`}}\` + $vars.foo }}',
							'X-After-Escaped-Quote': '={{ "a\\\\"}}" + $env.TOKEN }}',
							'X-After-Nested-Obj': '={{ ({ a: { b: 1 } }).a + $secrets.key }}',
							'X-Unclosed-Quote': '={{ "a }} {{ $env.SECRET }}',
							'X-Multi-Block': '={{ $json.id }} {{ "}}" + $vars.mode }}',
						},
					},
				};
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
			],
		},
		{
			name: 'reports each unique internal variable once per expression',
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Multi': '={{ $env.A + ":" + $env.B + ":" + $secrets.key }}',
						},
					},
				};
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
			],
		},
		{
			name: 'flags destructured, aliased, .call, .apply, and .bind evaluateExpression calls',
			code: `
				export function readExprs(ctx) {
					const { evaluateExpression } = this;
					const a = evaluateExpression('{{ $env.KEY }}', 0);
					const b = ctx.evaluateExpression('{{ $vars.accountId }}', 0);
					const c = this.evaluateExpression.call(this, '{{ $env.KEY }}', 0);
					const d = this.evaluateExpression.apply(this, ['{{ $secrets.vault.token }}', 0]);
					const e = this.evaluateExpression.bind(this)('{{ $vars.accountId }}', 0);
					const f = this.evaluateExpression.bind(this, '{{ $secrets.key }}')(0);
					return { a, b, c, d, e, f };
				}
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
			],
		},
		{
			name: 'flags expressions assigned to routing or requestDefaults properties',
			code: `
				export function configure(target) {
					target.requestDefaults = {
						headers: { 'X-Env': '={{ $env.TOKEN }}' },
					};
					target.routing = {
						send: { value: '={{ $secrets.vault.key }}' },
					};
				}
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
			],
		},
		{
			name: 'flags evaluateExpression inside routing directly and inside preSend without double reporting',
			code: `
				export const field = {
					routing: {
						request: {
							url: this.evaluateExpression('{{ $env.API_URL }}', 0),
						},
						send: {
							preSend: [
								async function () {
									return this.evaluateExpression('{{ $secrets.vault.token }}', 0);
								},
							],
						},
					},
				};
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
			],
		},
		{
			name: 'flags dot-accessed internal expression variables such as $item(0).$env.API_KEY',
			code: `
				export const config = {
					requestDefaults: {
						headers: {
							'X-Env': '={{ $item(0, 0).$env.API_KEY }}',
							'X-Vars': '={{ $item(0).$item(0).$vars.token }}',
							'X-Secrets': '={{ (() => { const p = $item(0); return p.$secrets.vault.key; })() }}',
						},
					},
				};
			`,
			errors: [
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
			],
		},
		{
			name: 'flags computed evaluateExpression and const-bound expression strings',
			code: `
				const expr = '{{ $env.KEY }}';
				const routingExpr = '={{ $env.SECRET }}';
				const trimmedExpr = '={{ $secrets.key }}';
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
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$secrets' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$vars' } },
				{ messageId: 'noInternalExpressionVariable', data: { variable: '$env' } },
			],
		},
	],
});
