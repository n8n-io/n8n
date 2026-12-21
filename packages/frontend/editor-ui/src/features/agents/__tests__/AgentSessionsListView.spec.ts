/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import type * as AgentThreadsApiModule from '../composables/useAgentThreadsApi';
import { createTestingPinia } from '@pinia/testing';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

// Hoisted mock state so vi.mock factories (which run before any imports)
// can reference these without hitting a temporal-dead-zone error.
const {
	routerPush,
	storeState,
	fetchThreads,
	startAutoRefresh,
	stopAutoRefresh,
	refreshThreads,
	loadMore,
	deleteThread,
	setFilters,
	setScope,
	track,
} = vi.hoisted(() => ({
	routerPush: vi.fn(),
	storeState: {
		threads: [] as unknown[],
		loading: false,
		nextCursor: null as string | null,
		autoRefresh: true,
		filters: { status: 'all', origin: 'all', startDate: '', endDate: '' } as AgentSessionFilters,
	},
	fetchThreads: vi.fn(),
	startAutoRefresh: vi.fn(),
	stopAutoRefresh: vi.fn(),
	refreshThreads: vi.fn(),
	loadMore: vi.fn(),
	deleteThread: vi.fn(),
	setFilters: vi.fn(),
	setScope: vi.fn(),
	track: vi.fn(),
}));

let documentAddEventListenerSpy: ReturnType<typeof vi.spyOn>;
let documentRemoveEventListenerSpy: ReturnType<typeof vi.spyOn>;

const stopSession = vi.hoisted(() => vi.fn());
const { clipboardCopy, toastShowMessage, toastShowError } = vi.hoisted(() => ({
	clipboardCopy: vi.fn(),
	toastShowMessage: vi.fn(),
	toastShowError: vi.fn(),
}));
const agentPermissions = vi.hoisted(() => ({
	canExecute: { value: true },
	canUpdate: { value: true },
}));
const goldCases = await vi.hoisted(async () => ({
	enabled: { value: false },
	// Reactive, so the view sees when the records of the agent finish loading.
	loaded: (await import('vue')).ref(true),
	state: {} as Record<string, 'gold' | 'rejected' | 'empty'>,
	load: vi.fn(),
	setState: vi.fn(),
}));

const attentionFlagsState = vi.hoisted(() => ({
	flags: [] as Array<{ id: string; type: 'session-error'; sessionId: string; createdAt: string }>,
	dismiss: vi.fn(),
}));

vi.mock('../composables/useAgentAttentionFlags', async () => {
	const { computed } = await import('vue');
	return {
		useAgentAttentionFlags: () => {
			const flags = computed(() => attentionFlagsState.flags);
			return {
				flags,
				count: computed(() => flags.value.length),
				hasFlags: computed(() => flags.value.length > 0),
				flaggedSessionIds: computed(() => new Set(flags.value.map(({ sessionId }) => sessionId))),
				isFlagged: () => false,
				dismiss: attentionFlagsState.dismiss,
				dismissSession: vi.fn(),
			};
		},
	};
});

vi.mock('../composables/useAgentPermissions', () => ({
	useAgentPermissions: () => agentPermissions,
}));

vi.mock('../composables/useAgentThreadsApi', async (importOriginal) => ({
	...(await importOriginal<typeof AgentThreadsApiModule>()),
	stopSession,
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ pushRef: 'session-xyz', restApiContext: {} }),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string | number> }) => {
			if (key === 'executionDetails.runningTimeFinished') {
				return `in ${options?.interpolate?.time}`;
			}
			return (
				{
					'agentSessions.viewTrace': 'View session trace',
					'agentSessions.origin.preview': 'Test',
					'agentSessions.origin.instanceAi': 'n8n Assistant',
					'agentSessions.origin.mcp': 'MCP',
					'agentSessions.origin.subAgent': 'Sub-agent',
					'agentSessions.origin.schedule': 'Schedule',
					'agentSessions.origin.workflow': 'Workflow',
					'agentSessions.origin.n8nChat': 'n8n Chat',
					'agentSessions.origin.webhook': 'API',
					'agentSessions.origin.publicApi': 'Public API',
					'agentSessions.origin.mcpServer': 'MCP server',
					'agentSessions.origin.slack': 'Slack',
					'agentSessions.origin.telegram': 'Telegram',
					'agentSessions.origin.linear': 'Linear',
					'agentSessions.origin.discord': 'Discord',
					'agentSessions.origin.whatsapp': 'WhatsApp',
					'agentSessions.origin.teams': 'Microsoft Teams',
					'agentSessions.empty': 'No agent sessions',
					'agentSessions.emptyDescription':
						'Sessions will appear here after you preview your agent.',
					'agentSessions.emptyWithFilters': 'No sessions match these filters',
					'agentSessions.status.running': 'Running',
					'ai.thinking.active': 'Thinking',
					'agentSessions.activity.responding': 'Responding',
					'agentSessions.status.succeeded': 'Succeeded',
					'agentSessions.status.error': 'Error',
					'agentSessions.status.cancelled': 'Canceled',
					'agentSessions.status.interrupted': 'Interrupted',
					'agentSessions.status.awaiting': 'Awaiting',
				}[key] ?? key
			);
		},
	}),
}));

vi.mock('vue-router', () => ({
	useRoute: () => ({ params: {} }),
	useRouter: () => ({ push: routerPush }),
	RouterLink: {
		name: 'RouterLink',
		props: ['to'],
		template: '<a><slot /></a>',
	},
}));

vi.mock('@n8n/design-system', () => ({
	N8nDropdownMenu: {
		name: 'N8nDropdownMenu',
		template: '<div><slot name="trigger" /></div>',
		props: ['items', 'activatorIcon'],
		emits: ['select'],
	},
	N8nEmptyState: {
		props: ['description'],
		template:
			'<div><slot name="heading" />{{ description }}<slot name="description" /><slot name="additionalContent" /></div>',
	},
	N8nBadge: {
		props: ['leadingIcon'],
		template: '<span><span :data-icon="leadingIcon" /><slot /></span>',
	},
	N8nButton: { template: '<button><slot /><slot name="icon" /></button>' },
	N8nTooltip: { props: ['content', 'placement'], template: '<span><slot /></span>' },
	N8nIcon: {
		template: '<span :data-icon="icon" :data-color="color" />',
		props: ['icon', 'size', 'color'],
	},
	N8nSpinner: { template: '<span data-spinner />', props: ['size'] },
	N8nVisuallyHidden: { template: '<span><slot /></span>' },
	N8nIconButton: {
		template: '<button v-bind="$attrs"><slot /></button>',
	},
	N8nSwitch: {
		props: ['modelValue', 'label'],
		emits: ['update:modelValue'],
		template:
			'<label><input type="checkbox" role="switch" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />{{ label }}</label>',
	},
	N8nText: {
		props: ['color'],
		template: '<span :data-color="color"><slot /></span>',
	},
}));

