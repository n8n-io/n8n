/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
/**
 * The gold case filter of the Sessions list with the real sessions and gold case stores. Only the
 * API, the flags, the permissions and the child components are replaced.
 */
import type { GoldCaseRecord } from '@n8n/api-types';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AgentThreadsApiModule from '@/features/agents/composables/useAgentThreadsApi';
import type {
	AgentExecutionThread,
	AgentSessionFilters,
	ThreadsPage,
} from '@/features/agents/composables/useAgentThreadsApi';

const api = vi.hoisted(() => ({
	listThreads: vi.fn(),
	listAttentionFlags: vi.fn(),
	listGoldCases: vi.fn(),
	setGoldCaseState: vi.fn(),
	showError: vi.fn(),
	/** The update permission, shared by both permission mocks. A test can take it away. */
	canUpdate: null as null | { value: boolean },
}));

vi.mock('@/features/agents/composables/useAgentThreadsApi', async (importOriginal) => ({
	...(await importOriginal<typeof AgentThreadsApiModule>()),
	listThreads: api.listThreads,
	listAttentionFlags: api.listAttentionFlags,
}));
vi.mock('@/features/agents/agentGoldCases.api', () => ({
	listGoldCases: api.listGoldCases,
	setGoldCaseState: api.setGoldCaseState,
}));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ pushRef: 'push-ref', restApiContext: { baseUrl: '/rest' } }),
}));
vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: () => ({ addEventListener: () => () => {} }),
}));
vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));
vi.mock('vue-router', () => ({
	useRoute: () => ({ params: {}, query: {} }),
	useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: api.showError, showMessage: vi.fn() }),
}));
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('@/features/agents/composables/useAgentsModelComparisonFlag', () => ({
	useAgentsModelComparisonFlag: () => ({ value: true }),
}));
vi.mock('@/features/agents/composables/useAgentPermissions', async () => {
	const { ref } = await import('vue');
	api.canUpdate ??= ref(true);
	return {
		useAgentPermissions: () => ({ canExecute: { value: true }, canUpdate: api.canUpdate }),
	};
});
vi.mock('@/features/agents/composables/useAgentPermissions', async () => {
	const { ref } = await import('vue');
	api.canUpdate ??= ref(true);
	return {
		useAgentPermissions: () => ({ canExecute: { value: true }, canUpdate: api.canUpdate }),
	};
});
vi.mock('@/features/agents/composables/useAgentSessionStop', async () => {
	const { computed, ref } = await import('vue');
	return {
		useAgentSessionStop: () => ({
			canStop: computed(() => false),
			stoppingSessionIds: ref(new Set()),
			stop: vi.fn(),
		}),
	};
});
vi.mock('@/features/agents/utils/thread-title', () => ({
	useThreadTitle: () => (thread: { title?: string | null }) => thread.title ?? 'Session',
}));
vi.mock('@n8n/design-system', () => ({
	N8nDropdownMenu: { template: '<div><slot name="trigger" /></div>' },
	N8nEmptyState: {
		props: ['description'],
		template:
			'<div>{{ description }}<slot name="description" /><slot name="additionalContent" /></div>',
	},
	N8nCallout: { template: '<div><slot /><slot name="trailingContent" /></div>' },
	N8nButton: {
		emits: ['click'],
		template: '<button v-bind="$attrs" @click="$emit(\'click\')"><slot /></button>',
	},
	N8nSwitch: { props: ['modelValue', 'label'], template: '<span />' },
	N8nText: { template: '<span><slot /></span>' },
}));
vi.mock('@/features/agents/components/AgentSessionsFilter.vue', () => ({
	default: {
		name: 'AgentSessionsFilter',
		props: ['modelValue', 'showGoldFilter', 'goldOnly'],
		emits: ['filterChanged', 'update:goldOnly'],
		template: '<div />',
	},
}));
vi.mock('@/features/agents/components/AgentSessionListItem.vue', () => ({
	default: {
		name: 'AgentSessionListItem',
		props: ['row'],
		template: '<li data-test-id="agent-session-list-item" :data-id="row.thread.id" />',
	},
}));
vi.mock('@/features/agents/components/AgentSessionListItemSkeleton.vue', () => ({
	default: { template: '<li data-test-id="agent-session-skeleton" />' },
}));
vi.mock('@/features/agents/components/AgentSessionFlagCard.vue', () => ({
	default: { template: '<div />' },
}));
vi.mock('@/features/agents/components/AgentTestButton.vue', () => ({
	default: { template: '<button />' },
}));

import AgentSessionsListView from '@/features/agents/views/AgentSessionsListView.vue';

