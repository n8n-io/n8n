import { RuleTester } from '@typescript-eslint/rule-tester';

import { WebhookLifecycleCompleteRule } from './webhook-lifecycle-complete.js';

const ruleTester = new RuleTester();

function createTriggerNode(options: {
	group?: string;
	hasWebhooks?: boolean;
	webhooks?: string;
	webhookMethods?: string | null;
}): string {
	const { group = 'trigger', hasWebhooks = true, webhooks, webhookMethods } = options;
	const webhooksProp = webhooks
		? `webhooks: ${webhooks},`
		: hasWebhooks
			? "webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],"
			: '';
	const methodsProp = webhookMethods === null ? '' : `\n\twebhookMethods = ${webhookMethods};`;

	return `
import type { INodeType, INodeTypeDescription, IHookFunctions } from 'n8n-workflow';

export class TestTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Test Trigger',
		name: 'testTrigger',
		group: ['${group}'],
		version: 1,
		description: 'A test trigger',
		defaults: { name: 'Test Trigger' },
		inputs: [],
		outputs: ['main'],
		${webhooksProp}
		properties: [],
	};${methodsProp}
}`;
}

const completeWebhookMethods = `{
	default: {
		async checkExists(this: IHookFunctions): Promise<boolean> { return true; },
		async create(this: IHookFunctions): Promise<boolean> { return true; },
		async delete(this: IHookFunctions): Promise<boolean> { return true; },
	},
}`;

const restartWebhook =
	"{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: '={{ $nodeId }}', restartWebhook: true }";
const regularWebhook =
	"{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }";
const manualSetupWebhook =
	"{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook', manualSetup: true }";