vi.mock('../agentSessions.store', () => ({
	useAgentSessionsStore: () => ({
		get threads() {
			return storeState.threads;
		},
		get loading() {
			return storeState.loading;
		},
		get nextCursor() {
			return storeState.nextCursor;
		},
		get autoRefresh() {
			return storeState.autoRefresh;
		},
		set autoRefresh(value: boolean) {
			storeState.autoRefresh = value;
		},
		get filters() {
			return storeState.filters;
		},
		fetchThreads,
		startAutoRefresh,
		stopAutoRefresh,
		refreshThreads,
		loadMore,
		deleteThread,
		setFilters,
		setScope,
	}),
}));

vi.mock('../components/AgentSessionFlagCard.vue', () => ({
	default: {
		name: 'AgentSessionFlagCard',
		props: ['hasSentToAssistant'],
		emits: ['fix-error', 'action'],
		template:
			'<button v-if="!hasSentToAssistant" data-test-id="agent-session-flag-card-fix" @click="$emit(\'fix-error\')" />',
	},
}));

vi.mock('../components/AgentSessionsFilter.vue', () => ({
	default: {
		name: 'AgentSessionsFilter',
		props: ['modelValue', 'showGoldFilter', 'goldOnly'],
		emits: ['filterChanged', 'update:goldOnly'],
		template:
			"<button data-test-id=\"agent-sessions-filter\" @click=\"$emit('filterChanged', { status: 'error', origin: 'all', startDate: '', endDate: '' })\" />",
	},
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: toastShowError, showMessage: toastShowMessage }),
}));

vi.mock('@n8n/composables/useClipboard', () => ({
	useClipboard: () => ({ copy: clipboardCopy }),
}));

vi.mock('@/features/agents/composables/useAgentsModelComparisonFlag', () => ({
	useAgentsModelComparisonFlag: () => goldCases.enabled,
}));

vi.mock('@/features/agents/agentGoldCases.store', () => ({
	useAgentGoldCasesStore: () => ({
		stateFor: (threadId: string) => goldCases.state[threadId] ?? 'empty',
		isLoadedFor: () => goldCases.loaded.value,
		get goldCases() {
			return Object.entries(goldCases.state)
				.filter(([, state]) => state === 'gold')
				.map(([threadId]) => ({ threadId, state: 'gold' }));
		},
		load: goldCases.load,
		setState: goldCases.setState,
	}),
}));

vi.mock('@/features/agents/components/AgentGoldCaseToggle.vue', () => ({
	default: {
		name: 'AgentGoldCaseToggle',
		props: ['state', 'variant'],
		emits: ['toggle'],
		template:
			'<button data-test-id="gold-toggle-stub" :data-state="state" :data-variant="variant" @click="$emit(\'toggle\')" />',
	},
}));

vi.mock('../utils/thread-title', () => ({
	useThreadTitle: () => (thread: { title?: string | null; firstMessage?: string | null }) =>
		thread.title ?? thread.firstMessage ?? 'Session',
}));

vi.mock('@/app/utils/formatters/dateFormatter', () => ({
	convertToDisplayDate: () => ({ date: '2026-07-20', time: '10:05' }),
}));

vi.mock('@/features/agents/constants', () => ({
	AGENT_SESSION_DETAIL_VIEW: 'AgentSessionDetailView',
	CONTINUE_SESSION_ID_PARAM: 'continueSessionId',
	EXECUTIONS_SECTION_KEY: '__executions',
}));

import type { AgentExecutionThread, AgentSessionFilters } from '../composables/useAgentThreadsApi';
import AgentSessionsListView from '../views/AgentSessionsListView.vue';
import * as agentConfirmationModal from '../composables/useAgentConfirmationModal';
import { MODAL_CONFIRM } from '@/app/constants';
import { computed, nextTick, reactive, ref } from 'vue';
import { AGENT_PREVIEW_HANDOFF_MAX_SESSIONS } from '@n8n/api-types';
import {
	AGENT_SESSION_ASSISTANT_KEY,
	OPEN_AGENT_PREVIEW_KEY,
} from '../components/agentBuilderInjectionKeys';

const defaultFilters: AgentSessionFilters = {
	status: 'all',
	origin: 'all',
	startDate: '',
	endDate: '',
};
const activeFilters: AgentSessionFilters = {
	status: 'error',
	origin: 'slack',
	startDate: '2026-10-01T00:00:00.000Z',
	endDate: '2026-10-20T00:00:00.000Z',
};

function makeThread(overrides: Partial<AgentExecutionThread> = {}): AgentExecutionThread {
	return {
		id: 'thread-1',
		canContinueInPreview: true,
		agentId: 'agent-1',
		agentName: 'Agent',
		parentThreadId: null,
		parentAgentId: null,
		projectId: 'project-1',
		taskId: null,
		sessionNumber: 1,
		title: 'My session',
		emoji: null,
		totalPromptTokens: 100,
		totalCompletionTokens: 50,
		totalCost: 0,
		totalDuration: 2_000,
		createdAt: '2026-07-20T10:00:00.000Z',
		updatedAt: '2026-07-20T10:05:00.000Z',
		firstMessage: null,
		failureSummary: null,
		status: 'succeeded',
		...overrides,
	};
}

async function mountView({
	threads = [makeThread()],
	manageStoreLifecycle = true,
	filters = { status: 'all', origin: 'all', startDate: '', endDate: '' },
	provide = {},
}: {
	threads?: AgentExecutionThread[];
	manageStoreLifecycle?: boolean;
	filters?: typeof storeState.filters;
	provide?: Record<symbol, unknown>;
} = {}) {
	storeState.threads = threads;
	storeState.loading = false;
	storeState.nextCursor = null;
	storeState.filters = filters;

	const wrapper = mount(AgentSessionsListView, {
		props: {
			embedded: true,
			projectId: 'project-1',
			agentId: 'agent-1',
			manageStoreLifecycle,
		},
		global: { plugins: [createTestingPinia({ createSpy: vi.fn })], provide },
	});
	mountedWrappers.add(wrapper);
	return wrapper;
}

const mountedWrappers = new Set<VueWrapper>();

function unmountAll() {
	for (const wrapper of mountedWrappers) {
		if (!wrapper.vm.$.isUnmounted) wrapper.unmount();
	}
	mountedWrappers.clear();
}

