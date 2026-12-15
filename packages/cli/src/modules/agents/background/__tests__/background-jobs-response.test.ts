import { toBackgroundJobsResponse } from '../background-jobs-response';

type Job = Parameters<typeof toBackgroundJobsResponse>[0][number];

const createdAt = new Date('2026-12-09T10:00:00.000Z');

function job(overrides: Partial<Job>): Job {
	return {
		id: 'job-1',
		title: 'Find the price',
		kind: 'subagent',
		status: 'completed',
		createdAt,
		...overrides,
	} as Job;
}

describe('toBackgroundJobsResponse', () => {
	it('lists as pending only the jobs that ended and were not reported yet', () => {
		const response = toBackgroundJobsResponse([
			job({ id: 'running', status: 'running' }),
			job({ id: 'suspended', status: 'suspended' }),
			job({ id: 'paused', status: 'paused' }),
			job({ id: 'reported', status: 'completed', notifiedAt: createdAt }),
			job({ id: 'completed', status: 'completed' }),
			job({ id: 'failed', status: 'failed' }),
		]);

		expect(response.pendingTaskIds).toEqual(['completed', 'failed']);
	});

	it('gives the sub-agent, its thread, the plan task, the stop request, the end time and a redacted approval', () => {
		const settledAt = new Date('2026-12-09T10:05:00.000Z');

		const response = toBackgroundJobsResponse([
			job({
				status: 'suspended',
				subAgentId: 'browser-agent',
				childThreadId: 'child-thread-1',
				planId: 'plan-1',
				planTaskId: 'task-1',
				pauseRequestId: 'pause-1',
				settledAt,
				approval: {
					runId: 'background-job-job-1',
					toolCallId: 'token-1',
					suspendPayload: { args: { password: 'hunter2' } },
				},
			}),
		]);

		expect(response.tasks).toEqual([
			{
				id: 'job-1',
				title: 'Find the price',
				kind: 'subagent',
				subAgentId: 'browser-agent',
				childThreadId: 'child-thread-1',
				status: 'suspended',
				planTask: { planId: 'plan-1', planTaskId: 'task-1' },
				pauseRequested: true,
				approval: {
					runId: 'background-job-job-1',
					toolCallId: 'token-1',
					suspendPayload: { args: { password: '[REDACTED]' } },
				},
				startedAt: '2026-12-09T10:00:00.000Z',
				settledAt: '2026-12-09T10:05:00.000Z',
			},
		]);
	});

	it('shows the fields of a new credential on its card, but still removes a value that looks like a secret', () => {
		const [task] = toBackgroundJobsResponse([
			job({
				status: 'suspended',
				approval: {
					runId: 'background-job-job-1',
					toolCallId: 'token-1',
					suspendPayload: {
						toolName: 'browser_create_credential',
						args: {
							type: 'oAuth2Api',
							data: {
								accessTokenUrl: 'https://example.com/token',
								clientSecret: 'from the page',
								note: 'key sk-ant-abcdefghijklmnopqrst',
							},
						},
					},
				},
			}),
		]).tasks;

		expect(task.approval?.suspendPayload).toEqual({
			toolName: 'browser_create_credential',
			args: {
				type: 'oAuth2Api',
				data: {
					accessTokenUrl: 'https://example.com/token',
					clientSecret: 'from the page',
					note: 'key [REDACTED]',
				},
			},
		});
	});

	it('gives a redacted user action in its own field', () => {
		const [task] = toBackgroundJobsResponse([
			job({
				status: 'suspended',
				userAction: {
					runId: 'background-job-job-1',
					toolCallId: 'token-1',
					suspendPayload: { type: 'userAction', reason: 'Sign in.', password: 'hunter2' },
				},
			}),
		]).tasks;

		expect(task.userAction).toEqual({
			runId: 'background-job-job-1',
			toolCallId: 'token-1',
			suspendPayload: { type: 'userAction', reason: 'Sign in.', password: '[REDACTED]' },
		});
		expect(task).not.toHaveProperty('approval');
	});

	it.each([
		{ planId: 'plan-1', planTaskId: null },
		{ planId: null, planTaskId: 'task-1' },
	])('gives no plan task without both ids (%j)', (ids) => {
		const [task] = toBackgroundJobsResponse([job(ids)]).tasks;

		expect(task).not.toHaveProperty('planTask');
	});
});