ruleTester.run('webhook-lifecycle-complete', WebhookLifecycleCompleteRule, {
	valid: [
		{
			name: 'trigger node with all three webhook lifecycle methods',
			code: createTriggerNode({ webhookMethods: completeWebhookMethods }),
		},
		{
			name: 'non-trigger node without webhookMethods',
			code: createTriggerNode({
				group: 'transform',
				hasWebhooks: false,
				webhookMethods: null,
			}),
		},
		{
			name: 'polling trigger without webhooks array and without webhookMethods',
			code: createTriggerNode({ hasWebhooks: false, webhookMethods: null }),
		},
		{
			name: 'non-INodeType class with webhookMethods (should be ignored)',
			code: `
export class RegularClass {
	webhookMethods = {
		default: {
			async checkExists() { return true; },
		},
	};
}`,
		},
		{
			name: 'trigger with multiple webhook groups, all complete',
			code: createTriggerNode({
				webhookMethods: `{
					default: {
						async checkExists() { return true; },
						async create() { return true; },
						async delete() { return true; },
					},
					setup: {
						async checkExists() { return true; },
						async create() { return true; },
						async delete() { return true; },
					},
				}`,
			}),
		},
		{
			name: 'lifecycle methods written with computed literal keys',
			code: createTriggerNode({
				webhookMethods: `{
					default: {
						['checkExists']: async () => true,
						['create']: async () => true,
						[\`delete\`]: async () => true,
					},
				}`,
			}),
		},
		{
			name: 'lifecycle group and methods written with quoted keys',
			code: createTriggerNode({
				webhookMethods: `{
					'default': {
						'checkExists': async () => true,
						'create': async () => true,
						'delete': async () => true,
					},
				}`,
			}),
		},
		{
			name: 'webhook lifecycle defined via arrow functions',
			code: createTriggerNode({
				webhookMethods: `{
					default: {
						checkExists: async () => true,
						create: async () => true,
						delete: async () => true,
					},
				}`,
			}),
		},
		{
			name: 'lifecycle methods returned by calls',
			code: createTriggerNode({
				webhookMethods:
					'{ default: { checkExists: makeCheckExists(), create, delete: removeWebhook.bind(this) } }',
			}),
		},
		// A method handed over as a reference is just as implemented as one
		// written inline.
		{
			name: 'lifecycle methods provided as shorthand references',
			code: createTriggerNode({
				webhookMethods: '{ default: { checkExists, create, delete: removeWebhook } }',
			}),
		},
		{
			name: 'lifecycle methods provided as member references',
			code: createTriggerNode({
				webhookMethods:
					'{ default: { checkExists: hooks.checkExists, create: hooks.create, delete: hooks.delete } }',
			}),
		},
		{
			name: 'lifecycle group composed by spreading another object',
			code: createTriggerNode({ webhookMethods: '{ default: { ...sharedLifecycle } }' }),
		},
		{
			name: 'lifecycle group spreading another object and overriding one method',
			code: createTriggerNode({
				webhookMethods: '{ default: { ...sharedLifecycle, delete: removeWebhook } }',
			}),
		},
		{
			name: 'lifecycle key superseded by a later spread',
			code: createTriggerNode({
				webhookMethods: '{ default: { delete: undefined, ...sharedLifecycle } }',
			}),
		},
		{
			name: 'send-and-wait style node whose only webhooks are restart webhooks',
			code: createTriggerNode({
				group: 'output',
				webhooks: `[${restartWebhook}, ${restartWebhook.replace('POST', 'GET')}]`,
				webhookMethods: null,
			}),
		},
		{
			name: 'restart webhook flag written with a type annotation',
			code: createTriggerNode({
				group: 'output',
				webhooks: `[${restartWebhook.replace('restartWebhook: true', 'restartWebhook: true as const')}]`,
				webhookMethods: null,
			}),
		},
		{
			name: 'trigger whose webhook the user sets up by hand, without webhookMethods',
			code: createTriggerNode({ webhooks: `[${manualSetupWebhook}]`, webhookMethods: null }),
		},
		{
			name: 'manual setup flag written with a type annotation',
			code: createTriggerNode({
				webhooks: `[${manualSetupWebhook.replace('manualSetup: true', 'manualSetup: true as const')}]`,
				webhookMethods: null,
			}),
		},
		{
			name: 'node with a manual setup webhook and a restart webhook, without webhookMethods',
			code: createTriggerNode({
				webhooks: `[${manualSetupWebhook}, ${restartWebhook}]`,
				webhookMethods: null,
			}),
		},
	],
	invalid: [
		{
			name: 'node with a restart webhook and a regular webhook, missing webhookMethods',
			code: createTriggerNode({
				webhooks: `[${restartWebhook}, ${regularWebhook}]`,
				webhookMethods: null,
			}),
			errors: [{ messageId: 'missingWebhookMethods' }],
		},
		{
			name: 'webhook with restartWebhook set to false, missing webhookMethods',
			code: createTriggerNode({
				webhooks: `[${restartWebhook.replace('restartWebhook: true', 'restartWebhook: false')}]`,
				webhookMethods: null,
			}),
			errors: [{ messageId: 'missingWebhookMethods' }],
		},
		{
			name: 'restart webhook that a later spread could override, missing webhookMethods',
			code: createTriggerNode({
				webhooks: '[{ restartWebhook: true, ...sharedWebhook }]',
				webhookMethods: null,
			}),
			errors: [{ messageId: 'missingWebhookMethods' }],
		},
		{
			name: 'webhooks array built by spreading a variable, missing webhookMethods',
			code: createTriggerNode({
				webhooks: '[...sharedWebhooks]',
				webhookMethods: null,
			}),
			errors: [{ messageId: 'missingWebhookMethods' }],
		},
		{
			name: 'node with a manual setup webhook and a regular webhook, missing webhookMethods',
			code: createTriggerNode({
				webhooks: `[${manualSetupWebhook}, ${regularWebhook}]`,
				webhookMethods: null,
			}),
			errors: [{ messageId: 'missingWebhookMethods' }],
		},
		{
			name: 'webhook with manualSetup set to false, missing webhookMethods',
			code: createTriggerNode({
				webhooks: `[${manualSetupWebhook.replace('manualSetup: true', 'manualSetup: false')}]`,
				webhookMethods: null,
			}),
			errors: [{ messageId: 'missingWebhookMethods' }],
		},
		{
			name: 'manual setup flag that is not a literal, missing webhookMethods',
			code: createTriggerNode({
				webhooks: `[${manualSetupWebhook.replace('manualSetup: true', 'manualSetup: isManual')}]`,
				webhookMethods: null,
			}),
			errors: [{ messageId: 'missingWebhookMethods' }],
		},
		{
			name: 'manual setup flag that a later spread could override, missing webhookMethods',
			code: createTriggerNode({
				webhooks: '[{ manualSetup: true, ...sharedWebhook }]',
				webhookMethods: null,
			}),
			errors: [{ messageId: 'missingWebhookMethods' }],
		},
		{
			name: 'manual setup webhook with an incomplete webhookMethods group',
			code: createTriggerNode({
				webhooks: `[${manualSetupWebhook}]`,
				webhookMethods: '{ default: { checkExists, create } }',
			}),
			errors: [
				{ messageId: 'missingLifecycleMethod', data: { group: 'default', missing: '`delete`' } },
			],
		},
		{
			name: 'trigger node missing webhookMethods entirely',
			code: createTriggerNode({ webhookMethods: null }),
			errors: [{ messageId: 'missingWebhookMethods' }],
		},
		{
			name: 'trigger node with empty webhookMethods object (no lifecycle groups)',
			code: createTriggerNode({ webhookMethods: '{}' }),
			errors: [{ messageId: 'emptyWebhookMethods' }],
		},
		{
			name: 'trigger node with empty webhookMethods group (all three missing)',
			code: createTriggerNode({
				webhookMethods: `{
					default: {},
				}`,
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: {
						group: 'default',
						missing: '`checkExists`, `create`, `delete`',
					},
				},
			],
		},
		{
			name: 'trigger node missing only delete',
			code: createTriggerNode({
				webhookMethods: `{
					default: {
						async checkExists() { return true; },
						async create() { return true; },
					},
				}`,
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'default', missing: '`delete`' },
				},
			],
		},
		{
			name: 'trigger node missing checkExists and create',
			code: createTriggerNode({
				webhookMethods: `{
					default: {
						async delete() { return true; },
					},
				}`,
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'default', missing: '`checkExists`, `create`' },
				},
			],
		},
		{
			name: 'non-trigger node with incomplete webhookMethods (still flagged)',
			code: createTriggerNode({
				group: 'transform',
				hasWebhooks: false,
				webhookMethods: `{
					default: {
						async create() { return true; },
					},
				}`,
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'default', missing: '`checkExists`, `delete`' },
				},
			],
		},
		{
			name: 'webhook trigger (detected via webhooks array) missing webhookMethods',
			code: createTriggerNode({
				group: 'transform',
				hasWebhooks: true,
				webhookMethods: null,
			}),
			errors: [{ messageId: 'missingWebhookMethods' }],
		},
		{
			name: 'lifecycle method behind a key only known at runtime',
			code: createTriggerNode({
				webhookMethods: `{
					default: {
						async checkExists() { return true; },
						async create() { return true; },
						[methodName]: async () => true,
					},
				}`,
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'default', missing: '`delete`' },
				},
			],
		},
		{
			name: 'multiple webhook groups each missing methods',
			code: createTriggerNode({
				webhookMethods: `{
					default: {
						async checkExists() { return true; },
					},
					setup: {
						async create() { return true; },
						async delete() { return true; },
					},
				}`,
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'default', missing: '`create`, `delete`' },
				},
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'setup', missing: '`checkExists`' },
				},
			],
		},
		// A key that is present but supplies nothing is still not an implementation.
		{
			name: 'lifecycle method set to void zero',
			code: createTriggerNode({
				webhookMethods: '{ default: { checkExists, create, delete: void 0 } }',
			}),
			errors: [
				{ messageId: 'missingLifecycleMethod', data: { group: 'default', missing: '`delete`' } },
			],
		},
		{
			name: 'lifecycle method set to a nullish placeholder',
			code: createTriggerNode({
				webhookMethods: `{
					default: {
						checkExists,
						create,
						delete: null,
					},
				}`,
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'default', missing: '`delete`' },
				},
			],
		},

		{
			name: 'webhookMethods behind an as-expression, delete missing',
			code: createTriggerNode({
				webhookMethods: '{ default: { checkExists, create } } as IWebhookMethods',
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'default', missing: '`delete`' },
				},
			],
		},
		{
			name: 'lifecycle group behind an as-expression, delete missing',
			code: createTriggerNode({
				webhookMethods: '{ default: { checkExists, create } as IWebhookMethods }',
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'default', missing: '`delete`' },
				},
			],
		},
		{
			name: 'lifecycle method overridden with undefined after a spread',
			code: createTriggerNode({
				webhookMethods: '{ default: { ...sharedLifecycle, delete: undefined } }',
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'default', missing: '`delete`' },
				},
			],
		},
		{
			name: 'lifecycle method set to undefined',
			code: createTriggerNode({
				webhookMethods: `{
					default: {
						checkExists,
						create,
						delete: undefined,
					},
				}`,
			}),
			errors: [
				{
					messageId: 'missingLifecycleMethod',
					data: { group: 'default', missing: '`delete`' },
				},
			],
		},
	],
});