describe('AgentSessionsListView', () => {
	beforeEach(() => {
		storeState.autoRefresh = true;
		agentPermissions.canExecute.value = true;
		stopSession.mockReset().mockResolvedValue({ cancelRequested: true });
		fetchThreads.mockReset();
		fetchThreads.mockResolvedValue(undefined);
		setFilters.mockReset();
		setFilters.mockResolvedValue(undefined);
		documentAddEventListenerSpy = vi.spyOn(document, 'addEventListener');
		documentRemoveEventListenerSpy = vi.spyOn(document, 'removeEventListener');
		vi.clearAllMocks();
	});

	afterEach(() => {
		unmountAll();
		documentAddEventListenerSpy.mockRestore();
		documentRemoveEventListenerSpy.mockRestore();
	});

	it('deletes a child through its own agent and refreshes the parent list', async () => {
		const confirmation = vi
			.spyOn(agentConfirmationModal, 'useAgentConfirmationModal')
			.mockReturnValue({
				openAgentConfirmationModal: vi.fn().mockResolvedValue(MODAL_CONFIRM),
			});
		try {
			const wrapper = await mountView({
				threads: [makeThread({ agentId: 'child-agent', parentThreadId: 'parent-thread' })],
			});
			wrapper.getComponent({ name: 'N8nDropdownMenu' }).vm.$emit('select', 'delete');
			await flushPromises();
			expect(deleteThread).toHaveBeenCalledExactlyOnceWith('project-1', 'child-agent', 'thread-1');
			expect(refreshThreads).toHaveBeenCalledWith('project-1', 'agent-1');
			wrapper.unmount();
		} finally {
			confirmation.mockRestore();
		}
	});

	it('stops a child through its own agent and refreshes the parent list', async () => {
		const wrapper = await mountView({
			threads: [
				makeThread({
					status: 'running',
					agentId: 'child-agent',
					parentAgentId: 'agent-1',
					parentThreadId: 'parent-thread',
				}),
			],
		});
		wrapper.getComponent({ name: 'N8nDropdownMenu' }).vm.$emit('select', 'stop');
		await flushPromises();
		expect(stopSession).toHaveBeenCalledExactlyOnceWith({}, 'project-1', 'child-agent', 'thread-1');
		expect(refreshThreads).toHaveBeenCalledWith('project-1', 'agent-1');
		wrapper.unmount();
	});

	it('offers Stop for a running session and refreshes after stopping it', async () => {
		const wrapper = await mountView({
			threads: [makeThread({ status: 'running', source: 'slack' })],
		});
		const menu = wrapper.getComponent({ name: 'N8nDropdownMenu' });
		expect(menu.props('items')).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: 'stop', disabled: false })]),
		);
		menu.vm.$emit('select', 'stop');
		await flushPromises();
		expect(stopSession).toHaveBeenCalledExactlyOnceWith({}, 'project-1', 'agent-1', 'thread-1');
		expect(refreshThreads).toHaveBeenCalledWith('project-1', 'agent-1');
		wrapper.unmount();
	});

	it.each(['succeeded', 'error', 'cancelled', 'interrupted'] as const)(
		'hides Stop for a %s session',
		async (status) => {
			const wrapper = await mountView({ threads: [makeThread({ status })] });
			const menu = wrapper.getComponent({ name: 'N8nDropdownMenu' });
			expect(menu.props('items')).not.toEqual(
				expect.arrayContaining([expect.objectContaining({ id: 'stop' })]),
			);
			menu.vm.$emit('select', 'stop');
			await flushPromises();
			expect(stopSession).not.toHaveBeenCalled();
			wrapper.unmount();
		},
	);

	it('hides Stop without execute permission', async () => {
		agentPermissions.canExecute.value = false;
		const wrapper = await mountView({ threads: [makeThread({ status: 'running' })] });
		const menu = wrapper.getComponent({ name: 'N8nDropdownMenu' });
		expect(menu.props('items')).not.toEqual(
			expect.arrayContaining([expect.objectContaining({ id: 'stop' })]),
		);
		menu.vm.$emit('select', 'stop');
		await flushPromises();
		expect(stopSession).not.toHaveBeenCalled();
		wrapper.unmount();
	});

	it('disables Stop while the request runs', async () => {
		const pending = Promise.withResolvers<{ cancelRequested: boolean }>();
		stopSession.mockReturnValueOnce(pending.promise);
		const wrapper = await mountView({ threads: [makeThread({ status: 'running' })] });
		const menu = wrapper.getComponent({ name: 'N8nDropdownMenu' });
		menu.vm.$emit('select', 'stop');
		await flushPromises();
		expect(menu.props('items')).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: 'stop', disabled: true })]),
		);
		menu.vm.$emit('select', 'stop');
		expect(stopSession).toHaveBeenCalledTimes(1);
		pending.resolve({ cancelRequested: true });
		await flushPromises();
		wrapper.unmount();
	});

	it.each([
		{
			status: 'running',
			latestActivity: { type: 'reasoning' },
			expected: 'instanceAi.agentPreview.building.',
		},
		{ status: 'running', latestActivity: { type: 'text' }, expected: 'Responding' },
		{
			status: 'running',
			latestActivity: { type: 'tool-call', toolName: 'web_search' },
			expected: 'Web search',
		},
		{
			status: 'running',
			latestActivity: {
				type: 'tool-call',
				toolName: 'send_mail',
				displayName: 'Send weekly report',
			},
			expected: 'Send weekly report',
		},
		{ status: 'running', latestActivity: null, expected: 'My session' },
		{ status: 'succeeded', latestActivity: { type: 'reasoning' }, expected: 'My session' },
	] satisfies Array<
		Pick<AgentExecutionThread, 'status' | 'latestActivity'> & { expected: string }
	>)('shows $expected for $status activity', async ({ status, latestActivity, expected }) => {
		const wrapper = await mountView({ threads: [makeThread({ status, latestActivity })] });
		expect(wrapper.get('[data-test-id="agent-session-list-item"]').text()).toContain(expected);
		wrapper.unmount();
	});

	it('keeps separate reasoning labels stable across renders', async () => {
		const wrapper = await mountView({
			threads: [
				makeThread({ id: 'reasoning-1', status: 'running', latestActivity: { type: 'reasoning' } }),
				makeThread({ id: 'reasoning-2', status: 'running', latestActivity: { type: 'reasoning' } }),
			],
		});
		function reasoningRowLabels() {
			return wrapper
				.findAll('[data-test-id="agent-session-list-item"]')
				.flatMap((row) =>
					row.text().includes('instanceAi.agentPreview.building.') ? [row.text()] : [],
				);
		}

		const labels = reasoningRowLabels();
		expect(labels).toHaveLength(2);
		for (const label of labels) {
			expect(label).toContain('instanceAi.agentPreview.building.');
		}

		wrapper.vm.$forceUpdate();
		await flushPromises();

		expect(reasoningRowLabels()).toEqual(labels);
		wrapper.unmount();
	});

	it('links each row to its trace', async () => {
		const wrapper = await mountView();
		const row = wrapper.get('[data-test-id="agent-session-list-item"]');

		expect(wrapper.find('[data-test-id="agent-session-new-chat"]').exists()).toBe(false);
		expect(row.attributes('role')).toBeUndefined();
		expect(row.attributes('tabindex')).toBeUndefined();
		expect(row.getComponent({ name: 'RouterLink' }).props('to')).toEqual({
			name: 'AgentSessionDetailView',
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
		});
		expect(wrapper.get('[data-test-id="agent-session-title"]').text()).toBe('My session');
	});

	it.each([
		['succeeded', 'Succeeded', 'success'],
		['error', 'Error', 'danger'],
		['cancelled', 'Canceled', 'text-xlight'],
		['interrupted', 'Interrupted', 'text-xlight'],
		['awaiting', 'Awaiting', 'secondary'],
		['running', 'Running', undefined],
	] as const)('renders the %s session state', async (status, label, color) => {
		const wrapper = await mountView({
			threads: [makeThread({ status })],
		});
		const indicator = wrapper.get('[data-testid="agent-session-status-indicator"]');

		expect(indicator.attributes('aria-label')).toBe(label);
		expect(indicator.attributes('data-color')).toBe(color);
	});

	it.each(['success', 'failure'])(
		'tracks filter changes before requesting results with %s',
		async (outcome) => {
			if (outcome === 'failure') setFilters.mockRejectedValueOnce(new Error('Request failed'));
			const wrapper = await mountView();
			expect(track).not.toHaveBeenCalled();

			await wrapper.get('[data-test-id="agent-sessions-filter"]').trigger('click');
			await flushPromises();

			expect(setFilters).toHaveBeenCalledWith('project-1', 'agent-1', {
				status: 'error',
				origin: 'all',
				startDate: '',
				endDate: '',
			});
			expect(track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_APPLIED_SESSION_FILTER,
				{ agent_id: 'agent-1', push_ref: 'session-xyz', filter_names: ['status'] },
			);
			expect(track.mock.invocationCallOrder[0]).toBeLessThan(
				setFilters.mock.invocationCallOrder[0],
			);
		},
	);

	it.each([
		{
			action: 'changes several filters',
			previous: defaultFilters,
			next: activeFilters,
			filterNames: ['status', 'origin', 'start_date', 'end_date'],
		},
		{
			action: 'resets filters',
			previous: activeFilters,
			next: defaultFilters,
			filterNames: ['status', 'origin', 'start_date', 'end_date'],
		},
		{
			action: 'clears one filter',
			previous: activeFilters,
			next: { ...activeFilters, startDate: '' },
			filterNames: ['start_date'],
		},
		{
			action: 'keeps filter values unchanged',
			previous: activeFilters,
			next: { ...activeFilters },
			filterNames: [],
		},
		{
			action: 'uses equivalent date objects',
			previous: { ...activeFilters, startDate: new Date('2026-10-01T00:00:00.000Z') },
			next: { ...activeFilters, startDate: new Date('2026-10-01T00:00:00.000Z') },
			filterNames: [],
		},
	])(
		'reports only changed field names when the user $action',
		async ({ previous, next, filterNames }) => {
			const wrapper = await mountView({ filters: previous });
			wrapper.getComponent({ name: 'AgentSessionsFilter' }).vm.$emit('filterChanged', next);
			await flushPromises();

			expect(setFilters).toHaveBeenCalledWith('project-1', 'agent-1', next);
			if (filterNames.length === 0) {
				expect(track).not.toHaveBeenCalled();
				return;
			}
			expect(track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_APPLIED_SESSION_FILTER,
				{ agent_id: 'agent-1', push_ref: 'session-xyz', filter_names: filterNames },
			);
		},
	);

	it('shows guidance in the empty state when there are no sessions', async () => {
		const wrapper = await mountView({
			threads: [],
		});

		expect(wrapper.get('[data-test-id="agent-sessions-empty"]').text()).toBe('No agent sessions');
		expect(wrapper.get('[data-test-id="agent-sessions-empty-description"]').text()).toBe(
			'Sessions will appear here after you preview your agent.',
		);
	});

	it('shows the filtered empty state when no sessions match', async () => {
		const wrapper = await mountView({
			threads: [],
			filters: { status: 'error', origin: 'all', startDate: '', endDate: '' },
		});

		expect(wrapper.get('[data-test-id="agent-sessions-empty"]').text()).toBe(
			'No sessions match these filters',
		);
		expect(wrapper.find('[data-test-id="agent-sessions-empty-description"]').exists()).toBe(false);
	});

	describe('flag card', () => {
		afterEach(() => {
			attentionFlagsState.flags = [];
			attentionFlagsState.dismiss.mockReset();
		});

		it('keeps Fix available for unsent flags and sends each flag only once', async () => {
			attentionFlagsState.flags = reactive(
				Array.from({ length: AGENT_PREVIEW_HANDOFF_MAX_SESSIONS + 5 }, (_, index) => ({
					id: `flag-${index}`,
					type: 'session-error' as const,
					sessionId: `session-${index}`,
					createdAt: '2026-07-20T10:00:00.000Z',
				})),
			);
			const handoff = vi.fn().mockResolvedValue(true);
			const wrapper = await mountView({
				provide: {
					[AGENT_SESSION_ASSISTANT_KEY as symbol]: {
						isAvailable: computed(() => true),
						handoff,
					},
				},
			});

			await wrapper.get('[data-test-id="agent-session-flag-card-fix"]').trigger('click');
			await flushPromises();

			const sentIds = attentionFlagsState.flags
				.slice(0, AGENT_PREVIEW_HANDOFF_MAX_SESSIONS)
				.map(({ sessionId }) => sessionId);
			expect(handoff).toHaveBeenCalledWith(
				expect.objectContaining({ threadId: 'session-0', threadIds: sentIds }),
			);
			expect(wrapper.find('[data-test-id="agent-session-flag-card-fix"]').exists()).toBe(true);

			await wrapper.get('[data-test-id="agent-session-flag-card-fix"]').trigger('click');
			await flushPromises();

			const remainingIds = attentionFlagsState.flags
				.slice(AGENT_PREVIEW_HANDOFF_MAX_SESSIONS)
				.map(({ sessionId }) => sessionId);
			expect(handoff).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({ threadId: remainingIds[0], threadIds: remainingIds }),
			);
			expect(wrapper.find('[data-test-id="agent-session-flag-card-fix"]').exists()).toBe(false);

			attentionFlagsState.flags.push({
				id: 'new-flag',
				type: 'session-error',
				sessionId: 'new-session',
				createdAt: '2026-07-20T11:00:00.000Z',
			});
			await flushPromises();
			await wrapper.get('[data-test-id="agent-session-flag-card-fix"]').trigger('click');
			await flushPromises();

			expect(handoff).toHaveBeenNthCalledWith(
				3,
				expect.objectContaining({ threadId: 'new-session', threadIds: ['new-session'] }),
			);
			expect(wrapper.find('[data-test-id="agent-session-flag-card-fix"]').exists()).toBe(false);
			expect(attentionFlagsState.dismiss).not.toHaveBeenCalled();
		});

		it.each(['refused', 'failed'])('keeps flags available after a %s handoff', async (outcome) => {
			attentionFlagsState.flags = [
				{
					id: 'flag-1',
					type: 'session-error',
					sessionId: 'session-1',
					createdAt: '2026-07-20T10:00:00.000Z',
				},
			];
			const handoff = vi.fn().mockResolvedValue(true);
			if (outcome === 'refused') handoff.mockResolvedValueOnce(false);
			else handoff.mockRejectedValueOnce(new Error('Handoff failed'));
			const wrapper = await mountView({
				provide: {
					[AGENT_SESSION_ASSISTANT_KEY as symbol]: {
						isAvailable: computed(() => true),
						handoff,
					},
				},
			});

			await wrapper.get('[data-test-id="agent-session-flag-card-fix"]').trigger('click');
			await flushPromises();
			await wrapper.get('[data-test-id="agent-session-flag-card-fix"]').trigger('click');
			await flushPromises();

			expect(handoff).toHaveBeenCalledTimes(2);
			expect(handoff).toHaveBeenLastCalledWith(
				expect.objectContaining({ threadId: 'session-1', threadIds: ['session-1'] }),
			);
			expect(wrapper.find('[data-test-id="agent-session-flag-card-fix"]').exists()).toBe(false);
			expect(attentionFlagsState.dismiss).not.toHaveBeenCalled();
		});
	});

	describe('row actions', () => {
		const openPreview = vi.fn();

		function previewProvider(canOpen = ref(true)) {
			return {
				[OPEN_AGENT_PREVIEW_KEY as symbol]: {
					open: openPreview,
					canOpen: computed(() => canOpen.value),
					isRunnable: computed(() => true),
					validationIssues: computed(() => []),
				},
			};
		}

		function assistantProvider() {
			return {
				[AGENT_SESSION_ASSISTANT_KEY as symbol]: {
					isAvailable: computed(() => true),
					handoff: vi.fn().mockResolvedValue(true),
				},
			};
		}

		function itemIds(wrapper: Awaited<ReturnType<typeof mountView>>) {
			const items = wrapper.getComponent({ name: 'N8nDropdownMenu' }).props('items') as Array<{
				id: string;
			}>;
			return items.map((item) => item.id);
		}

		beforeEach(() => {
			openPreview.mockReset().mockResolvedValue(true);
			clipboardCopy.mockReset().mockResolvedValue(undefined);
		});

		it('lists every action in order', async () => {
			agentPermissions.canExecute.value = true;
			const wrapper = await mountView({
				threads: [
					makeThread({
						status: 'running',
						parentAgentId: 'agent-1',
						parentThreadId: 'parent-thread',
					}),
				],
				provide: { ...previewProvider(), ...assistantProvider() },
			});
			expect(itemIds(wrapper)).toEqual([
				'stop',
				'goToParentRun',
				'openSession',
				'copyId',
				'delete',
			]);

			const errorWrapper = await mountView({
				threads: [makeThread({ status: 'error' })],
				provide: { ...previewProvider(), ...assistantProvider() },
			});
			expect(itemIds(errorWrapper)).toEqual([
				'openSession',
				'copyId',
				'fixWithAssistant',
				'delete',
			]);
		});

		it('uses the expected icons', async () => {
			const wrapper = await mountView({
				threads: [makeThread({ status: 'error' })],
				provide: { ...previewProvider(), ...assistantProvider() },
			});
			const items = wrapper.getComponent({ name: 'N8nDropdownMenu' }).props('items') as Array<{
				id: string;
				icon: { value: string };
			}>;
			const icons = Object.fromEntries(items.map((item) => [item.id, item.icon.value]));
			expect(icons).toMatchObject({
				openSession: 'message-circle',
				copyId: 'copy',
				fixWithAssistant: 'sparkles',
			});
		});

		it('opens a preview session in the preview panel', async () => {
			const wrapper = await mountView({ provide: previewProvider() });
			wrapper.getComponent({ name: 'N8nDropdownMenu' }).vm.$emit('select', 'openSession');
			await flushPromises();
			expect(openPreview).toHaveBeenCalledExactlyOnceWith('thread-1');
		});

		it.each([
			{ name: 'without a preview provider', thread: makeThread(), withProvider: false },
			{
				name: 'when preview cannot open',
				thread: makeThread(),
				withProvider: true,
				canOpen: false,
			},
			{
				name: 'for a session that cannot continue in preview',
				thread: makeThread({ canContinueInPreview: false }),
				withProvider: true,
			},
			{
				name: 'for a session of another agent',
				thread: makeThread({ agentId: 'child-agent' }),
				withProvider: true,
			},
		])('hides Open session $name', async ({ thread, withProvider, canOpen = true }) => {
			const wrapper = await mountView({
				threads: [thread],
				provide: withProvider ? previewProvider(ref(canOpen)) : {},
			});
			expect(itemIds(wrapper)).not.toContain('openSession');
			wrapper.getComponent({ name: 'N8nDropdownMenu' }).vm.$emit('select', 'openSession');
			await flushPromises();
			expect(openPreview).not.toHaveBeenCalled();
		});

		it('updates Open session visibility when preview availability changes', async () => {
			const canOpen = ref(false);
			const wrapper = await mountView({ provide: previewProvider(canOpen) });
			expect(itemIds(wrapper)).not.toContain('openSession');

			canOpen.value = true;
			await nextTick();
			expect(itemIds(wrapper)).toContain('openSession');

			canOpen.value = false;
			await nextTick();
			expect(itemIds(wrapper)).not.toContain('openSession');
		});

		it('copies the session ID and confirms it', async () => {
			const wrapper = await mountView();
			expect(itemIds(wrapper)).toContain('copyId');
			wrapper.getComponent({ name: 'N8nDropdownMenu' }).vm.$emit('select', 'copyId');
			await flushPromises();
			expect(clipboardCopy).toHaveBeenCalledExactlyOnceWith('thread-1');
			expect(toastShowMessage).toHaveBeenCalledExactlyOnceWith({
				title: 'generic.copiedToClipboard',
				type: 'success',
			});
		});

		it('shows an error when the copy fails', async () => {
			const error = new Error('Denied');
			clipboardCopy.mockRejectedValueOnce(error);
			const wrapper = await mountView();
			wrapper.getComponent({ name: 'N8nDropdownMenu' }).vm.$emit('select', 'copyId');
			await flushPromises();
			expect(toastShowError).toHaveBeenCalledExactlyOnceWith(error, 'generic.error');
			expect(toastShowMessage).not.toHaveBeenCalled();
		});

		it('hides Fix error without an Assistant', async () => {
			const wrapper = await mountView({ threads: [makeThread({ status: 'error' })] });
			expect(itemIds(wrapper)).not.toContain('fixWithAssistant');
		});
	});

	it('opens the parent trace in the current tab by default', async () => {
		const wrapper = await mountView({
			threads: [makeThread({ parentAgentId: 'parent-agent-1', parentThreadId: 'parent-thread-1' })],
		});

		wrapper.getComponent({ name: 'N8nDropdownMenu' }).vm.$emit('select', 'goToParentRun');
		await flushPromises();

		expect(routerPush).toHaveBeenCalledExactlyOnceWith({
			name: 'AgentSessionDetailView',
			params: {
				projectId: 'project-1',
				agentId: 'parent-agent-1',
				threadId: 'parent-thread-1',
			},
		});
	});

	it('fetches, polls, and refreshes visible tabs only while auto refresh is enabled', async () => {
		const wrapper = await mountView();
		await flushPromises();

		expect(fetchThreads).toHaveBeenCalledExactlyOnceWith('project-1', 'agent-1');
		expect(startAutoRefresh).toHaveBeenCalledTimes(1);
		const visibilityListenerCall = documentAddEventListenerSpy.mock.calls.find(
			(call: unknown[]) => call[0] === 'visibilitychange',
		);
		expect(visibilityListenerCall).toBeDefined();
		const visibilityListener = visibilityListenerCall?.[1] as EventListener;
		visibilityListener(new Event('visibilitychange'));
		expect(refreshThreads).toHaveBeenCalledExactlyOnceWith('project-1', 'agent-1');

		storeState.autoRefresh = false;
		visibilityListener(new Event('visibilitychange'));
		expect(refreshThreads).toHaveBeenCalledTimes(1);

		wrapper.unmount();

		expect(documentRemoveEventListenerSpy).toHaveBeenCalledWith(
			'visibilitychange',
			visibilityListenerCall?.[1],
		);
		expect(stopAutoRefresh).toHaveBeenCalledTimes(1);
	});

	it('does not re-arm lifecycle work when a pending fetch resolves after unmount', async () => {
		const deferredFetch = Promise.withResolvers<undefined>();
		fetchThreads.mockReturnValueOnce(deferredFetch.promise);
		const wrapper = await mountView();

		expect(documentAddEventListenerSpy).toHaveBeenCalledWith(
			'visibilitychange',
			expect.any(Function),
		);
		wrapper.unmount();
		expect(documentRemoveEventListenerSpy).toHaveBeenCalledWith(
			'visibilitychange',
			expect.any(Function),
		);
		expect(stopAutoRefresh).toHaveBeenCalledTimes(1);

		deferredFetch.resolve(undefined);
		await flushPromises();

		expect(startAutoRefresh).not.toHaveBeenCalled();
		expect(documentAddEventListenerSpy).toHaveBeenCalledTimes(1);
	});

	it('does not manage the session store lifecycle when ownership is disabled', async () => {
		const wrapper = await mountView({ manageStoreLifecycle: false });
		await flushPromises();

		expect(fetchThreads).not.toHaveBeenCalled();
		expect(startAutoRefresh).not.toHaveBeenCalled();

		const visibilityListener = documentAddEventListenerSpy.mock.calls.find(
			(call: unknown[]) => call[0] === 'visibilitychange',
		)?.[1] as EventListener | undefined;
		visibilityListener?.(new Event('visibilitychange'));
		expect(refreshThreads).not.toHaveBeenCalled();

		wrapper.unmount();

		expect(stopAutoRefresh).not.toHaveBeenCalled();
	});

	it.each([
		[{ source: 'slack' }, 'Slack', 'slack'],
		[{ source: 'telegram' }, 'Telegram', 'telegram'],
		[{ source: 'linear' }, 'Linear', 'linear'],
		[{ source: 'discord' }, 'Discord', 'discord'],
		[{ source: 'whatsapp' }, 'WhatsApp', 'whatsapp'],
		[{ source: 'instance-ai' }, 'n8n Assistant', 'n8n-assistant'],
		[{ source: 'mcp' }, 'MCP', 'flask-conical'],
		[{ source: null }, 'Test', 'flask-conical'],
		[{ source: 'preview' }, 'Test', 'flask-conical'],
		[{ source: 'chat' }, 'Test', 'flask-conical'],
		[{ source: 'n8n_chat' }, 'Test', 'flask-conical'],
		[{ source: 'n8n_chat_production' }, 'n8n Chat', 'message-circle'],
		[{ source: 'workflow' }, 'Workflow', 'workflow'],
		[{ source: 'webhook' }, 'API', 'plug'],
		[{ source: 'public_api' }, 'Public API', 'plug'],
		[{ source: 'mcp_server' }, 'MCP server', 'mcp'],
		[{ source: 'subagent' }, 'Sub-agent', 'bot'],
		[{ parentThreadId: 'parent-1', source: 'slack' }, 'Sub-agent', 'bot'],
		[{ source: 'task' }, 'Schedule', 'clock'],
		[{ taskId: 'task-1', source: 'slack' }, 'Schedule', 'clock'],
		[{ source: 'teams' }, 'Microsoft Teams', 'teams'],
		[{ source: 'future-channel' }, 'Future-channel', 'plug'],
		[{ source: ' Slack ' }, 'Slack', 'slack'],
	] as const)(
		'renders origin chip for %j as %s with the %s icon',
		async (overrides, expectedLabel, expectedIcon) => {
			const wrapper = await mountView({ threads: [makeThread(overrides)] });
			const originPill = wrapper.get('[data-test-id="agent-session-origin-pill"]');

			expect(originPill.text()).toContain(expectedLabel);
			expect(originPill.get('[data-icon]').attributes('data-icon')).toBe(expectedIcon);
		},
	);
	describe('sub-agent tree', () => {
		/** Builds a session whose title equals its id, so rows are easy to identify. */
		function makeNode(
			id: string,
			parentThreadId: string | null = null,
			createdAt = '2026-07-20T10:00:00.000Z',
		) {
			return makeThread({
				id,
				title: id,
				parentThreadId,
				parentAgentId: parentThreadId ? 'agent-1' : null,
				createdAt,
			});
		}

		function rows(wrapper: Awaited<ReturnType<typeof mountView>>) {
			return wrapper.findAll('[data-test-id="agent-session-list-item"]');
		}

		function rowOrder(wrapper: Awaited<ReturnType<typeof mountView>>) {
			return rows(wrapper).map((row) => [
				row.get('[data-test-id="agent-session-title"]').text(),
				row.attributes('data-depth'),
			]);
		}

		function rowById(wrapper: Awaited<ReturnType<typeof mountView>>, id: string) {
			const row = rows(wrapper).find(
				(item) => item.get('[data-test-id="agent-session-title"]').text() === id,
			);
			if (!row) throw new Error(`Row ${id} not found`);
			return row;
		}

		it('renders a child directly after its parent, even when the store lists it first', async () => {
			const wrapper = await mountView({
				threads: [makeNode('child', 'parent'), makeNode('other'), makeNode('parent')],
			});

			expect(rowOrder(wrapper)).toEqual([
				['other', '0'],
				['parent', '0'],
				['child', '1'],
			]);
		});

		it('sorts children by start time and keeps the store order for roots', async () => {
			const wrapper = await mountView({
				threads: [
					makeNode('root-b'),
					makeNode('late', 'root-b', '2026-07-20T10:03:00.000Z'),
					makeNode('early', 'root-b', '2026-07-20T10:01:00.000Z'),
					makeNode('root-a'),
				],
			});

			expect(rowOrder(wrapper)).toEqual([
				['root-b', '0'],
				['early', '1'],
				['late', '1'],
				['root-a', '0'],
			]);
		});

		it('nests grandchildren under their own parent', async () => {
			const wrapper = await mountView({
				threads: [
					makeNode('root'),
					makeNode('child-a', 'root', '2026-07-20T10:01:00.000Z'),
					makeNode('child-b', 'root', '2026-07-20T10:02:00.000Z'),
					makeNode('grandchild', 'child-a'),
				],
			});

			expect(rowOrder(wrapper)).toEqual([
				['root', '0'],
				['child-a', '1'],
				['grandchild', '2'],
				['child-b', '1'],
			]);
		});

		it('renders a session as a root when its parent is not loaded', async () => {
			const wrapper = await mountView({ threads: [makeNode('orphan', 'missing-parent')] });

			expect(rowOrder(wrapper)).toEqual([['orphan', '0']]);
			expect(wrapper.find('[data-test-id="agent-session-rail"]').exists()).toBe(false);
		});

		it('renders each session once when parent links form a cycle', async () => {
			const wrapper = await mountView({
				threads: [makeNode('self', 'self'), makeNode('a', 'b'), makeNode('b', 'a')],
			});

			const titles = rowOrder(wrapper).map(([title]) => title);
			expect(titles).toHaveLength(new Set(titles).size);
			expect(titles).toEqual(expect.arrayContaining(['self', 'a', 'b']));
		});

		it('draws one rail cell for each level of depth and none for roots', async () => {
			const wrapper = await mountView({
				threads: [makeNode('root'), makeNode('child', 'root'), makeNode('grandchild', 'child')],
			});

			expect(rowById(wrapper, 'root').find('[data-test-id="agent-session-rail"]').exists()).toBe(
				false,
			);

			const child = rowById(wrapper, 'child');
			expect(child.findAll('[data-test-id="agent-session-rail-guide"]')).toHaveLength(0);
			expect(child.findAll('[data-test-id="agent-session-rail-branch"]')).toHaveLength(1);

			const grandchild = rowById(wrapper, 'grandchild');
			expect(grandchild.findAll('[data-test-id="agent-session-rail-guide"]')).toHaveLength(1);
			expect(grandchild.findAll('[data-test-id="agent-session-rail-branch"]')).toHaveLength(1);
		});

		it('draws a middle branch for earlier children and a last branch for the final child', async () => {
			const wrapper = await mountView({
				threads: [
					makeNode('root'),
					makeNode('first', 'root', '2026-07-20T10:01:00.000Z'),
					makeNode('second', 'root', '2026-07-20T10:02:00.000Z'),
				],
			});

			function branchOf(id: string) {
				return rowById(wrapper, id)
					.get('[data-test-id="agent-session-rail-branch"]')
					.attributes('data-branch');
			}

			expect(branchOf('first')).toBe('middle');
			expect(branchOf('second')).toBe('last');
		});

		it('continues an ancestor rail only while that ancestor has siblings below', async () => {
			const wrapper = await mountView({
				threads: [
					makeNode('root'),
					makeNode('child-a', 'root', '2026-07-20T10:01:00.000Z'),
					makeNode('child-b', 'root', '2026-07-20T10:02:00.000Z'),
					makeNode('under-a', 'child-a'),
					makeNode('under-b', 'child-b'),
				],
			});

			function guideOf(id: string) {
				return rowById(wrapper, id)
					.get('[data-test-id="agent-session-rail-guide"]')
					.attributes('data-continues');
			}

			expect(guideOf('under-a')).toBe('true');
			expect(guideOf('under-b')).toBe('false');
		});

		it('draws the stub under the status icon only for parents', async () => {
			const wrapper = await mountView({
				threads: [makeNode('root'), makeNode('child', 'root'), makeNode('lonely')],
			});

			function hasStub(id: string) {
				return rowById(wrapper, id).find('[data-test-id="agent-session-rail-stub"]').exists();
			}

			expect(hasStub('root')).toBe(true);
			expect(hasStub('child')).toBe(false);
			expect(hasStub('lonely')).toBe(false);
		});

		it('keeps the link and parent action on child rows', async () => {
			const wrapper = await mountView({
				threads: [makeNode('root'), { ...makeNode('child', 'root'), agentId: 'child-agent' }],
			});
			const child = rowById(wrapper, 'child');

			expect(child.getComponent({ name: 'RouterLink' }).props('to')).toEqual({
				name: 'AgentSessionDetailView',
				params: { projectId: 'project-1', agentId: 'child-agent', threadId: 'child' },
			});

			child.getComponent({ name: 'N8nDropdownMenu' }).vm.$emit('select', 'goToParentRun');
			await flushPromises();

			expect(routerPush).toHaveBeenCalledExactlyOnceWith({
				name: 'AgentSessionDetailView',
				params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'root' },
			});
		});
	});
});