function thread(id: string): AgentExecutionThread {
	return {
		id,
		canContinueInPreview: true,
		agentId: 'agent-1',
		agentName: 'Agent',
		parentThreadId: null,
		parentAgentId: null,
		projectId: 'project-1',
		taskId: null,
		sessionNumber: 1,
		title: id,
		emoji: null,
		totalPromptTokens: 0,
		totalCompletionTokens: 0,
		totalCost: 0,
		totalDuration: 0,
		createdAt: '2026-07-20T10:00:00.000Z',
		updatedAt: '2026-07-20T10:05:00.000Z',
		failureSummary: null,
		status: 'succeeded',
	};
}

const page = (ids: string[], nextCursor: string | null): ThreadsPage => ({
	threads: ids.map(thread),
	nextCursor,
});

const gold = (threadId: string): GoldCaseRecord => ({
	id: `case-${threadId}`,
	threadId,
	state: 'gold',
	firstUserMessage: threadId,
});

/** A promise that the test resolves when it wants. */
function deferred<T>() {
	let resolve: (value: T) => void = () => {};
	let reject: (error: Error) => void = () => {};
	const promise = new Promise<T>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}

/** The history requests: the list requests that are not for the Preview. */
const historyCalls = () =>
	api.listThreads.mock.calls
		.map(
			(call) =>
				call[3] as { cursor?: string; filters?: AgentSessionFilters; previewOnly?: boolean },
		)
		.filter((options) => !options.previewOnly);

/** Answers the history list by cursor, and the Preview with an empty page. */
function serveHistory(pages: Record<string, ThreadsPage>) {
	api.listThreads.mockImplementation(
		async (_context, _projectId, _agentId, options: { cursor?: string; previewOnly?: boolean }) =>
			// A copy, as a real response is: the store adds the next pages to the array it gets.
			options.previewOnly ? page([], null) : structuredClone(pages[options.cursor ?? 'first']),
	);
}

const mounted = new Set<VueWrapper>();

async function mountView() {
	const wrapper = mount(AgentSessionsListView, {
		props: { embedded: true, projectId: 'project-1', agentId: 'agent-1' },
	});
	mounted.add(wrapper);
	await flushPromises();
	return wrapper;
}

const filter = (wrapper: VueWrapper) => wrapper.getComponent({ name: 'AgentSessionsFilter' });
const rows = (wrapper: VueWrapper) =>
	wrapper
		.findAll('[data-test-id="agent-session-list-item"]')
		.map((row) => row.attributes('data-id'));
const loadMoreButton = (wrapper: VueWrapper) =>
	wrapper.find('[data-test-id="agent-sessions-load-more"]');

async function setGoldOnly(wrapper: VueWrapper, value: boolean) {
	filter(wrapper).vm.$emit('update:goldOnly', value);
	await flushPromises();
}

