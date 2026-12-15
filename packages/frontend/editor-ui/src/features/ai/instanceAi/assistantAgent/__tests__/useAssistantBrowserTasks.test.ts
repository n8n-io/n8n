import type { AgentBackgroundJobDto } from '@n8n/api-types';
import { effectScope, ref } from 'vue';

import { useAssistantBrowserTasks } from '@/features/ai/instanceAi/assistantAgent/useAssistantBrowserTasks';

const { cancelSystemAgentBackgroundJob } = vi.hoisted(() => ({
	cancelSystemAgentBackgroundJob: vi.fn(),
}));
vi.mock('@/features/agents/composables/useAgentApi', () => ({ cancelSystemAgentBackgroundJob }));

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
		showError.mockReset();
	});

	it('shows running and suspended browser jobs, and marks a suspended one as needing the user', () => {
		const { tasks, activeJobs } = setup([
			job(),
			job({ id: 'job-2', title: 'Log in', status: 'suspended' }),
			job({ id: 'job-3', status: 'completed' }),
			job({ id: 'job-4', status: 'paused' }),
			job({ id: 'job-5', subAgentId: 'other-agent' }),
			job({ id: 'job-6', kind: 'workflow', subAgentId: undefined }),
		]);

		expect(activeJobs.value.map(({ id }) => id)).toEqual(['job-1', 'job-2']);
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
