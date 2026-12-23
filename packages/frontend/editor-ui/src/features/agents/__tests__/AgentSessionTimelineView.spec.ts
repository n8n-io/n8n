/* eslint-disable import-x/no-extraneous-dependencies -- test-only patterns */
import type * as AgentThreadsApiModule from '../composables/useAgentThreadsApi';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, shallowMount, flushPromises, enableAutoUnmount } from '@vue/test-utils';
import { computed, defineComponent, nextTick, reactive, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { N8nIconButton } from '@n8n/design-system';
import AgentSessionTimelineView from '../views/AgentSessionTimelineView.vue';
import AgentSessionTimelinePanel from '../components/AgentSessionTimelinePanel.vue';
import AgentSessionTimelineHeader from '../components/AgentSessionTimelineHeader.vue';
import SessionExecutionErrorItem from '@/features/agents/components/timeline-items/SessionExecutionErrorItem.vue';
import {
	AGENT_BUILDER_VIEW,
	AGENT_SESSION_DETAIL_VIEW,
	AGENT_SESSIONS_LIST_VIEW,
	PENDING_ASSISTANT_HANDOFF_STATE,
} from '../constants';
import type { TimelineItem } from '@/features/agents/session-timeline.types';

enableAutoUnmount(afterEach);

function sessionThread(id: string) {
	return {
		id,
		projectId: 'p1',
		agentId: 'a1',
		canContinueInPreview: true,
		updatedAt: '2026-01-01T00:00:00.000Z',
		title: 'Session title',
		totalPromptTokens: 10,
		totalCompletionTokens: 20,
		totalCost: 0.5,
		totalDuration: 1500,
	};
}

const routeParams = reactive({ projectId: 'p1', agentId: 'a1', threadId: 'thread-a' });
const routerPush = vi.fn();
const sessionThreads = reactive([sessionThread('thread-a'), sessionThread('thread-c')]);
const fetchSessionThreads = vi.fn().mockResolvedValue(undefined);
const fetchConfig = vi.fn().mockResolvedValue(undefined);

vi.mock('@/features/agents/composables/useAgentExecutionUpdates', () => ({
	useAgentExecutionUpdates: vi.fn(),
}));

const clipboardCopy = vi.fn().mockResolvedValue(undefined);
const deleteThread = vi.fn().mockResolvedValue(undefined);
const confirmDeletion = vi.fn().mockResolvedValue('confirm');
const showError = vi.fn();
const showMessage = vi.fn();
const canDeleteSession = ref(true);
const canExecute = ref(true);
const stopSession = vi.hoisted(() => vi.fn());
const sendSession = vi.fn();
const evalsEnabled = ref(false);
const goldCaseState = ref<'gold' | 'rejected' | 'empty'>('empty');
const goldCasesLoad = vi.fn().mockResolvedValue(undefined);
const goldCasesSetState = vi.fn().mockResolvedValue(undefined);

const instanceAiReady = ref(true);

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => computed(() => instanceAiReady.value),
}));

vi.mock('@/features/agents/composables/useAgentsModelComparisonFlag', () => ({
	useAgentsModelComparisonFlag: () => evalsEnabled,
}));
vi.mock('@/features/agents/agentGoldCases.store', () => ({
	useAgentGoldCasesStore: () => ({
		stateFor: () => goldCaseState.value,
		load: goldCasesLoad,
		setState: goldCasesSetState,
	}),
}));
vi.mock('@n8n/composables/useClipboard', () => ({ useClipboard: () => ({ copy: clipboardCopy }) }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError, showMessage }) }));
vi.mock('../composables/useAgentPermissions', () => ({
	useAgentPermissions: () => ({ canUpdate: canDeleteSession, canExecute }),
}));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {} }),
}));
vi.mock('../composables/useAgentThreadsApi', async (importOriginal) => ({
	...(await importOriginal<typeof AgentThreadsApiModule>()),
	stopSession,
}));
vi.mock('../composables/useAgentConfirmationModal', () => ({
	useAgentConfirmationModal: () => ({ openAgentConfirmationModal: confirmDeletion }),
}));

