import type { AgentBackgroundJobsResponse } from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';

import {
	cancelSystemAgentBackgroundJob,
	getSystemAgentBackgroundJobLiveView,
	returnSystemAgentBackgroundJobBrowserControl,
	takeSystemAgentBackgroundJobBrowserControl,
} from './useAgentApi';

const { makeRestApiRequest } = vi.hoisted(() => ({ makeRestApiRequest: vi.fn() }));
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	makeRestApiRequest,
}));

const context = { baseUrl: '/rest', pushRef: 'push-ref' } as IRestApiContext;

describe('useAgentApi system agent background jobs', () => {
	beforeEach(() => {
		makeRestApiRequest.mockReset();
	});

	it('gets the live view of a job from the encoded system chat path', async () => {
		const liveView = {
			status: 'live',
			liveViewUrl: 'https://live.example.com/1',
			userInControl: false,
		};
		makeRestApiRequest.mockResolvedValue(liveView);

		const result = await getSystemAgentBackgroundJobLiveView(
			context,
			'assistant',
			'thread/1',
			'job 1',
		);

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/agents/system/assistant/chat/thread%2F1/background-tasks/job%201/cloud-browser-live-view',
		);
		expect(result).toEqual(liveView);
	});

	it('cancels a job through the encoded system chat path', async () => {
		const jobs: AgentBackgroundJobsResponse = { tasks: [] };
		makeRestApiRequest.mockResolvedValue(jobs);

		const result = await cancelSystemAgentBackgroundJob(context, 'assistant', 'thread/1', 'job 1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'POST',
			'/agents/system/assistant/chat/thread%2F1/background-tasks/job%201/cancel',
		);
		expect(result).toEqual(jobs);
	});

	it('takes control of the browser of a job through the encoded system chat path', async () => {
		await takeSystemAgentBackgroundJobBrowserControl(context, 'assistant', 'thread/1', 'job 1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'POST',
			'/agents/system/assistant/chat/thread%2F1/background-tasks/job%201/cloud-browser/take-control',
		);
	});

	it.each([
		['with the note', 'Use the work account.', { note: 'Use the work account.' }],
		['without a note', undefined, {}],
	])('gives control of the browser of a job back %s', async (_, note, body) => {
		await returnSystemAgentBackgroundJobBrowserControl(
			context,
			'assistant',
			'thread/1',
			'job 1',
			note,
		);

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'POST',
			'/agents/system/assistant/chat/thread%2F1/background-tasks/job%201/cloud-browser/return-control',
			body,
		);
	});
});
