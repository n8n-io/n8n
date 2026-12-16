import type { AgentBackgroundJobDto, CloudBrowserLiveView as ServerLiveView } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useEventListener } from '@vueuse/core';
import { onScopeDispose, reactive, watch } from 'vue';

import { CLOUD_BROWSER_LIVE_VIEW_RETRY_INTERVAL } from '@/app/constants/durations';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import { getSystemAgentBackgroundJobLiveView } from '@/features/agents/composables/useAgentApi';
import type { CloudBrowserLiveView } from '@/features/ai/instanceAi/composables/useCloudBrowserLiveViews';

import { ASSISTANT_AGENT_ID } from './assistantAgentThreads';

/**
 * Set on every live view iframe, with the task id, so a message from the frame leads to its job.
 * The preview tab (`InstanceAiBrowserPreview.vue`) and the Browsers card both set it. The
 * task id of an Assistant browser task is the job id.
 */
const LIVE_VIEW_FRAME_TASK_ATTRIBUTE = 'data-cloud-browser-task-id';

/** What Browserbase's live view posts to its parent when its session ends or its connection drops. */
const DISCONNECTED_MESSAGE = 'browserbase-disconnected';

/** The server's answer in the shape that the Browsers card and the preview tab read. */
function toLiveView(jobId: string, view: ServerLiveView): CloudBrowserLiveView {
	if (view.status === 'closed') return { status: 'disconnected', reason: view.reason };
	// One frame for each job. Its link shows one window, and changes when another window is current.
	if (view.status === 'live') {
		return {
			status: 'live',
			liveViewUrl: view.liveViewUrl,
			windowId: jobId,
			userHasTakenOver: view.userInControl,
			...(view.loginProfile && { loginProfile: view.loginProfile }),
		};
	}
	return view;
}

/** The job whose live view iframe sent the message, if it came from one of them. */
function jobOfMessage(event: MessageEvent): string | undefined {
	for (const frame of document.querySelectorAll<HTMLIFrameElement>(
		`iframe[${LIVE_VIEW_FRAME_TASK_ATTRIBUTE}]`,
	)) {
		if (frame.contentWindow !== event.source) continue;
		if (new URL(frame.src).origin !== event.origin) return undefined;
		return frame.getAttribute(LIVE_VIEW_FRAME_TASK_ATTRIBUTE) ?? undefined;
	}
	return undefined;
}

/**
 * The live view of each active browser job, by job id. The runtime sends no event
 * when a job opens a browser, so a running job is asked again every few seconds until its browser
 * is live. A change of the job's status asks again, and so do a live view that disconnects and a
 * window that opens or closes.
 * Links let anyone who has them watch and control the browser, so they are kept in memory only.
 */