vi.mock('vue-router', () => ({
	useRoute: () => ({ params: routeParams, query: {} }),
	useRouter: () => ({
		push: routerPush,
		resolve: () => ({ href: '/projects/p1/agents/a1/sessions/thread-a' }),
		options: { history: { state: {} } },
	}),
}));

vi.mock('@/features/collaboration/projects/projects.store', () => ({
	useProjectsStore: () => ({ personalProject: { id: 'p1' }, currentProject: null, myProjects: [] }),
}));

vi.mock('@/features/agents/agentSessions.store', () => ({
	useAgentSessionsStore: () => ({
		threads: sessionThreads,
		fetchThreads: fetchSessionThreads,
		deleteThread,
	}),
}));

vi.mock('@/features/agents/composables/useAgentSessionLangSmithExport', () => ({
	useAgentSessionLangSmithExport: () => ({
		isEnabled: false,
		isExporting: false,
		sendSession,
	}),
}));

vi.mock('@/features/agents/composables/useAgentConfig', () => ({
	useAgentConfig: () => ({
		config: { value: null },
		fetchConfig,
	}),
}));

const failedExecutionItem: TimelineItem = {
	kind: 'execution-error',
	executionId: 'e1',
	executionStatus: 'error',
	content: 'Incorrect API key provided',
	timestamp: 0,
};

const TimelinePanelWithErrorRow = defineComponent({
	name: 'AgentSessionTimelinePanel',
	components: { SessionExecutionErrorItem },
	emits: ['loaded'],
	setup: () => ({ item: failedExecutionItem }),
	template: '<SessionExecutionErrorItem :item="item" :selected="false" />',
});

async function renderTimelineWithErrorRow() {
	const wrapper = mount(AgentSessionTimelineView, {
		global: {
			stubs: {
				AgentSessionTimelineHeader: true,
				AgentSessionTimelinePanel: TimelinePanelWithErrorRow,
			},
		},
	});
	await flushPromises();
	wrapper.getComponent(TimelinePanelWithErrorRow).vm.$emit('loaded', {
		thread: sessionThread('thread-a'),
		executions: [],
	});
	await nextTick();
	return wrapper;
}

async function renderTimeline() {
	const wrapper = shallowMount(AgentSessionTimelineView);
	await flushPromises();
	wrapper.findComponent(AgentSessionTimelinePanel).vm.$emit('loaded', {
		thread: sessionThread('thread-a'),
		executions: [],
	});
	await nextTick();
	return wrapper;
}

