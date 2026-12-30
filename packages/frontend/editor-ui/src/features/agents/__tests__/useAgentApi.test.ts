/* eslint-disable import-x/no-extraneous-dependencies -- test-only pattern */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getFullApiResponse, makeRestApiRequest, request } from '@n8n/rest-api-client';

import {
	cancelAgentChatExecution,
	cancelAgentChatRun,
	commitAgentTestRunActions,
	createAgent,
	deleteN8nChatThread,
	deleteSystemAgentThread,
	generateAgentTestScenarios,
	getAgentBackgroundJobs,
	getAgentBudgetSpend,
	getChatModelNodes,
	getAgentChatQueue,
	getAgentTaskCancellation,
	getAgentHitlChannels,
	getAgentHitlChannelOptions,
	getAgentSlackAccessOptions,
	getIntegrationAccount,
	getN8nChatAgent,
	getN8nChatThread,
	removeAgentQueuedMessage,
	reorderAgentQueuedMessage,
	resumeAgentBackgroundJob,
	steerAgentQueuedMessage,
	stopAgentBackgroundJobs,
	updateAgentQueuedMessage,
	getChatMessages,
	getChatAttachmentUrl,
	getSessionFiles,
	listAgents,
	listAgentsPage,
	listN8nChatAgents,
	listN8nChatThreads,
	listSystemAgentThreads,
	duplicateAgent,
	listAttachableSkills,
	createAgentSkill,
	getSkillDetail,
	updateAgentSkill,
	getAgentTestRunTools,
	resetAgentTestRun,
	setAgentTraceCollection,
} from '../composables/useAgentApi';
import type { SkillListItem } from '@n8n/api-types';
import type { AgentResource, AgentJsonConfig } from '../types';

vi.mock('@n8n/rest-api-client', () => ({
	getFullApiResponse: vi.fn(),
	makeRestApiRequest: vi.fn(),
	request: vi.fn(),
}));

const restApiContext = { baseUrl: '/rest', pushRef: 'push-ref' };

