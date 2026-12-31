import { OutputLimitReachedError } from '@n8n/agents';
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
	const testRunService = { executeDraftRun } as unknown as AgentTestRunService;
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
				source: 'chat',
				credentialProvider,
			}),
		);
		expect(createProviderMock).toHaveBeenCalledWith(credentialsService, 'project-1', user);
	});

	it('continues the same session on later turns, with the source of the preview chat', async () => {
		const run = executor();
		await run('Hi');
		await run('Next');

		expect(executeDraftRun).toHaveBeenCalledTimes(2);
		const second = executeDraftRun.mock.calls[1][0];
		expect(second).toMatchObject({
			message: 'Next',
			sessionId: 'session-1',
			newSession: false,
			previewChat: true,
			source: GOLD_CASE_REPLAY_SOURCE,
			agentId: 'agent-1',
			projectId: 'project-1',
			user,
			credentialProvider,
		});
	});

	// The orchestrator checks the thread gate of the preview chat on every turn. It refuses a thread
	// whose first execution has another source, so a replay would end with `session_not_found` on turn 2.
	// The integration test `gold-case-replay.test.ts` runs this against the real orchestrator.
	it('uses a source that the thread gate of the preview chat accepts', () => {
		const thread = {
			accessScope: 'user',
			ownerId: 'user-1',
			parentThreadId: null,
			taskId: null,
		} as AgentExecutionThread;

		expect(canContinueThreadInPreview(thread, 'user-1', GOLD_CASE_REPLAY_SOURCE, false)).toBe(true);
		expect(canContinueThreadInPreview(thread, 'user-1', 'gold-case-replay', false)).toBe(false);
	});

	it('maps a later turn that needs approval, and a later turn that throws', async () => {
		const run = executor();
		await run('Hi');
		executeDraftRun.mockResolvedValueOnce(completed('', { status: 'suspended', suspensions: [] }));
		expect(await run('Next')).toEqual({ kind: 'needs_approval' });

		executeDraftRun.mockRejectedValueOnce(new Error('forbidden'));
		expect(await run('Again')).toEqual({
			kind: 'error',
			source: 'setup',
			message: 'forbidden',
		});
	});

	it('passes the model override on every turn', async () => {
		const modelOverride = { model: 'openai/gpt-4o', credential: 'cred-1' };
		const run = createPreviewTurnExecutor(
			{ testRunService, credentialsService },
			{ ...input, modelOverride },
		);
		await run('Hi');
		await run('Next');

		expect(executeDraftRun.mock.calls[0][0]).toMatchObject({ modelOverride });
		expect(executeDraftRun.mock.calls[1][0]).toMatchObject({ modelOverride });
	});

	it('sends no model override key when none is set', async () => {
		await executor()('Hi');

		expect(executeDraftRun.mock.calls[0][0]).not.toHaveProperty('modelOverride');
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
			source: 'agent',
			message: 'The agent stopped at its iteration limit.',
		});
	});

	it('maps a session that was not found, and a misconfigured agent, to errors', async () => {
		executeDraftRun.mockResolvedValueOnce({ status: 'session_not_found' });
		expect(await executor()('Hi')).toMatchObject({ kind: 'error', source: 'setup' });

		executeDraftRun.mockResolvedValueOnce({
			status: 'agent_misconfigured',
			missing: ['model', 'credential'],
		});
		expect(await executor()('Hi')).toEqual({
			kind: 'error',
			source: 'setup',
			message: 'The agent is not runnable. Missing: model, credential',
		});
	});

	it('maps a thrown error to an error outcome and does not throw', async () => {
		executeDraftRun.mockRejectedValue(new Error('forbidden'));

		expect(await executor()('Hi')).toEqual({
			kind: 'error',
			source: 'setup',
			message: 'forbidden',
		});
	});

	it('blames the agent when its model reached the output limit', async () => {
		executeDraftRun.mockRejectedValue(new OutputLimitReachedError('Too long.', 100));

		expect(await executor()('Hi')).toEqual({
			kind: 'error',
			source: 'agent',
			message: 'Too long.',
		});
	});
});
