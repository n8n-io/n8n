import { mockInstance } from '@n8n/backend-test-utils';
import type { CredentialsFinderService } from '@n8n/backend-services';
import { User } from '@n8n/db';
import type { CredentialsEntity } from '@n8n/db';
import type {
	INode,
	INodeCredentials,
	INodeParameters,
	INodeType,
	INodeTypes,
	ICredentialDataDecryptedObject,
} from 'n8n-workflow';
import {
	CHAT_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { CredentialsService } from '@/credentials/credentials.service';

import { getTriggerDetails, getWebhookDetails } from '../tools/webhook-utils';

const mockCredentialsService = (
	impl: (id: string) => ICredentialDataDecryptedObject | Promise<ICredentialDataDecryptedObject>,
): CredentialsService =>
	mockInstance(CredentialsService, {
		async decrypt(credential: CredentialsEntity) {
			return await impl(credential.id);
		},
	});

const credentialsFinderService = mock<CredentialsFinderService>();

beforeEach(() => {
	credentialsFinderService.findCredentialForUser.mockReset();
	credentialsFinderService.findCredentialForUser.mockImplementation(async (id) =>
		mock<CredentialsEntity>({ id }),
	);
});

const createWebhookNode = (
	overrides: Partial<INode> & { parameters?: INodeParameters; credentials?: INodeCredentials } = {},
): INode => {
	const base: INode = {
		id: '1',
		name: 'Webhook',
		type: WEBHOOK_NODE_TYPE,
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
	};
	return { ...base, ...overrides };
};

const createUser = (overrides: Partial<User> = {}): User => {
	const u = new User();
	u.id = 'user-id';
	Object.assign(u, overrides);
	return u;
};

// Mirrors the Webhook node type, whose webhook description sets a static `isFullPath: true`
const nodeTypes = mock<INodeTypes>();
nodeTypes.getByNameAndVersion.mockReturnValue(
	mock<INodeType>({
		description: {
			webhooks: [
				{
					name: 'default',
					httpMethod: '={{$parameter["httpMethod"] || "GET"}}',
					isFullPath: true,
					responseMode: '={{$parameter["responseMode"]}}',
					path: '={{$parameter["path"]}}',
				},
			],
		},
	}),
);

describe('getWebhookDetails', () => {
	const user = createUser();
	const baseUrl = 'https://example.com';
	const workflowId = 'wf-1';
	const endpoints = { webhook: 'webhook', webhookTest: 'webhook-test' };

	it('returns the URL without the webhookId segment for a standard webhook node', async () => {
		// Real webhook nodes always carry a webhookId; the URL must not include it (MCP-49)
		const node = createWebhookNode({
			webhookId: '3dd18038-ce87-4004-a6e8-5d4a3216066d',
			parameters: { path: 'codex-basic-webhook-test', httpMethod: 'POST' },
		});
		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toContain('Production URL: https://example.com/webhook/codex-basic-webhook-test');
		expect(res).toContain('Test URL: https://example.com/webhook-test/codex-basic-webhook-test');
		expect(res).not.toContain('3dd18038-ce87-4004-a6e8-5d4a3216066d');
	});

	it('describes a basic webhook without auth', async () => {
		const node = createWebhookNode({
			name: 'My Webhook',
			parameters: { path: 'hook', httpMethod: 'POST' },
		});
		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toContain('Node name: My Webhook');
		expect(res).toContain('Production URL: https://example.com/webhook/wf-1/my%20webhook/hook');
		expect(res).toContain('Test URL: https://example.com/webhook-test/wf-1/my%20webhook/hook');
		expect(res).toContain('HTTP Method: POST');
		expect(res).toContain('respond immediately');
		expect(res).toContain('No credentials required');
	});

	it('uses test url when workflow is inactive', async () => {
		const node = createWebhookNode({ parameters: { path: 'test' } });
		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toContain('Production URL: https://example.com/webhook/wf-1/webhook/test');
		expect(res).toContain('Test URL: https://example.com/webhook-test/wf-1/webhook/test');
	});

	it('uses a separate test base URL when provided', async () => {
		const node = createWebhookNode({ parameters: { path: 'hook' } });
		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
			'https://editor.example.com',
		);
		expect(res).toContain('Production URL: https://example.com/webhook/wf-1/webhook/hook');
		expect(res).toContain('Test URL: https://editor.example.com/webhook-test/wf-1/webhook/hook');
	});

	it('describes basicAuth requirement', async () => {
		const node = createWebhookNode({ parameters: { authentication: 'basicAuth', path: 'a' } });
		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toContain('basic authentication');
	});

	it('describes headerAuth with header name', async () => {
		const node = createWebhookNode({
			parameters: { authentication: 'headerAuth', path: 'a' },
			credentials: { httpHeaderAuth: { id: 'cred-1', name: 'HeaderAuth' } },
		});
		const credsService = mockCredentialsService((id) => {
			expect(id).toBe('cred-1');
			return { name: 'X-API-Key', value: 'secret' };
		});
		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			credsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toContain('requires a header with name "X-API-Key"');
		expect(credentialsFinderService.findCredentialForUser).toHaveBeenCalledWith('cred-1', user, [
			'credential:read',
			'credential:update',
		]);
	});

	it('still describes a headerAuth webhook when the user cannot edit the credential', async () => {
		const node = createWebhookNode({
			name: 'Secured Webhook',
			parameters: { authentication: 'headerAuth', path: 'secured', httpMethod: 'POST' },
			credentials: { httpHeaderAuth: { id: 'cred-unreadable', name: 'HeaderAuth' } },
		});
		credentialsFinderService.findCredentialForUser.mockResolvedValue(null);
		const credsService = mockCredentialsService(() => ({ name: 'X-Hidden-Header' }));

		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			credsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);

		expect(res).toContain('Node name: Secured Webhook');
		expect(res).toContain(
			'Production URL: https://example.com/webhook/wf-1/secured%20webhook/secured',
		);
		expect(res).toContain('HTTP Method: POST');
		expect(res).toContain('requires header authentication');
		expect(res).not.toContain('X-Hidden-Header');
		expect(res).not.toContain('No credentials required');
	});

	it('keeps the jwtAuth requirement when the credential cannot be decrypted', async () => {
		const node = createWebhookNode({
			parameters: { authentication: 'jwtAuth', path: 'a' },
			credentials: { jwtAuth: { id: 'cred-unreadable', name: 'JwtAuth' } },
		});
		const credsService = mockCredentialsService(() => {
			throw new Error('Credential could not be decrypted');
		});

		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			credsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);

		expect(res).toContain('requires JWT authentication');
		expect(res).not.toContain('No credentials required');
	});

	it('describes jwtAuth with shared secret', async () => {
		const node = createWebhookNode({
			parameters: { authentication: 'jwtAuth', path: 'a' },
			credentials: { jwtAuth: { id: 'cred-2', name: 'JwtAuth' } },
		});
		const credsService = mockCredentialsService((id) => {
			expect(id).toBe('cred-2');
			return { secret: 'super-secret', keyType: 'passphrase' };
		});
		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			credsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toContain('requires a JWT secret');
	});

	it('describes jwtAuth with PEM keys', async () => {
		const node = createWebhookNode({
			parameters: { authentication: 'jwtAuth', path: 'a' },
			credentials: { jwtAuth: { id: 'cred-3', name: 'JwtAuth' } },
		});
		const credsService = mockCredentialsService((id) => {
			expect(id).toBe('cred-3');
			return { keyType: 'pemKey', privateKey: 'priv', publicKey: 'pub' };
		});
		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			credsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toContain('requires JWT private and public keys');
	});

	it('degrades gracefully when a draft webhook node was persisted without a parameters key', async () => {
		// Regression (ADO-5355): drafts can hold skeleton nodes with no `parameters`
		// key at all; reading them must not crash get_workflow_details.
		const node = createWebhookNode({ webhookId: '3dd18038-ce87-4004-a6e8-5d4a3216066d' });
		delete (node as Partial<INode>).parameters;

		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);

		expect(res).toContain('Node name: Webhook');
		// Without a path parameter the URL falls back to the node's webhookId
		expect(res).toContain(
			'Production URL: https://example.com/webhook/3dd18038-ce87-4004-a6e8-5d4a3216066d',
		);
		expect(res).toContain(
			'Test URL: https://example.com/webhook-test/3dd18038-ce87-4004-a6e8-5d4a3216066d',
		);
		expect(res).toContain('HTTP Method: GET');
		expect(res).toContain('respond immediately');
		expect(res).toContain('No credentials required');
	});

	it('describes responseNode response mode', async () => {
		const node = createWebhookNode({ parameters: { responseMode: 'responseNode' } });
		const res = await getWebhookDetails(
			user,
			[node],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toContain('respond using "Respond to Webhook" node');
	});

	it('describes lastNode response mode variants', async () => {
		const nodeAll = createWebhookNode({
			parameters: { responseMode: 'lastNode', responseData: 'allEntries' },
		});
		const resAll = await getWebhookDetails(
			user,
			[nodeAll],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(resAll).toContain('Returns all the entries of the last node');

		const nodeBin = createWebhookNode({
			parameters: { responseMode: 'lastNode', responseData: 'firstEntryBinary' },
		});
		const resBin = await getWebhookDetails(
			user,
			[nodeBin],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(resBin).toContain('Returns the binary data of the first entry of the last node');

		const nodeNo = createWebhookNode({
			parameters: { responseMode: 'lastNode', responseData: 'noData' },
		});
		const resNo = await getWebhookDetails(
			user,
			[nodeNo],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(resNo).toContain('Returns without a body');

		const nodeDefault = createWebhookNode({ parameters: { responseMode: 'lastNode' } });
		const resDefault = await getWebhookDetails(
			user,
			[nodeDefault],
			baseUrl,
			mockCredentialsService(() => ({})),
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(resDefault).toContain('Returns the JSON data of the first entry of the last node');
	});
});

describe('getTriggerDetails', () => {
	const user = createUser();
	const baseUrl = 'https://example.com';
	const workflowId = 'wf-1';
	const endpoints = { webhook: 'webhook', webhookTest: 'webhook-test' };
	const credentialsService = mockCredentialsService(() => ({}));

	const createTriggerNode = (overrides: Partial<INode> = {}): INode => ({
		id: '1',
		name: 'Gmail Trigger',
		type: 'n8n-nodes-base.gmailTrigger',
		typeVersion: 1.4,
		position: [0, 0],
		parameters: {},
		...overrides,
	});

	it('reports manual-only when the workflow has no triggers at all', async () => {
		const res = await getTriggerDetails(
			user,
			[],
			[],
			baseUrl,
			credentialsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toBe(
			'This workflow has no production triggers (Schedule, Webhook, Form, Chat, or "When Executed by Another Workflow"). It can only be executed in manual mode.',
		);
	});

	it('reports manual-only when the workflow has only a manual trigger', async () => {
		const manualTrigger = createTriggerNode({
			name: 'When clicking Execute workflow',
			type: MANUAL_TRIGGER_NODE_TYPE,
		});
		const res = await getTriggerDetails(
			user,
			[manualTrigger],
			[],
			baseUrl,
			credentialsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toBe(
			'This workflow has no production triggers (Schedule, Webhook, Form, Chat, or "When Executed by Another Workflow"). It can only be executed in manual mode.',
		);
	});

	it('clarifies when the workflow has triggers that MCP cannot execute directly', async () => {
		const res = await getTriggerDetails(
			user,
			[],
			[createTriggerNode()],
			baseUrl,
			credentialsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);
		expect(res).toContain('not supported for direct execution through MCP: Gmail Trigger');
		expect(res).toContain('cannot be executed through MCP');
		expect(res).not.toContain('no production triggers');
		expect(res).not.toContain('manual mode');
	});

	it('does not crash when trigger nodes were persisted without a parameters key', async () => {
		// Regression (ADO-5355): same skeleton-node shape as the webhook case, for
		// the form trigger branch that reads parameters.formFields.
		const webhook = createWebhookNode();
		delete (webhook as Partial<INode>).parameters;
		const form = createTriggerNode({ name: 'Form Trigger', type: FORM_TRIGGER_NODE_TYPE });
		delete (form as Partial<INode>).parameters;

		const res = await getTriggerDetails(
			user,
			[webhook, form],
			[],
			baseUrl,
			credentialsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);

		expect(res).toContain('Node name: Webhook');
		expect(res).toContain('Node name: Form Trigger');
		expect(res).toContain('Form fields: "N/A"');
	});

	it('documents triggerNodeName and the execute_workflow payload for each trigger type', async () => {
		const webhook = createWebhookNode({ name: 'Webhook' });
		const chat = createTriggerNode({
			name: 'Chat Trigger',
			type: CHAT_TRIGGER_NODE_TYPE,
		});
		const form = createTriggerNode({
			name: 'Form Trigger',
			type: FORM_TRIGGER_NODE_TYPE,
			parameters: { formFields: { values: [{ fieldLabel: 'email' }] } },
		});
		const schedule = createTriggerNode({
			name: 'Schedule Trigger',
			type: SCHEDULE_TRIGGER_NODE_TYPE,
		});

		const res = await getTriggerDetails(
			user,
			[webhook, chat, form, schedule],
			[],
			baseUrl,
			credentialsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);

		expect(res).toContain(
			'{ triggerNodeName: "<node name>", inputs: { webhookData: { headers?, query?, body? } } }',
		);
		expect(res).toContain('{ triggerNodeName: "<node name>", inputs: { chatInput: "<message>" } }');
		expect(res).toContain(
			'{ triggerNodeName: "<node name>", inputs: { formData: { FIELD_NAME: VALUE } } }',
		);
		expect(res).not.toContain('formData: Array<');
		expect(res).toContain('{ triggerNodeName: "<node name>" }');
		expect(res).toContain('do not take inputs');
	});

	it('lists the input fields of each "When Executed by Another Workflow" trigger', async () => {
		const declaredFields = createTriggerNode({
			name: 'Declared Fields',
			type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
			parameters: {
				inputSource: 'workflowInputs',
				workflowInputs: {
					values: [{ name: 'customerId', type: 'number' }, { name: 'email' }],
				},
			},
		});
		const jsonExample = createTriggerNode({
			name: 'Json Example',
			type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
			parameters: { inputSource: 'jsonExample', jsonExample: '{"active": true}' },
		});
		const passthrough = createTriggerNode({
			name: 'Passthrough',
			type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
			parameters: { inputSource: 'passthrough' },
		});
		const noFields = createTriggerNode({
			name: 'No Fields',
			type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
			parameters: { inputSource: 'workflowInputs' },
		});

		const res = await getTriggerDetails(
			user,
			[declaredFields, jsonExample, passthrough, noFields],
			[],
			baseUrl,
			credentialsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);

		expect(res).toContain('"When Executed by Another Workflow" trigger(s)');
		expect(res).toContain('Input fields: customerId (number), email (string)');
		expect(res).toContain('Input fields: active (boolean)');
		expect(res).toContain('Input fields: any fields (passthrough)');
		expect(res).toContain('Input fields: none declared');
		expect(res).toContain(
			'{ triggerNodeName: "<node name>", inputs: { workflowInputs: { FIELD_NAME: VALUE } } }',
		);
	});

	it('formats trigger details without tab indentation or redundant blank lines across all trigger types', async () => {
		const webhookNoAuth = createWebhookNode({
			name: 'Open Hook',
			webhookId: 'wh-open',
			parameters: { path: 'open', httpMethod: 'POST' },
		});
		const webhookHeaderAuth = createWebhookNode({
			name: 'Auth Hook',
			webhookId: 'wh-auth',
			parameters: { authentication: 'headerAuth', path: 'auth', httpMethod: 'POST' },
			credentials: { httpHeaderAuth: { id: 'cred-1', name: 'HeaderAuth' } },
		});
		const chat = createTriggerNode({
			name: 'Chat Trigger',
			type: CHAT_TRIGGER_NODE_TYPE,
		});
		const form = createTriggerNode({
			name: 'Form Trigger',
			type: FORM_TRIGGER_NODE_TYPE,
			parameters: { formFields: { values: [{ fieldLabel: 'email' }] } },
		});
		const schedule = createTriggerNode({
			name: 'Schedule Trigger',
			type: SCHEDULE_TRIGGER_NODE_TYPE,
		});
		const subWorkflow = createTriggerNode({
			name: 'Sub-workflow Trigger',
			type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
			parameters: {
				inputSource: 'workflowInputs',
				workflowInputs: { values: [{ name: 'orderId', type: 'string' }] },
			},
		});

		const headerCredsService = mockCredentialsService(() => ({
			name: 'X-API-Key',
			value: 'secret',
		}));

		const singleWebhook = await getTriggerDetails(
			user,
			[webhookNoAuth],
			[],
			baseUrl,
			headerCredsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);

		expect(singleWebhook).toBe(
			[
				'Webhook trigger(s):',
				'- Node name: Open Hook',
				'- Production URL: https://example.com/webhook/open',
				'- Test URL: https://example.com/webhook-test/open',
				'- HTTP Method: POST',
				'- Response Mode: Webhook is configured to respond immediately with the message "Workflow got started."',
				'- No credentials required for this webhook.',
				'To execute a webhook trigger, pass triggerNodeName and inputs: { triggerNodeName: "<node name>", inputs: { webhookData: { headers?, query?, body? } } }.',
			].join('\n'),
		);

		const allTypes = await getTriggerDetails(
			user,
			[webhookNoAuth, webhookHeaderAuth, chat, form, schedule, subWorkflow],
			[],
			baseUrl,
			headerCredsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
		);

		expect(allTypes).not.toContain('\t');
		expect(allTypes).not.toContain('\n\n\n');
		expect(allTypes).toBe(allTypes.trim());
		expect(allTypes).toContain('1. Node name: Open Hook');
		expect(allTypes).toContain('2. Node name: Auth Hook');
		expect(allTypes).toContain(
			'- Credentials: This webhook requires a header with name "X-API-Key" and a value that should be provided by the user.',
		);
		expect(allTypes).toContain('Chat trigger(s):\n- Node name: Chat Trigger');
		expect(allTypes).toContain('Schedule trigger(s):\n- Node name: Schedule Trigger');
		expect(allTypes).toContain('Form trigger(s):\n- Node name: Form Trigger');
		expect(allTypes).toContain(
			'"When Executed by Another Workflow" trigger(s):\n- Node name: Sub-workflow Trigger',
		);
	});
});
