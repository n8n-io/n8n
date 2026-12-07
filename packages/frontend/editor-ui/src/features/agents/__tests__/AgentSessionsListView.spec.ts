/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import type * as AgentThreadsApiModule from '../composables/useAgentThreadsApi';
import { createTestingPinia } from '@pinia/testing';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { readFileSync } from 'node:fs';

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
	track: vi.fn(),
}));

let documentAddEventListenerSpy: ReturnType<typeof vi.spyOn>;
let documentRemoveEventListenerSpy: ReturnType<typeof vi.spyOn>;

const stopSession = vi.hoisted(() => vi.fn());
const agentPermissions = vi.hoisted(() => ({
	canExecute: { value: true },
	canUpdate: { value: true },
}));
const goldCases = vi.hoisted(() => ({
	enabled: { value: false },
	state: {} as Record<string, 'gold' | 'rejected' | 'empty'>,
	load: vi.fn(),
	setState: vi.fn(),
	showError: vi.fn(),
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
					'agentSessions.origin.preview': 'Preview',
					'agentSessions.origin.instanceAi': 'n8n Assistant',
					'agentSessions.origin.mcp': 'MCP',
					'agentSessions.origin.subAgent': 'Sub-agent',
					'agentSessions.origin.schedule': 'Schedule',
					'agentSessions.origin.workflow': 'Workflow',
					'agentSessions.origin.n8nChat': 'n8n Chat',
					'agentSessions.origin.webhook': 'API',
					'agentSessions.origin.publicApi': 'Public API',
					'agentSessions.origin.mcpServer': 'MCP server',
					'agentSessions.empty': 'No agent sessions',
					'agentSessions.emptyDescription':
						'Sessions will appear here after you preview your agent.',
					'agentSessions.emptyWithFilters': 'No sessions match these filters',
					'agentSessions.status.running': 'Running',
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
}));

vi.mock('@n8n/design-system', () => ({
	N8nActionDropdown: {
		name: 'N8nActionDropdown',
		template: '<div data-test-id="agent-session-actions" />',
		props: ['items', 'activatorIcon'],
		emits: ['select'],
	},
	N8nBadge: {
		props: ['leadingIcon'],
		template: '<span><span :data-icon="leadingIcon" /><slot /></span>',
	},
	N8nButton: { template: '<button><slot /><slot name="icon" /></button>' },
	N8nCheckbox: {
		props: ['modelValue', 'label'],
		emits: ['update:modelValue'],
		template:
			'<label><input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />{{ label }}</label>',
	},
	N8nIcon: { template: '<span :data-icon="icon" />', props: ['icon', 'size'] },
	N8nIconButton: {
		template: '<button v-bind="$attrs"><slot /></button>',
	},
	N8nTableBase: { template: '<table><slot /></table>' },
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
		emits: ['filterChanged'],
		template:
			"<button data-test-id=\"agent-sessions-filter\" @click=\"$emit('filterChanged', { status: 'error', origin: 'all', startDate: '', endDate: '' })\" />",
	},
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: goldCases.showError, showMessage: vi.fn() }),
}));

vi.mock('@/features/ai/evaluation.ee/composables/useAgentEvalsFlag', () => ({
	useAgentEvalsFlag: () => goldCases.enabled,
}));

