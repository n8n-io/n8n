import type { AgentBackgroundJobDto } from '@n8n/api-types';
import { effectScope, ref } from 'vue';

import { useAssistantBrowserTasks } from '@/features/ai/instanceAi/assistantAgent/useAssistantBrowserTasks';

const {
	cancelSystemAgentBackgroundJob,
	getSystemAgentBackgroundJobLoginToSave,
	returnSystemAgentBackgroundJobBrowserControl,
	takeSystemAgentBackgroundJobBrowserControl,
} = vi.hoisted(() => ({
	cancelSystemAgentBackgroundJob: vi.fn(),
	getSystemAgentBackgroundJobLoginToSave: vi.fn(),
	returnSystemAgentBackgroundJobBrowserControl: vi.fn(),
	takeSystemAgentBackgroundJobBrowserControl: vi.fn(),
}));
vi.mock('@/features/agents/composables/useAgentApi', () => ({
	cancelSystemAgentBackgroundJob,
	getSystemAgentBackgroundJobLoginToSave,
	returnSystemAgentBackgroundJobBrowserControl,
	takeSystemAgentBackgroundJobBrowserControl,
}));

const { showError } = vi.hoisted(() => ({ showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));

const restApiContext = { baseUrl: '/rest', pushRef: 'x' };
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext }) }));

function job(overrides: Partial<AgentBackgroundJobDto> = {}): AgentBackgroundJobDto {
	return {
		id: 'job-1',
		title: 'Read page title',
		kind: 'subagent',
		subAgentId: 'assistant-browser',
		status: 'running',
		startedAt: '2026-12-10T10:00:00.000Z',
		...overrides,
	};
}

function setup(jobs: AgentBackgroundJobDto[]) {
	const current = ref(jobs);
	const scope = effectScope();
	const browserTasks = scope.run(() =>
		useAssistantBrowserTasks(
			() => current.value,
			() => 'thread-1',
		),
	)!;
	return { ...browserTasks, current };
}

