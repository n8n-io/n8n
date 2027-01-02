import type { BuiltTool, ToolContext } from '@n8n/agents';
import { ConflictError, UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import type { AgentWakeupTimer } from '../../entities/agent-wakeup-timer.entity';
import type { AgentWakeupTimerService } from '../agent-wakeup-timer.service';
import { createWakeupTimersTool } from '../wakeup-timer-tools';

describe('createWakeupTimersTool', () => {
	const now = new Date('2026-12-14T12:00:00.000Z');
	let wakeupTimerService: ReturnType<typeof mock<AgentWakeupTimerService>>;

	const makeCtx = (persistence?: ToolContext['persistence']): ToolContext =>
		({
			persistence,
		}) as unknown as ToolContext;

	const invoke = async (tool: BuiltTool, input: unknown, ctx: ToolContext) => {
		expect(tool.handler).toBeDefined();
		return await tool.handler!(input, ctx);
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
		wakeupTimerService = mock<AgentWakeupTimerService>();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('rejects when no persisted session is active', async () => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		const result = await invoke(tool, { action: 'list' }, makeCtx(undefined));

		expect(result).toEqual({
			status: 'rejected',
			note: 'Wakeup timers require a persisted conversation session; none is active.',
		});
	});

	it('rejects inside scheduled task sessions', async () => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		const result = await invoke(
			tool,
			{ action: 'schedule', delaySeconds: 600, reason: 'Check again' },
			makeCtx({ threadId: 'task-thread-1', resourceId: 'task:task-1' }),
		);

		expect(result).toEqual({
			status: 'rejected',
			note: 'Wakeup timers are not available inside scheduled task sessions.',
		});
	});

	it('rejects schedule calls that provide both delaySeconds and wakeAt', async () => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		const result = await invoke(
			tool,
			{
				action: 'schedule',
				delaySeconds: 600,
				wakeAt: '2026-12-14T12:30:00.000Z',
				reason: 'Check status',
			},
			makeCtx({ threadId: 'thread-1', resourceId: 'draft-chat:user-1' }),
		);

		expect(result).toEqual({
			status: 'rejected',
			note: 'Provide either delaySeconds or wakeAt, not both.',
		});
	});

	it('schedules a timer from delaySeconds and returns its id and ISO timestamp', async () => {
		const expectedWakeAt = new Date('2026-12-14T12:30:00.000Z');
		wakeupTimerService.scheduleWakeup.mockResolvedValue({
			id: 'timer-1',
			wakeAt: expectedWakeAt,
			reason: 'Follow up in 30 minutes',
			mode: 'same_session',
		} as AgentWakeupTimer);

		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		const result = await invoke(
			tool,
			{ action: 'schedule', delaySeconds: 1800, reason: 'Follow up in 30 minutes' },
			makeCtx({ threadId: 'thread-1', resourceId: 'draft-chat:user-1' }),
		);

		expect(result).toEqual({
			status: 'scheduled',
			timerId: 'timer-1',
			wakeAt: '2026-12-14T12:30:00.000Z',
			reason: 'Follow up in 30 minutes',
			mode: 'same_session',
		});
		expect(wakeupTimerService.scheduleWakeup).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: 'thread-1',
				agentId: 'agent-1',
				projectId: 'project-1',
				resourceId: 'draft-chat:user-1',
				wakeAt: expectedWakeAt,
				reason: 'Follow up in 30 minutes',
				mode: 'same_session',
			}),
		);
	});

	it('passes mode: new_session through when scheduling a fresh-session wakeup', async () => {
		const expectedWakeAt = new Date('2026-12-14T12:30:00.000Z');
		wakeupTimerService.scheduleWakeup.mockResolvedValue({
			id: 'timer-2',
			wakeAt: expectedWakeAt,
			reason: 'Run one-off check',
			mode: 'new_session',
		} as AgentWakeupTimer);

		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		const result = await invoke(
			tool,
			{
				action: 'schedule',
				delaySeconds: 1800,
				reason: 'Run one-off check',
				mode: 'new_session',
			},
			makeCtx({ threadId: 'thread-1', resourceId: 'draft-chat:user-1' }),
		);

		expect(result).toEqual({
			status: 'scheduled',
			timerId: 'timer-2',
			wakeAt: '2026-12-14T12:30:00.000Z',
			reason: 'Run one-off check',
			mode: 'new_session',
		});
		expect(wakeupTimerService.scheduleWakeup).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'new_session' }),
		);
	});

	it('forwards UserError messages but hides internal infrastructure errors', async () => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		wakeupTimerService.scheduleWakeup.mockRejectedValueOnce(
			new UserError('Wake time must be at least 10 seconds in the future.'),
		);
		const userErrResult = await invoke(
			tool,
			{ action: 'schedule', delaySeconds: 5, reason: 'Too soon' },
			makeCtx({ threadId: 'thread-1', resourceId: 'draft-chat:user-1' }),
		);
		expect(userErrResult).toEqual({
			status: 'rejected',
			note: 'Wake time must be at least 10 seconds in the future.',
		});

		wakeupTimerService.scheduleWakeup.mockRejectedValueOnce(
			new Error('ECONNREFUSED postgres:5432'),
		);
		const infraErrResult = await invoke(
			tool,
			{ action: 'schedule', delaySeconds: 600, reason: 'Check status' },
			makeCtx({ threadId: 'thread-1', resourceId: 'draft-chat:user-1' }),
		);
		expect(infraErrResult).toEqual({
			status: 'rejected',
			note: 'Failed to schedule wakeup timer. Try again later.',
		});
	});

	it('cancels all pending timers when all: true is passed', async () => {
		wakeupTimerService.cancelAllForThread.mockResolvedValue(2);

		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		const result = await invoke(
			tool,
			{ action: 'cancel', all: true },
			makeCtx({ threadId: 'thread-1', resourceId: 'draft-chat:user-1' }),
		);

		expect(result).toEqual({ status: 'ok', cancelledCount: 2 });
	});

	it('exposes a top-level object JSON schema compatible with LLM tool APIs', () => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		expect(tool.inputSchema).toBeInstanceOf(z.ZodType);
		const jsonSchema = z.toJSONSchema(tool.inputSchema as z.ZodType);
		expect(jsonSchema.type).toBe('object');
	});

	it('rejects schedule calls that omit reason', async () => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		const result = await invoke(
			tool,
			{ action: 'schedule', delaySeconds: 600 },
			makeCtx({ threadId: 'thread-1', resourceId: 'draft-chat:user-1' }),
		);

		expect(result).toEqual({
			status: 'rejected',
			note: 'Provide a non-empty reason describing what to check or follow up on when scheduling a wakeup timer.',
		});
	});

	it('rejects unsupported evaluation resourceIds', async () => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		const result = await invoke(
			tool,
			{ action: 'schedule', delaySeconds: 600, reason: 'Check back' },
			makeCtx({ threadId: 'eval-thread-1', resourceId: 'eval-run:123' }),
		);

		expect(result).toEqual({
			status: 'rejected',
			note: 'Wakeup timers are not available in this session type.',
		});
		expect(wakeupTimerService.scheduleWakeup).not.toHaveBeenCalled();
	});

	it('allows plain and eval resourceIds and computes delaySeconds from the injected clock when enabled', async () => {
		const pinnedNow = new Date('2027-09-13T09:00:00.000Z');
		const expectedWakeAt = new Date('2027-09-13T09:30:00.000Z');
		wakeupTimerService.scheduleWakeup.mockResolvedValue({
			id: 'eval-timer-1',
			wakeAt: expectedWakeAt,
			reason: 'Poll build status',
			mode: 'same_session',
		} as AgentWakeupTimer);

		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
			now: () => pinnedNow,
			allowEvalResourceId: true,
		});

		const evalResult = await invoke(
			tool,
			{ action: 'schedule', delaySeconds: 1800, reason: 'Poll build status' },
			makeCtx({ threadId: 'eval-thread-1', resourceId: 'eval-user-abc' }),
		);

		expect(evalResult).toEqual({
			status: 'scheduled',
			timerId: 'eval-timer-1',
			wakeAt: '2027-09-13T09:30:00.000Z',
			reason: 'Poll build status',
			mode: 'same_session',
		});
		expect(wakeupTimerService.scheduleWakeup).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: 'eval-thread-1',
				resourceId: 'eval-user-abc',
				wakeAt: expectedWakeAt,
			}),
		);

		const plainResult = await invoke(
			tool,
			{ action: 'schedule', delaySeconds: 1800, reason: 'Poll build status' },
			makeCtx({ threadId: 'eval-thread-2', resourceId: 'user-a' }),
		);
		expect(plainResult).toEqual({
			status: 'scheduled',
			timerId: 'eval-timer-1',
			wakeAt: '2027-09-13T09:30:00.000Z',
			reason: 'Poll build status',
			mode: 'same_session',
		});

		const taskResult = await invoke(
			tool,
			{ action: 'schedule', delaySeconds: 600, reason: 'Check back' },
			makeCtx({ threadId: 'task-thread-1', resourceId: 'task:task-1' }),
		);
		expect(taskResult).toEqual({
			status: 'rejected',
			note: 'Wakeup timers are not available inside scheduled task sessions.',
		});
	});

	it('rejects schedule when the run abort signal is already aborted', async () => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});
		const abortController = new AbortController();
		abortController.abort();

		const result = await invoke(
			tool,
			{ action: 'schedule', delaySeconds: 600, reason: 'Check back' },
			{
				...makeCtx({ threadId: 'thread-1', resourceId: 'draft-chat:user-1' }),
				abortSignal: abortController.signal,
			},
		);

		expect(result).toEqual({
			status: 'rejected',
			note: 'Session was stopped.',
		});
		expect(wakeupTimerService.scheduleWakeup).not.toHaveBeenCalled();
	});

	it.each([
		['offset-less timestamp', '2026-12-14T15:30:00'],
		['impossible calendar date', '2027-02-30T09:00:00Z'],
		['impossible timezone offset', '2026-12-14T15:30:00+25:00'],
	])('rejects wakeAt with %s (%s)', async (_label, wakeAt) => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		const result = await invoke(
			tool,
			{ action: 'schedule', wakeAt, reason: 'Check back' },
			makeCtx({ threadId: 'thread-1', resourceId: 'draft-chat:user-1' }),
		);

		expect(result).toEqual({
			status: 'rejected',
			note: 'wakeAt must be a valid ISO-8601 timestamp with an explicit timezone offset (for example, "2026-12-14T15:30:00Z").',
		});
		expect(wakeupTimerService.scheduleWakeup).not.toHaveBeenCalled();
	});

	it('returns rejected when cancelling a timer that is currently firing', async () => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});
		wakeupTimerService.cancelWakeup.mockRejectedValue(
			new ConflictError('Wakeup timer is currently firing and cannot be cancelled.'),
		);

		const result = await invoke(
			tool,
			{ action: 'cancel', timerId: 'timer-1' },
			makeCtx({ threadId: 'thread-1', resourceId: 'draft-chat:user-1' }),
		);

		expect(result).toEqual({
			status: 'rejected',
			note: 'Wakeup timer is currently firing and cannot be cancelled.',
		});
	});

	it('instructs the agent to speak in plain language and explains new_session isolation', () => {
		const tool = createWakeupTimersTool({
			agentId: 'agent-1',
			projectId: 'project-1',
			wakeupTimerService,
		});

		expect(tool.systemInstruction).toContain('plain language');
		expect(tool.systemInstruction).toContain('timer IDs');
		expect(tool.systemInstruction).toContain('UTC timestamps');
		expect(tool.systemInstruction).toContain('does not auto-reply');
	});
});
