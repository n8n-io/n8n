import type { AgentBackgroundJobsResponse } from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';

import {
	cancelSystemAgentBackgroundJob,
	getSystemAgentBackgroundJobLiveView,
	getSystemAgentBackgroundJobLoginToSave,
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
		[
			'with the note, and asks to save the login',
			{ note: 'Use the work account.', shouldSaveLogin: true },
			{ note: 'Use the work account.', shouldSaveLogin: true },
		],
		[
			'without a note, and with the choice not to save the login',
			{ shouldSaveLogin: false },
			{ shouldSaveLogin: false },
		],
		['with an empty note and no choice about the login', { note: '' }, {}],
		['without options', undefined, {}],
	])('gives control of the browser of a job back %s', async (_, options, body) => {
		makeRestApiRequest.mockResolvedValue({ userInControl: false, loginWillBeSaved: true });

		await expect(
			returnSystemAgentBackgroundJobBrowserControl(
				context,
				'assistant',
				'thread/1',
				'job 1',
				options,
			),
		).resolves.toEqual({ userInControl: false, loginWillBeSaved: true });
		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'POST',
			'/agents/system/assistant/chat/thread%2F1/background-tasks/job%201/cloud-browser/return-control',
			body,
		);
	});

	it('gets the login that the user can save from the encoded system chat path', async () => {
		makeRestApiRequest.mockResolvedValue({ domain: 'github.com' });

		await expect(
			getSystemAgentBackgroundJobLoginToSave(context, 'assistant', 'thread/1', 'job 1'),
		).resolves.toEqual({ domain: 'github.com' });
		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/agents/system/assistant/chat/thread%2F1/background-tasks/job%201/cloud-browser/login-to-save',
		);
	});
});
