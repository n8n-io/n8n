import { SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS } from '@n8n/api-types';
import {
	CHAT_NODE_TYPE,
	CHAT_TOOL_NODE_TYPE,
	CHAT_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPE,
	RESPOND_TO_WEBHOOK_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	type IConnections,
	type INode,
	type INodeParameters,
} from 'n8n-workflow';

import {
	buildCallableTriggerPinData,
	checkCallableWorkflowCompatibility,
	findCallableTriggerNode,
	inferCallableTriggerInputSchema,
	isCapturedHttpResponse,
	listCallableTriggerInputFields,
	resolveCallableTriggerOutput,
	shouldCaptureCallableTriggerResponse,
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

		it('picks between other triggers by the order of the supported triggers, not by node order', () => {
			for (const nodes of [
				[scheduleTrigger, webhookTrigger],
				[webhookTrigger, scheduleTrigger],
			]) {
				expect(findCallableTriggerNode({ nodes }, SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS)).toEqual({
					node: webhookTrigger,
					triggerType: 'webhook',
				});
			}
		});

		it('keeps disabled Execute Workflow Triggers in priority lookup while skipping other disabled triggers', () => {
			const disabledExecute = { ...executeTrigger, disabled: true };
			const disabledWebhook = { ...webhookTrigger, disabled: true };

			expect(
				findCallableTriggerNode(
					{ nodes: [disabledExecute, webhookTrigger] },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toEqual({
				node: disabledExecute,
				triggerType: 'executeWorkflow',
			});

			expect(findCallableTriggerNode({ nodes: [disabledExecute] })).toEqual({
				node: disabledExecute,
				triggerType: 'executeWorkflow',
			});

			expect(
				findCallableTriggerNode(
					{ nodes: [disabledExecute, executeTrigger] },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toEqual({
				node: executeTrigger,
				triggerType: 'executeWorkflow',
			});

			expect(
				findCallableTriggerNode(
					{ nodes: [disabledWebhook, chatTrigger] },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toEqual({
				node: chatTrigger,
				triggerType: 'chatTrigger',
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

		it('refuses a Chat Trigger workflow that reaches a Respond to Chat node', () => {
			const respondToChat = makeNode(CHAT_NODE_TYPE, 'Respond to Chat');
			const chatWithResponseNodes = makeNode(CHAT_TRIGGER_NODE_TYPE, 'When chat message received', {
				typeVersion: 1.4,
				parameters: { options: { responseMode: 'responseNodes' } },
			});
			const connections: IConnections = {
				'When chat message received': {
					main: [[{ node: 'Respond to Chat', type: 'main', index: 0 }]],
				},
			};

			expect(
				checkCallableWorkflowCompatibility(
					{ nodes: [chatWithResponseNodes, respondToChat], connections },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBe('incompatible_nodes');

			expect(
				checkCallableWorkflowCompatibility(
					{ nodes: [chatWithResponseNodes, { ...respondToChat, disabled: true }], connections },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBeNull();
		});

		it('refuses a Chat Trigger workflow whose AI Agent has a Chat tool attached', () => {
			const chatWithResponseNodes = makeNode(CHAT_TRIGGER_NODE_TYPE, 'When chat message received', {
				typeVersion: 1.4,
				parameters: { options: { responseMode: 'responseNodes' } },
			});
			const agent = makeNode('@n8n/n8n-nodes-langchain.agent', 'AI Agent');
			const chatTool = makeNode(CHAT_TOOL_NODE_TYPE, 'Ask the user');
			const connections: IConnections = {
				'When chat message received': {
					main: [[{ node: 'AI Agent', type: 'main', index: 0 }]],
				},
				'Ask the user': {
					ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]],
				},
			};

			expect(
				checkCallableWorkflowCompatibility(
					{ nodes: [chatWithResponseNodes, agent, chatTool], connections },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBe('incompatible_nodes');

			expect(
				checkCallableWorkflowCompatibility(
					{ nodes: [chatWithResponseNodes, agent, { ...chatTool, disabled: true }], connections },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBeNull();
		});

		it('refuses a Chat Trigger in responseNodes mode that reaches Respond to Webhook, but allows responseNode mode', () => {
			const respondToWebhook = makeNode(RESPOND_TO_WEBHOOK_NODE_TYPE, 'Respond to Webhook');
			const connections: IConnections = {
				'When chat message received': {
					main: [[{ node: 'Respond to Webhook', type: 'main', index: 0 }]],
				},
			};

			const responseNodesChat = makeNode(CHAT_TRIGGER_NODE_TYPE, 'When chat message received', {
				typeVersion: 1.4,
				parameters: { options: { responseMode: 'responseNodes' } },
			});
			expect(
				checkCallableWorkflowCompatibility(
					{ nodes: [responseNodesChat, respondToWebhook], connections },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBe('incompatible_nodes');

			const responseNodeChat = makeNode(CHAT_TRIGGER_NODE_TYPE, 'When chat message received', {
				typeVersion: 1.4,
				parameters: { options: { responseMode: 'responseNode' } },
			});
			expect(
				checkCallableWorkflowCompatibility(
					{ nodes: [responseNodeChat, respondToWebhook], connections },
					SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS,
				),
			).toBeNull();
		});
	});

	describe('input fields and schemas', () => {
		it('exposes body (any), query, and headers for a Webhook trigger', () => {
			const trigger = { node: webhookTrigger, triggerType: 'webhook' as const };
			expect(listCallableTriggerInputFields(trigger)).toEqual([
				{ name: 'body', type: 'any', description: 'Request body data' },
				{ name: 'query', type: 'object', description: 'Query string parameters' },
				{ name: 'headers', type: 'object', description: 'HTTP headers' },
			]);
			expect(toCallableTriggerInputJsonSchema(trigger)).toEqual({
				type: 'object',
				properties: {
					body: {
						anyOf: [
							{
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
			const schema = inferCallableTriggerInputSchema(trigger);
			expect(schema.safeParse({ body: { a: 1 } }).success).toBe(true);
			expect(schema.safeParse({ body: [{ a: 1 }] }).success).toBe(true);
			expect(schema.safeParse({ body: 'raw text' }).success).toBe(true);
			expect(schema.safeParse({ body: null }).success).toBe(true);
			expect(schema.safeParse({ query: 'not-object' }).success).toBe(false);
		});

		it('extracts Form Trigger fields with version-aware names, sanitized schema keys, and type mapping', () => {
			const trigger = { node: formTrigger, triggerType: 'formTrigger' as const };
			expect(listCallableTriggerInputFields(trigger)).toEqual([
				{ name: 'full_name', type: 'string', label: 'Full Name' },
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
							{ fieldLabel: 'Your  Name', fieldType: 'text' },
							{ fieldLabel: '名前', fieldType: 'text' },
							{ fieldLabel: 'a'.repeat(80), fieldType: 'text' },
						],
					},
				},
			});
			const legacyFields = listCallableTriggerInputFields({
				node: legacyForm,
				triggerType: 'formTrigger',
			});
			expect(legacyFields).toEqual([
				{
					name: expect.stringMatching(/^Your_Name_[0-9a-f]{8}$/),
					type: 'string',
					description: 'Your Name',
					label: 'Your Name',
				},
				{
					name: expect.stringMatching(/^Your_Name_[0-9a-f]{8}$/),
					type: 'string',
					description: 'Your  Name',
					label: 'Your  Name',
				},
				{
					name: expect.stringMatching(/^field_[0-9a-f]{8}$/),
					type: 'string',
					description: '名前',
					label: '名前',
				},
				{
					name: expect.stringMatching(/^a{55}_[0-9a-f]{8}$/),
					type: 'string',
					description: 'a'.repeat(80),
					label: 'a'.repeat(80),
				},
			]);
			expect(new Set(legacyFields.map((field) => field.name)).size).toBe(legacyFields.length);
			for (const field of legacyFields) {
				expect(field.name).toMatch(/^[a-zA-Z0-9_.-]{1,64}$/);
			}
		});

		it('keeps the key of a Form field when a field with a similar label is added', () => {
			const keysOf = (values: INodeParameters[]) =>
				listCallableTriggerInputFields({
					node: makeNode(FORM_TRIGGER_NODE_TYPE, 'Form', {
						typeVersion: 2.3,
						parameters: { formFields: { values } },
					}),
					triggerType: 'formTrigger',
				}).map((field) => field.name);

			const [before] = keysOf([{ fieldLabel: 'Your Name', fieldType: 'text' }]);
			const [after, added] = keysOf([
				{ fieldLabel: 'Your Name', fieldType: 'text' },
				{ fieldLabel: 'Your  Name', fieldType: 'text' },
			]);

			expect(after).toBe(before);
			expect(added).not.toBe(before);
		});

		it('derives fallback and collision Form Trigger keys from the raw label independent of field order', () => {
			const fieldsFor = (values: INodeParameters[]) =>
				listCallableTriggerInputFields({
					node: makeNode(FORM_TRIGGER_NODE_TYPE, 'Form', {
						typeVersion: 2.3,
						parameters: { formFields: { values } },
					}),
					triggerType: 'formTrigger',
				});
			const keyByDescription = (values: INodeParameters[]) =>
				new Map(fieldsFor(values).map((field) => [field.description ?? field.name, field.name]));

			// Non-ASCII labels keep the same key when swapped or when another field is inserted above.
			const originalNonAscii = keyByDescription([
				{ fieldLabel: '名前', fieldType: 'text' },
				{ fieldLabel: '住所', fieldType: 'text' },
			]);
			const swappedNonAscii = keyByDescription([
				{ fieldLabel: '住所', fieldType: 'text' },
				{ fieldLabel: '名前', fieldType: 'text' },
			]);
			const prependedNonAscii = keyByDescription([
				{ fieldLabel: 'メール', fieldType: 'text' },
				{ fieldLabel: '名前', fieldType: 'text' },
				{ fieldLabel: '住所', fieldType: 'text' },
			]);
			expect(swappedNonAscii.get('名前')).toBe(originalNonAscii.get('名前'));
			expect(swappedNonAscii.get('住所')).toBe(originalNonAscii.get('住所'));
			expect(prependedNonAscii.get('名前')).toBe(originalNonAscii.get('名前'));
			expect(prependedNonAscii.get('住所')).toBe(originalNonAscii.get('住所'));
			expect(originalNonAscii.get('名前')).not.toBe(originalNonAscii.get('住所'));

			// Colliding sanitized labels keep the same key when swapped or when a third colliding field is added.
			const colliding = keyByDescription([
				{ fieldLabel: 'Your Name', fieldType: 'text' },
				{ fieldLabel: 'Your  Name', fieldType: 'text' },
			]);
			const swappedColliding = keyByDescription([
				{ fieldLabel: 'Your  Name', fieldType: 'text' },
				{ fieldLabel: 'Your Name', fieldType: 'text' },
			]);
			const extendedColliding = keyByDescription([
				{ fieldLabel: 'Your   Name', fieldType: 'text' },
				{ fieldLabel: 'Your  Name', fieldType: 'text' },
				{ fieldLabel: 'Your Name', fieldType: 'text' },
			]);
			expect(swappedColliding.get('Your Name')).toBe(colliding.get('Your Name'));
			expect(swappedColliding.get('Your  Name')).toBe(colliding.get('Your  Name'));
			expect(extendedColliding.get('Your Name')).toBe(colliding.get('Your Name'));
			expect(extendedColliding.get('Your  Name')).toBe(colliding.get('Your  Name'));

			// Secondary collision: a literal field matching a hashed key still disambiguates order-independently.
			const hashedYourName = colliding.get('Your Name')!;
			const secondaryForward = keyByDescription([
				{ fieldLabel: 'Your Name', fieldType: 'text' },
				{ fieldLabel: 'Your  Name', fieldType: 'text' },
				{ fieldLabel: hashedYourName, fieldType: 'text' },
			]);
			const secondaryReversed = keyByDescription([
				{ fieldLabel: hashedYourName, fieldType: 'text' },
				{ fieldLabel: 'Your  Name', fieldType: 'text' },
				{ fieldLabel: 'Your Name', fieldType: 'text' },
			]);
			expect(new Set(secondaryForward.values()).size).toBe(3);
			expect(secondaryReversed).toEqual(secondaryForward);
			for (const key of secondaryForward.values()) {
				expect(key).toMatch(/^[a-zA-Z0-9_.-]{1,64}$/);
			}

			// Long labels sharing the same 64-character prefix disambiguate within 64 chars regardless of order.
			const longA = 'a'.repeat(80);
			const longB = `${'a'.repeat(80)}b`;
			const longForward = keyByDescription([
				{ fieldLabel: longA, fieldType: 'text' },
				{ fieldLabel: longB, fieldType: 'text' },
			]);
			const longReversed = keyByDescription([
				{ fieldLabel: longB, fieldType: 'text' },
				{ fieldLabel: longA, fieldType: 'text' },
			]);
			expect(longReversed).toEqual(longForward);
			expect(longForward.get(longA)).not.toBe(longForward.get(longB));
			for (const key of longForward.values()) {
				expect(key).toMatch(/^[a-zA-Z0-9_.-]{1,64}$/);
			}
		});

		it('sanitizes reserved object keys on Form Trigger fields so they stay in the MCP schema', () => {
			const reservedKeyForm = makeNode(FORM_TRIGGER_NODE_TYPE, 'Reserved Form', {
				typeVersion: 2.5,
				parameters: {
					formFields: {
						values: [
							{ fieldLabel: '__proto__', fieldName: '__proto__', fieldType: 'text' },
							{ fieldLabel: 'constructor', fieldName: 'constructor', fieldType: 'text' },
							{ fieldLabel: 'prototype', fieldName: 'prototype', fieldType: 'text' },
							{ fieldLabel: 'constructor!', fieldType: 'text' },
						],
					},
				},
			});
			const trigger = { node: reservedKeyForm, triggerType: 'formTrigger' as const };
			const fields = listCallableTriggerInputFields(trigger);
			expect(fields).toEqual([
				{
					name: expect.stringMatching(/^proto_[0-9a-f]{8}$/),
					type: 'string',
					description: '__proto__',
					label: '__proto__',
				},
				{
					name: expect.stringMatching(/^field_[0-9a-f]{8}$/),
					type: 'string',
					description: 'constructor',
					label: 'constructor',
				},
				{
					name: expect.stringMatching(/^field_[0-9a-f]{8}$/),
					type: 'string',
					description: 'prototype',
					label: 'prototype',
				},
				{
					name: expect.stringMatching(/^field_[0-9a-f]{8}$/),
					type: 'string',
					description: 'constructor!',
					label: 'constructor!',
				},
			]);

			const [protoKey, constructorKey, prototypeKey, constructorBangKey] = fields.map(
				(f) => f.name,
			);
			expect(new Set(fields.map((f) => f.name)).size).toBe(4);

			// Reordering reserved-key fields preserves each field's schema key.
			const reorderedReservedForm = makeNode(FORM_TRIGGER_NODE_TYPE, 'Reserved Form Reordered', {
				typeVersion: 2.5,
				parameters: {
					formFields: {
						values: [
							{ fieldLabel: 'constructor!', fieldType: 'text' },
							{ fieldLabel: 'prototype', fieldName: 'prototype', fieldType: 'text' },
							{ fieldLabel: 'constructor', fieldName: 'constructor', fieldType: 'text' },
							{ fieldLabel: '__proto__', fieldName: '__proto__', fieldType: 'text' },
						],
					},
				},
			});
			expect(
				listCallableTriggerInputFields({ node: reorderedReservedForm, triggerType: 'formTrigger' }),
			).toEqual([
				{
					name: constructorBangKey,
					type: 'string',
					description: 'constructor!',
					label: 'constructor!',
				},
				{ name: prototypeKey, type: 'string', description: 'prototype', label: 'prototype' },
				{ name: constructorKey, type: 'string', description: 'constructor', label: 'constructor' },
				{ name: protoKey, type: 'string', description: '__proto__', label: '__proto__' },
			]);

			const jsonSchema = toCallableTriggerInputJsonSchema(trigger);
			expect(Object.keys(jsonSchema.properties ?? {})).toEqual([
				protoKey,
				constructorKey,
				prototypeKey,
				constructorBangKey,
			]);
			expect(
				inferCallableTriggerInputSchema(trigger).safeParse({
					[protoKey]: 'a',
					[constructorKey]: 'b',
					[prototypeKey]: 'c',
					[constructorBangKey]: 'd',
				}),
			).toEqual({
				success: true,
				data: {
					[protoKey]: 'a',
					[constructorKey]: 'b',
					[prototypeKey]: 'c',
					[constructorBangKey]: 'd',
				},
			});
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

		it('exposes required chatInput and optional sessionId for a Chat Trigger', () => {
			const trigger = { node: chatTrigger, triggerType: 'chatTrigger' as const };
			expect(listCallableTriggerInputFields(trigger)).toEqual([
				{
					name: 'chatInput',
					type: 'string',
					description: 'The message to send to the chat workflow',
					required: true,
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
						type: 'string',
						minLength: 1,
						description: 'The message to send to the chat workflow',
					},
					sessionId: {
						type: ['string', 'null'],
						description: 'Optional session ID to continue a conversation',
					},
				},
				required: ['chatInput'],
				additionalProperties: false,
			});
			const schema = inferCallableTriggerInputSchema(trigger);
			expect(schema.safeParse({}).success).toBe(false);
			expect(schema.safeParse({ chatInput: '' }).success).toBe(false);
			expect(schema.safeParse({ chatInput: '   ' }).success).toBe(false);
			expect(schema.safeParse({ chatInput: null }).success).toBe(false);
			expect(schema.safeParse({ chatInput: 'Hello' }).success).toBe(true);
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

		it('advertises an empty non-passthrough Execute Workflow Trigger as closed', () => {
			const trigger = {
				node: makeNode(EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE, 'Subworkflow', {
					typeVersion: 1.1,
					parameters: { inputSource: 'workflowInputs', workflowInputs: { values: [] } },
				}),
				triggerType: 'executeWorkflow' as const,
			};
			expect(listCallableTriggerInputFields(trigger)).toEqual([]);
			expect(toCallableTriggerInputJsonSchema(trigger)).toEqual({
				type: 'object',
				properties: {},
				additionalProperties: false,
			});
		});

		it('advertises an empty passthrough Execute Workflow Trigger as open', () => {
			const trigger = {
				node: makeNode(EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE, 'Subworkflow', {
					typeVersion: 1.1,
					parameters: { inputSource: 'passthrough', workflowInputs: { values: [] } },
				}),
				triggerType: 'executeWorkflow' as const,
			};
			expect(listCallableTriggerInputFields(trigger)).toEqual([]);
			expect(toCallableTriggerInputJsonSchema(trigger)).toEqual({
				type: 'object',
				additionalProperties: true,
			});
		});
	});

	describe('buildCallableTriggerPinData', () => {
		it('builds webhook pinData with headers, params, query, and passes non-object bodies through unchanged', async () => {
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

			const arrayBody = await buildCallableTriggerPinData(
				trigger,
				{ body: [{ id: 1 }, { id: 2 }] },
				{},
			);
			expect(arrayBody.Webhook[0].json.body).toEqual([{ id: 1 }, { id: 2 }]);

			const textBody = await buildCallableTriggerPinData(trigger, { body: 'plain text' }, {});
			expect(textBody.Webhook[0].json.body).toBe('plain text');

			const nullBody = await buildCallableTriggerPinData(trigger, { body: null }, {});
			expect(nullBody.Webhook[0].json.body).toBeNull();

			const emptyBody = await buildCallableTriggerPinData(trigger, { body: undefined }, {});
			expect(emptyBody.Webhook[0].json.body).toEqual({});

			const omittedBody = await buildCallableTriggerPinData(trigger, {}, {});
			expect(omittedBody.Webhook[0].json.body).toEqual({});
		});

		it('builds formTrigger pinData with submittedAt, formMode, hidden defaults, caller values, and reverse-mapped labels', async () => {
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

			const labelForm = makeNode(FORM_TRIGGER_NODE_TYPE, 'Legacy Form', {
				typeVersion: 2.3,
				parameters: {
					formFields: {
						values: [
							{ fieldLabel: 'First Name', fieldType: 'text' },
							{ fieldLabel: 'Lead Source', fieldType: 'hiddenField', fieldValue: 'default-src' },
						],
					},
				},
			});
			const labelTrigger = { node: labelForm, triggerType: 'formTrigger' as const };
			const [firstNameKey, leadSourceKey] = listCallableTriggerInputFields(labelTrigger).map(
				(field) => field.name,
			);
			expect(firstNameKey).toMatch(/^First_Name_[0-9a-f]{8}$/);
			const mapped = await buildCallableTriggerPinData(
				labelTrigger,
				{ [firstNameKey]: 'Ada', [leadSourceKey]: 'override-src' },
				{},
			);
			expect(mapped['Legacy Form']).toEqual([
				{
					json: {
						submittedAt: expect.any(String),
						formMode: 'mcp',
						'First Name': 'Ada',
						'Lead Source': 'override-src',
					},
				},
			]);

			const reservedForm = makeNode(FORM_TRIGGER_NODE_TYPE, 'Reserved Form', {
				typeVersion: 2.5,
				parameters: {
					formFields: {
						values: [{ fieldLabel: '__proto__', fieldName: '__proto__', fieldType: 'text' }],
					},
				},
			});
			const reservedTrigger = { node: reservedForm, triggerType: 'formTrigger' as const };
			const [reservedKey] = listCallableTriggerInputFields(reservedTrigger).map(
				(field) => field.name,
			);
			const reservedMapped = await buildCallableTriggerPinData(
				reservedTrigger,
				{ [reservedKey]: 'safe-value' },
				{},
			);
			const reservedJson = reservedMapped['Reserved Form'][0].json;
			expect(Object.getPrototypeOf(reservedJson)).toBe(Object.prototype);
			expect(Object.prototype.hasOwnProperty.call(reservedJson, '__proto__')).toBe(true);
			expect(Object.getOwnPropertyDescriptor(reservedJson, '__proto__')?.value).toBe('safe-value');

			// Reordering non-ASCII form fields keeps saved keys mapped to their original labels in pinData.
			const nonAsciiForm = makeNode(FORM_TRIGGER_NODE_TYPE, 'JP Form', {
				typeVersion: 2.3,
				parameters: {
					formFields: {
						values: [
							{ fieldLabel: '名前', fieldType: 'text' },
							{ fieldLabel: '住所', fieldType: 'text' },
						],
					},
				},
			});
			const [nameField, addressField] = listCallableTriggerInputFields({
				node: nonAsciiForm,
				triggerType: 'formTrigger',
			});
			const reorderedNonAsciiForm = makeNode(FORM_TRIGGER_NODE_TYPE, 'JP Form', {
				typeVersion: 2.3,
				parameters: {
					formFields: {
						values: [
							{ fieldLabel: 'メール', fieldType: 'text' },
							{ fieldLabel: '住所', fieldType: 'text' },
							{ fieldLabel: '名前', fieldType: 'text' },
						],
					},
				},
			});
			const nonAsciiPinData = await buildCallableTriggerPinData(
				{ node: reorderedNonAsciiForm, triggerType: 'formTrigger' },
				{ [nameField.name]: 'Taro', [addressField.name]: 'Tokyo' },
				{},
			);
			expect(nonAsciiPinData['JP Form'][0].json).toMatchObject({
				名前: 'Taro',
				住所: 'Tokyo',
			});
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

		it('builds scheduleTrigger pinData with workflow timezone, falling back to instance generic timezone', async () => {
			const trigger = { node: scheduleTrigger, triggerType: 'scheduleTrigger' as const };
			const pinData = await buildCallableTriggerPinData(
				trigger,
				{},
				{ settings: { timezone: 'Europe/Berlin' } },
				'Asia/Tokyo',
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

			const defaultFallback = await buildCallableTriggerPinData(
				trigger,
				{},
				{ settings: { timezone: 'DEFAULT' } },
				'Asia/Tokyo',
			);
			expect(defaultFallback['Schedule Trigger'][0].json.Timezone).toMatch(
				/^Asia\/Tokyo \(UTC\+09:00\)$/,
			);

			const missingFallback = await buildCallableTriggerPinData(
				trigger,
				{},
				{},
				'America/New_York',
			);
			expect(missingFallback['Schedule Trigger'][0].json.Timezone).toMatch(
				/^America\/New_York \(UTC[+-]\d{2}:\d{2}\)$/,
			);
		});
	});

	describe('response capture and output resolution', () => {
		it('captures responses for Webhook, and for Form and Chat Trigger in responseNode mode', () => {
			expect(
				shouldCaptureCallableTriggerResponse({ node: webhookTrigger, triggerType: 'webhook' }),
			).toBe(true);
			expect(
				shouldCaptureCallableTriggerResponse({
					node: makeNode(CHAT_TRIGGER_NODE_TYPE, 'Chat', {
						parameters: { options: { responseMode: 'responseNode' } },
					}),
					triggerType: 'chatTrigger',
				}),
			).toBe(true);
			expect(
				shouldCaptureCallableTriggerResponse({ node: chatTrigger, triggerType: 'chatTrigger' }),
			).toBe(false);
			expect(
				shouldCaptureCallableTriggerResponse({
					node: makeNode(FORM_TRIGGER_NODE_TYPE, 'Form', {
						parameters: { responseMode: 'responseNode' },
					}),
					triggerType: 'formTrigger',
				}),
			).toBe(true);
			expect(
				shouldCaptureCallableTriggerResponse({ node: formTrigger, triggerType: 'formTrigger' }),
			).toBe(false);
			expect(
				shouldCaptureCallableTriggerResponse({
					node: scheduleTrigger,
					triggerType: 'scheduleTrigger',
				}),
			).toBe(false);

			expect(isCapturedHttpResponse({ body: { ok: true }, headers: {}, statusCode: 200 })).toBe(
				true,
			);
			expect(isCapturedHttpResponse({})).toBe(false);
		});

		it('returns Respond to Webhook response bodies when captured', () => {
			const trigger = { node: webhookTrigger, triggerType: 'webhook' as const };
			const lastNodeItems = [{ ignored: true }];

			expect(
				resolveCallableTriggerOutput(trigger, lastNodeItems, {
					body: { answer: 42 },
					headers: {},
					statusCode: 200,
				}),
			).toEqual([{ answer: 42 }]);

			expect(
				resolveCallableTriggerOutput(trigger, lastNodeItems, {
					body: [{ id: 1 }, { id: 2 }],
					headers: {},
					statusCode: 200,
				}),
			).toEqual([{ id: 1 }, { id: 2 }]);

			expect(
				resolveCallableTriggerOutput(trigger, lastNodeItems, {
					body: 'Workflow completed',
					headers: {},
					statusCode: 200,
				}),
			).toEqual(['Workflow completed']);

			expect(
				resolveCallableTriggerOutput(trigger, lastNodeItems, {
					body: undefined as unknown as null,
					headers: {},
					statusCode: 204,
				}),
			).toEqual([]);
		});

		it('applies Webhook responseData settings when no Respond to Webhook response was captured', () => {
			const items = [{ id: 1, nested: { label: 'first' } }, { id: 2 }];

			const firstEntry = {
				node: makeNode(WEBHOOK_NODE_TYPE, 'Webhook', {
					parameters: { responseMode: 'lastNode', responseData: 'firstEntryJson' },
				}),
				triggerType: 'webhook' as const,
			};
			expect(resolveCallableTriggerOutput(firstEntry, items)).toEqual([items[0]]);

			const firstEntryProperty = {
				node: makeNode(WEBHOOK_NODE_TYPE, 'Webhook', {
					parameters: {
						responseMode: 'lastNode',
						responseData: 'firstEntryJson',
						options: { responsePropertyName: 'nested.label' },
					},
				}),
				triggerType: 'webhook' as const,
			};
			expect(resolveCallableTriggerOutput(firstEntryProperty, items)).toEqual(['first']);

			// The editor does not save the default Response Data, which is the first item.
			const lastNodeDefault = {
				node: makeNode(WEBHOOK_NODE_TYPE, 'Webhook', {
					parameters: { responseMode: 'lastNode' },
				}),
				triggerType: 'webhook' as const,
			};
			expect(resolveCallableTriggerOutput(lastNodeDefault, items)).toEqual([items[0]]);

			const lastNodeDefaultProperty = {
				node: makeNode(WEBHOOK_NODE_TYPE, 'Webhook', {
					parameters: {
						responseMode: 'lastNode',
						options: { responsePropertyName: 'nested.label' },
					},
				}),
				triggerType: 'webhook' as const,
			};
			expect(resolveCallableTriggerOutput(lastNodeDefaultProperty, items)).toEqual(['first']);

			const allEntries = {
				node: makeNode(WEBHOOK_NODE_TYPE, 'Webhook', {
					parameters: { responseMode: 'lastNode', responseData: 'allEntries' },
				}),
				triggerType: 'webhook' as const,
			};
			expect(resolveCallableTriggerOutput(allEntries, items)).toEqual(items);

			const noData = {
				node: makeNode(WEBHOOK_NODE_TYPE, 'Webhook', {
					parameters: { responseMode: 'lastNode', responseData: 'noData' },
				}),
				triggerType: 'webhook' as const,
			};
			expect(resolveCallableTriggerOutput(noData, items)).toEqual([]);

			const noBodyOption = {
				node: makeNode(WEBHOOK_NODE_TYPE, 'Webhook', {
					parameters: { responseMode: 'onReceived', options: { noResponseBody: true } },
				}),
				triggerType: 'webhook' as const,
			};
			expect(resolveCallableTriggerOutput(noBodyOption, items)).toEqual([]);

			const customOnReceived = {
				node: makeNode(WEBHOOK_NODE_TYPE, 'Webhook', {
					parameters: { responseMode: 'onReceived', options: { responseData: 'Accepted' } },
				}),
				triggerType: 'webhook' as const,
			};
			expect(resolveCallableTriggerOutput(customOnReceived, items)).toEqual(['Accepted']);

			const defaultWebhook = { node: webhookTrigger, triggerType: 'webhook' as const };
			expect(resolveCallableTriggerOutput(defaultWebhook, items)).toEqual(items);
		});
	});
});
