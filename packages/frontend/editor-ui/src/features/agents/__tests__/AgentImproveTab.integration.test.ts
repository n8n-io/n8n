/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
/**
 * The Improve tab with the real router, the real tab state and the real landing, report and table
 * components. Only the API, the model catalog, the feature flags and the toast are replaced.
 */
import type { ModelComparisonReport, ModelComparisonSummary } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, ref } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

import AgentImproveSection from '@/features/agents/components/AgentImproveSection.vue';
import { useAgentBuilderMainTabs } from '@/features/agents/composables/useAgentBuilderMainTabs';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';

const api = vi.hoisted(() => ({
	estimateComparison: vi.fn(),
	startComparison: vi.fn(),
	listComparisons: vi.fn(),
	getComparison: vi.fn(),
	cancelComparison: vi.fn(),
	deleteComparison: vi.fn(),
}));

vi.mock('@/features/agents/agentComparisons.api', () => api);
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError: vi.fn() }) }));
const comparisonFlag = ref(true);
vi.mock('@/features/agents/composables/useAgentsModelComparisonFlag', () => ({
	useAgentsModelComparisonFlag: () => comparisonFlag,
}));
vi.mock('@/features/agents/composables/useModelCatalog', () => ({
	useModelCatalog: () => ({ catalog: ref({}), ensureLoaded: vi.fn() }),
}));
vi.mock('@/features/ai/evaluation.ee/composables/useAgentEvalsFlag', () => ({
	useAgentEvalsFlag: () => ref(false),
}));

const summary: ModelComparisonSummary = {
	id: 'cmp-1',
	status: 'completed',
	createdAt: '2026-12-20T09:00:00.000Z',
	baselineModelKey: 'openai/gpt-4o-mini@c1',
	modelKeys: ['openai/gpt-4o@c1'],
	repeats: 1,
	totalRuns: 2,
	finishedRuns: 2,
};

const report: ModelComparisonReport = {
	id: 'cmp-1',
	agentId: 'a-1',
	status: 'completed',
	baselineModelKey: 'openai/gpt-4o-mini@c1',
	repeats: 1,
	totalRuns: 2,
	finishedRuns: 2,
	createdAt: '2026-12-20T09:00:00.000Z',
	startedAt: '2026-12-20T09:00:01.000Z',
	finishedAt: '2026-12-20T09:05:00.000Z',
	error: null,
	skipped: [],
	models: [
		{
			modelKey: 'openai/gpt-4o-mini@c1',
			model: 'openai/gpt-4o-mini',
			isBaseline: true,
			runs: 1,
			achieved: 1,
			notAchieved: 0,
			inconclusive: 0,
			failed: 0,
			achievedRate: 1,
			costRuns: 1,
			meanCostUsd: 0.01,
			meanLatencyMs: 2000,
			meanTotalTokens: null,
			meanDeviations: null,
			totalDeviations: 0,
			meanJudgeCostUsd: null,
			delta: null,
		},
		{
			modelKey: 'openai/gpt-4o@c1',
			model: 'openai/gpt-4o',
			isBaseline: false,
			runs: 1,
			achieved: 1,
			notAchieved: 0,
			inconclusive: 0,
			failed: 0,
			achievedRate: 1,
			costRuns: 1,
			meanCostUsd: 0.02,
			meanLatencyMs: 1500,
			meanTotalTokens: null,
			meanDeviations: null,
			totalDeviations: 0,
			meanJudgeCostUsd: null,
			delta: null,
		},
	],
	cases: [],
};

// The builder view, reduced to its tab row and the Improve panel. An embedded builder (artifact
// mode) is not backed by the route.
const Builder = defineComponent({
	components: { AgentImproveSection },
	props: { embedded: { type: Boolean, default: false } },
	setup(props) {
		const { activeMainTab, mainTabOptions } = useAgentBuilderMainTabs({
			executionsCount: computed(() => 0),
			routeBacked: computed(() => !props.embedded),
		});
		return { activeMainTab, mainTabOptions };
	},
	template: `
		<div>
			<button
				v-for="tab in mainTabOptions"
				:key="tab.value"
				:data-test-id="'tab-' + tab.value"
				@click="activeMainTab = tab.value"
			>{{ tab.label }}</button>
			<AgentImproveSection
				v-if="activeMainTab === 'improve'"
				project-id="p-1"
				agent-id="a-1"
				:can-run="true"
				:can-edit="true"
				:embedded="embedded"
			/>
			<div v-else data-test-id="other-tab">{{ activeMainTab }}</div>
		</div>
	`,
});

let router: Router;

async function mountTab(path: string, { embedded = false } = {}) {
	router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{
				path: '/projects/:projectId/agents/:agentId',
				name: AGENT_BUILDER_VIEW,
				component: Builder,
			},
		],
	});
	await router.push(path);
	await router.isReady();
	const wrapper = mount(Builder, {
		props: { embedded },
		global: { plugins: [router, createTestingPinia({ stubActions: false })] },
		attachTo: document.body,
	});
	mounted.push(wrapper);
	await flushPromises();
	return wrapper;
}

const mounted: Array<{ unmount: () => void }> = [];

const TRIED_ROW = '[data-test-id="agent-improve-model-cmp-1:openai/gpt-4o@c1"]';

async function openTriedReport(wrapper: Awaited<ReturnType<typeof mountTab>>) {
	const row = wrapper.get(TRIED_ROW);
	await row.get('[data-test-id="agent-improve-model-open"]').trigger('click');
	await flushPromises();
}

