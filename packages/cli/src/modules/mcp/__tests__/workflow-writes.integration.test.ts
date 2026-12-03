import { InstanceWriteAccessService, PostHogClient } from '@n8n/backend-services';
import { createWorkflow, mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { WorkflowRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { ErrorReporter } from 'n8n-core';

import { CollaborationService } from '@/collaboration/collaboration.service';
import { SourceControlPreferencesService } from '@/modules/source-control.ee/source-control-preferences.service.ee';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { McpServerApiKeyService } from '../mcp-api-key.service';
import { McpSettingsService } from '../mcp.settings.service';
import { mcpEndpoints } from '@test-integration/endpoint-groups/mcp';

const testServer = setupTestServer({
	modules: ['oauth-server', 'mcp'],
	endpointGroups: [mcpEndpoints],
});

mockInstance(AiGatewayService, {
	isAvailable: vi.fn().mockResolvedValue({ available: false }),
});
mockInstance(CollaborationService, {
	ensureWorkflowEditable: vi.fn().mockResolvedValue(undefined),
	broadcastWorkflowUpdate: vi.fn().mockResolvedValue(undefined),
});

describe('MCP workflow writes', () => {
	let owner: User;
	let apiKey: string;
	let originalBuilderEnabled: boolean;

	beforeAll(async () => {
		vi.mocked(Container.get(PostHogClient).getFeatureFlags).mockResolvedValue({});
		const config = Container.get(GlobalConfig);
		originalBuilderEnabled = config.endpoints.mcpBuilderEnabled;
		config.endpoints.mcpBuilderEnabled = true;
		await Container.get(McpSettingsService).setEnabled(true);
		owner = await createOwner();
		apiKey = (await Container.get(McpServerApiKeyService).createMcpServerApiKey(owner)).apiKey;
	});

	afterEach(() => {
		Container.get(SourceControlPreferencesService).sourceControlPreferences = {
			branchReadOnly: false,
		};
	});

	afterAll(async () => {
		Container.get(GlobalConfig).endpoints.mcpBuilderEnabled = originalBuilderEnabled;
		await Container.get(McpSettingsService).setEnabled(false);
	});

	test.each([false, true])(
		'respects branchReadOnly=%s when renaming a workflow',
		async (readOnly) => {
			const reportedErrors = vi.spyOn(Container.get(ErrorReporter), 'error');
			const workflow = await createWorkflow(
				{
					name: 'Original workflow',
					nodes: [],
					connections: {},
					settings: { availableInMCP: true },
				},
				owner,
			);
			Container.get(SourceControlPreferencesService).sourceControlPreferences = {
				branchReadOnly: readOnly,
			};
			expect(Container.get(InstanceWriteAccessService).isReadOnly()).toBe(readOnly);

			const response = await testServer.restlessAgent
				.post('/mcp-server/http')
				.set('Authorization', `Bearer ${apiKey}`)
				.set('Accept', 'application/json, text/event-stream')
				.set('MCP-Protocol-Version', '2025-06-18')
				.send({
					jsonrpc: '2.0',
					id: 1,
					method: 'tools/call',
					params: {
						name: 'update_workflow',
						arguments: {
							workflowId: workflow.id,
							operations: [{ type: 'setWorkflowMetadata', name: 'Renamed workflow' }],
						},
					},
				});

			expect(
				response.status,
				`${response.text}\n${reportedErrors.mock.calls.map(([error]) => String(error)).join('\n')}`,
			).toBe(200);
			const message = response.text.split('\n').find((line: string) => line.startsWith('data: '));
			expect(message).toBeDefined();
			const body = JSON.parse(message!.slice(6)) as {
				result?: { isError?: boolean; structuredContent?: unknown };
				error?: unknown;
			};
			expect(body.error).toBeUndefined();
			const saved = await Container.get(WorkflowRepository).findOneByOrFail({ id: workflow.id });
			expect.soft(saved.name).toBe(readOnly ? 'Original workflow' : 'Renamed workflow');
			expect.soft(body.result?.isError ?? false, JSON.stringify(body)).toBe(readOnly);
		},
	);

	describe('pinned data', () => {
		const callUpdateWorkflow = async (workflowId: string, operations: unknown[]) => {
			const response = await testServer.restlessAgent
				.post('/mcp-server/http')
				.set('Authorization', `Bearer ${apiKey}`)
				.set('Accept', 'application/json, text/event-stream')
				.set('MCP-Protocol-Version', '2025-06-18')
				.send({
					jsonrpc: '2.0',
					id: 1,
					method: 'tools/call',
					params: { name: 'update_workflow', arguments: { workflowId, operations } },
				});

			expect(response.status).toBe(200);
			const message = response.text.split('\n').find((line: string) => line.startsWith('data: '));
			const body = JSON.parse(message!.slice(6)) as {
				result?: { isError?: boolean };
				error?: unknown;
			};
			expect(body.error).toBeUndefined();
			expect(body.result?.isError ?? false, JSON.stringify(body)).toBe(false);
		};

		const createFixtureWorkflow = async () =>
			await createWorkflow(
				{
					name: 'Pinned workflow',
					nodes: [
						{
							id: 'trigger',
							name: 'Manual Trigger',
							type: 'n8n-nodes-base.manualTrigger',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
						{
							id: 'fixture',
							name: 'Fixture',
							type: 'n8n-nodes-base.set',
							typeVersion: 3.4,
							position: [200, 0],
							parameters: {},
						},
					],
					connections: {
						'Manual Trigger': { main: [[{ node: 'Fixture', type: 'main', index: 0 }]] },
					},
					settings: { availableInMCP: true },
				},
				owner,
			);

		test('saves, moves on rename, and removes pinned data', async () => {
			const workflow = await createFixtureWorkflow();
			const workflowRepository = Container.get(WorkflowRepository);

			await callUpdateWorkflow(workflow.id, [
				{ type: 'setNodePinData', nodeName: 'Fixture', items: [{ id: 'fx-17' }] },
			]);
			let saved = await workflowRepository.findOneByOrFail({ id: workflow.id });
			expect(saved.pinData).toEqual({ Fixture: [{ json: { id: 'fx-17' } }] });

			await callUpdateWorkflow(workflow.id, [
				{ type: 'renameNode', oldName: 'Fixture', newName: 'Fixture renamed' },
			]);
			saved = await workflowRepository.findOneByOrFail({ id: workflow.id });
			expect(saved.pinData).toEqual({ 'Fixture renamed': [{ json: { id: 'fx-17' } }] });

			await callUpdateWorkflow(workflow.id, [
				{ type: 'removeNodePinData', nodeName: 'Fixture renamed' },
			]);
			saved = await workflowRepository.findOneByOrFail({ id: workflow.id });
			expect(saved.pinData).toEqual({});
		});
	});
});
