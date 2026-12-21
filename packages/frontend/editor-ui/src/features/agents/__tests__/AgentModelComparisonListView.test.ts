/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import type { ModelComparisonSummary } from '@n8n/api-types';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AgentModelComparisonListView from '@/features/agents/views/AgentModelComparisonListView.vue';

const state = vi.hoisted(() => ({
	summaries: [] as unknown[],
	list: vi.fn(),
	remove: vi.fn(),
	routerPush: vi.fn(),
	showError: vi.fn(),
	confirm: vi.fn(),
	openModalWithData: vi.fn(),
	canExecute: true,
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, unknown> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));
vi.mock('vue-router', () => ({
	useRoute: () => ({ params: { projectId: 'p-1', agentId: 'a-1' } }),
	useRouter: () => ({ push: state.routerPush }),
}));
vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({ openModalWithData: state.openModalWithData }),
}));
vi.mock('@/features/agents/composables/useAgentPermissions', async () => {
	const { computed } = await import('vue');
	return { useAgentPermissions: () => ({ canExecute: computed(() => state.canExecute) }) };
});
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError: state.showError }) }));
vi.mock('@/features/agents/composables/useAgentConfirmationModal', () => ({
	useAgentConfirmationModal: () => ({ openAgentConfirmationModal: state.confirm }),
}));
vi.mock('@/features/agents/agentComparisons.store', () => ({
	useAgentComparisonsStore: () => ({
		get summaries() {
			return state.summaries;
		},
		list: state.list,
		remove: state.remove,
	}),
}));

const summary = (
	id: string,
	overrides: Partial<ModelComparisonSummary> = {},
): ModelComparisonSummary => ({
	id,
	status: 'completed',
	createdAt: '2026-12-04T10:00:00.000Z',
	baselineModelKey: 'openai/gpt-4o-mini@c1',
	modelKeys: ['openai/gpt-4o@c1', 'anthropic/claude-sonnet-4@c2'],
	repeats: 3,
	totalRuns: 18,
	finishedRuns: 18,
	...overrides,
});

async function mountList(
	summaries: ModelComparisonSummary[] = [summary('cmp-1'), summary('cmp-2')],
) {
	state.summaries = summaries;
	const wrapper = mount(AgentModelComparisonListView);
	await flushPromises();
	return wrapper;
}