describe('AgentSessionTimelineView', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		fetchSessionThreads.mockReset().mockResolvedValue(undefined);
		routeParams.threadId = 'thread-a';
		canDeleteSession.value = true;
		canExecute.value = true;
		stopSession.mockReset().mockResolvedValue({ cancelRequested: true });
		confirmDeletion.mockResolvedValue('confirm');
		instanceAiReady.value = true;
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('stops a running integration session and removes the icon after cancellation', async () => {
		const wrapper = await renderTimeline();
		const panel = wrapper.getComponent(AgentSessionTimelinePanel);
		const header = wrapper.getComponent(AgentSessionTimelineHeader);
		panel.vm.$emit('loaded', {
			thread: { ...sessionThread('thread-a'), canContinueInPreview: false },
			executions: [{ id: 'e1', source: 'slack', status: 'running' }],
		});
		await nextTick();
		expect(header.props('showStop')).toBe(true);

		const pending = Promise.withResolvers<{ cancelRequested: boolean }>();
		stopSession.mockReturnValueOnce(pending.promise);
		header.vm.$emit('stop');
		header.vm.$emit('stop');
		await nextTick();
		expect(header.props('stopLoading')).toBe(true);
		expect(stopSession).toHaveBeenCalledExactlyOnceWith({}, 'p1', 'a1', 'thread-a');
		pending.resolve({ cancelRequested: true });
		await flushPromises();
		expect(header.props('stopLoading')).toBe(false);
		expect(header.props('showStop')).toBe(true);

		panel.vm.$emit('loaded', {
			thread: sessionThread('thread-a'),
			executions: [{ id: 'e1', source: 'slack', status: 'cancelled' }],
		});
		await nextTick();
		expect(header.props('showStop')).toBe(false);
	});

	it.each(['success', 'error', 'cancelled', 'interrupted'])(
		'hides Stop for a %s execution',
		async (status) => {
			const wrapper = await renderTimeline();
			wrapper.getComponent(AgentSessionTimelinePanel).vm.$emit('loaded', {
				thread: sessionThread('thread-a'),
				executions: [{ id: 'e1', status }],
			});
			await nextTick();
			const header = wrapper.getComponent(AgentSessionTimelineHeader);
			expect(header.props('showStop')).toBe(false);
			header.vm.$emit('stop');
			expect(stopSession).not.toHaveBeenCalled();
		},
	);

	it('requires execute permission to stop a session', async () => {
		const wrapper = await renderTimeline();
		canExecute.value = false;
		wrapper.getComponent(AgentSessionTimelinePanel).vm.$emit('loaded', {
			thread: sessionThread('thread-a'),
			executions: [{ id: 'e1', status: 'running' }],
		});
		await nextTick();
		const header = wrapper.getComponent(AgentSessionTimelineHeader);
		expect(header.props('showStop')).toBe(false);
		header.vm.$emit('stop');
		expect(stopSession).not.toHaveBeenCalled();
	});

	it('keeps the stop action available after a failed request', async () => {
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelinePanel).vm.$emit('loaded', {
			thread: sessionThread('thread-a'),
			executions: [{ id: 'e1', status: 'running' }],
		});
		await nextTick();
		const error = new Error('Request failed');
		stopSession.mockRejectedValueOnce(error);
		const header = wrapper.getComponent(AgentSessionTimelineHeader);
		header.vm.$emit('stop');
		await flushPromises();
		expect(showError).toHaveBeenCalledWith(error, expect.any(String));
		expect(header.props('stopLoading')).toBe(false);
		expect(header.props('showStop')).toBe(true);
		header.vm.$emit('stop');
		await flushPromises();
		expect(stopSession).toHaveBeenCalledTimes(2);
	});

	it('shows an accessible stop icon without a replacement label after stopping', async () => {
		const wrapper = shallowMount(AgentSessionTimelineHeader, {
			global: { stubs: { N8nTooltip: { template: '<slot />' } } },
			props: {
				breadcrumbItems: [],
				projectIcon: { type: 'icon', value: 'user' },
				sessionTitle: '',
				sessionOptions: [],
				showLangsmithExport: false,
				langsmithExportLoading: false,
				showStop: true,
			},
		});
		const stopButton = wrapper.get('[data-testid="agent-session-stop"]');
		expect(stopButton.attributes('aria-label')).toBe('Stop session');
		await stopButton.trigger('click');
		expect(wrapper.emitted('stop')).toEqual([[]]);
		await wrapper.setProps({ stopLoading: true });
		const stopIcon = wrapper
			.findAllComponents(N8nIconButton)
			.find((component) => component.attributes('data-testid') === 'agent-session-stop');
		expect(stopIcon?.props()).toMatchObject({
			variant: 'ghost',
			size: 'medium',
			icon: 'square',
			loading: true,
		});
		await wrapper.setProps({ showStop: false, stopLoading: false });
		expect(wrapper.find('[data-testid="agent-session-stop"]').exists()).toBe(false);
		expect(wrapper.text()).not.toContain('Session stopped');
	});

	it('loads configuration and sessions for the timeline', async () => {
		await renderTimeline();

		expect(fetchConfig).toHaveBeenCalledExactlyOnceWith('p1', 'a1');
		expect(fetchSessionThreads).toHaveBeenCalledExactlyOnceWith('p1', 'a1', {
			filters: expect.any(Object),
		});
	});

	it('renders the timeline without a preview dock', async () => {
		const wrapper = await renderTimeline();

		expect(wrapper.findComponent(AgentSessionTimelinePanel).exists()).toBe(true);
		expect(wrapper.find('agent-preview-dock-stub').exists()).toBe(false);
	});

	it('does not render Preview controls in the timeline header', () => {
		const wrapper = shallowMount(AgentSessionTimelineHeader, {
			props: {
				breadcrumbItems: [],
				projectIcon: { type: 'icon', value: 'user' },
				sessionTitle: '',
				sessionOptions: [],
				showLangsmithExport: false,
				langsmithExportLoading: false,
			},
		});

		expect(wrapper.find('[data-testid="agent-session-timeline-preview-btn"]').exists()).toBe(false);
	});

	it('shows the loaded title and metadata', async () => {
		const wrapper = await renderTimeline();

		expect(wrapper.findComponent(AgentSessionTimelineHeader).props('sessionTitle')).toBe(
			'Session title',
		);
		expect(wrapper.findComponent(AgentSessionTimelineHeader).props('metadata')).toEqual({
			trigger: { source: null, icon: 'bolt-filled', label: '' },
			totalTokens: 30,
			// The loaded executions record no tokens of their own.
			usage: {
				inputTokens: 0,
				cacheReadTokens: null,
				cacheWriteTokens: null,
				outputTokens: 0,
				totalTokens: 0,
				turns: 0,
			},
			totalCost: 0.5,
			durationLabel: '1.5s',
		});
	});

	it('shows an API channel session with the channel name and icon', async () => {
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelinePanel).vm.$emit('loaded', {
			thread: sessionThread('thread-a'),
			executions: [{ id: 'e1', source: 'webhook', status: 'success' }],
		});
		await nextTick();

		expect(wrapper.getComponent(AgentSessionTimelineHeader).props('metadata')?.trigger).toEqual(
			expect.objectContaining({ label: 'API', icon: 'plug' }),
		);
	});

	it('returns to the session list when closed without a previous route', async () => {
		const wrapper = await renderTimeline();
		wrapper.findComponent(AgentSessionTimelineHeader).vm.$emit('close');

		expect(routerPush).toHaveBeenCalledExactlyOnceWith({
			name: AGENT_SESSIONS_LIST_VIEW,
			params: { projectId: 'p1', agentId: 'a1' },
		});
	});

	it('gives the Close button an accessible name and emits close', async () => {
		const wrapper = shallowMount(AgentSessionTimelineHeader, {
			global: { stubs: { N8nTooltip: { template: '<slot />' } } },
			props: {
				breadcrumbItems: [],
				projectIcon: { type: 'icon', value: 'user' },
				sessionTitle: '',
				sessionOptions: [],
				showLangsmithExport: false,
				langsmithExportLoading: false,
			},
		});
		const button = wrapper.get('[data-testid="agent-session-timeline-close"]');

		expect(button.attributes('aria-label')).toBe('Close');
		await button.trigger('click');
		expect(wrapper.emitted('close')).toEqual([[]]);
		expect(wrapper.emitted('edit')).toBeUndefined();
	});

	it('copies a link to the loaded trace', async () => {
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit('copy-link');
		await flushPromises();
		expect(clipboardCopy).toHaveBeenCalledExactlyOnceWith(
			new URL('/projects/p1/agents/a1/sessions/thread-a', window.location.origin).href,
		);
	});

	it('copies only the loaded session ID', async () => {
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit('copy-id');
		await flushPromises();
		expect(clipboardCopy).toHaveBeenCalledExactlyOnceWith('thread-a');
		expect(showMessage).toHaveBeenCalledWith({ title: 'Copied to clipboard', type: 'success' });
	});

	it.each(['copy-link', 'copy-id'])('reports a clipboard failure for %s', async (action) => {
		const error = new Error('Clipboard unavailable');
		clipboardCopy.mockRejectedValueOnce(error);
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit(action);
		await flushPromises();
		expect(showError).toHaveBeenCalledWith(error, expect.any(String));
	});

	it('exports the current session', async () => {
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit('langsmith-export');
		expect(sendSession).toHaveBeenCalledExactlyOnceWith({
			projectId: 'p1',
			agentId: 'a1',
			threadId: 'thread-a',
		});
	});

	it('confirms deletion and returns to the session list', async () => {
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit('delete-session');
		await flushPromises();
		expect(confirmDeletion).toHaveBeenCalledOnce();
		expect(deleteThread).toHaveBeenCalledExactlyOnceWith('p1', 'a1', 'thread-a');
		expect(routerPush).toHaveBeenCalledExactlyOnceWith({
			name: AGENT_SESSIONS_LIST_VIEW,
			params: { projectId: 'p1', agentId: 'a1' },
		});
	});

	it('keeps the session when deletion is canceled', async () => {
		confirmDeletion.mockResolvedValueOnce('cancel');
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit('delete-session');
		await flushPromises();
		expect(deleteThread).not.toHaveBeenCalled();
		expect(routerPush).not.toHaveBeenCalled();
	});

	it('requires permission to delete the session', async () => {
		canDeleteSession.value = false;
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit('delete-session');
		await flushPromises();
		expect(confirmDeletion).not.toHaveBeenCalled();
		expect(deleteThread).not.toHaveBeenCalled();
	});

	it('does not delete after switching sessions during confirmation', async () => {
		let confirm: (value: string) => void = () => {};
		confirmDeletion.mockImplementationOnce(
			async () =>
				await new Promise<string>((resolve) => {
					confirm = resolve;
				}),
		);
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit('delete-session');
		routeParams.threadId = 'thread-c';
		confirm('confirm');
		await flushPromises();
		expect(deleteThread).not.toHaveBeenCalled();
	});

	it('ignores a second delete request while confirmation is open', async () => {
		let confirm: (value: string) => void = () => {};
		confirmDeletion.mockImplementationOnce(
			async () =>
				await new Promise<string>((resolve) => {
					confirm = resolve;
				}),
		);
		const wrapper = await renderTimeline();
		const header = wrapper.getComponent(AgentSessionTimelineHeader);
		header.vm.$emit('delete-session');
		header.vm.$emit('delete-session');
		await nextTick();
		expect(header.props('isDeletingSession')).toBe(true);
		expect(confirmDeletion).toHaveBeenCalledOnce();
		confirm('confirm');
		await flushPromises();
		expect(deleteThread).toHaveBeenCalledOnce();
	});

	it('does not delete after leaving the trace during confirmation', async () => {
		let confirm: (value: string) => void = () => {};
		confirmDeletion.mockImplementationOnce(
			async () =>
				await new Promise<string>((resolve) => {
					confirm = resolve;
				}),
		);
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit('delete-session');
		wrapper.unmount();
		confirm('confirm');
		await flushPromises();
		expect(deleteThread).not.toHaveBeenCalled();
	});

	it('reports deletion errors and keeps the trace open', async () => {
		const error = new Error('Request failed');
		deleteThread.mockRejectedValueOnce(error);
		const wrapper = await renderTimeline();
		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit('delete-session');
		await flushPromises();
		expect(showError).toHaveBeenCalledWith(error, expect.any(String));
		expect(routerPush).not.toHaveBeenCalled();
		expect(wrapper.getComponent(AgentSessionTimelineHeader).props('isDeletingSession')).toBe(false);
	});

	it.each([
		{ ready: true, shown: true },
		{ ready: false, shown: false },
	])(
		'shows the Fix with Assistant button on an error row: $shown when the Assistant ready is $ready',
		async ({ ready, shown }) => {
			instanceAiReady.value = ready;
			const wrapper = await renderTimelineWithErrorRow();

			expect(wrapper.find('[data-test-id="timeline-execution-error-fix"]').exists()).toBe(shown);
		},
	);

	it('opens the builder with the fix prompt in router state, not in the query', async () => {
		const wrapper = await renderTimelineWithErrorRow();

		await wrapper.get('[data-test-id="timeline-execution-error-fix"]').trigger('click');

		expect(routerPush).toHaveBeenCalledExactlyOnceWith({
			name: AGENT_BUILDER_VIEW,
			params: { projectId: 'p1', agentId: 'a1' },
			state: {
				[PENDING_ASSISTANT_HANDOFF_STATE]: {
					threadId: 'thread-a',
					text: 'Find and fix the errors in session thread-a',
				},
			},
		});
		expect(routerPush.mock.calls[0]?.[0]).not.toHaveProperty('query');
	});

	it('navigates to the selected session', async () => {
		const wrapper = await renderTimeline();

		await wrapper.findComponent(AgentSessionTimelineHeader).vm.$emit('session-select', 'thread-c');

		expect(routerPush).toHaveBeenCalledExactlyOnceWith({
			name: AGENT_SESSION_DETAIL_VIEW,
			params: { projectId: 'p1', agentId: 'a1', threadId: 'thread-c' },
		});
	});
});

