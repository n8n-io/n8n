import type { AgentBackgroundJobDto, CloudBrowserLiveView } from '@n8n/api-types';
import { effectScope, nextTick, ref } from 'vue';

import { useAssistantBrowserLiveViews } from '../useAssistantBrowserLiveViews';

const { getSystemAgentBackgroundJobLiveView } = vi.hoisted(() => ({
	getSystemAgentBackgroundJobLiveView: vi.fn(),
}));
vi.mock('@/features/agents/composables/useAgentApi', () => ({
	getSystemAgentBackgroundJobLiveView,
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest', pushRef: 'x' } }),
}));

const RETRY_MS = 3_000;
const LIVE: CloudBrowserLiveView = {
	status: 'live',
	liveViewUrl: 'https://live.example.com/1',
	userInControl: false,
	sessionId: 'sess-1',
	windowId: 'page-1',
};
// The Browsers card and the preview tab read it in this shape.
const LIVE_VIEW = {
	status: 'live',
	liveViewUrl: 'https://live.example.com/1',
	windowId: 'job-1',
	userHasTakenOver: false,
};

type Job = Pick<AgentBackgroundJobDto, 'id' | 'status'>;

const scopes: Array<ReturnType<typeof effectScope>> = [];

function setup(jobs: Job[]) {
	const current = ref(jobs);
	const scope = effectScope();
	scopes.push(scope);
	const { views } = scope.run(() =>
		useAssistantBrowserLiveViews(
			() => current.value,
			() => 'thread-1',
		),
	)!;
	return { views, current, scope };
}

/** Lets the pending requests answer and Vue apply what they set. */
async function settle() {
	await vi.advanceTimersByTimeAsync(0);
	await nextTick();
}

function addLiveViewFrame(jobId: string, src = 'https://live.example.com/1') {
	const frame = document.createElement('iframe');
	frame.src = src;
	frame.setAttribute('data-cloud-browser-task-id', jobId);
	document.body.appendChild(frame);
	return frame;
}

function postDisconnected(frame: HTMLIFrameElement, origin = 'https://live.example.com') {
	window.dispatchEvent(
		new MessageEvent('message', {
			data: 'browserbase-disconnected',
			origin,
			source: frame.contentWindow,
		}),
	);
}