vi.mock('@/features/agents/agentGoldCases.store', () => ({
	useAgentGoldCasesStore: () => ({
		stateFor: (threadId: string) => goldCases.state[threadId] ?? 'empty',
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
	AGENT_MODEL_COMPARISON_LIST_VIEW: 'AgentModelComparisonListView',
	AGENT_MODEL_COMPARISON_MODAL_KEY: 'agentModelComparisonModal',
	CONTINUE_SESSION_ID_PARAM: 'continueSessionId',
	EXECUTIONS_SECTION_KEY: '__executions',
}));

vi.mock('element-plus', () => ({
	ElSkeletonItem: { template: '<div />' },
}));

import type { AgentExecutionThread, AgentSessionFilters } from '../composables/useAgentThreadsApi';
import AgentSessionsListView from '../views/AgentSessionsListView.vue';
import { computed, reactive } from 'vue';
import { AGENT_PREVIEW_HANDOFF_MAX_SESSIONS } from '@n8n/api-types';
import { AGENT_SESSION_ASSISTANT_KEY } from '../components/agentBuilderInjectionKeys';
import { useUIStore } from '@/app/stores/ui.store';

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

	return mount(AgentSessionsListView, {
		props: {
			embedded: true,
			projectId: 'project-1',
			agentId: 'agent-1',
			manageStoreLifecycle,
		},
		global: { plugins: [createTestingPinia({ createSpy: vi.fn })], provide },
	});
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
		documentAddEventListenerSpy.mockRestore();
		documentRemoveEventListenerSpy.mockRestore();
	});

	it('offers Stop for a running session and refreshes after stopping it', async () => {
		const wrapper = await mountView({
			threads: [makeThread({ status: 'running', source: 'slack' })],
		});
		const menu = wrapper.getComponent({ name: 'N8nActionDropdown' });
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
			const menu = wrapper.getComponent({ name: 'N8nActionDropdown' });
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
		const menu = wrapper.getComponent({ name: 'N8nActionDropdown' });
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
		const menu = wrapper.getComponent({ name: 'N8nActionDropdown' });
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

	it('opens the trace from the row and keeps a native title button', async () => {
		const wrapper = await mountView();
		const row = wrapper.get('[data-test-id="agent-session-list-item"]');
		const expectedRoute = {
			name: 'AgentSessionDetailView',
			params: { projectId: 'project-1', agentId: 'agent-1', threadId: 'thread-1' },
		};

		expect(wrapper.find('[data-test-id="agent-session-new-chat"]').exists()).toBe(false);
		expect(row.attributes('role')).toBeUndefined();
		expect(row.attributes('tabindex')).toBeUndefined();

		await row.trigger('click');

		expect(routerPush).toHaveBeenCalledExactlyOnceWith(expectedRoute);

		const traceButton = wrapper.get('[data-test-id="agent-session-open"]');

		expect(traceButton.element.tagName).toBe('BUTTON');
		expect(traceButton.attributes('type')).toBe('button');
		expect(wrapper.get('[data-test-id="agent-session-title"]').text()).toBe('My session');

		routerPush.mockClear();
		await traceButton.trigger('click');

		expect(routerPush).toHaveBeenCalledExactlyOnceWith(expectedRoute);
	});

	it.each([
		['succeeded', 'Succeeded', 'success', true],
		['error', 'Error', 'danger', true],
		['cancelled', 'Canceled', 'warning', true],
		['interrupted', 'Interrupted', 'warning', true],
		['awaiting', 'Awaiting', 'secondary', true],
		['running', 'Running', 'text-base', false],
	] as const)('renders the %s session state', async (status, label, color, showsDuration) => {
		const wrapper = await mountView({
			threads: [makeThread({ status })],
		});
		const indicator = wrapper.get('[data-testid="agent-session-status-indicator"]');

		expect(indicator.text()).toBe(label);
		expect(indicator.attributes('data-color')).toBe(color);
		expect(wrapper.find('[data-testid="agent-session-status-duration"]').exists()).toBe(
			showsDuration,
		);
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

	it('lets the empty-state row grow in the narrow layout', async () => {
		const wrapper = await mountView({ threads: [] });
		const emptyRow = wrapper.get('[data-test-id="agent-sessions-empty"]').element.closest('tr');
		expect(emptyRow?.className).toContain('lastRow');

		// jsdom does not evaluate container queries, so check the rule itself.
		// A block cell keeps a fixed `height` and clips the two-line empty state.
		const source = readFileSync('src/features/agents/views/AgentSessionsListView.vue', 'utf8');
		const narrowLayout = source.slice(source.indexOf('@container sessions (max-width: 44rem)'));
		const lastRowCell = narrowLayout.match(/\.wrapper \.sessionsTable \.lastRow td \{([^}]*)\}/);
		expect(lastRowCell?.[1]).toMatch(/height:\s*auto;/);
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

	it('opens the parent trace in the current tab by default', async () => {
		const wrapper = await mountView({
			threads: [makeThread({ parentAgentId: 'parent-agent-1', parentThreadId: 'parent-thread-1' })],
		});

		wrapper.getComponent({ name: 'N8nActionDropdown' }).vm.$emit('select', 'goToParentRun');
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
		expect(documentAddEventListenerSpy).not.toHaveBeenCalledWith(
			'visibilitychange',
			expect.any(Function),
		);

		wrapper.unmount();

		expect(stopAutoRefresh).not.toHaveBeenCalled();
		expect(documentRemoveEventListenerSpy).not.toHaveBeenCalledWith(
			'visibilitychange',
			expect.any(Function),
		);
	});

	it.each([
		[{ source: 'slack' }, 'Slack', 'slack'],
		[{ source: 'telegram' }, 'Telegram', 'telegram'],
		[{ source: 'linear' }, 'Linear', 'linear'],
		[{ source: 'discord' }, 'Discord', 'discord'],
		[{ source: 'whatsapp' }, 'WhatsApp', 'whatsapp'],
		[{ source: 'instance-ai' }, 'n8n Assistant', 'flask-conical'],
		[{ source: 'mcp' }, 'MCP', 'flask-conical'],
		[{ source: null }, 'Preview', 'flask-conical'],
		[{ source: 'chat' }, 'Preview', 'flask-conical'],
		[{ source: 'n8n_chat' }, 'Preview', 'flask-conical'],
		[{ source: 'n8n_chat_production' }, 'n8n Chat', 'message-square'],
		[{ source: 'workflow' }, 'Workflow', 'workflow'],
		[{ source: 'webhook' }, 'API', 'plug'],
		[{ source: 'public_api' }, 'Public API', 'plug'],
		[{ source: 'mcp_server' }, 'MCP server', 'mcp'],
		[{ source: 'subagent' }, 'Sub-agent', 'bot'],
		[{ parentThreadId: 'parent-1', source: 'slack' }, 'Sub-agent', 'bot'],
		[{ source: 'task' }, 'Schedule', 'clock'],
		[{ taskId: 'task-1', source: 'slack' }, 'Schedule', 'clock'],
		[{ source: 'teams' }, 'Teams', 'teams'],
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
});

describe('AgentSessionsListView gold case toggle', () => {
	beforeEach(() => {
		goldCases.enabled.value = true;
		agentPermissions.canUpdate.value = true;
		agentPermissions.canExecute.value = true;
		goldCases.state = {};
		goldCases.load.mockReset().mockResolvedValue(undefined);
		goldCases.setState.mockReset().mockResolvedValue(undefined);
		goldCases.showError.mockReset();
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
		expect(rows(wrapper)[0].findAll('td')).toHaveLength(6);
	});

	it('shows no medal for a failed session and keeps the column', async () => {
		const wrapper = await mountView({
			threads: [makeThread({ id: 'thread-1', status: 'error' })],
		});
		await flushPromises();

		expect(wrapper.find('[data-test-id="gold-toggle-stub"]').exists()).toBe(false);
		expect(rows(wrapper)[0].findAll('td')).toHaveLength(6);
	});

	it('shows no medal and no column when the evals flag is off, and loads nothing', async () => {
		goldCases.enabled.value = false;
		const wrapper = await mountView({ threads: [makeThread()] });
		await flushPromises();

		expect(wrapper.find('[data-test-id="gold-toggle-stub"]').exists()).toBe(false);
		expect(rows(wrapper)[0].findAll('td')).toHaveLength(5);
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

		expect(goldCases.showError).toHaveBeenCalledWith(error, expect.any(String));
	});
});

describe('AgentSessionsListView model comparison entry points', () => {
	beforeEach(() => {
		goldCases.enabled.value = true;
		agentPermissions.canExecute.value = true;
		agentPermissions.canUpdate.value = true;
		goldCases.state = {};
		goldCases.load.mockReset().mockResolvedValue(undefined);
		routerPush.mockReset();
		fetchThreads.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		goldCases.enabled.value = false;
	});

	it('opens the compare modal for this agent', async () => {
		const wrapper = await mountView();
		const uiStore = useUIStore();

		await wrapper.get('[data-test-id="agent-compare-models"]').trigger('click');

		expect(uiStore.openModalWithData).toHaveBeenCalledWith({
			name: 'agentModelComparisonModal',
			data: { projectId: 'project-1', agentId: 'agent-1' },
		});
	});

	it('opens the list of past comparisons', async () => {
		const wrapper = await mountView();

		await wrapper.get('[data-test-id="agent-comparisons-link"]').trigger('click');

		expect(routerPush).toHaveBeenCalledWith({
			name: 'AgentModelComparisonListView',
			params: { projectId: 'project-1', agentId: 'agent-1' },
		});
	});

	it('shows no entry point when the evals flag is off', async () => {
		goldCases.enabled.value = false;
		const wrapper = await mountView();

		expect(wrapper.find('[data-test-id="agent-compare-models"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-comparisons-link"]').exists()).toBe(false);
	});

	it('shows no entry point without the permission to run the agent', async () => {
		agentPermissions.canExecute.value = false;
		const wrapper = await mountView();

		expect(wrapper.find('[data-test-id="agent-compare-models"]').exists()).toBe(false);
	});
});

describe('AgentSessionsListView gold case filter', () => {
	beforeEach(() => {
		goldCases.enabled.value = true;
		agentPermissions.canUpdate.value = true;
		goldCases.state = {};
		goldCases.load.mockReset().mockResolvedValue(undefined);
		loadMore.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		goldCases.enabled.value = false;
	});

	const filterButton = (wrapper: Awaited<ReturnType<typeof mountView>>) =>
		wrapper.find('[data-test-id="agent-sessions-gold-filter"]');
	const listedRows = (wrapper: Awaited<ReturnType<typeof mountView>>) =>
		wrapper.findAll('[data-test-id="agent-session-list-item"]').map((row) => row.attributes());

	it('shows a gold cases filter with the number of gold cases', async () => {
		goldCases.state = { 'thread-1': 'gold', 'thread-9': 'gold' };
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		await flushPromises();

		expect(filterButton(wrapper).exists()).toBe(true);
		expect(filterButton(wrapper).text()).toContain('agentSessions.goldCase.filter.label');
		expect(filterButton(wrapper).text()).toContain('2');
	});

	it('shows no filter when the evals flag is off or the user cannot update the agent', async () => {
		goldCases.enabled.value = false;
		const off = await mountView();
		await flushPromises();
		expect(filterButton(off).exists()).toBe(false);

		goldCases.enabled.value = true;
		agentPermissions.canUpdate.value = false;
		const noScope = await mountView();
		await flushPromises();
		expect(filterButton(noScope).exists()).toBe(false);
	});

	it('shows only the gold cases while the filter is on', async () => {
		goldCases.state = { 'thread-2': 'gold' };
		const wrapper = await mountView({
			threads: [makeThread({ id: 'thread-1' }), makeThread({ id: 'thread-2' })],
		});
		await flushPromises();
		expect(listedRows(wrapper)).toHaveLength(2);

		await filterButton(wrapper).trigger('click');
		await flushPromises();

		expect(listedRows(wrapper)).toHaveLength(1);
		expect(filterButton(wrapper).attributes('aria-pressed')).toBe('true');

		await filterButton(wrapper).trigger('click');
		await flushPromises();
		expect(listedRows(wrapper)).toHaveLength(2);
	});

	it('says that there is no gold case when the filter is on and none shows', async () => {
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		await flushPromises();

		await filterButton(wrapper).trigger('click');
		await flushPromises();

		expect(listedRows(wrapper)).toHaveLength(0);
		expect(wrapper.get('[data-test-id="agent-sessions-empty"]').text()).toContain(
			'agentSessions.goldCase.filter.empty',
		);
	});

	it('loads the next pages while a gold case is not on a loaded page', async () => {
		goldCases.state = { 'thread-1': 'gold', 'thread-5': 'gold' };
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		storeState.nextCursor = 'cursor-2';
		loadMore.mockImplementation(async () => {
			storeState.threads = [...storeState.threads, makeThread({ id: 'thread-5' })];
			storeState.nextCursor = null;
			await Promise.resolve();
		});
		await flushPromises();

		await filterButton(wrapper).trigger('click');
		await flushPromises();

		expect(loadMore).toHaveBeenCalledTimes(1);
	});

	it('does not load more pages when every gold case is already loaded', async () => {
		goldCases.state = { 'thread-1': 'gold' };
		const wrapper = await mountView({ threads: [makeThread({ id: 'thread-1' })] });
		storeState.nextCursor = 'cursor-2';
		await flushPromises();

		await filterButton(wrapper).trigger('click');
		await flushPromises();

		expect(loadMore).not.toHaveBeenCalled();
	});
});
