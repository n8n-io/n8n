import { SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS } from '@n8n/api-types';
import {
	CHAT_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	type IConnections,
	type INode,
} from 'n8n-workflow';

import {
	buildCallableTriggerPinData,
	checkCallableWorkflowCompatibility,
	findCallableTriggerNode,
	inferCallableTriggerInputSchema,
	listCallableTriggerInputFields,
	toCallableTriggerInputJsonSchema,
} from '../callable-workflow-triggers';

function makeNode(type: string, name: string, overrides: Partial<INode> = {}): INode {
	return {
		id: `id-${name}`,
		name,
		type,
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		...overrides,
	};
}

const executeTrigger = makeNode(EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE, 'Subworkflow', {
	typeVersion: 1.1,
	parameters: {
		inputSource: 'workflowInputs',
		workflowInputs: {
			values: [
				{ name: 'email', type: 'string' },
				{ name: 'limit', type: 'number' },
			],
		},
	},
});
const webhookTrigger = makeNode(WEBHOOK_NODE_TYPE, 'Webhook', { typeVersion: 2 });
const formTrigger = makeNode(FORM_TRIGGER_NODE_TYPE, 'On form submission', {
	typeVersion: 2.5,
	parameters: {
		formFields: {
			values: [
				{ fieldLabel: 'Full Name', fieldName: 'full_name', fieldType: 'text' },
				{ fieldLabel: 'Age', fieldType: 'number' },
				{ fieldLabel: 'Topics', fieldType: 'checkbox' },
				{ fieldLabel: 'Tags', fieldType: 'dropdown', multiselect: true },
				{ fieldLabel: 'Role', fieldType: 'dropdown', multiselect: false },
				{ fieldLabel: 'Attachment', fieldType: 'file' },
				{ fieldLabel: 'Banner', fieldType: 'html', html: '<p>Hi</p>' },
				{ fieldName: 'source', fieldType: 'hiddenField', fieldValue: 'mcp-form' },
			],
		},
	},
});
const chatTrigger = makeNode(CHAT_TRIGGER_NODE_TYPE, 'When chat message received', {
	typeVersion: 1.4,
});
const scheduleTrigger = makeNode(SCHEDULE_TRIGGER_NODE_TYPE, 'Schedule Trigger', {
	typeVersion: 1.3,
});
const manualTrigger = makeNode(MANUAL_TRIGGER_NODE_TYPE, 'Manual Trigger');
const setNode = makeNode('n8n-nodes-base.set', 'Set');
const formBodyNode = makeNode('n8n-nodes-base.form', 'Next Page');

