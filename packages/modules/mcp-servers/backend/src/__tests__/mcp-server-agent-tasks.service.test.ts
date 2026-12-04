import type { Logger } from '@n8n/backend-common';
import type { CacheService, UrlService } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import type { McpServersConfig } from '../mcp-servers.config';
import type { AgentTurnExecution, AgentTurnSnapshot } from '../ports/agent-tool.port';
import { McpServerAgentTasks } from '../services/mcp-server-agent-tasks.service';
import type { McpServerRunCap } from '../services/mcp-server-run-cap.service';
import { toTaskId } from '../utils/mcp-server-agent-task';
import { mockMcpServerPorts } from './test-utils/ports';

const SESSION = 'a1B2c3D4e5';
const STARTED_AT = Date.now() - 10_000;
const TASK_ID = toTaskId(SESSION, STARTED_AT);
const SERVER = mock<McpServer>({ id: 'server-1', projectId: 'project-1' });
const CALLER = { serverId: 'server-1', userId: 'user-1' };

function execution(overrides: Partial<AgentTurnExecution>): AgentTurnExecution {
	return {
		id: 'e1',
		status: 'success',
		hitlStatus: null,
		finishReason: null,
		createdAt: STARTED_AT + 100,
		updatedAt: STARTED_AT + 4_000,
		stoppedAt: STARTED_AT + 4_000,
		timeline: [{ type: 'text', content: 'Done.' }],
		...overrides,
	};
}

function snapshot(overrides: Partial<AgentTurnSnapshot> = {}): AgentTurnSnapshot {
	return {
		agentId: 'agent-1',
		agentName: 'Invoice specialist',
		projectId: 'project-1',
		sessionTitle: 'Invoice 4411',
		executions: [execution({})],
		pendingApprovals: [],
		waitsForOtherInput: false,
		queuedMessages: 0,
		...overrides,
	};
}

function setup() {
	const store = new Map<string, unknown>();
	const cache = mock<CacheService>();
	cache.get.mockImplementation(async (key: string) => store.get(key) as never);
	cache.set.mockImplementation(async (key: string, value: unknown) => {
		store.set(key, value);
	});
	const urls = mock<UrlService>();
	urls.getInstanceBaseUrl.mockReturnValue('http://localhost:5678');
	const { agents } = mockMcpServerPorts();
	const toolCalls = mock<McpServerToolCallRepository>();
	toolCalls.finishUnfinishedAgentCall.mockResolvedValue(true);
	const tasks = new McpServerAgentTasks(
		cache,
		urls,
		agents,
		mock<McpServerRunCap>(),
		mock<McpServersConfig>({ agentMaxRunMinutes: 60 }),
		toolCalls,
		mock<Logger>(),
	);
	return { tasks, agents, toolCalls };
}

describe('McpServerAgentTasks', () => {
	it('finishes the log row of the tool call once when the task completes', async () => {
		const { tasks, agents, toolCalls } = setup();
		agents.readTurn.mockResolvedValue(snapshot());

		await tasks.view(SERVER, CALLER, TASK_ID);
		await tasks.view(SERVER, CALLER, TASK_ID);

		expect(toolCalls.finishUnfinishedAgentCall).toHaveBeenCalledTimes(1);
		expect(toolCalls.finishUnfinishedAgentCall).toHaveBeenCalledWith(
			'server-1',
			SESSION,
			{ from: new Date(STARTED_AT - 60_000), to: new Date(STARTED_AT) },
			{ status: 'success', durationMs: 4_000, errorMessage: null },
		);
	});

	it('tries again on the next poll when the log row did not exist yet', async () => {
		const { tasks, agents, toolCalls } = setup();
		agents.readTurn.mockResolvedValue(snapshot());
		toolCalls.finishUnfinishedAgentCall.mockResolvedValueOnce(false);

		await tasks.view(SERVER, CALLER, TASK_ID);
		await tasks.view(SERVER, CALLER, TASK_ID);
		await tasks.view(SERVER, CALLER, TASK_ID);

		expect(toolCalls.finishUnfinishedAgentCall).toHaveBeenCalledTimes(2);
	});

	it('finishes the log row as an error when the session was stopped', async () => {
		const { tasks, agents, toolCalls } = setup();
		agents.readTurn.mockResolvedValue(
			snapshot({ executions: [execution({ status: 'cancelled' })] }),
		);

		await tasks.view(SERVER, CALLER, TASK_ID);

		expect(toolCalls.finishUnfinishedAgentCall).toHaveBeenCalledWith(
			'server-1',
			SESSION,
			expect.anything(),
			expect.objectContaining({ status: 'error', errorMessage: 'The session was stopped.' }),
		);
	});

	it('finishes the log row as stopped when the client cancels the task', async () => {
		const { tasks, agents, toolCalls } = setup();
		agents.readTurn.mockResolvedValue(
			snapshot({ executions: [execution({ status: 'running', updatedAt: Date.now() })] }),
		);

		await tasks.cancel(SERVER, CALLER, TASK_ID);

		expect(agents.stopSession).toHaveBeenCalledWith('project-1', CALLER, SESSION);
		expect(toolCalls.finishUnfinishedAgentCall).toHaveBeenCalledWith(
			'server-1',
			SESSION,
			expect.anything(),
			expect.objectContaining({ status: 'error', errorMessage: 'The session was stopped.' }),
		);
	});

	it('leaves the log row open while the task works', async () => {
		const { tasks, agents, toolCalls } = setup();
		agents.readTurn.mockResolvedValue(
			snapshot({ executions: [execution({ status: 'running', updatedAt: Date.now() })] }),
		);

		await tasks.view(SERVER, CALLER, TASK_ID);

		expect(toolCalls.finishUnfinishedAgentCall).not.toHaveBeenCalled();
	});

	describe('answers to an approval', () => {
		const parked = execution({
			hitlStatus: 'suspended',
			timeline: [{ type: 'suspension', toolCallId: 'call-1', toolName: 'send_refund' }],
		});

		function setupApproval() {
			const setupResult = setup();
			setupResult.agents.readTurn.mockResolvedValue(
				snapshot({
					executions: [parked],
					pendingApprovals: [
						{
							toolCallId: 'call-1',
							toolName: 'send_refund',
							displayName: null,
							description: null,
							args: {},
						},
					],
				}),
			);
			setupResult.agents.answerApproval.mockResolvedValue({ status: 'not_found' });
			return setupResult;
		}

		it.each([
			['accept with no content', { action: 'accept' }, { approved: true }],
			[
				'accept with a note',
				{ action: 'accept', content: { note: ' ok ' } },
				{ approved: true, reason: 'ok' },
			],
			[
				'accept with approve false',
				{ action: 'accept', content: { approve: false } },
				{ approved: false },
			],
			[
				'decline',
				{ action: 'decline' },
				{ approved: false, reason: 'The user declined the action.' },
			],
			[
				'decline with a note',
				{ action: 'decline', content: { note: 'Wrong amount.' } },
				{ approved: false, reason: 'Wrong amount.' },
			],
		])('maps %s', async (_name, response, decision) => {
			const { tasks, agents } = setupApproval();

			await tasks.update(SERVER, CALLER, TASK_ID, { 'call-1': response });

			expect(agents.answerApproval).toHaveBeenCalledWith(
				'project-1',
				CALLER,
				SESSION,
				'call-1',
				decision,
				expect.anything(),
			);
		});
	});
});
