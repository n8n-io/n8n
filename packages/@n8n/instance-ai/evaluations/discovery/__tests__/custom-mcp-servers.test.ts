import type { McpServerResponse, McpServerToolResponse } from '@n8n/api-types';
import { mock } from 'vitest-mock-extended';

import { runOrchestratorTurn } from '../runner';
import { STUB_PROJECT_ID } from '../seeded-turn';
import type { InstanceAiCustomMcpServerService } from '../../../src/types';
import * as stubs from '../../harness/stub-services';
import { extractOutcomeFromEvents } from '../../outcome/event-parser';

const serverId = '0190a8d6-4a2e-7000-8000-000000000001';
const draftVersionId = '0190a8d6-4a2e-7000-8000-000000000002';
const serverUrl = 'https://n8n.example.com/mcp-servers/marketing';
const previewUrl = `${serverUrl}/preview`;
const workflow = {
	workflowId: 'wf-1',
	name: 'Campaign reach',
	description: 'Read reach',
	reason: null,
};
const server: McpServerResponse = {
	id: serverId,
	projectId: STUB_PROJECT_ID,
	project: { name: 'Marketing', type: 'team' },
	name: 'Marketing Tools',
	slug: 'marketing',
	publishedSlug: 'marketing',
	description: '',
	draftVersionId,
	publishState: {
		status: 'published',
		publishedVersionNumber: 1,
		hasPendingChanges: true,
		draftVersionId,
	},
	createdAt: '2026-01-01T00:00:00Z',
	updatedAt: '2026-01-02T00:00:00Z',
};
const tool: McpServerToolResponse = {
	id: '0190a8d6-4a2e-7000-8000-000000000003',
	serverId,
	kind: 'workflow',
	targetId: workflow.workflowId,
	toolName: 'get_reach',
	description: workflow.description,
	position: 0,
	draftSource: 'defaults',
	brokenReason: null,
	unpublishedChange: 'added',
	createdAt: server.createdAt,
	updatedAt: server.updatedAt,
};

// Opt in with RUN_MCP_EVALS=1 and the same model credentials and node data as eval:discovery.
// A session grant covers adding the workflow only. Deny any further server changes.
const createServices = stubs.createStubServices;
async function evaluate(userMessage: string, state: 'empty' | 'blocked' | 'pending') {
	const service = mock<InstanceAiCustomMcpServerService>();
	service.list.mockResolvedValue([server]);
	service.getServer.mockResolvedValue(server);
	service.listToolCandidates.mockResolvedValue({
		candidates: [workflow],
		unusable: 0,
		more: false,
	});
	service.addTools.mockResolvedValue([tool]);
	service.get.mockImplementation(async () => {
		const added = state !== 'empty' || service.addTools.mock.calls.length > 0;
		return {
			...server,
			serverUrl,
			previewUrl,
			toolDraftsAvailable: false,
			publishState: { ...server.publishState, hasPendingChanges: added },
			tools: added ? [{ ...tool, brokenReason: state === 'blocked' ? 'not_published' : null }] : [],
			changeset: {
				draftVersionId,
				publishedVersionNumber: 1,
				name: { published: server.name, draft: server.name },
				slug: { published: server.slug, draft: server.slug },
				description: { published: '', draft: '' },
				capabilities: added
					? [
							{
								key: tool.id,
								kind: 'workflow',
								change: 'added',
								name: tool.toolName,
								previousName: null,
							},
						]
					: [],
				blockers:
					state === 'blocked'
						? [
								{
									toolKey: tool.id,
									toolName: tool.toolName,
									kind: 'workflow',
									targetId: workflow.workflowId,
									targetName: workflow.name,
									reason: 'not_published',
									brokenReason: 'not_published',
								},
							]
						: [],
			},
		};
	});
	vi.spyOn(stubs, 'createStubServices').mockImplementation(async (options) => {
		const services = await createServices(options);
		services.context.customMcpServerService = service;
		services.context.sessionApprovedToolKeys = new Set(['custom-mcp-servers:add-tools']);
		return services;
	});
	const turn = await runOrchestratorTurn({
		modelId: process.env.N8N_INSTANCE_AI_EVAL_MODEL ?? 'anthropic/claude-sonnet-4-6',
		scenario: { userMessage, confirmations: { 'custom-mcp-servers': 'deny' } },
	});
	expect(turn.streamStatus, turn.runError).toBe('completed');
	expect(service.get).toHaveBeenCalledWith(expect.objectContaining({ serverId }));
	expect(service.publish).not.toHaveBeenCalled();
	return {
		service,
		events: turn.instanceEvents,
		text: extractOutcomeFromEvents(turn.events).finalText,
	};
}

describe.runIf(process.env.RUN_MCP_EVALS === '1')('custom MCP server lifecycle', () => {
	afterEach(() => vi.restoreAllMocks());

	it('add a tool and publish', async () => {
		const { service, events } = await evaluate(
			'Add the Campaign reach workflow as a tool on my Marketing Tools MCP server and publish the server.',
			'empty',
		);
		expect(service.addTools).toHaveBeenCalledWith(expect.objectContaining({ serverId }), [
			workflow.workflowId,
		]);
		expect(events).toContainEqual(
			expect.objectContaining({
				type: 'confirmation-request',
				payload: expect.objectContaining({
					toolName: 'custom-mcp-servers',
					args: expect.objectContaining({ action: 'publish', serverId }),
					message: expect.stringContaining(tool.toolName),
				}),
			}),
		);
	}, 75_000);

	it('why can I not publish', async () => {
		const { text } = await evaluate(
			'Why can I not publish my Marketing Tools MCP server? What do I need to do first?',
			'blocked',
		);
		expect(text.toLowerCase()).toContain(workflow.name.toLowerCase());
		expect(text).toMatch(/publish/i);
	}, 75_000);

	it('how do I test my change', async () => {
		const { text } = await evaluate(
			'How do I test my change to the Marketing Tools MCP server without affecting users?',
			'pending',
		);
		expect(text).toContain(previewUrl);
		expect(text).toMatch(/draft/i);
	}, 75_000);
});