describe('Improve tab with the real router', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		comparisonFlag.value = true;
		api.listComparisons.mockResolvedValue([summary]);
		api.getComparison.mockResolvedValue(report);
	});

	afterEach(() => {
		// Unmount first, so an earlier builder does not react to the flag of a later test.
		for (const wrapper of mounted.splice(0)) wrapper.unmount();
		document.body.innerHTML = '';
	});

	it('shows the candidates of the newest completed comparison as rows of the table', async () => {
		const wrapper = await mountTab('/projects/p-1/agents/a-1?section=improve');

		expect(wrapper.find('[data-test-id="agent-improve-model-table"]').exists()).toBe(true);
		expect(wrapper.get(TRIED_ROW).text()).toContain('gpt-4o');
		// Now is the baseline of the comparison.
		expect(wrapper.get('[data-test-id="agent-improve-model-now"]').text()).toContain('gpt-4o-mini');
	});

	it('opens a report from View details, and closes it when the user leaves the tab', async () => {
		const wrapper = await mountTab('/projects/p-1/agents/a-1?section=improve');

		await openTriedReport(wrapper);
		expect(router.currentRoute.value.query).toEqual({ section: 'improve', comparison: 'cmp-1' });
		expect(wrapper.find('[data-test-id="comparison-report"]').exists()).toBe(true);

		await wrapper.get('[data-test-id="tab-settings"]').trigger('click');
		await flushPromises();
		expect(router.currentRoute.value.query).toEqual({ section: 'settings' });
		expect(wrapper.get('[data-test-id="other-tab"]').text()).toBe('settings');

		await wrapper.get('[data-test-id="tab-improve"]').trigger('click');
		await flushPromises();
		expect(router.currentRoute.value.query).toEqual({ section: 'improve' });
		expect(wrapper.find('[data-test-id="comparison-report"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="agent-improve-landing"]').exists()).toBe(true);
	});

	it('goes back from a report to the landing with the Back button', async () => {
		const wrapper = await mountTab('/projects/p-1/agents/a-1?section=improve&comparison=cmp-1');
		expect(wrapper.find('[data-test-id="comparison-report"]').exists()).toBe(true);

		await wrapper.get('[data-test-id="comparison-back"]').trigger('click');
		await flushPromises();

		expect(router.currentRoute.value.query).toEqual({ section: 'improve' });
		expect(wrapper.find('[data-test-id="agent-improve-landing"]').exists()).toBe(true);
	});

	it('closes the Improve tab and its report when the flag turns off', async () => {
		const wrapper = await mountTab('/projects/p-1/agents/a-1?section=improve&comparison=cmp-1');
		expect(wrapper.find('[data-test-id="comparison-report"]').exists()).toBe(true);

		comparisonFlag.value = false;
		await flushPromises();

		expect(wrapper.find('[data-test-id="tab-improve"]').exists()).toBe(false);
		expect(wrapper.find('[data-test-id="comparison-report"]').exists()).toBe(false);
		expect(wrapper.get('[data-test-id="other-tab"]').text()).toBe('agent');
		expect(router.currentRoute.value.query).toEqual({});
	});

	it('closes the Improve tab of an embedded builder when the flag turns off', async () => {
		const wrapper = await mountTab('/projects/p-1/agents/a-1', { embedded: true });
		await wrapper.get('[data-test-id="tab-improve"]').trigger('click');
		await flushPromises();
		expect(wrapper.find('[data-test-id="agent-improve-landing"]').exists()).toBe(true);

		comparisonFlag.value = false;
		await flushPromises();

		expect(wrapper.find('[data-test-id="agent-improve-landing"]').exists()).toBe(false);
		expect(wrapper.get('[data-test-id="other-tab"]').text()).toBe('agent');
	});

	it('opens and closes a report of an embedded builder without changing the URL', async () => {
		const wrapper = await mountTab('/projects/p-1/agents/a-1?host=page', { embedded: true });
		await wrapper.get('[data-test-id="tab-improve"]').trigger('click');
		await flushPromises();

		await openTriedReport(wrapper);

		expect(wrapper.find('[data-test-id="comparison-report"]').exists()).toBe(true);
		expect(router.currentRoute.value.fullPath).toBe('/projects/p-1/agents/a-1?host=page');

		await wrapper.get('[data-test-id="comparison-back"]').trigger('click');
		await flushPromises();

		expect(wrapper.find('[data-test-id="agent-improve-landing"]').exists()).toBe(true);
		expect(router.currentRoute.value.fullPath).toBe('/projects/p-1/agents/a-1?host=page');
	});

	it('shows an error with Retry when the first load fails, and shows the landing on Retry', async () => {
		api.listComparisons.mockRejectedValueOnce(new Error('offline'));
		const wrapper = await mountTab('/projects/p-1/agents/a-1?section=improve');

		expect(wrapper.find('[data-test-id="agent-improve-error"]').exists()).toBe(true);
		expect(wrapper.find('[data-test-id="agent-improve-landing"]').exists()).toBe(false);

		await wrapper.get('[data-test-id="agent-improve-retry"]').trigger('click');
		await flushPromises();

		expect(wrapper.find('[data-test-id="agent-improve-error"]').exists()).toBe(false);
		expect(wrapper.find(TRIED_ROW).exists()).toBe(true);
	});

	it('shows a design demo from the URL without loading the comparisons', async () => {
		api.listComparisons.mockClear();
		const wrapper = await mountTab('/projects/p-1/agents/a-1?section=improve&improveDemo=good');

		expect(api.listComparisons).not.toHaveBeenCalled();
		expect(wrapper.get('[data-test-id="agent-improve-note"]').attributes('data-state')).toBe(
			'none',
		);
		expect(wrapper.find(TRIED_ROW).exists()).toBe(false);
	});
});