describe('AgentModelComparisonListView', () => {
	beforeEach(() => {
		state.summaries = [];
		state.list.mockReset().mockResolvedValue(undefined);
		state.remove.mockReset().mockResolvedValue(undefined);
		state.routerPush.mockReset();
		state.showError.mockReset();
		state.confirm.mockReset().mockResolvedValue('confirm');
		state.openModalWithData.mockReset();
		state.canExecute = true;
	});

	it('loads the comparisons of the agent and shows one row for each', async () => {
		const wrapper = await mountList();

		expect(state.list).toHaveBeenCalledWith('p-1', 'a-1');
		expect(wrapper.findAll('[data-test-id="comparison-list-row"]')).toHaveLength(2);
	});

	it('shows the status, the models and the progress of a comparison', async () => {
		const wrapper = await mountList([summary('cmp-1', { status: 'running', finishedRuns: 6 })]);

		const row = wrapper.get('[data-test-id="comparison-list-row"]');
		expect(row.text()).toContain('agentComparison.status.running');
		expect(row.text()).toContain('openai/gpt-4o-mini');
		expect(row.text()).toContain('openai/gpt-4o');
		expect(row.text()).toContain('anthropic/claude-sonnet-4');
		expect(row.text()).toContain('agentComparison.report.progress:{"finished":6,"total":18}');
	});

	it('shows a model key without a credential in full', async () => {
		const wrapper = await mountList([
			summary('cmp-1', { baselineModelKey: 'openai/gpt-4o-mini', modelKeys: ['openai/o3'] }),
		]);

		const row = wrapper.get('[data-test-id="comparison-list-row"]');
		expect(row.text()).toContain('openai/gpt-4o-mini');
		expect(row.text()).toContain('openai/o3');
		expect(row.text()).not.toMatch(/openai\/o(?!3)/);
	});

	it('says that there is no comparison yet', async () => {
		const wrapper = await mountList([]);

		expect(wrapper.get('[data-test-id="comparison-list-empty"]').text()).toContain(
			'agentComparison.list.empty',
		);
	});

	it('opens the report when the row is clicked', async () => {
		const wrapper = await mountList();

		await wrapper.findAll('[data-test-id="comparison-list-row"]')[1].trigger('click');

		expect(state.routerPush).toHaveBeenCalledWith({
			name: 'AgentModelComparisonReportView',
			params: { projectId: 'p-1', agentId: 'a-1', comparisonId: 'cmp-2' },
		});
	});

	it('opens the report with the keyboard', async () => {
		const wrapper = await mountList();

		await wrapper.findAll('[data-test-id="comparison-list-row"]')[0].trigger('keydown.enter');

		expect(state.routerPush).toHaveBeenCalledWith({
			name: 'AgentModelComparisonReportView',
			params: { projectId: 'p-1', agentId: 'a-1', comparisonId: 'cmp-1' },
		});
	});

	it('has no Open button', async () => {
		const wrapper = await mountList();

		expect(wrapper.find('[data-test-id="comparison-list-open"]').exists()).toBe(false);
	});

	it('does not open the report when the user deletes a comparison', async () => {
		const wrapper = await mountList();

		await wrapper.findAll('[data-test-id="comparison-list-delete"]')[0].trigger('click');
		await flushPromises();

		expect(state.routerPush).not.toHaveBeenCalled();
	});

	it('goes back to the Sessions tab of the agent', async () => {
		const wrapper = await mountList();

		await wrapper.get('[data-test-id="comparison-list-back"]').trigger('click');

		expect(state.routerPush).toHaveBeenCalledWith({
			name: 'AgentBuilderView',
			params: { projectId: 'p-1', agentId: 'a-1' },
			query: { section: '__executions' },
		});
	});

	it('removes a comparison after the user confirms', async () => {
		const wrapper = await mountList();

		await wrapper.findAll('[data-test-id="comparison-list-delete"]')[0].trigger('click');
		await flushPromises();

		expect(state.confirm).toHaveBeenCalledTimes(1);
		expect(state.remove).toHaveBeenCalledWith('p-1', 'a-1', 'cmp-1');
	});

	it('keeps a comparison when the user does not confirm', async () => {
		state.confirm.mockResolvedValue('cancel');
		const wrapper = await mountList();

		await wrapper.findAll('[data-test-id="comparison-list-delete"]')[0].trigger('click');
		await flushPromises();

		expect(state.remove).not.toHaveBeenCalled();
	});

	it('shows the error when the server refuses to remove a comparison', async () => {
		const error = new Error('forbidden');
		state.remove.mockRejectedValue(error);
		const wrapper = await mountList();

		await wrapper.findAll('[data-test-id="comparison-list-delete"]')[0].trigger('click');
		await flushPromises();

		expect(state.showError).toHaveBeenCalledWith(error, 'agentComparison.list.deleteError');
	});

	it('shows an error when the list cannot be loaded', async () => {
		const error = new Error('offline');
		state.list.mockRejectedValue(error);
		await mountList([]);

		expect(state.showError).toHaveBeenCalledWith(error, 'agentComparison.list.loadError');
	});

	it('starts a new comparison from the page', async () => {
		const wrapper = await mountList();

		await wrapper.get('[data-test-id="comparison-list-compare"]').trigger('click');

		expect(state.openModalWithData).toHaveBeenCalledWith({
			name: 'agentModelComparisonModal',
			data: { projectId: 'p-1', agentId: 'a-1' },
		});
	});

	it('offers no new comparison without the permission to run the agent', async () => {
		state.canExecute = false;
		const wrapper = await mountList();

		expect(wrapper.find('[data-test-id="comparison-list-compare"]').exists()).toBe(false);
	});
});