describe('useAssistantBrowserTasks', () => {
	beforeEach(() => {
		cancelSystemAgentBackgroundJob.mockReset();
		getSystemAgentBackgroundJobLoginToSave.mockReset();
		returnSystemAgentBackgroundJobBrowserControl.mockReset();
		takeSystemAgentBackgroundJobBrowserControl.mockReset();
		showError.mockReset();
	});

	it('gives the user control of the browser of the job', async () => {
		const { takeControl } = setup([job()]);

		await takeControl('job-1');

		expect(takeSystemAgentBackgroundJobBrowserControl).toHaveBeenCalledWith(
			restApiContext,
			'assistant',
			'thread-1',
			'job-1',
		);
	});

	// The job list can be older than the job, so the server decides if the job waits for the user.
	it.each([
		['runs', job()],
		[
			'waits for the user',
			job({
				status: 'suspended',
				userAction: {
					runId: 'background-approval:job-1',
					toolCallId: 'token-1',
					suspendPayload: { type: 'userAction', reason: 'Sign in.' },
				},
			}),
		],
	])('gives control back with the note through one route when the job %s', async (_, current) => {
		returnSystemAgentBackgroundJobBrowserControl.mockResolvedValue({
			userInControl: false,
			loginWillBeSaved: true,
		});
		const { returnControl } = setup([current]);

		await expect(
			returnControl('job-1', { note: 'Use the work account.', shouldSaveLogin: true }),
		).resolves.toEqual({ userInControl: false, loginWillBeSaved: true });
		expect(returnSystemAgentBackgroundJobBrowserControl).toHaveBeenCalledWith(
			restApiContext,
			'assistant',
			'thread-1',
			'job-1',
			{ note: 'Use the work account.', shouldSaveLogin: true },
		);
	});

	it('finds the login that the user can save in the browser of the job', async () => {
		getSystemAgentBackgroundJobLoginToSave.mockResolvedValue({ domain: 'github.com' });
		const { findLoginToSave } = setup([job()]);

		await expect(findLoginToSave('job-1')).resolves.toEqual({ domain: 'github.com' });
		expect(getSystemAgentBackgroundJobLoginToSave).toHaveBeenCalledWith(
			restApiContext,
			'assistant',
			'thread-1',
			'job-1',
		);
	});

	it('shows running and suspended browser jobs, and marks a suspended one as needing the user', () => {
		const { tasks, activeJobs } = setup([
			job(),
			job({ id: 'job-2', title: 'Log in', status: 'suspended' }),
			job({
				id: 'job-7',
				title: 'Sign in',
				status: 'suspended',
				userAction: {
					runId: 'background-job-job-7',
					toolCallId: 'token-1',
					suspendPayload: { type: 'userAction', reason: 'Sign in to the shop.' },
				},
			}),
			// The agent asked the user to sign in, so the user can save the login.
			job({
				id: 'job-9',
				title: 'Sign in to GitHub',
				status: 'suspended',
				userAction: {
					runId: 'background-job-job-9',
					toolCallId: 'token-3',
					suspendPayload: { type: 'userAction', reason: 'Sign in.', isLoginRequest: true },
				},
			}),
			// The user took control without a request, and the job waits for them to give it back.
			job({
				id: 'job-8',
				title: 'Compare prices',
				status: 'suspended',
				userAction: {
					runId: 'background-job-job-8',
					toolCallId: 'token-2',
					suspendPayload: {
						type: 'userAction',
						reason: 'Finish what you are doing in the browser, then give control back.',
						requestedBy: 'user',
					},
				},
			}),
			job({ id: 'job-3', status: 'completed' }),
			job({ id: 'job-4', status: 'paused' }),
			job({ id: 'job-5', subAgentId: 'other-agent' }),
			job({ id: 'job-6', kind: 'workflow', subAgentId: undefined }),
		]);

		expect(activeJobs.value.map(({ id }) => id)).toEqual([
			'job-1',
			'job-2',
			'job-7',
			'job-9',
			'job-8',
		]);
		expect(tasks.value).toEqual([
			{
				agentId: 'assistant-browser',
				taskId: 'job-1',
				title: 'Read page title',
				state: 'running',
				sessionKey: 'job-1',
			},
			{
				agentId: 'assistant-browser',
				taskId: 'job-2',
				title: 'Log in',
				state: 'running',
				sessionKey: 'job-2',
				waitsForApproval: true,
			},
			{
				agentId: 'assistant-browser',
				taskId: 'job-7',
				title: 'Sign in',
				state: 'running',
				sessionKey: 'job-7',
				userAction: { reason: 'Sign in to the shop.', userHasControl: true },
			},
			{
				agentId: 'assistant-browser',
				taskId: 'job-9',
				title: 'Sign in to GitHub',
				state: 'running',
				sessionKey: 'job-9',
				userAction: { reason: 'Sign in.', userHasControl: true, isLoginRequest: true },
			},
			{
				agentId: 'assistant-browser',
				taskId: 'job-8',
				title: 'Compare prices',
				state: 'running',
				sessionKey: 'job-8',
			},
		]);
	});

	it('drops a task once its job ends', () => {
		const { tasks, current } = setup([job()]);

		current.value = [job({ status: 'cancelled' })];

		expect(tasks.value).toEqual([]);
	});

	it('stops a task through the Assistant API', async () => {
		const { stop } = setup([job()]);

		await stop('job-1');

		expect(cancelSystemAgentBackgroundJob).toHaveBeenCalledWith(
			restApiContext,
			'assistant',
			'thread-1',
			'job-1',
		);
		expect(showError).not.toHaveBeenCalled();
	});

	it('tells the user when a stop fails', async () => {
		const error = new Error('Network error');
		cancelSystemAgentBackgroundJob.mockRejectedValue(error);
		const { stop } = setup([job()]);

		await expect(stop('job-1')).resolves.toBeUndefined();

		expect(showError).toHaveBeenCalledWith(error, "Couldn't stop the browser task. Try again.");
	});
});