describe('callable-workflow-triggers', () => {
	describe('findCallableTriggerNode', () => {
		it('accepts only Execute Workflow Trigger by default', () => {
			expect(findCallableTriggerNode({ nodes: [executeTrigger] })).toEqual({
				node: executeTrigger,
				triggerType: 'executeWorkflow',
			});
			expect(findCallableTriggerNode({ nodes: [webhookTrigger] })).toBeNull();
			expect(findCallableTriggerNode({ nodes: [formTrigger] })).toBeNull();
			expect(findCallableTriggerNode({ nodes: [chatTrigger] })).toBeNull();
			expect(findCallableTriggerNode({ nodes: [scheduleTrigger] })).toBeNull();
		});

		it.each([
			['webhook', webhookTrigger, 'webhook'],
			['formTrigger', formTrigger, 'formTrigger'],
			['chatTrigger', chatTrigger, 'chatTrigger'],
			['scheduleTrigger', scheduleTrigger, 'scheduleTrigger'],
			['executeWorkflow', executeTrigger, 'executeWorkflow'],
		] as const)('detects %s when custom MCP triggers are enabled', (_label, node, expectedType) => {
			expect(
				findCallableTriggerNode({ nodes: [node, setNode] }, SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS),
			).toEqual({
				node,
				triggerType: expectedType,
			});
		});

		it('prefers Execute Workflow Trigger over other triggers regardless of node order', () => {
			expect(
				findCallableTriggerNode(
					{ nodes: [scheduleTrigger, webhookTrigger, executeTrigger] },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toEqual({
				node: executeTrigger,
				triggerType: 'executeWorkflow',
			});
		});

		it('skips disabled triggers and falls back to the next enabled supported trigger', () => {
			const disabledExecute = { ...executeTrigger, disabled: true };
			const disabledWebhook = { ...webhookTrigger, disabled: true };

			expect(
				findCallableTriggerNode(
					{ nodes: [disabledExecute, webhookTrigger] },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toEqual({
				node: webhookTrigger,
				triggerType: 'webhook',
			});

			expect(
				findCallableTriggerNode(
					{ nodes: [disabledWebhook] },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBeNull();
		});

		it('returns null for manual and third-party triggers', () => {
			const gmailTrigger = makeNode('n8n-nodes-base.gmailTrigger', 'Gmail Trigger');
			expect(
				findCallableTriggerNode(
					{ nodes: [manualTrigger, gmailTrigger, setNode] },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBeNull();
		});
	});

	describe('checkCallableWorkflowCompatibility', () => {
		it('accepts a Form Trigger workflow without mid-execution Form nodes', () => {
			const connections: IConnections = {
				'On form submission': { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
			};
			expect(
				checkCallableWorkflowCompatibility(
					{ nodes: [formTrigger, setNode], connections },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBeNull();
		});

		it('refuses a Form Trigger workflow that reaches a mid-execution Form node', () => {
			const connections: IConnections = {
				'On form submission': { main: [[{ node: 'Next Page', type: 'main', index: 0 }]] },
			};
			expect(
				checkCallableWorkflowCompatibility(
					{ nodes: [formTrigger, formBodyNode], connections },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBe('incompatible_nodes');
		});

		it('ignores an incompatible body node that is unreachable from the chosen trigger', () => {
			const connections: IConnections = {
				Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
				'Schedule Trigger': { main: [[{ node: 'Next Page', type: 'main', index: 0 }]] },
			};
			expect(
				checkCallableWorkflowCompatibility(
					{ nodes: [webhookTrigger, setNode, scheduleTrigger, formBodyNode], connections },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBeNull();
		});

		it('reports no_supported_trigger when no enabled supported trigger exists', () => {
			expect(
				checkCallableWorkflowCompatibility(
					{ nodes: [manualTrigger, setNode], connections: {} },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBe('no_supported_trigger');
		});
	});

	describe('input fields and schemas', () => {
		it('exposes body, query, and headers for a Webhook trigger', () => {
			const trigger = { node: webhookTrigger, triggerType: 'webhook' as const };
			expect(listCallableTriggerInputFields(trigger)).toEqual([
				{ name: 'body', type: 'object', description: 'Request body data' },
				{ name: 'query', type: 'object', description: 'Query string parameters' },
				{ name: 'headers', type: 'object', description: 'HTTP headers' },
			]);
			expect(toCallableTriggerInputJsonSchema(trigger)).toEqual({
				type: 'object',
				properties: {
					body: {
						anyOf: [
							{
								type: 'object',
								additionalProperties: {},
								description: 'Request body data',
							},
							{ type: 'null' },
						],
						description: 'Request body data',
					},
					query: {
						anyOf: [
							{
								type: 'object',
								additionalProperties: {},
								description: 'Query string parameters',
							},
							{ type: 'null' },
						],
						description: 'Query string parameters',
					},
					headers: {
						anyOf: [
							{
								type: 'object',
								additionalProperties: {},
								description: 'HTTP headers',
							},
							{ type: 'null' },
						],
						description: 'HTTP headers',
					},
				},
				additionalProperties: false,
			});
			expect(inferCallableTriggerInputSchema(trigger).safeParse({ body: { a: 1 } }).success).toBe(
				true,
			);
			expect(
				inferCallableTriggerInputSchema(trigger).safeParse({ body: 'not-object' }).success,
			).toBe(false);
		});

		it('extracts Form Trigger fields with version-aware names and type mapping', () => {
			const trigger = { node: formTrigger, triggerType: 'formTrigger' as const };
			expect(listCallableTriggerInputFields(trigger)).toEqual([
				{ name: 'full_name', type: 'string' },
				{ name: 'Age', type: 'number' },
				{ name: 'Topics', type: 'array' },
				{ name: 'Tags', type: 'array' },
				{ name: 'Role', type: 'string' },
				{ name: 'Attachment', type: 'any' },
				{ name: 'source', type: 'string' },
			]);

			const legacyForm = makeNode(FORM_TRIGGER_NODE_TYPE, 'Legacy Form', {
				typeVersion: 2.3,
				parameters: {
					formFields: {
						values: [
							{ fieldLabel: 'Your Name', fieldName: 'ignored_in_v2_3', fieldType: 'text' },
							{ fieldLabel: 'Your Name', fieldType: 'text' },
						],
					},
				},
			});
			expect(
				listCallableTriggerInputFields({ node: legacyForm, triggerType: 'formTrigger' }),
			).toEqual([{ name: 'Your Name', type: 'string' }]);
		});

		it('handles Form Trigger with empty fields or JSON definition', () => {
			const emptyForm = makeNode(FORM_TRIGGER_NODE_TYPE, 'Empty Form', { typeVersion: 2.5 });
			const emptyTrigger = { node: emptyForm, triggerType: 'formTrigger' as const };
			expect(listCallableTriggerInputFields(emptyTrigger)).toEqual([]);
			expect(toCallableTriggerInputJsonSchema(emptyTrigger)).toEqual({
				type: 'object',
				additionalProperties: true,
			});

			const jsonForm = makeNode(FORM_TRIGGER_NODE_TYPE, 'Json Form', {
				typeVersion: 2.5,
				parameters: {
					defineForm: 'json',
					jsonOutput: JSON.stringify([
						{ fieldLabel: 'Company', fieldType: 'text' },
						{ fieldLabel: 'Seats', fieldType: 'number' },
					]),
				},
			});
			expect(
				listCallableTriggerInputFields({ node: jsonForm, triggerType: 'formTrigger' }),
			).toEqual([
				{ name: 'Company', type: 'string' },
				{ name: 'Seats', type: 'number' },
			]);

			const expressionForm = makeNode(FORM_TRIGGER_NODE_TYPE, 'Expr Form', {
				typeVersion: 2.5,
				parameters: { defineForm: 'json', jsonOutput: '={{ $json.fields }}' },
			});
			expect(
				listCallableTriggerInputFields({ node: expressionForm, triggerType: 'formTrigger' }),
			).toEqual([]);
		});

		it('exposes chatInput and sessionId for a Chat Trigger', () => {
			const trigger = { node: chatTrigger, triggerType: 'chatTrigger' as const };
			expect(listCallableTriggerInputFields(trigger)).toEqual([
				{
					name: 'chatInput',
					type: 'string',
					description: 'The message to send to the chat workflow',
				},
				{
					name: 'sessionId',
					type: 'string',
					description: 'Optional session ID to continue a conversation',
				},
			]);
			expect(toCallableTriggerInputJsonSchema(trigger)).toEqual({
				type: 'object',
				properties: {
					chatInput: {
						type: ['string', 'null'],
						description: 'The message to send to the chat workflow',
					},
					sessionId: {
						type: ['string', 'null'],
						description: 'Optional session ID to continue a conversation',
					},
				},
				additionalProperties: false,
			});
		});

		it('exposes an empty strict object schema for a Schedule Trigger', () => {
			const trigger = { node: scheduleTrigger, triggerType: 'scheduleTrigger' as const };
			expect(listCallableTriggerInputFields(trigger)).toEqual([]);
			expect(toCallableTriggerInputJsonSchema(trigger)).toEqual({
				type: 'object',
				properties: {},
				additionalProperties: false,
			});
			expect(inferCallableTriggerInputSchema(trigger).safeParse({}).success).toBe(true);
			expect(inferCallableTriggerInputSchema(trigger).safeParse(['bad']).success).toBe(false);
		});
	});

	describe('buildCallableTriggerPinData', () => {
		it('builds webhook pinData with headers, params, query, and body defaults', async () => {
			const trigger = { node: webhookTrigger, triggerType: 'webhook' as const };
			const pinData = await buildCallableTriggerPinData(
				trigger,
				{ body: { customerId: 'c-1' }, headers: null },
				{},
			);

			expect(pinData).toEqual({
				Webhook: [
					{
						json: {
							headers: {},
							params: {},
							query: {},
							body: { customerId: 'c-1' },
						},
					},
				],
			});
		});

		it('builds formTrigger pinData with submittedAt, formMode, hidden defaults, and caller values', async () => {
			const trigger = { node: formTrigger, triggerType: 'formTrigger' as const };
			const pinData = await buildCallableTriggerPinData(
				trigger,
				{ full_name: 'Alice', Age: 32, source: undefined },
				{},
			);

			expect(pinData['On form submission']).toEqual([
				{
					json: {
						submittedAt: expect.any(String),
						formMode: 'mcp',
						source: 'mcp-form',
						full_name: 'Alice',
						Age: 32,
					},
				},
			]);

			const overridden = await buildCallableTriggerPinData(
				trigger,
				{ full_name: 'Bob', source: 'custom' },
				{},
			);
			expect(overridden['On form submission'][0].json.source).toBe('custom');
		});

		it('builds chatTrigger pinData with action sendMessage and explicit or generated sessionId', async () => {
			const trigger = { node: chatTrigger, triggerType: 'chatTrigger' as const };

			const withSession = await buildCallableTriggerPinData(
				trigger,
				{ chatInput: 'Hello', sessionId: ' session-42 ' },
				{},
			);
			expect(withSession).toEqual({
				'When chat message received': [
					{
						json: {
							sessionId: 'session-42',
							action: 'sendMessage',
							chatInput: 'Hello',
						},
					},
				],
			});

			const withoutSession = await buildCallableTriggerPinData(
				trigger,
				{ chatInput: 'Hi again' },
				{},
			);
			expect(withoutSession['When chat message received']).toEqual([
				{
					json: {
						sessionId: expect.stringMatching(/^mcp-session-/),
						action: 'sendMessage',
						chatInput: 'Hi again',
					},
				},
			]);
		});

		it('builds scheduleTrigger pinData with timestamp fields in the workflow timezone', async () => {
			const trigger = { node: scheduleTrigger, triggerType: 'scheduleTrigger' as const };
			const pinData = await buildCallableTriggerPinData(
				trigger,
				{},
				{ settings: { timezone: 'Europe/Berlin' } },
			);

			const json = pinData['Schedule Trigger'][0].json;
			expect(json).toEqual({
				timestamp: expect.any(String),
				'Readable date': expect.any(String),
				'Readable time': expect.any(String),
				'Day of week': expect.any(String),
				Year: expect.stringMatching(/^\d{4}$/),
				Month: expect.any(String),
				'Day of month': expect.stringMatching(/^\d{2}$/),
				Hour: expect.stringMatching(/^\d{2}$/),
				Minute: expect.stringMatching(/^\d{2}$/),
				Second: expect.stringMatching(/^\d{2}$/),
				Timezone: expect.stringMatching(/^Europe\/Berlin \(UTC[+-]\d{2}:\d{2}\)$/),
			});
		});
	});
});