describe('AgentSessionsListView gold case filter with real stores', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		if (api.canUpdate) api.canUpdate.value = true;
		api.listAttentionFlags.mockResolvedValue([]);
	});

	afterEach(() => {
		for (const wrapper of mounted) wrapper.unmount();
		mounted.clear();
	});

	it('loads the next pages until the cursor runs out, then hides Load more', async () => {
		serveHistory({
			first: page(['s-1', 's-2'], 'cursor-2'),
			'cursor-2': page(['s-3', 's-4'], 'cursor-3'),
			'cursor-3': page(['s-5'], null),
		});
		api.listGoldCases.mockResolvedValue([gold('s-2'), gold('s-5')]);
		const wrapper = await mountView();

		await setGoldOnly(wrapper, true);

		expect(historyCalls().map((options) => options.cursor)).toEqual([
			undefined,
			'cursor-2',
			'cursor-3',
		]);
		expect(rows(wrapper)).toEqual(['s-2', 's-5']);
		expect(loadMoreButton(wrapper).exists()).toBe(false);
	});

	it('stops when every gold case is on a loaded page', async () => {
		serveHistory({ first: page(['s-1', 's-2'], 'cursor-2') });
		api.listGoldCases.mockResolvedValue([gold('s-1')]);
		const wrapper = await mountView();

		await setGoldOnly(wrapper, true);

		expect(historyCalls()).toHaveLength(1);
		expect(rows(wrapper)).toEqual(['s-1']);
	});

	it('waits for the gold records when they load after the sessions, then searches', async () => {
		serveHistory({
			first: page(['s-1'], 'cursor-2'),
			'cursor-2': page(['s-2'], null),
		});
		const goldLoad = deferred<GoldCaseRecord[]>();
		api.listGoldCases.mockReturnValue(goldLoad.promise);
		const wrapper = await mountView();

		await setGoldOnly(wrapper, true);

		// Without the records nothing is searched, and the list shows that it loads.
		expect(historyCalls()).toHaveLength(1);
		expect(wrapper.find('[data-test-id="agent-session-skeleton"]').exists()).toBe(true);
		expect(wrapper.find('[data-test-id="agent-sessions-empty"]').exists()).toBe(false);
		expect(loadMoreButton(wrapper).exists()).toBe(false);

		goldLoad.resolve([gold('s-2')]);
		await flushPromises();

		expect(historyCalls().map((options) => options.cursor)).toEqual([undefined, 'cursor-2']);
		expect(rows(wrapper)).toEqual(['s-2']);
	});

	it('turns the filter off and shows the error with Retry when the gold records fail to load', async () => {
		serveHistory({ first: page(['s-1', 's-2'], 'cursor-2') });
		const goldLoad = deferred<GoldCaseRecord[]>();
		api.listGoldCases.mockReturnValueOnce(goldLoad.promise);
		const wrapper = await mountView();
		await setGoldOnly(wrapper, true);

		goldLoad.reject(new Error('offline'));
		await flushPromises();

		// The full list with its own cursor, not an empty gold list.
		expect(filter(wrapper).props('goldOnly')).toBe(false);
		expect(filter(wrapper).props('showGoldFilter')).toBe(false);
		expect(rows(wrapper)).toEqual(['s-1', 's-2']);
		expect(loadMoreButton(wrapper).exists()).toBe(true);
		expect(wrapper.find('[data-test-id="agent-sessions-empty"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-sessions-gold-error"]').exists()).toBe(true);
		expect(api.showError).toHaveBeenCalledTimes(1);

		api.listGoldCases.mockResolvedValueOnce([gold('s-1')]);
		await wrapper.get('[data-test-id="agent-sessions-gold-retry"]').trigger('click');
		await flushPromises();

		expect(wrapper.find('[data-test-id="agent-sessions-gold-error"]').exists()).toBe(false);
		expect(filter(wrapper).props('showGoldFilter')).toBe(true);
	});

	it('turns the filter off when the gold case filter stops being offered', async () => {
		serveHistory({ first: page(['s-1', 's-2'], null) });
		api.listGoldCases.mockResolvedValue([gold('s-2')]);
		const wrapper = await mountView();
		await setGoldOnly(wrapper, true);
		expect(rows(wrapper)).toEqual(['s-2']);

		api.canUpdate!.value = false;
		await flushPromises();

		// The control is hidden, so a filter that stays on could not be turned off.
		expect(filter(wrapper).props('showGoldFilter')).toBe(false);
		expect(filter(wrapper).props('goldOnly')).toBe(false);
		expect(rows(wrapper)).toEqual(['s-1', 's-2']);
	});

	it('clears the gold filter and the other filters with one history request', async () => {
		serveHistory({
			first: page(['s-1'], null),
		});
		api.listGoldCases.mockResolvedValue([gold('s-1')]);
		const wrapper = await mountView();
		filter(wrapper).vm.$emit('filterChanged', {
			status: 'error',
			origin: 'all',
			startDate: '',
			endDate: '',
		});
		await flushPromises();
		await setGoldOnly(wrapper, true);
		api.listThreads.mockClear();

		filter(wrapper).vm.$emit(
			'filterChanged',
			{ status: 'all', origin: 'all', startDate: '', endDate: '' },
			{ goldOnly: false },
		);
		await flushPromises();

		expect(filter(wrapper).props('goldOnly')).toBe(false);
		expect(historyCalls()).toHaveLength(1);
		expect(historyCalls()[0].filters?.status).toBe('all');
	});

	it('searches again from the first page after other filters change', async () => {
		api.listGoldCases.mockResolvedValue([gold('s-3')]);
		serveHistory({
			first: page(['s-1'], 'cursor-2'),
			'cursor-2': page(['s-3'], null),
		});
		const wrapper = await mountView();
		await setGoldOnly(wrapper, true);
		expect(rows(wrapper)).toEqual(['s-3']);
		api.listThreads.mockClear();

		filter(wrapper).vm.$emit('filterChanged', {
			status: 'success',
			origin: 'all',
			startDate: '',
			endDate: '',
		});
		await flushPromises();

		expect(historyCalls().map((options) => [options.cursor, options.filters?.status])).toEqual([
			[undefined, 'success'],
			['cursor-2', 'success'],
		]);
		expect(rows(wrapper)).toEqual(['s-3']);
	});
});
