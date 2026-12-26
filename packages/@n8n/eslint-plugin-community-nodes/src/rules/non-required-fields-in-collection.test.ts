import { RuleTester } from '@typescript-eslint/rule-tester';
import type { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { NonRequiredFieldsInCollectionRule } from './non-required-fields-in-collection.js';
import { configs, rules } from '../plugin.js';

const RULE_NAME = 'non-required-fields-in-collection';
const RULE_KEY = `@n8n/community-nodes/${RULE_NAME}`;
const MESSAGE_ID = 'nonRequiredFieldAtTopLevel';

function createNodeCode(
	properties: string,
	{ className = 'TestNode', group = 'input' }: { className?: string; group?: string } = {},
): string {
	return `
		import type { INodeType, INodeTypeDescription } from 'n8n-workflow';

		export class ${className} implements INodeType {
			description: INodeTypeDescription = {
				displayName: 'Test Node',
				name: 'testNode',
				group: ['${group}'],
				version: 1,
				description: 'A test node',
				defaults: { name: 'Test Node' },
				inputs: [],
				outputs: [],
				properties: [
					${properties}
				],
			};
		}
	`;
}

const REQUIRED_FIELD = `
	{
		displayName: 'Email',
		name: 'email',
		type: 'string',
		required: true,
		default: '',
	},
`;

/** The severity a config gives the rule, so a later change to `'off'` fails. */
function severityIn(config: Linter.Config): Linter.RuleEntry | undefined {
	return config.rules?.[RULE_KEY];
}

describe('rule registration', () => {
	it('registers the rule in the plugin rules index', () => {
		expect(Object.keys(rules)).toContain(RULE_NAME);
	});

	it('enables the rule at warn in both recommended configs', () => {
		expect(severityIn(configs.recommended)).toBe('warn');
		expect(severityIn(configs.recommendedWithoutN8nCloudSupport)).toBe('warn');
	});
});

const ruleTester = new RuleTester();

ruleTester.run(RULE_NAME, NonRequiredFieldsInCollectionRule, {
	valid: [
		{
			name: 'class that does not implement INodeType',
			filename: '/tmp/TestNode.node.ts',
			code: `
				export class NotANode {
					description = {
						properties: [{ displayName: 'Timeout', name: 'timeout', type: 'number', default: 5000 }],
					};
				}
			`,
		},
		{
			name: 'non .node.ts file is ignored',
			filename: '/tmp/helper.ts',
			code: createNodeCode(`
				{ displayName: 'Timeout', name: 'timeout', type: 'number', default: 5000 },
			`),
		},
		{
			name: 'node without a static description is skipped',
			filename: '/tmp/TestNode.node.ts',
			code: 'export class TestNode implements INodeType { description = nodeDescription; }',
		},
		{
			name: 'node without an inline properties array is skipped',
			filename: '/tmp/TestNode.node.ts',
			code: `
				import { userFields } from './UserDescription';
				export class TestNode implements INodeType {
					description = { properties: userFields };
				}
			`,
		},
		{
			name: 'required top-level field',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(REQUIRED_FIELD),
		},
		{
			name: 'non-required field inside an Additional Fields collection',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				${REQUIRED_FIELD}
				{
					displayName: 'Additional Fields',
					name: 'additionalFields',
					type: 'collection',
					placeholder: 'Add Field',
					default: {},
					options: [
						{
							displayName: 'Timeout',
							name: 'timeout',
							type: 'number',
							default: 5000,
						},
					],
				},
			`),
		},
		{
			name: 'non-required field inside an Additional Options collection',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				${REQUIRED_FIELD}
				{
					displayName: 'Additional Options',
					name: 'options',
					type: 'collection',
					placeholder: 'Add option',
					default: {},
					options: [
						{
							displayName: 'Timeout',
							name: 'timeout',
							type: 'number',
							default: 5000,
						},
					],
				},
			`),
		},
		{
			name: 'resource and operation selectors stay at the top level',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Resource',
					name: 'resource',
					type: 'options',
					noDataExpression: true,
					options: [{ name: 'User', value: 'user' }],
					default: 'user',
				},
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					noDataExpression: true,
					options: [{ name: 'Get', value: 'get' }],
					default: 'get',
				},
				{
					displayName: 'Authentication',
					name: 'authentication',
					type: 'options',
					options: [{ name: 'Access Token', value: 'accessToken' }],
					default: 'accessToken',
				},
			`),
		},
		{
			name: 'optional Simplify control stays at the top level',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Simplify',
					name: 'simplify',
					type: 'boolean',
					default: true,
				},
			`),
		},
		{
			name: 'explicitly optional Simplify control can default to false',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Simplify Output',
					name: 'simplify',
					type: 'boolean',
					required: false,
					default: false,
				},
			`),
		},
		{
			name: 'optional Simplify control named simple stays at the top level',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Simplify',
					name: 'simple',
					type: 'boolean',
					default: true,
				},
			`),
		},
		{
			name: 'optional Return All and Limit controls stay at the top level',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Return All',
					name: 'returnAll',
					type: 'boolean',
					default: false,
				},
				{
					displayName: 'Limit',
					name: 'limit',
					type: 'number',
					default: 50,
				},
			`),
		},
		{
			name: 'optional mode selector stays at the top level',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'options',
					options: [
						{ name: 'Append', value: 'append' },
						{ name: 'Combine', value: 'combine' },
					],
					default: 'append',
				},
			`),
		},
		{
			name: 'trigger event selectors stay at the top level on trigger nodes',
			filename: '/tmp/TestTrigger.node.ts',
			code: createNodeCode(
				`
				{
					displayName: 'Event',
					name: 'event',
					type: 'options',
					options: [{ name: 'Created', value: 'created' }],
					default: 'created',
				},
				{
					displayName: 'Events',
					name: 'events',
					type: 'multiOptions',
					options: [{ name: 'Updated', value: 'updated' }],
					default: [],
				},
				{
					displayName: 'Trigger On',
					name: 'triggerOn',
					type: 'options',
					options: [{ name: 'Record Created', value: 'recordCreated' }],
					default: 'recordCreated',
				},
			`,
				{ className: 'TestTrigger', group: 'trigger' },
			),
		},
		{
			name: 'trigger event selector stays at the top level on versioned trigger node with trigger group',
			filename: '/tmp/TestTriggerV1.node.ts',
			code: createNodeCode(
				`
				{
					displayName: 'Event',
					name: 'event',
					type: 'options',
					options: [{ name: 'Created', value: 'created' }],
					default: 'created',
				},
			`,
				{ className: 'TestTriggerV1', group: 'trigger' },
			),
		},
		{
			name: 'trigger event selector stays at the top level on versioned polling trigger that spreads baseDescription',
			filename: '/tmp/TestTriggerV2.node.ts',
			code: `
				import type { INodeType, INodeTypeBaseDescription, INodeTypeDescription } from 'n8n-workflow';

				export class TestTriggerV2 implements INodeType {
					description: INodeTypeDescription;

					constructor(baseDescription: INodeTypeBaseDescription) {
						this.description = {
							...baseDescription,
							polling: true,
							properties: [
								{
									displayName: 'Event',
									name: 'event',
									type: 'options',
									options: [{ name: 'Created', value: 'created' }],
									default: 'created',
								},
							],
						};
					}
				}
			`,
		},
		{
			name: 'trigger event selector stays at the top level on versioned trigger with trigger method',
			filename: '/tmp/TestTriggerV3.node.ts',
			code: `
				import type { INodeType, INodeTypeBaseDescription, INodeTypeDescription } from 'n8n-workflow';

				export class TestTriggerV3 implements INodeType {
					description: INodeTypeDescription;

					constructor(baseDescription: INodeTypeBaseDescription) {
						this.description = {
							...baseDescription,
							properties: [
								{
									displayName: 'Event',
									name: 'event',
									type: 'options',
									options: [{ name: 'Created', value: 'created' }],
									default: 'created',
								},
							],
						};
					}

					async trigger() {
						return {};
					}
				}
			`,
		},
		{
			name: 'node settings properties live on the Settings tab and stay exempt',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'API Version',
					name: 'apiVersion',
					type: 'options',
					isNodeSetting: true,
					options: [
						{ name: 'Version 1', value: 'v1' },
						{ name: 'Version 2', value: 'v2' },
					],
					default: 'v1',
				},
			`),
		},
		{
			name: 'container name is not checked',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				${REQUIRED_FIELD}
				{
					displayName: 'Filters',
					name: 'filters',
					type: 'fixedCollection',
					default: {},
					options: [
						{
							displayName: 'Filter',
							name: 'filter',
							values: [
								{
									displayName: 'Timeout',
									name: 'timeout',
									type: 'number',
									default: 5000,
								},
							],
						},
					],
				},
			`),
		},
		{
			name: 'element without a name is skipped',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				${REQUIRED_FIELD}
				{
					displayName: 'Timeout',
					type: 'number',
					default: 5000,
				},
			`),
		},
		{
			name: 'fields that hold no user input',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				${REQUIRED_FIELD}
				{
					displayName: 'This node needs an API key',
					name: 'notice',
					type: 'notice',
					default: '',
				},
				{
					displayName: 'Internal',
					name: 'internal',
					type: 'hidden',
					default: 'v2',
				},
				{
					displayName: 'Credentials',
					name: 'credentials',
					type: 'credentials',
					default: '',
				},
			`),
		},
		{
			name: 'required value that is not a boolean literal',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Timeout',
					name: 'timeout',
					type: 'number',
					required: isTimeoutRequired,
					default: 5000,
				},
			`),
		},
		{
			name: 'spread properties are not analysed',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode('...userFields,'),
		},
	],
	invalid: [
		{
			name: 'top-level field that omits required',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				${REQUIRED_FIELD}
				{
					displayName: 'Timeout',
					name: 'timeout',
					type: 'number',
					default: 5000,
				},
			`),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'timeout' } }],
		},
		{
			name: 'top-level field that sets required to false',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				${REQUIRED_FIELD}
				{
					displayName: 'Timeout',
					name: 'timeout',
					type: 'number',
					required: false,
					default: 5000,
				},
			`),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'timeout' } }],
		},
		{
			name: 'top-level field that omits type',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				${REQUIRED_FIELD}
				{
					displayName: 'Timeout',
					name: 'timeout',
					default: 5000,
				},
			`),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'timeout' } }],
		},
		{
			name: 'optional dropdown is not a collection',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Format',
					name: 'format',
					type: 'options',
					options: [{ name: 'Text', value: 'text' }],
					default: 'text',
				},
			`),
			output: null,
			errors: [{ messageId: MESSAGE_ID, data: { field: 'format' } }],
		},
		{
			name: 'non-boolean field named simplify is not exempt',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Simplify',
					name: 'simplify',
					type: 'string',
					default: '',
				},
			`),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'simplify' } }],
		},
		{
			name: 'non-boolean field named simple is not exempt',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Simple',
					name: 'simple',
					type: 'string',
					default: '',
				},
			`),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'simple' } }],
		},
		{
			name: 'non-boolean field named returnAll is not exempt',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Return All',
					name: 'returnAll',
					type: 'string',
					default: '',
				},
			`),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'returnAll' } }],
		},
		{
			name: 'non-number field named limit is not exempt',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Limit',
					name: 'limit',
					type: 'string',
					default: '',
				},
			`),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'limit' } }],
		},
		{
			name: 'non-options field named mode is not exempt',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'string',
					default: '',
				},
			`),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'mode' } }],
		},
		{
			name: 'event selector on a non-trigger node is not exempt',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Event',
					name: 'event',
					type: 'options',
					options: [{ name: 'Approve', value: 'approve' }],
					default: 'approve',
				},
			`),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'event' } }],
		},
		{
			name: 'non-options event field on a trigger node is not exempt',
			filename: '/tmp/TestTrigger.node.ts',
			code: createNodeCode(
				`
				{
					displayName: 'Event',
					name: 'event',
					type: 'string',
					default: '',
				},
			`,
				{ className: 'TestTrigger', group: 'trigger' },
			),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'event' } }],
		},
		{
			name: 'event selector on a non-trigger node with execute method is not exempt',
			filename: '/tmp/TestNode.node.ts',
			code: `
				import type { INodeType, INodeTypeDescription } from 'n8n-workflow';

				export class TestNode implements INodeType {
					description: INodeTypeDescription = {
						displayName: 'Test Node',
						name: 'testNode',
						group: ['input'],
						version: 1,
						description: 'A test node',
						defaults: { name: 'Test Node' },
						inputs: [],
						outputs: [],
						properties: [
							{
								displayName: 'Event',
								name: 'event',
								type: 'options',
								options: [{ name: 'Approve', value: 'approve' }],
								default: 'approve',
							},
						],
					};

					async execute() {
						return [];
					}
				}
			`,
			errors: [{ messageId: MESSAGE_ID, data: { field: 'event' } }],
		},
		{
			name: 'field with isNodeSetting set to false is not exempt',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'API Version',
					name: 'apiVersion',
					type: 'options',
					isNodeSetting: false,
					options: [{ name: 'v1', value: 'v1' }],
					default: 'v1',
				},
			`),
			errors: [{ messageId: MESSAGE_ID, data: { field: 'apiVersion' } }],
		},
		{
			name: 'required-looking top-level fields without required: true are reported',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				{
					displayName: 'Path',
					name: 'path',
					type: 'string',
					default: '',
				},
				{
					displayName: 'Columns',
					name: 'columns',
					type: 'string',
					default: '',
				},
				{
					displayName: 'Body',
					name: 'body',
					type: 'string',
					default: '',
				},
			`),
			errors: [
				{ messageId: MESSAGE_ID, data: { field: 'path' } },
				{ messageId: MESSAGE_ID, data: { field: 'columns' } },
				{ messageId: MESSAGE_ID, data: { field: 'body' } },
			],
		},
		{
			name: 'each non-required top-level field is reported',
			filename: '/tmp/TestNode.node.ts',
			code: createNodeCode(`
				${REQUIRED_FIELD}
				{
					displayName: 'Timeout',
					name: 'timeout',
					type: 'number',
					default: 5000,
				},
				{
					displayName: 'Include Metadata',
					name: 'includeMetadata',
					type: 'boolean',
					default: true,
				},
			`),
			errors: [
				{ messageId: MESSAGE_ID, data: { field: 'timeout' } },
				{ messageId: MESSAGE_ID, data: { field: 'includeMetadata' } },
			],
		},
	],
});