describe('AgentSessionsListView gold case toggle', () => {
	beforeEach(() => {
		goldCases.enabled.value = true;
		agentPermissions.canUpdate.value = true;
		agentPermissions.canExecute.value = true;
		goldCases.state = {};
		goldCases.load.mockReset().mockResolvedValue(undefined);
		goldCases.setState.mockReset().mockResolvedValue(undefined);
		toastShowError.mockReset();
		routerPush.mockReset();
		fetchThreads.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		goldCases.enabled.value = false;
	});

	const rows = (wrapper: Awaited<ReturnType<typeof mountView>>) =>
		wrapper.findAll('[data-test-id="agent-session-list-item"]');

	it('loads the gold cases of the agent and shows a medal in each finished row', async () => {
		goldCases.state = { 'thread-1': 'gold' };
		const wrapper = await mountView({
			threads: [makeThread({ id: 'thread-1' }), makeThread({ id: 'thread-2' })],
		});
		await flushPromises();

		expect(goldCases.load).toHaveBeenCalledWith('project-1', 'agent-1');
		const toggles = wrapper.findAll('[data-test-id="gold-toggle-stub"]');
		expect(toggles.map((toggle) => toggle.attributes('data-state'))).toEqual(['gold', 'empty']);
		expect(toggles[0].attributes('data-variant')).toBe('icon');
	});

	it('shows no medal for a failed session', async () => {
		const wrapper = await mountView({
			threads: [makeThread({ id: 'thread-1', status: 'error' })],
		});
		await flushPromises();

		expect(wrapper.find('[data-test-id="gold-toggle-stub"]').exists()).toBe(false);
		expect(rows(wrapper)).toHaveLength(1);
	});

	it('shows no medal when the evals flag is off, and loads nothing', async () => {
		goldCases.enabled.value = false;
		const wrapper = await mountView({ threads: [makeThread()] });
		await flushPromises();

		expect(wrapper.find('[data-test-id="gold-toggle-stub"]').exists()).toBe(false);
		expect(rows(wrapper)).toHaveLength(1);
		expect(goldCases.load).not.toHaveBeenCalled();
	});

	it('shows no medal without the permission to update the agent', async () => {
		agentPermissions.canUpdate.value = false;
		const wrapper = await mountView({ threads: [makeThread()] });
		await flushPromises();

		expect(wrapper.find('[data-test-id="gold-toggle-stub"]').exists()).toBe(false);
		expect(goldCases.load).not.toHaveBeenCalled();
	});

	it('marks an empty session as gold and removes a gold one, without opening the session', async () => {
		goldCases.state = { 'thread-2': 'gold' };
		const wrapper = await mountView({
			threads: [makeThread({ id: 'thread-1' }), makeThread({ id: 'thread-2' })],
		});
		await flushPromises();
		const toggles = wrapper.findAll('[data-test-id="gold-toggle-stub"]');

		await toggles[0].trigger('click');
		await toggles[1].trigger('click');
		await flushPromises();

		expect(goldCases.setState).toHaveBeenNthCalledWith(
			1,
			'project-1',
			'agent-1',
			'thread-1',
			'gold',
		);
		expect(goldCases.setState).toHaveBeenNthCalledWith(
			2,
			'project-1',
			'agent-1',
			'thread-2',
			'rejected',
		);
		expect(routerPush).not.toHaveBeenCalled();
	});

	it('shows the error when the server refuses the change', async () => {
		const error = new Error('A failed session cannot be a gold case.');
		goldCases.setState.mockRejectedValue(error);
		const wrapper = await mountView({ threads: [makeThread()] });
		await flushPromises();

		await wrapper.get('[data-test-id="gold-toggle-stub"]').trigger('click');
		await flushPromises();

		expect(toastShowError).toHaveBeenCalledWith(error, expect.any(String));
	});
});