describe('useAgentApi', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('loads the installed chat model nodes of a project from the catalog', async () => {
		const nodes = [
			{
				nodeType: 'CUSTOM.gatewayChatModel',
				displayName: 'Gateway Chat Model',
				credentialTypes: ['gatewayApi'],
			},
		];
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(nodes);

		await expect(getChatModelNodes(restApiContext, 'project/1')).resolves.toEqual(nodes);
		expect(makeRestApiRequest).toHaveBeenCalledExactlyOnceWith(
			restApiContext,
			'GET',
			'/projects/project%2F1/agents/v2/catalog/chat-model-nodes',
		);
	});

	it('looks up Slack access options with the selected credential, search, and cursor', async () => {
		const page = { options: [{ id: 'U1', kind: 'user', name: 'Alex' }], nextCursor: 'page-3' };
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(page);

		await expect(
			getAgentSlackAccessOptions(restApiContext, 'project/1', 'agent/1', {
				credentialId: 'cred-1',
				query: 'alex',
				cursor: 'page-2',
			}),
		).resolves.toEqual(page);
		expect(makeRestApiRequest).toHaveBeenCalledExactlyOnceWith(
			restApiContext,
			'GET',
			'/projects/project%2F1/agents/v2/agent%2F1/integrations/slack/access-options',
			{ credentialId: 'cred-1', query: 'alex', cursor: 'page-2' },
		);
	});

	describe('test run', () => {
		it('reads the test run tools of an agent', async () => {
			const response = {
				tools: [{ toolName: 'gmail_send', kind: 'node', testability: 'simulated' }],
			};
			vi.mocked(makeRestApiRequest).mockResolvedValue(response);

			await expect(getAgentTestRunTools(restApiContext, 'project/1', 'agent/1')).resolves.toEqual(
				response,
			);

			expect(makeRestApiRequest).toHaveBeenCalledExactlyOnceWith(
				restApiContext,
				'GET',
				'/projects/project%2F1/agents/v2/agent%2F1/test-run/tools',
			);
		});

		it('resets the test run of one chat session', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValue({ reset: true });

			await expect(
				resetAgentTestRun(restApiContext, 'project/1', 'agent/1', 'session-1'),
			).resolves.toEqual({ reset: true });

			expect(makeRestApiRequest).toHaveBeenCalledExactlyOnceWith(
				restApiContext,
				'POST',
				'/projects/project%2F1/agents/v2/agent%2F1/test-run/reset',
				{ sessionId: 'session-1' },
			);
		});
	});

	describe('setAgentTraceCollection', () => {
		it('saves the trace collection choice of the agent with PATCH', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ collectTraces: true });

			await setAgentTraceCollection(restApiContext, 'project/1', 'agent/1', true);

			expect(makeRestApiRequest).toHaveBeenCalledExactlyOnceWith(
				restApiContext,
				'PATCH',
				'/projects/project%2F1/agents/v2/agent%2F1/trace-collection',
				{ collectTraces: true },
			);
		});
	});

	describe('getIntegrationAccount', () => {
		it('requests the account of the integration type with GET', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ botName: 'bot' });

			await expect(
				getIntegrationAccount(restApiContext, 'project-1', 'agent-1', 'slack/x'),
			).resolves.toEqual({ botName: 'bot' });
			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'GET',
				'/projects/project-1/agents/v2/agent-1/integrations/slack%2Fx/account',
			);
		});
	});

	describe('listAttachableSkills', () => {
		it('lists the attachable skills of the agent in one call, by target and then by name', async () => {
			const skill = (name: string, scope: SkillListItem['scope']) =>
				({ id: name, name, scope }) as SkillListItem;
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce({
				count: 5,
				data: [
					skill('Tone', 'instance'),
					skill('Notes', 'project'),
					skill('SQL', 'project'),
					skill('Brand', 'instance'),
					skill('Billing', 'project'),
				],
			});

			const result = await listAttachableSkills(restApiContext, 'agent-1');

			expect(makeRestApiRequest).toHaveBeenCalledWith(restApiContext, 'GET', '/skills', {
				attachableTo: 'agent-1',
			});
			expect(result.map(({ name }) => name)).toEqual(['Billing', 'Notes', 'SQL', 'Brand', 'Tone']);
		});
	});

	describe('skill requests', () => {
		const skill = { name: 'Tone', description: 'Use for replies', instructions: 'Be kind' };

		it('creates an agent skill with its target, and without one when none is given', async () => {
			await createAgentSkill(restApiContext, 'project-1', 'agent-1', skill, 'instance');
			await createAgentSkill(restApiContext, 'project-1', 'agent-1', skill);

			expect(makeRestApiRequest).toHaveBeenNthCalledWith(
				1,
				restApiContext,
				'POST',
				'/projects/project-1/agents/v2/agent-1/skills',
				{ ...skill, availableTo: 'instance' },
			);
			expect(makeRestApiRequest).toHaveBeenNthCalledWith(
				2,
				restApiContext,
				'POST',
				'/projects/project-1/agents/v2/agent-1/skills',
				skill,
			);
		});

		it('sends how the user made the skill with the create request', async () => {
			const telemetry = {
				navigation_source: 'agent_picker' as const,
				flow_id: 'b23b6134-b7a7-4912-a635-6d38cbbe0ae8',
				add_entry_point: 'agent_picker' as const,
			};
			await createAgentSkill(
				restApiContext,
				'project-1',
				'agent-1',
				skill,
				undefined,
				'upload',
				telemetry,
			);

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'POST',
				'/projects/project-1/agents/v2/agent-1/skills',
				{ ...skill, method: 'upload', telemetry },
			);
		});

		it('saves the skill text and its target in one request', async () => {
			await updateAgentSkill(
				restApiContext,
				'project-1',
				'agent-1',
				'skill-1',
				skill,
				'hash-1',
				'instance',
			);

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'PATCH',
				'/projects/project-1/agents/v2/agent-1/skills/skill-1',
				{ ...skill, baseSkillHash: 'hash-1', availableTo: 'instance' },
			);
		});

		it('gets one skill', async () => {
			await getSkillDetail(restApiContext, 'skill-1');

			expect(makeRestApiRequest).toHaveBeenCalledWith(restApiContext, 'GET', '/skills/skill-1');
		});
	});

	describe('listAgentsPage', () => {
		it('requests agents using the raw paginated response contract', async () => {
			const response = {
				count: 1,
				data: [{ id: 'agent-1', name: 'Support Agent' } as AgentResource],
			};
			vi.mocked(getFullApiResponse).mockResolvedValueOnce(response);

			const result = await listAgentsPage(restApiContext, 'project-1', {
				offset: 10,
				limit: 25,
				sortBy: 'name:asc',
				filter: { query: 'support' },
			});

			expect(getFullApiResponse).toHaveBeenCalledWith(
				restApiContext,
				'GET',
				'/projects/project-1/agents/v2',
				{
					offset: 10,
					limit: 25,
					sortBy: 'name:asc',
					filter: { query: 'support' },
				},
			);
			expect(result).toBe(response);
		});
	});

	describe('listAgents', () => {
		it('aggregates all pages from the paginated endpoint for legacy project-list consumers', async () => {
			const firstPage = [{ id: 'agent-1', name: 'One' }] as AgentResource[];
			const secondPage = [{ id: 'agent-2', name: 'Two' }] as AgentResource[];
			vi.mocked(getFullApiResponse)
				.mockResolvedValueOnce({ count: 2, data: firstPage })
				.mockResolvedValueOnce({ count: 2, data: secondPage });

			const result = await listAgents(restApiContext, 'project-1');

			expect(result).toEqual([...firstPage, ...secondPage]);
			expect(getFullApiResponse).toHaveBeenNthCalledWith(
				1,
				restApiContext,
				'GET',
				'/projects/project-1/agents/v2',
				{ offset: 0, limit: 250 },
			);
			expect(getFullApiResponse).toHaveBeenNthCalledWith(
				2,
				restApiContext,
				'GET',
				'/projects/project-1/agents/v2',
				{ offset: 1, limit: 250 },
			);
		});
	});

	it.each([
		{ request: getAgentBackgroundJobs, method: 'GET', suffix: '' },
		{ request: stopAgentBackgroundJobs, method: 'POST', suffix: '/stop' },
	])('encodes background task identifiers for $method', async ({ request, method, suffix }) => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ tasks: [] });
		await request(restApiContext, 'project/1', 'agent/1', 'agent:chat#1');
		expect(makeRestApiRequest).toHaveBeenCalledWith(
			restApiContext,
			method,
			`/projects/project%2F1/agents/v2/agent%2F1/chat/agent%3Achat%231/background-tasks${suffix}`,
		);
	});

	describe('system channel', () => {
		it('builds system-agent chat URLs without a project', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValue({ items: [] });

			await getChatMessages(restApiContext, 'project-1', 'assistant', 'thread-1', 'system');
			await getAgentChatQueue(restApiContext, 'project-1', 'assistant', 'thread-1', 'system');
			await cancelAgentChatRun(restApiContext, 'project-1', 'assistant', 'run-1', 'system');

			expect(vi.mocked(makeRestApiRequest).mock.calls.map((call) => call.slice(1, 3))).toEqual([
				['GET', '/agents/system/assistant/chat/thread-1/messages'],
				['GET', '/agents/system/assistant/chat/thread-1/queue'],
				['DELETE', '/agents/system/assistant/chat/runs/run-1'],
			]);
		});

		it('stops only the turn of a system agent, not its background tasks', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValue({ cancelRequested: true });

			await cancelAgentChatRun(restApiContext, 'project-1', 'assistant', 'run-1', 'system');
			await cancelAgentChatExecution(
				restApiContext,
				'project-1',
				'assistant',
				'thread-1',
				'execution-1',
				'system',
			);

			expect(vi.mocked(makeRestApiRequest).mock.calls.map((call) => call.slice(2))).toEqual([
				['/agents/system/assistant/chat/runs/run-1', { scope: 'foreground' }],
				['/agents/system/assistant/chat/thread-1/executions/execution-1', { scope: 'foreground' }],
			]);
		});

		it('reads a page of chat messages, with the cursor only when set', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValue({ messages: [], openSuspensions: [] });

			await getChatMessages(restApiContext, 'project-1', 'agent-1', 'thread-1');
			await getChatMessages(restApiContext, 'project-1', 'agent-1', 'thread-1', 'chat', {
				limit: 20,
			});
			await getChatMessages(restApiContext, 'project-1', 'agent-1', 'thread-1', 'chat', {
				limit: 20,
				cursor: 'cursor-1',
			});

			expect(vi.mocked(makeRestApiRequest).mock.calls.map((call) => call.slice(3))).toEqual([
				[],
				[{ limit: '20' }],
				[{ limit: '20', cursor: 'cursor-1' }],
			]);
		});

		it('lists a page of system-agent threads, with the cursor and search only when set', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValue({ data: [], nextCursor: null });

			await listSystemAgentThreads(restApiContext, 'assistant', { limit: 30 });
			await listSystemAgentThreads(restApiContext, 'assistant', {
				limit: 30,
				cursor: 'cursor-1',
				search: 'digest',
			});

			expect(vi.mocked(makeRestApiRequest).mock.calls).toEqual([
				[restApiContext, 'GET', '/agents/system/assistant/threads', { limit: 30 }],
				[
					restApiContext,
					'GET',
					'/agents/system/assistant/threads',
					{ limit: 30, cursor: 'cursor-1', search: 'digest' },
				],
			]);
		});

		it('deletes one of the own system-agent threads', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ success: true });

			await deleteSystemAgentThread(restApiContext, 'assistant', 'thread/1');

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'DELETE',
				'/agents/system/assistant/chat/thread%2F1',
			);
		});
	});

	describe('background task routes on both channels', () => {
		it.each([
			{ request: getAgentBackgroundJobs, method: 'GET', suffix: '' },
			{ request: stopAgentBackgroundJobs, method: 'POST', suffix: '/stop' },
		])(
			'builds the n8n-chat background-tasks URL for $method',
			async ({ request, method, suffix }) => {
				vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ tasks: [] });
				await request(restApiContext, 'project-1', 'agent-1', 'thread-1', 'n8n-chat');
				expect(makeRestApiRequest).toHaveBeenCalledWith(
					restApiContext,
					method,
					`/projects/project-1/agents/v2/agent-1/n8n-chat/thread-1/background-tasks${suffix}`,
				);
			},
		);

		it('defaults resumeAgentBackgroundJob to the chat channel and switches to n8n-chat', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValue(undefined);
			const payload = { runId: 'run-1', toolCallId: 'call-1', resumeData: { approved: true } };

			await resumeAgentBackgroundJob(restApiContext, 'project-1', 'agent-1', 'thread-1', payload);
			await resumeAgentBackgroundJob(
				restApiContext,
				'project-1',
				'agent-1',
				'thread-1',
				payload,
				'n8n-chat',
			);

			expect(vi.mocked(makeRestApiRequest).mock.calls).toEqual([
				[
					restApiContext,
					'POST',
					'/projects/project-1/agents/v2/agent-1/chat/thread-1/background-tasks/resume',
					payload,
				],
				[
					restApiContext,
					'POST',
					'/projects/project-1/agents/v2/agent-1/n8n-chat/thread-1/background-tasks/resume',
					payload,
				],
			]);
		});
	});

	it('requests the monthly budget spend for the agent', async () => {
		const spend = { spentUsd: 42.5 };
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(spend);

		const result = await getAgentBudgetSpend(restApiContext, 'project-1', 'agent-1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			restApiContext,
			'GET',
			'/projects/project-1/agents/v2/agent-1/budget',
		);
		expect(result).toBe(spend);
	});

	it('encodes the queue route identifiers for listing, editing, removal, reordering, and steering', async () => {
		const args = [restApiContext, 'project/1', 'agent/1', 'agent:chat#1'] as const;
		await getAgentChatQueue(...args);
		await updateAgentQueuedMessage(...args, 'queue/1', { message: 'edited' });
		await removeAgentQueuedMessage(...args, 'queue/1');
		await reorderAgentQueuedMessage(...args, 'queue/1', {
			targetQueueId: 'queue/2',
			expectedQueueIds: ['queue/1', 'queue/2'],
		});
		await steerAgentQueuedMessage(...args, 'queue/1', { executionId: 'A' });

		const path = '/projects/project%2F1/agents/v2/agent%2F1/chat/agent%3Achat%231/queue';
		expect(vi.mocked(makeRestApiRequest).mock.calls).toEqual([
			[restApiContext, 'GET', path],
			[restApiContext, 'PATCH', `${path}/queue%2F1`, { message: 'edited' }],
			[restApiContext, 'DELETE', `${path}/queue%2F1`],
			[
				restApiContext,
				'POST',
				`${path}/queue%2F1/reorder`,
				{ targetQueueId: 'queue/2', expectedQueueIds: ['queue/1', 'queue/2'] },
			],
			[restApiContext, 'POST', `${path}/queue%2F1/steer`, { executionId: 'A' }],
		]);
	});

	describe('getChatAttachmentUrl', () => {
		it('adds the session thread only when given', () => {
			const url = getChatAttachmentUrl(restApiContext, 'p1', 'a1', 'att-1');
			expect(url).toBe('/rest/projects/p1/agents/v2/a1/chat/attachments/att-1');
			expect(getChatAttachmentUrl(restApiContext, 'p1', 'a1', 'att-1', 'chat', 'th/1')).toBe(
				`${url}?threadId=th%2F1`,
			);
		});
	});

	describe('getSessionFiles', () => {
		it('lists the files of a preview session', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ files: [] });

			await expect(getSessionFiles(restApiContext, 'p1', 'a1', 'th/1')).resolves.toEqual({
				files: [],
			});

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'GET',
				'/projects/p1/agents/v2/a1/chat/th%2F1/files',
			);
		});

		it('lists the files of an n8n Chat session on the n8n Chat route', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ files: [] });

			await getSessionFiles(restApiContext, 'p1', 'a1', 'th-1', 'n8n-chat');

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'GET',
				'/projects/p1/agents/v2/a1/n8n-chat/th-1/files',
			);
		});

		it('lists the files of a system agent session on the system route, without a project', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ files: [] });

			await getSessionFiles(restApiContext, 'p1', 'assistant', 'th-1', 'system');

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'GET',
				'/agents/system/assistant/chat/th-1/files',
			);
		});
	});

	describe('getChatMessages', () => {
		it('percent-encodes the thread id so a rotated session id survives as a URL, not a fragment', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ messages: [] });

			await getChatMessages(restApiContext, 'project-1', 'agent-1', 'agent-1:chat:bot-1-2#1');

			// Relative to `restApiContext.baseUrl` — makeRestApiRequest prepends it itself,
			// so an endpoint that already carried `/rest` would double it in production.
			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'GET',
				'/projects/project-1/agents/v2/agent-1/chat/agent-1%3Achat%3Abot-1-2%231/messages',
			);
		});
	});

	describe('generateAgentTestScenarios', () => {
		it('posts to the test-scenarios endpoint with encoded identifiers and optional previousScenarios', async () => {
			const response = { scenarios: [{ prompt: 'Scenario 1', source: { type: 'chat' } }] };
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce(response);

			const result = await generateAgentTestScenarios(restApiContext, 'project/1', 'agent/1', {
				previousScenarios: ['Old scenario'],
			});

			expect(result).toEqual(response);
			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'POST',
				'/projects/project%2F1/agents/v2/agent%2F1/chat/test-scenarios',
				{ previousScenarios: ['Old scenario'] },
			);
		});
	});

	it('encodes the Stop route identifiers', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ cancelRequested: true });

		await cancelAgentChatExecution(
			restApiContext,
			'project/1',
			'agent/1',
			'agent:chat#1',
			'execution/1',
		);

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			restApiContext,
			'DELETE',
			'/projects/project%2F1/agents/v2/agent%2F1/chat/agent%3Achat%231/executions/execution%2F1',
			{ scope: 'foreground' },
		);
	});

	describe('n8n Chat channel', () => {
		it('switches the queue, messages, and stop routes to n8n-chat', async () => {
			const args = [restApiContext, 'project-1', 'agent-1', 'thread-1'] as const;
			await getAgentChatQueue(...args, 'n8n-chat');
			await updateAgentQueuedMessage(...args, 'queue-1', { message: 'edited' }, 'n8n-chat');
			await removeAgentQueuedMessage(...args, 'queue-1', 'n8n-chat');
			await reorderAgentQueuedMessage(
				...args,
				'queue-1',
				{ targetQueueId: 'queue-2', expectedQueueIds: ['queue-1', 'queue-2'] },
				'n8n-chat',
			);
			await steerAgentQueuedMessage(...args, 'queue-1', { executionId: 'execution-1' }, 'n8n-chat');
			await getChatMessages(...args, 'n8n-chat');
			await cancelAgentChatExecution(...args, 'execution-1', 'n8n-chat');
			await cancelAgentChatRun(restApiContext, 'project-1', 'agent-1', 'run-1', 'n8n-chat');
			await getAgentTaskCancellation(...args, 'n8n-chat');

			// Relative paths only: makeRestApiRequest prepends `restApiContext.baseUrl` itself.
			const path = '/projects/project-1/agents/v2/agent-1/n8n-chat/thread-1';
			expect(vi.mocked(makeRestApiRequest).mock.calls).toEqual([
				[restApiContext, 'GET', `${path}/queue`],
				[restApiContext, 'PATCH', `${path}/queue/queue-1`, { message: 'edited' }],
				[restApiContext, 'DELETE', `${path}/queue/queue-1`],
				[
					restApiContext,
					'POST',
					`${path}/queue/queue-1/reorder`,
					{ targetQueueId: 'queue-2', expectedQueueIds: ['queue-1', 'queue-2'] },
				],
				[restApiContext, 'POST', `${path}/queue/queue-1/steer`, { executionId: 'execution-1' }],
				[restApiContext, 'GET', `${path}/messages`],
				[restApiContext, 'DELETE', `${path}/executions/execution-1`, { scope: 'foreground' }],
				[
					restApiContext,
					'DELETE',
					'/projects/project-1/agents/v2/agent-1/n8n-chat/runs/run-1',
					{ scope: 'foreground' },
				],
				[restApiContext, 'GET', `${path}/task-cancellation`],
			]);
		});
	});

	describe('getN8nChatAgent', () => {
		it('fetches one agent from the cross-project n8n Chat route', async () => {
			const item = { id: 'agent-1', name: 'Support', project: { id: 'p1', name: 'Team' } };
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce(item);

			const result = await getN8nChatAgent(restApiContext, 'agent/1');

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'GET',
				'/agents/v2/n8n-chat/agents/agent%2F1',
			);
			expect(result).toBe(item);
		});
	});

	describe('getN8nChatThread', () => {
		it('fetches one thread from the cross-project n8n Chat route', async () => {
			const summary = {
				id: 'thread/1',
				title: 'Refund status',
				updatedAt: '2025-01-02T00:00:00.000Z',
				agent: { id: 'agent-1', name: 'Support', projectId: 'project-1' },
			};
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce(summary);

			const result = await getN8nChatThread(restApiContext, 'thread/1');

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'GET',
				'/agents/v2/n8n-chat/threads/thread%2F1',
			);
			expect(result).toBe(summary);
		});
	});

	describe('deleteN8nChatThread', () => {
		it('deletes one of the own n8n Chat threads', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce({ success: true });

			const result = await deleteN8nChatThread(restApiContext, 'project-1', 'agent-1', 'thread/1');

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'DELETE',
				'/projects/project-1/agents/v2/agent-1/n8n-chat/thread%2F1',
			);
			expect(result).toEqual({ success: true });
		});
	});

	describe('listN8nChatAgents', () => {
		it('always filters by availableInChat, forwards paging and sort, and trims the query', async () => {
			const response = {
				count: 1,
				data: [{ id: 'agent-1', name: 'Support', project: { id: 'p1', name: 'Team' } }],
			};
			vi.mocked(getFullApiResponse).mockResolvedValueOnce(response);

			const result = await listN8nChatAgents(restApiContext, {
				query: '  support  ',
				offset: 10,
				limit: 50,
				sortBy: 'usage:desc',
			});

			expect(getFullApiResponse).toHaveBeenCalledWith(restApiContext, 'GET', '/agents/v2', {
				filter: { availableInChat: true, query: 'support' },
				offset: 10,
				limit: 50,
				sortBy: 'usage:desc',
			});
			expect(result).toBe(response);
		});

		it('omits the query from the filter when blank — not given, empty, or whitespace-only', async () => {
			vi.mocked(getFullApiResponse).mockResolvedValue({ count: 0, data: [] });

			await listN8nChatAgents(restApiContext, { offset: 0, limit: 50 });
			await listN8nChatAgents(restApiContext, { query: '   ', offset: 0, limit: 50 });

			expect(getFullApiResponse).toHaveBeenNthCalledWith(1, restApiContext, 'GET', '/agents/v2', {
				filter: { availableInChat: true },
				offset: 0,
				limit: 50,
				sortBy: undefined,
			});
			expect(getFullApiResponse).toHaveBeenNthCalledWith(2, restApiContext, 'GET', '/agents/v2', {
				filter: { availableInChat: true },
				offset: 0,
				limit: 50,
				sortBy: undefined,
			});
		});
	});

	describe('listN8nChatThreads', () => {
		it('reads the full response body, not just the data key, so nextCursor survives', async () => {
			const response = {
				data: [
					{
						id: 'thread-1',
						title: 'Support question',
						updatedAt: '2025-01-02T00:00:00.000Z',
						agent: { id: 'agent-1', name: 'Support', projectId: 'project-1' },
					},
				],
				nextCursor: '2025-01-02T00:00:00.000Z',
			};
			vi.mocked(request).mockResolvedValueOnce(response);

			const result = await listN8nChatThreads(restApiContext, { limit: 20, cursor: 'cursor-1' });

			expect(request).toHaveBeenCalledWith({
				method: 'GET',
				baseURL: restApiContext.baseUrl,
				endpoint: '/agents/v2/n8n-chat/threads',
				headers: { 'push-ref': restApiContext.pushRef },
				data: { limit: 20, cursor: 'cursor-1', agentId: undefined },
			});
			expect(result).toBe(response);
		});

		it('throws on a response body with the wrong shape', async () => {
			vi.mocked(request).mockResolvedValueOnce({ data: [], nextCursor: 123 });

			await expect(listN8nChatThreads(restApiContext, { limit: 20 })).rejects.toThrow();
		});
	});

	describe('createAgent', () => {
		it('posts the initial config and reserved agent id', async () => {
			const config: AgentJsonConfig = {
				name: 'Support Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Triage tickets.',
			};

			await createAgent(restApiContext, 'project-1', 'Support Agent', {
				id: 'agent-2',
				config,
			});

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'POST',
				'/projects/project-1/agents/v2',
				{ name: 'Support Agent', id: 'agent-2', config },
			);
		});
	});

	describe('duplicateAgent', () => {
		it('fetches the source agent, then creates a clone with the new name', async () => {
			const sourceConfig = {
				name: 'Support Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Triage tickets.',
			} as unknown as AgentJsonConfig;
			const sourceAgent = {
				id: 'agent-1',
				name: 'Support Agent',
				config: sourceConfig,
				tools: { refund_tool: { code: 'return 1', descriptor: { name: 'refund_tool' } } },
				skills: { skill_abc: { name: 'Triage', description: '', instructions: '' } },
			} as unknown as AgentResource;
			const cloned = { id: 'agent-2', name: 'Support Agent (copy)' } as unknown as AgentResource;
			vi.mocked(makeRestApiRequest)
				.mockResolvedValueOnce(sourceAgent)
				.mockResolvedValueOnce(cloned);

			const result = await duplicateAgent(
				restApiContext,
				'project-1',
				'agent-1',
				'Support Agent (copy)',
			);

			expect(result).toBe(cloned);
			expect(makeRestApiRequest).toHaveBeenNthCalledWith(
				1,
				restApiContext,
				'GET',
				'/projects/project-1/agents/v2/agent-1',
			);
			// createAgent posts the copied config with the new name overriding the source name;
			// tasks are dropped and integrations are copied without their credential.
			expect(makeRestApiRequest).toHaveBeenNthCalledWith(
				2,
				restApiContext,
				'POST',
				'/projects/project-1/agents/v2',
				{
					name: 'Support Agent (copy)',
					schema: { ...sourceConfig, name: 'Support Agent (copy)', integrations: [] },
					tools: sourceAgent.tools,
					skills: sourceAgent.skills,
				},
			);
		});

		it('copies channels without their credential so the clone opens as drafts', async () => {
			const sourceConfig = {
				name: 'Support Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Triage tickets.',
				integrations: [
					{ type: 'telegram', credentialId: 'cred-telegram-1' },
					{ type: 'slack', credentialId: 'cred-slack-1', settings: { channel: 'C1' } },
					{ type: 'n8n_chat', credentialId: '' },
				],
			} as unknown as AgentJsonConfig;
			const sourceAgent = {
				id: 'agent-1',
				name: 'Support Agent',
				config: sourceConfig,
				tools: {},
				skills: {},
			} as unknown as AgentResource;
			const cloned = { id: 'agent-2', name: 'Support Agent (copy)' } as unknown as AgentResource;
			vi.mocked(makeRestApiRequest)
				.mockResolvedValueOnce(sourceAgent)
				.mockResolvedValueOnce(cloned);

			await duplicateAgent(restApiContext, 'project-1', 'agent-1', 'Support Agent (copy)');

			const [, , , postBody] = vi.mocked(makeRestApiRequest).mock.calls[1] as [
				unknown,
				string,
				string,
				{ schema: { integrations: unknown[] } },
			];
			// Entries kept (so the builder shows "connect a channel" chips) but
			// credentialIds blanked to drafts.
			expect(postBody.schema.integrations).toEqual([
				{ type: 'telegram', credentialId: '' },
				{ type: 'slack', credentialId: '', settings: { channel: 'C1' } },
				{ type: 'n8n_chat', credentialId: '' },
			]);
		});
	});

	describe('commitAgentTestRunActions', () => {
		it('posts testChatId and actionIds to the test-run commit endpoint', async () => {
			const response = {
				committedAt: '2026-11-20T14:05:00.000Z',
				results: [{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' }],
			};
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce(response);

			const result = await commitAgentTestRunActions(restApiContext, 'project-1', 'agent-1', {
				testChatId: 'chat-1',
				actionIds: ['call-1'],
			});

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'POST',
				'/projects/project-1/agents/v2/agent-1/test-run/commit',
				{ testChatId: 'chat-1', actionIds: ['call-1'] },
			);
			expect(result).toEqual(response);
		});
	});

	describe('Human review channels', () => {
		it('lists the review channels of an agent', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValue([]);
			await getAgentHitlChannels(restApiContext, 'project 1', 'agent/1');
			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'GET',
				'/projects/project%201/agents/v2/agent%2F1/hitl/channels',
			);
		});

		it('sends the destination search as query options', async () => {
			vi.mocked(makeRestApiRequest).mockResolvedValue({ options: [] });
			const query = {
				channel: 'discord' as const,
				credentialId: 'bot',
				field: 'recipient' as const,
				query: 'approvals',
				cursor: 'next',
				guildId: '123',
			};
			await getAgentHitlChannelOptions(restApiContext, 'project-1', 'agent-1', query);
			expect(makeRestApiRequest).toHaveBeenCalledWith(
				restApiContext,
				'GET',
				'/projects/project-1/agents/v2/agent-1/hitl/channel-options',
				query,
			);
		});
	});
});
