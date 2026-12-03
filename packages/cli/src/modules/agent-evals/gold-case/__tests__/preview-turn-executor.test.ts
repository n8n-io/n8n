import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import type {
	AgentTestRunResult,
	AgentTestRunService,
} from '@/modules/agents/agent-test-run.service';

import type { AgentExecutionThread } from '@/modules/agents/entities/agent-execution-thread.entity';
import { canContinueThreadInPreview } from '@/modules/agents/utils/agent-thread-access';

import { GOLD_CASE_REPLAY_SOURCE, createPreviewTurnExecutor } from '../preview-turn-executor';

const { createProviderMock } = vi.hoisted(() => ({ createProviderMock: vi.fn() }));
vi.mock('@/modules/agents/utils/agent-credential-provider', () => ({
	createAgentCredentialProvider: (...args: unknown[]) => createProviderMock(...args),
}));

describe('createPreviewTurnExecutor', () => {
	const user = mock<User>({ id: 'user-1' });
	const credentialsService = mock<CredentialsService>();
	const credentialProvider = { list: vi.fn() };
	const executeDraftRun = vi.fn<(input: Record<string, unknown>) => Promise<AgentTestRunResult>>();
	const executePreparedDraftRun =
		vi.fn<(input: Record<string, unknown>) => Promise<AgentTestRunResult>>();
	const testRunService = {
		executeDraftRun,
		executePreparedDraftRun,
	} as unknown as AgentTestRunService;
	const input = { agentId: 'agent-1', projectId: 'project-1', user, sessionId: 'session-1' };

	const completed = (response: string, extra: Record<string, unknown> = {}): AgentTestRunResult =>
		({
			status: 'completed',
			response,
			executionId: 'exec-1',
			sessionId: 'session-1',
			...extra,
		}) as AgentTestRunResult;

	beforeEach(() => {
		vi.clearAllMocks();
		createProviderMock.mockReturnValue(credentialProvider);
		executeDraftRun.mockResolvedValue(completed('Hello'));
		executePreparedDraftRun.mockResolvedValue(completed('Hello'));
	});

	const executor = () => createPreviewTurnExecutor({ testRunService, credentialsService }, input);

	it('runs the first turn as a new preview session with the given session id', async () => {
		await executor()('Hi');

		expect(executeDraftRun).toHaveBeenCalledWith(
			expect.objectContaining({
				agentId: 'agent-1',
				projectId: 'project-1',
				user,
				message: 'Hi',
				sessionId: 'session-1',
				newSession: true,
				previewChat: true,
				source: 'gold-case-replay',
				credentialProvider,
			}),
		);
		expect(createProviderMock).toHaveBeenCalledWith(credentialsService, 'project-1', user);
	});

	it('runs later turns on the prepared path of the same session, not through the thread gate', async () => {
		const run = executor();
		await run('Hi');
		await run('Next');

		expect(executeDraftRun).toHaveBeenCalledTimes(1);
		expect(executePreparedDraftRun).toHaveBeenCalledTimes(1);
		const second = executePreparedDraftRun.mock.calls[0][0];
		expect(second).toMatchObject({
			message: 'Next',
			sessionId: 'session-1',
			sessionMode: 'existing',
			previewChat: true,
			source: GOLD_CASE_REPLAY_SOURCE,
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
		});
		expect(second).not.toHaveProperty('newSession');
		expect(second).not.toHaveProperty('credentialProvider');
	});

	// The thread gate of the preview chat refuses a thread whose first execution has another source.
	// A later turn that went through `executeDraftRun` would end with `session_not_found`.
	it('uses a source that the thread gate of the preview chat refuses, so later turns must skip it', () => {
		const thread = {
			accessScope: 'user',
			ownerId: 'user-1',
			parentThreadId: null,
			taskId: null,
		} as AgentExecutionThread;

		expect(canContinueThreadInPreview(thread, 'user-1', 'chat', false)).toBe(true);
		expect(canContinueThreadInPreview(thread, 'user-1', GOLD_CASE_REPLAY_SOURCE, false)).toBe(
			false,
		);
	});

	it('maps a later turn that needs approval, and a later turn that throws', async () => {
		const run = executor();
		await run('Hi');
		executePreparedDraftRun.mockResolvedValueOnce(
			completed('', { status: 'suspended', suspensions: [] }),
		);
		expect(await run('Next')).toEqual({ kind: 'needs_approval' });

		executePreparedDraftRun.mockRejectedValueOnce(new Error('forbidden'));
		expect(await run('Again')).toEqual({ kind: 'error', message: 'forbidden' });
	});

	it('passes the abort signal on', async () => {
		const abortSignal = new AbortController().signal;
		await createPreviewTurnExecutor(
			{ testRunService, credentialsService },
			{ ...input, abortSignal },
		)('Hi');

		expect(executeDraftRun.mock.calls[0][0]).toMatchObject({ abortSignal });
	});

	it('maps a completed run to a reply with the response and the execution id', async () => {
		expect(await executor()('Hi')).toEqual({
			kind: 'reply',
			response: 'Hello',
			executionId: 'exec-1',
		});
	});

	it('maps a suspended run to needs_approval', async () => {
		executeDraftRun.mockResolvedValue(completed('', { status: 'suspended', suspensions: [] }));

		expect(await executor()('Hi')).toEqual({ kind: 'needs_approval' });
	});

	it('maps a run that stopped on the iteration limit to an error', async () => {
		executeDraftRun.mockResolvedValue(completed('half', { maxIterations: true }));

		expect(await executor()('Hi')).toEqual({
			kind: 'error',
			message: 'The agent stopped at its iteration limit.',
		});
	});

	it('maps a session that was not found, and a misconfigured agent, to errors', async () => {
		executeDraftRun.mockResolvedValueOnce({ status: 'session_not_found' });
		expect(await executor()('Hi')).toMatchObject({ kind: 'error' });

		executeDraftRun.mockResolvedValueOnce({
			status: 'agent_misconfigured',
			missing: ['model', 'credential'],
		});
		expect(await executor()('Hi')).toEqual({
			kind: 'error',
			message: 'The agent is not runnable. Missing: model, credential',
		});
	});

	it('maps a thrown error to an error outcome and does not throw', async () => {
		executeDraftRun.mockRejectedValue(new Error('forbidden'));

		expect(await executor()('Hi')).toEqual({ kind: 'error', message: 'forbidden' });
	});
});