describe('AgentSessionsListView gold case filter', () => {
	beforeEach(() => {
		goldCases.enabled.value = true;
		agentPermissions.canUpdate.value = true;
		goldCases.state = {};
		goldCases.load.mockReset().mockResolvedValue(undefined);
		goldCases.loaded.value = true;
		loadMore.mockReset().mockResolvedValue(undefined);
		setScope.mockReset().mockResolvedValue(undefined);
		setFilters.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		goldCases.enabled.value = false;
	});

	const filter = (wrapper: Awaited<ReturnType<typeof mountView>>) =>
		wrapper.getComponent({ name: 'AgentSessionsFilter' });
	const setGoldOnly = async (wrapper: Awaited<ReturnType<typeof mountView>>, value: boolean) => {
		filter(wrapper).vm.$emit('update:goldOnly', value);
		await flushPromises();
	};
	const listedRows = (wrapper: Awaited<ReturnType<typeof mountView>>) =>
		wrapper.findAll('[data-test-id="agent-session-list-item"]').map((row) => row.attributes());

	it('offers the gold case filter in the filter popover', async () => {
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		await flushPromises();

		expect(filter(wrapper).props('showGoldFilter')).toBe(true);
		expect(filter(wrapper).props('goldOnly')).toBe(false);
	});

	it('hides the gold case filter when the evals flag is off or the user cannot update the agent', async () => {
		goldCases.enabled.value = false;
		const off = await mountView();
		await flushPromises();
		expect(filter(off).props('showGoldFilter')).toBe(false);

		goldCases.enabled.value = true;
		agentPermissions.canUpdate.value = false;
		const noScope = await mountView();
		await flushPromises();
		expect(filter(noScope).props('showGoldFilter')).toBe(false);
	});

	it('shows only the gold cases while the filter is on', async () => {
		goldCases.state = { 'thread-2': 'gold' };
		const wrapper = await mountView({
			threads: [makeThread({ id: 'thread-1' }), makeThread({ id: 'thread-2' })],
		});
		await flushPromises();
		expect(listedRows(wrapper)).toHaveLength(2);

		await setGoldOnly(wrapper, true);

		expect(listedRows(wrapper)).toHaveLength(1);
		expect(filter(wrapper).props('goldOnly')).toBe(true);

		await setGoldOnly(wrapper, false);
		expect(listedRows(wrapper)).toHaveLength(2);
	});

	it('says that there is no gold case yet when the filter is on and none exists', async () => {
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		await flushPromises();

		await setGoldOnly(wrapper, true);

		expect(listedRows(wrapper)).toHaveLength(0);
		expect(wrapper.get('[data-test-id="agent-sessions-empty"]').text()).toContain(
			'agentSessions.goldCase.filter.empty',
		);
	});

	it('shows the filtered empty state when gold cases exist but none matches', async () => {
		goldCases.state = { 'thread-9': 'gold' };
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		await flushPromises();

		await setGoldOnly(wrapper, true);

		expect(listedRows(wrapper)).toHaveLength(0);
		expect(wrapper.get('[data-test-id="agent-sessions-empty"]').text()).toContain(
			'No sessions match these filters',
		);
	});

	it('asks the server for the gold cases only, and never pages through the list for them', async () => {
		goldCases.state = { 'thread-5': 'gold', 'thread-1': 'gold', 'thread-3': 'rejected' };
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		storeState.nextCursor = 'cursor-2';
		await flushPromises();

		await setGoldOnly(wrapper, true);

		expect(setScope).toHaveBeenCalledTimes(1);
		expect(setScope).toHaveBeenCalledWith('project-1', 'agent-1', ['thread-1', 'thread-5']);
		expect(loadMore).not.toHaveBeenCalled();
	});

	it('waits for the gold records before it filters, when they load slower than the sessions', async () => {
		goldCases.loaded.value = false;
		goldCases.state = { 'thread-5': 'gold' };
		let finishGoldLoad: () => void = () => {};
		goldCases.load.mockReturnValue(
			new Promise<void>((resolve) => {
				finishGoldLoad = () => {
					goldCases.loaded.value = true;
					resolve();
				};
			}),
		);
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		storeState.nextCursor = 'cursor-2';
		await flushPromises();

		await setGoldOnly(wrapper, true);

		// Nothing is filtered or paged yet, and the list shows that it loads.
		expect(setScope).not.toHaveBeenCalled();
		expect(loadMore).not.toHaveBeenCalled();
		expect(wrapper.find('[data-test-id="agent-sessions-empty"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-sessions-load-more"]').exists()).toBe(false);

		finishGoldLoad();
		await flushPromises();

		expect(setScope).toHaveBeenCalledWith('project-1', 'agent-1', ['thread-5']);
		expect(loadMore).not.toHaveBeenCalled();
	});

	it('hides Load more once every matching gold case is shown', async () => {
		goldCases.state = { 'thread-1': 'gold', 'thread-5': 'gold' };
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		storeState.nextCursor = 'cursor-2';
		setScope.mockImplementationOnce(async () => {
			// The server returns the filtered list, and it has no next page.
			storeState.threads = [makeThread({ id: 'thread-1' }), makeThread({ id: 'thread-5' })];
			storeState.nextCursor = null;
		});
		await flushPromises();

		await setGoldOnly(wrapper, true);
		wrapper.vm.$forceUpdate();
		await flushPromises();

		expect(listedRows(wrapper)).toHaveLength(2);
		expect(wrapper.find('[data-test-id="agent-sessions-load-more"]').exists()).toBe(false);
	});

	it('keeps the gold scope when other filters change, without extra requests', async () => {
		goldCases.state = { 'thread-1': 'gold', 'thread-5': 'gold' };
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		storeState.nextCursor = 'cursor-2';
		await flushPromises();
		await setGoldOnly(wrapper, true);
		setScope.mockClear();

		filter(wrapper).vm.$emit('filterChanged', { ...defaultFilters, status: 'success' });
		await flushPromises();

		expect(setFilters).toHaveBeenCalledWith('project-1', 'agent-1', {
			...defaultFilters,
			status: 'success',
		});
		expect(setScope).not.toHaveBeenCalled();
		expect(loadMore).not.toHaveBeenCalled();
	});

	it('loads the list without the scope when the filter is turned off or the view closes', async () => {
		goldCases.state = { 'thread-1': 'gold' };
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		await flushPromises();

		await setGoldOnly(wrapper, true);
		await setGoldOnly(wrapper, false);
		expect(setScope).toHaveBeenLastCalledWith('project-1', 'agent-1', null);

		await setGoldOnly(wrapper, true);
		setScope.mockClear();
		wrapper.unmount();
		mountedWrappers.delete(wrapper);
		expect(setScope).toHaveBeenCalledWith('project-1', 'agent-1', null);
	});

	it('filters the loaded rows only when the gold records fail to load', async () => {
		goldCases.loaded.value = false;
		goldCases.load.mockRejectedValue(new Error('offline'));
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		await flushPromises();

		await setGoldOnly(wrapper, true);

		expect(setScope).not.toHaveBeenCalled();
		expect(wrapper.find('[data-test-id="agent-sessions-empty"]').exists()).toBe(true);
	});
});