describe('useAssistantBrowserLiveViews', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		getSystemAgentBackgroundJobLiveView.mockReset();
	});

	afterEach(() => {
		// A scope that stays open keeps its message listener on the window.
		for (const scope of scopes.splice(0)) scope.stop();
		vi.useRealTimers();
		document.body.innerHTML = '';
	});

	it('asks a running job again until its browser is live, then stops asking', async () => {
		getSystemAgentBackgroundJobLiveView
			.mockResolvedValueOnce({ status: 'no-session' })
			.mockRejectedValueOnce(new Error('Network error'))
			.mockResolvedValue(LIVE);
		const { views } = setup([{ id: 'job-1', status: 'running' }]);

		expect(views.get('job-1')).toEqual({ status: 'loading' });
		await settle();
		expect(views.get('job-1')).toEqual({ status: 'no-session' });

		await vi.advanceTimersByTimeAsync(RETRY_MS);
		// A failed request is asked again like a browser that is still opening.
		expect(views.get('job-1')).toEqual({ status: 'starting' });

		await vi.advanceTimersByTimeAsync(RETRY_MS);
		expect(views.get('job-1')).toEqual(LIVE_VIEW);

		await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
		expect(getSystemAgentBackgroundJobLiveView).toHaveBeenCalledTimes(3);
		expect(getSystemAgentBackgroundJobLiveView).toHaveBeenCalledWith(
			{ baseUrl: '/rest', pushRef: 'x' },
			'assistant',
			'thread-1',
			'job-1',
		);
	});

	it('gives the preview the login profile of the session', async () => {
		const loginProfile = {
			domain: 'github.com',
			savedAt: '2026-12-01T10:00:00.000Z',
			willBeSavedOnSessionEnd: true,
		};
		getSystemAgentBackgroundJobLiveView.mockResolvedValue({ ...LIVE, loginProfile });
		const { views } = setup([{ id: 'job-1', status: 'running' }]);

		await settle();

		expect(views.get('job-1')).toEqual({ ...LIVE_VIEW, loginProfile });
	});

	it('does not ask a suspended job again until it runs', async () => {
		getSystemAgentBackgroundJobLiveView.mockResolvedValue({ status: 'no-session' });
		const { views, current } = setup([{ id: 'job-1', status: 'suspended' }]);
		await settle();

		await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
		expect(getSystemAgentBackgroundJobLiveView).toHaveBeenCalledTimes(1);

		getSystemAgentBackgroundJobLiveView.mockResolvedValue(LIVE);
		current.value = [{ id: 'job-1', status: 'running' }];
		await settle();

		expect(getSystemAgentBackgroundJobLiveView).toHaveBeenCalledTimes(2);
		expect(views.get('job-1')).toEqual(LIVE_VIEW);
	});

	it('keeps the newer answer when an older request answers last', async () => {
		let answerOld: (view: CloudBrowserLiveView) => void = () => {};
		getSystemAgentBackgroundJobLiveView
			.mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)))
			.mockResolvedValueOnce(LIVE);
		const { views, current } = setup([{ id: 'job-1', status: 'running' }]);

		current.value = [{ id: 'job-1', status: 'suspended' }];
		await settle();
		answerOld({ status: 'no-session' });
		await settle();

		expect(views.get('job-1')).toEqual(LIVE_VIEW);
	});

	it('drops the view of a job that ends, and does not ask for it again', async () => {
		getSystemAgentBackgroundJobLiveView.mockResolvedValue({ status: 'starting' });
		const { views, current } = setup([{ id: 'job-1', status: 'running' }]);
		await settle();

		current.value = [];
		await settle();
		await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

		expect(views.has('job-1')).toBe(false);
		expect(getSystemAgentBackgroundJobLiveView).toHaveBeenCalledTimes(1);
	});

	it('asks again when the live view of its job disconnects', async () => {
		getSystemAgentBackgroundJobLiveView.mockResolvedValue(LIVE);
		const { views } = setup([{ id: 'job-1', status: 'running' }]);
		await settle();
		const frame = addLiveViewFrame('job-1');

		getSystemAgentBackgroundJobLiveView.mockResolvedValue({
			status: 'closed',
			reason: 'idleTimeout',
		});
		postDisconnected(frame);
		expect(views.get('job-1')).toEqual({ status: 'loading' });
		await settle();

		expect(getSystemAgentBackgroundJobLiveView).toHaveBeenCalledTimes(2);
		expect(views.get('job-1')).toEqual({ status: 'disconnected', reason: 'idleTimeout' });
	});

	it('keeps the link of a window when its job is suspended and runs again', async () => {
		getSystemAgentBackgroundJobLiveView.mockResolvedValue(LIVE);
		const { views, current } = setup([{ id: 'job-1', status: 'running' }]);
		await settle();

		// The server gives a new link for the same window on each request.
		getSystemAgentBackgroundJobLiveView.mockResolvedValue({
			...LIVE,
			liveViewUrl: 'https://live.example.com/2',
			userInControl: true,
		});
		current.value = [{ id: 'job-1', status: 'suspended' }];
		await settle();

		expect(views.get('job-1')).toEqual({ ...LIVE_VIEW, userHasTakenOver: true });
	});

	it.each([
		['another window', { windowId: 'page-2' }],
		['another session', { sessionId: 'sess-2' }],
	])('takes the new link when the job shows %s', async (_, changed) => {
		getSystemAgentBackgroundJobLiveView.mockResolvedValue(LIVE);
		const { views, current } = setup([{ id: 'job-1', status: 'running' }]);
		await settle();

		getSystemAgentBackgroundJobLiveView.mockResolvedValue({
			...LIVE,
			...changed,
			liveViewUrl: 'https://live.example.com/2',
		});
		current.value = [{ id: 'job-1', status: 'suspended' }];
		await settle();

		expect(views.get('job-1')).toEqual({ ...LIVE_VIEW, liveViewUrl: 'https://live.example.com/2' });
	});

	it('takes the new link of the same window after its frame disconnects', async () => {
		getSystemAgentBackgroundJobLiveView.mockResolvedValue(LIVE);
		const { views } = setup([{ id: 'job-1', status: 'running' }]);
		await settle();
		const frame = addLiveViewFrame('job-1');

		getSystemAgentBackgroundJobLiveView.mockResolvedValue({
			...LIVE,
			liveViewUrl: 'https://live.example.com/2',
		});
		postDisconnected(frame);
		await settle();

		expect(views.get('job-1')).toEqual({ ...LIVE_VIEW, liveViewUrl: 'https://live.example.com/2' });
	});

	it('asks again when a frame that has only the task id attribute disconnects', async () => {
		getSystemAgentBackgroundJobLiveView.mockResolvedValue(LIVE);
		const { views } = setup([{ id: 'job-1', status: 'running' }]);
		await settle();
		// The Browsers card thumbnail sets only this attribute on its frame.
		const frame = document.createElement('iframe');
		frame.src = 'https://live.example.com/1';
		frame.setAttribute('data-cloud-browser-task-id', 'job-1');
		document.body.appendChild(frame);

		getSystemAgentBackgroundJobLiveView.mockResolvedValue({ status: 'starting' });
		postDisconnected(frame);
		await settle();

		expect(getSystemAgentBackgroundJobLiveView).toHaveBeenCalledTimes(2);
		expect(views.get('job-1')).toEqual({ status: 'starting' });
	});

	it.each([
		['another origin than its frame', 'https://evil.example.com'],
		['a window that is not a live view', undefined],
	])('ignores a disconnect message from %s', async (_, origin) => {
		getSystemAgentBackgroundJobLiveView.mockResolvedValue(LIVE);
		const { views } = setup([{ id: 'job-1', status: 'running' }]);
		await settle();
		const frame = addLiveViewFrame('job-1');

		if (origin) {
			postDisconnected(frame, origin);
		} else {
			window.dispatchEvent(
				new MessageEvent('message', {
					data: 'browserbase-disconnected',
					origin: 'https://live.example.com',
					source: window,
				}),
			);
		}
		await settle();

		expect(views.get('job-1')).toEqual(LIVE_VIEW);
		expect(getSystemAgentBackgroundJobLiveView).toHaveBeenCalledTimes(1);
	});

	it('stops asking once the view is gone', async () => {
		getSystemAgentBackgroundJobLiveView.mockResolvedValue({ status: 'starting' });
		const { scope } = setup([{ id: 'job-1', status: 'running' }]);
		await settle();

		scope.stop();
		await vi.advanceTimersByTimeAsync(RETRY_MS * 3);

		expect(getSystemAgentBackgroundJobLiveView).toHaveBeenCalledTimes(1);
	});
});
