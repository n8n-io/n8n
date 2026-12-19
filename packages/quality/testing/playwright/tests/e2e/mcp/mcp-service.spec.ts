import { nanoid } from 'nanoid';

import { test, expect } from '../../../fixtures/base';

const scheduleWorkflow = 'mcp-service/mcp-available-basic.json';
const webhookWorkflow = 'mcp-service/mcp-available-webhook.json';
const manualWorkflow = 'mcp-service/mcp-unavailable.json';

test.describe(
	'MCP Service',
	{
		annotation: [{ type: 'owner', description: 'Context' }],
	},
	() => {
		// Rotation invalidates the previous key for the same user.
		test.describe.configure({ mode: 'serial' });

		test.beforeEach(async ({ api }) => {
			await api.setMcpAccess(true);
		});

		test.describe('Authentication', () => {
			test('should reject requests without bearer token', async ({ api }) => {
				const response = await api.mcp.internalMcpDiscover();
				expect(response.status()).toBe(401);
			});

			test('should reject requests with invalid bearer token', async ({ api }) => {
				const response = await api.mcp.internalMcpDiscover('invalid-token-12345');
				expect(response.status()).toBe(401);
			});

			test('should issue a key only on request and redact later reads', async ({ api }) => {
				// Accepting the invitation signs in a user who has never requested a key.
				const member = await api.users.create();
				const before = await api.request.get('/rest/mcp/api-key');
				expect(before.status()).toBe(404);

				const issued = await api.request.post('/rest/mcp/api-key/rotate');
				expect(issued.ok()).toBe(true);
				expect(issued.headers()['cache-control']).toContain('no-store');
				const { data } = await issued.json();
				expect(data.userId).toBe(member.id);
				const after = await api.request.get('/rest/mcp/api-key');
				expect(after.ok()).toBe(true);
				const { data: stored } = await after.json();
				expect(stored.id).toBe(data.id);
				expect(stored.apiKey).toMatch(/^\*+/);
				const response = await api.mcp.internalMcpDiscover(data.apiKey);
				expect(response.status()).toBe(200);
				expect(await api.mcp.parseResponse(response)).toMatchObject({
					_meta: { 'io.modelcontextprotocol/serverInfo': { name: 'n8n' } },
					supportedVersions: expect.arrayContaining(['2026-07-28']),
					capabilities: { tools: {} },
				});
			});

			test('should reject requests after key rotation with old key', async ({ api }) => {
				const { apiKey: oldKey } = await api.rotateMcpApiKey();
				const { apiKey: newKey } = await api.rotateMcpApiKey();
				const message = api.mcp.createMessage('tools/list');
				const responseWithOldKey = await api.mcp.internalMcpSendMessage(oldKey, message);
				expect(responseWithOldKey.status()).toBe(401);
				const responseWithNewKey = await api.mcp.internalMcpSendMessage(newKey, message);
				expect(responseWithNewKey.status()).toBe(200);
			});

			test('should hide the server and refuse new keys when disabled', async ({ api }) => {
				const { apiKey } = await api.rotateMcpApiKey();
				await api.setMcpAccess(false);
				try {
					const response = await api.mcp.internalMcpDiscover(apiKey);
					expect(response.status()).toBe(404);
					expect(response.headers()['www-authenticate']).toBeUndefined();
					expect(await response.text()).toBe('');
					const rotation = await api.request.post('/rest/mcp/api-key/rotate');
					expect(rotation.status()).toBe(403);
				} finally {
					await api.setMcpAccess(true);
				}
			});
		});

		test.describe('tools/list', () => {
			test('should advertise direct tools and operation routes', async ({ api }) => {
				const { apiKey } = await api.rotateMcpApiKey();
				const tools = await api.mcp.internalMcpListTools(apiKey);
				const names = tools.map((tool) => tool.name);
				expect(names).toEqual(
					expect.arrayContaining([
						'get_instance_context',
						'get_workflows',
						'get_workflow',
						'validate_workflow',
						'create_workflow_from_code',
						'publish_workflow',
						'execute_workflow',
						'get_execution',
						'discover_operations',
						'destructive_operation',
					]),
				);
				expect(names).not.toContain('unpublish_workflow');
				for (const tool of tools) {
					expect(tool.name).toBeTruthy();
					expect(tool.description).toBeTruthy();
					expect(tool.inputSchema.type).toBe('object');
				}
			});

			test('should describe workflow inputs and read-only tools', async ({ api }) => {
				const { apiKey } = await api.rotateMcpApiKey();
				const tools = await api.mcp.internalMcpListTools(apiKey);
				for (const [name, field] of [
					['get_workflows', 'query'],
					['get_workflow', 'params'],
					['execute_workflow', 'workflowId'],
				]) {
					expect(tools.find((t) => t.name === name)).toMatchObject({
						description: expect.stringMatching(/workflow/i),
						inputSchema: { properties: { [field]: expect.any(Object) } },
						annotations: { readOnlyHint: name !== 'execute_workflow' },
					});
				}
			});
		});

		test.describe('get_workflows', () => {
			test('should list drafts and published workflows by name and page', async ({ api }) => {
				const name = `MCP page ${nanoid()}`;
				const draft = await api.workflows.createWorkflow({ name, nodes: [], connections: {} });
				const { workflowId, createdWorkflow } = await api.workflows.importWorkflowFromFile(
					scheduleWorkflow,
					{ transform: (workflow) => ({ ...workflow, name }) },
				);
				await api.workflows.activate(workflowId, createdWorkflow.versionId!);
				const { apiKey } = await api.rotateMcpApiKey();
				const first = await api.mcp.internalMcpGetWorkflows(apiKey, { name, limit: '1' });
				expect(first.data).toHaveLength(1);
				expect(first.nextCursor).toBeTruthy();
				const second = await api.mcp.internalMcpGetWorkflows(apiKey, {
					name,
					cursor: first.nextCursor!,
				});
				expect(second.data).toHaveLength(1);
				expect(second.nextCursor).toBeNull();
				expect([...first.data, ...second.data]).toEqual(
					expect.arrayContaining([
						expect.objectContaining({ id: draft.id, name, active: false, activeVersionId: null }),
						expect.objectContaining({
							id: workflowId,
							name: createdWorkflow.name,
							active: true,
							activeVersionId: createdWorkflow.versionId,
						}),
					]),
				);
			});
		});

		test.describe('get_workflow', () => {
			test('should return workflow details including the webhook trigger', async ({ api }) => {
				const { workflowId, createdWorkflow } =
					await api.workflows.importWorkflowFromFile(webhookWorkflow);
				await api.workflows.activate(workflowId, createdWorkflow.versionId!);
				const { apiKey } = await api.rotateMcpApiKey();
				const result = await api.mcp.callInternalMcpTool(apiKey, 'get_workflow', {
					params: { workflowId },
				});
				expect(result).toMatchObject({
					id: workflowId,
					name: createdWorkflow.name,
					activeVersionId: createdWorkflow.versionId,
					nodes: expect.arrayContaining([
						expect.objectContaining({ type: 'n8n-nodes-base.webhook', name: 'Webhook' }),
					]),
					connections: createdWorkflow.connections,
					settings: { executionOrder: 'v1' },
				});
				expect(result).not.toHaveProperty('scopes');
			});

			test('should refuse to read a missing workflow', async ({ api }) => {
				const { apiKey } = await api.rotateMcpApiKey();
				await expect(
					api.mcp.callInternalMcpTool(apiKey, 'get_workflow', {
						params: { workflowId: nanoid(16) },
					}),
				).rejects.toThrow('The operation failed.');
			});

			test('should not read or execute a private workflow of another user', async ({ api }) => {
				const { workflowId } = await api.workflows.importWorkflowFromFile(manualWorkflow);
				await api.signin('member');
				const { apiKey } = await api.rotateMcpApiKey();
				await expect(
					api.mcp.callInternalMcpTool(apiKey, 'get_workflow', { params: { workflowId } }),
				).rejects.toThrow('Forbidden');
				await expect(
					api.mcp.callInternalMcpTool(apiKey, 'execute_workflow', { workflowId }),
				).rejects.toThrow('Workflow not available.');
			});
		});

		test.describe('execute_workflow', () => {
			test('should run a published workflow and retrieve the saved execution', async ({ api }) => {
				const { workflowId, createdWorkflow } =
					await api.workflows.importWorkflowFromFile(scheduleWorkflow);
				await api.workflows.activateAndWaitForPublication(workflowId, createdWorkflow.versionId!);
				const { apiKey } = await api.rotateMcpApiKey();
				const run = await api.mcp.callInternalMcpTool<{ executionId: string }>(
					apiKey,
					'execute_workflow',
					{
						workflowId,
						mode: 'production',
						waitMs: 30_000,
					},
				);
				expect(run.executionId).toBeTruthy();
				expect(run).toMatchObject({
					status: 'success',
					lastNodeExecuted: 'Set Data',
					output: [{ message: 'Hello from MCP workflow' }],
				});
				const execution = await api.mcp.callInternalMcpTool(apiKey, 'get_execution', {
					params: { executionId: run.executionId },
					query: { includeData: 'true' },
				});
				expect(execution).toMatchObject({
					id: run.executionId,
					workflowId,
					status: 'success',
					data: { resultData: { lastNodeExecuted: 'Set Data' } },
				});
			});

			test('should reject a missing workflow', async ({ api }) => {
				const { apiKey } = await api.rotateMcpApiKey();
				await expect(
					api.mcp.callInternalMcpTool(apiKey, 'execute_workflow', {
						workflowId: nanoid(16),
						mode: 'production',
					}),
				).rejects.toThrow('Workflow not available.');
			});

			test('should run a draft only in manual mode', async ({ api }) => {
				const { workflowId } = await api.workflows.importWorkflowFromFile(manualWorkflow);
				const { apiKey } = await api.rotateMcpApiKey();
				await expect(
					api.mcp.callInternalMcpTool(apiKey, 'execute_workflow', {
						workflowId,
						mode: 'production',
					}),
				).rejects.toThrow('No published version.');
				const inputs = { message: nanoid() };
				const run = await api.mcp.callInternalMcpTool(apiKey, 'execute_workflow', {
					workflowId,
					mode: 'manual',
					inputs,
					waitMs: 30_000,
				});
				expect(run).toMatchObject({ status: 'success', output: [inputs] });
			});

			test('should execute a webhook workflow with inputs', async ({ api }) => {
				const { workflowId, createdWorkflow } =
					await api.workflows.importWorkflowFromFile(webhookWorkflow);
				await api.workflows.activateAndWaitForPublication(workflowId, createdWorkflow.versionId!);
				const { apiKey } = await api.rotateMcpApiKey();
				const message = nanoid();
				const run = await api.mcp.callInternalMcpTool(apiKey, 'execute_workflow', {
					workflowId,
					mode: 'production',
					triggerNode: 'Webhook',
					inputs: { body: { message } },
					waitMs: 30_000,
				});
				expect(run).toMatchObject({
					executionId: expect.any(String),
					status: 'success',
					output: [{ received: message, status: 'processed' }],
				});
			});
		});

		test('should publish directly and unpublish through discovery', async ({ api }) => {
			const { workflowId, createdWorkflow } =
				await api.workflows.importWorkflowFromFile(scheduleWorkflow);
			const { apiKey } = await api.rotateMcpApiKey();
			const params = { workflowId };
			const published = await api.mcp.callInternalMcpTool(apiKey, 'publish_workflow', {
				params,
				body: { versionId: createdWorkflow.versionId },
			});
			expect(published).toMatchObject({
				id: workflowId,
				activeVersionId: createdWorkflow.versionId,
			});
			const name = 'unpublish_workflow';
			const operation = await api.mcp.callInternalMcpTool<{ tool: string }>(
				apiKey,
				'discover_operations',
				{ name },
			);
			expect(operation).toMatchObject({ name, risk: 'destructive', tool: 'destructive_operation' });
			const unpublished = await api.mcp.callInternalMcpTool(apiKey, operation.tool, {
				name,
				input: { params },
			});
			expect(unpublished).toMatchObject({ id: workflowId, active: false, activeVersionId: null });
			expect((await api.workflows.getWorkflow(workflowId)).active).toBe(false);
		});

		test.describe('Error handling', () => {
			test('should reject a message without a JSON-RPC version', async ({ api }) => {
				const { apiKey } = await api.rotateMcpApiKey();
				const response = await api.mcp.internalMcpSendMessage(apiKey, {
					id: nanoid(),
					method: 'tools/list',
				});
				expect(response.status()).toBe(400);
				const body = await api.mcp.parseResponseEnvelope(response);
				expect(body.error?.code).toBe(-32600);
				expect(body.error?.message).toBeTruthy();
			});

			test('should report unknown methods', async ({ api }) => {
				const { apiKey } = await api.rotateMcpApiKey();
				const message = api.mcp.createMessage('unknown/method');
				const response = await api.mcp.internalMcpSendMessage(apiKey, message);
				expect(response.status()).toBe(404);
				const body = await api.mcp.parseResponseEnvelope(response);
				expect(body.error?.code).toBe(-32601);
				expect(body.error?.message).toBeTruthy();
			});

			test('should report invalid tool parameters', async ({ api }) => {
				const { apiKey } = await api.rotateMcpApiKey();
				const message = api.mcp.createMessage('tools/call', {
					name: 'get_workflows',
					arguments: { query: { limit: 'not-a-number' } },
				});
				const response = await api.mcp.internalMcpSendMessage(apiKey, message);
				expect(response.status()).toBe(200);
				expect(await api.mcp.parseResponseEnvelope(response)).toMatchObject({
					jsonrpc: '2.0',
					id: message.id,
					result: { isError: true, content: [{ type: 'text', text: 'Invalid query' }] },
				});
			});
		});
	},
);