describe('AgentSessionTimelineView gold case toggle', () => {
	async function renderLoaded(executions: Array<{ id: string; status: string }> = []) {
		const wrapper = shallowMount(AgentSessionTimelineView);
		await flushPromises();
		wrapper.findComponent(AgentSessionTimelinePanel).vm.$emit('loaded', {
			thread: sessionThread('thread-a'),
			executions,
		});
		await nextTick();
		return wrapper;
	}

	beforeEach(() => {
		setActivePinia(createPinia());
		routeParams.threadId = 'thread-a';
		canDeleteSession.value = true;
		evalsEnabled.value = true;
		goldCaseState.value = 'empty';
		goldCasesLoad.mockReset().mockResolvedValue(undefined);
		goldCasesSetState.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		evalsEnabled.value = false;
		vi.clearAllMocks();
	});

	it('gives the header the gold case state of a finished session and loads the gold cases', async () => {
		const wrapper = await renderLoaded([{ id: 'e1', status: 'success' }]);

		expect(wrapper.getComponent(AgentSessionTimelineHeader).props('goldCaseState')).toBe('empty');
		expect(goldCasesLoad).toHaveBeenCalledWith('p1', 'a1');
	});

	it('gives the header no gold case state when the evals flag is off', async () => {
		evalsEnabled.value = false;

		const wrapper = await renderLoaded([{ id: 'e1', status: 'success' }]);

		expect(wrapper.getComponent(AgentSessionTimelineHeader).props('goldCaseState')).toBeUndefined();
		expect(goldCasesLoad).not.toHaveBeenCalled();
	});

	it('gives the header no gold case state without the permission to update the agent', async () => {
		canDeleteSession.value = false;

		const wrapper = await renderLoaded([{ id: 'e1', status: 'success' }]);

		expect(wrapper.getComponent(AgentSessionTimelineHeader).props('goldCaseState')).toBeUndefined();
	});

	it('gives the header no gold case state for a failed session', async () => {
		const wrapper = await renderLoaded([
			{ id: 'e1', status: 'success' },
			{ id: 'e2', status: 'error' },
		]);

		expect(wrapper.getComponent(AgentSessionTimelineHeader).props('goldCaseState')).toBeUndefined();
	});

	it('marks the session as a gold case on a toggle, and removes a gold case on the next one', async () => {
		const wrapper = await renderLoaded([{ id: 'e1', status: 'success' }]);
		const header = wrapper.getComponent(AgentSessionTimelineHeader);

		header.vm.$emit('gold-case-toggle');
		await flushPromises();
		expect(goldCasesSetState).toHaveBeenLastCalledWith('p1', 'a1', 'thread-a', 'gold');

		goldCaseState.value = 'gold';
		header.vm.$emit('gold-case-toggle');
		await flushPromises();
		expect(goldCasesSetState).toHaveBeenLastCalledWith('p1', 'a1', 'thread-a', 'rejected');
	});

	it('shows the error when the server refuses the change', async () => {
		const error = new Error('A failed session cannot be a gold case.');
		goldCasesSetState.mockRejectedValue(error);
		const wrapper = await renderLoaded([{ id: 'e1', status: 'success' }]);

		wrapper.getComponent(AgentSessionTimelineHeader).vm.$emit('gold-case-toggle');
		await flushPromises();

		expect(showError).toHaveBeenCalledWith(error, expect.any(String));
	});

	it('enables stop when the session is waiting on a pending wakeup timer', async () => {
		const wrapper = shallowMount(AgentSessionTimelineView);
		await flushPromises();
		wrapper.findComponent(AgentSessionTimelinePanel).vm.$emit('loaded', {
			thread: sessionThread('thread-a'),
			executions: [{ id: 'e1', status: 'success' }],
			pendingWakeups: [
				{
					id: 'timer-1',
					wakeAt: '2026-12-14T12:30:00.000Z',
					reason: 'Check back in 30 minutes',
					createdAt: '2026-12-14T12:00:00.000Z',
				},
			],
		});
		await nextTick();

		expect(wrapper.getComponent(AgentSessionTimelineHeader).props('showStop')).toBe(true);
	});
});