export function useAssistantBrowserLiveViews(
	jobs: () => Array<Pick<AgentBackgroundJobDto, 'id' | 'status' | 'childThreadId'>>,
	threadId: () => string,
) {
	const rootStore = useRootStore();
	const pushStore = usePushConnectionStore();
	const views = reactive(new Map<string, CloudBrowserLiveView>());
	/** The job status that the view was fetched for. A job that is not here is not shown. */
	const fetchedStatuses = new Map<string, AgentBackgroundJobDto['status']>();
	const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const requests = new Map<string, Promise<ServerLiveView | undefined>>();
	/** The session and the window of the link that each live view shows. */
	const shownWindows = new Map<string, string>();

	function clearRetry(jobId: string) {
		clearTimeout(retryTimers.get(jobId));
		retryTimers.delete(jobId);
	}

	/**
	 * The view to show for the server's answer. The link of a window changes on each request, and
	 * a new link reloads the frame, so a live view of the same window keeps the link it shows.
	 */
	function nextView(jobId: string, view: ServerLiveView): CloudBrowserLiveView {
		if (view.status !== 'live') {
			shownWindows.delete(jobId);
			return toLiveView(jobId, view);
		}
		const window = `${view.sessionId}/${view.windowId}`;
		const shownWindow = shownWindows.get(jobId);
		shownWindows.set(jobId, window);
		const current = views.get(jobId);
		if (current?.status === 'live' && shownWindow === window) {
			return toLiveView(jobId, { ...view, liveViewUrl: current.liveViewUrl });
		}
		return toLiveView(jobId, view);
	}

	async function refresh(jobId: string) {
		if (!fetchedStatuses.has(jobId)) return;
		clearRetry(jobId);
		const request = getSystemAgentBackgroundJobLiveView(
			rootStore.restApiContext,
			ASSISTANT_AGENT_ID,
			threadId(),
			jobId,
		)
			// A failed request gives no answer.
			.catch(() => undefined);
		requests.set(jobId, request);
		const view = await request;
		// A newer request started, or the job is no longer shown, while this one ran.
		if (requests.get(jobId) !== request || !fetchedStatuses.has(jobId)) return;
		requests.delete(jobId);
		// A failed request says nothing about the browser, so a live view stays. Any other view
		// shows a browser that is still opening.
		const next = view ? nextView(jobId, view) : undefined;
		if (next) views.set(jobId, next);
		else if (views.get(jobId)?.status !== 'live') views.set(jobId, { status: 'starting' });

		// A failed request is asked again. Only a running job opens or changes its browser, so after
		// an answer a suspended job asks again when it runs.
		if (!next || (next.status !== 'live' && fetchedStatuses.get(jobId) === 'running')) {
			retryTimers.set(
				jobId,
				setTimeout(() => {
					void refresh(jobId);
				}, CLOUD_BROWSER_LIVE_VIEW_RETRY_INTERVAL),
			);
		}
	}

	watch(
		jobs,
		(current) => {
			const shown = new Set(current.map((job) => job.id));
			for (const jobId of [...fetchedStatuses.keys()]) {
				if (shown.has(jobId)) continue;
				clearRetry(jobId);
				fetchedStatuses.delete(jobId);
				requests.delete(jobId);
				shownWindows.delete(jobId);
				views.delete(jobId);
			}
			for (const job of current) {
				if (fetchedStatuses.get(job.id) === job.status) continue;
				fetchedStatuses.set(job.id, job.status);
				if (!views.has(job.id)) views.set(job.id, { status: 'loading' });
				void refresh(job.id);
			}
		},
		{ immediate: true },
	);

	// A live view that disconnects shows Chrome's own disconnect message, so it never stays on screen.
	useEventListener(window, 'message', (event: MessageEvent) => {
		if (event.data !== DISCONNECTED_MESSAGE) return;
		const jobId = jobOfMessage(event);
		if (!jobId || !fetchedStatuses.has(jobId)) return;
		views.set(jobId, { status: 'loading' });
		void refresh(jobId);
	});

	// The link shows one window, so a pop-up that opens or closes needs a new link.
	const removePushListener = pushStore.addEventListener((event) => {
		if (event.type !== 'agentCloudBrowserWindowChanged') return;
		// The session runs on the job's own thread.
		const job = jobs().find(({ childThreadId }) => childThreadId === event.data.threadId);
		if (job) void refresh(job.id);
	});

	onScopeDispose(() => {
		removePushListener();
		for (const jobId of [...retryTimers.keys()]) clearRetry(jobId);
		// A request that is still running then finds no job and does not ask again.
		fetchedStatuses.clear();
	});

	/** Shows a change of control at once. The next fetch of the view gets it from the server. */
	function setUserInControl(jobId: string, userInControl: boolean) {
		const view = views.get(jobId);
		if (view?.status !== 'live') return;
		views.set(jobId, { ...view, userHasTakenOver: userInControl });
		// A request that started before the change gives the old control, so its answer is not used.
		// It can carry a new window, so ask again.
		if (requests.delete(jobId)) void refresh(jobId);
	}

	return { views, setUserInControl };
}
