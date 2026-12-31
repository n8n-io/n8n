import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';

import AgentQualitySection from '@/features/agents/components/AgentQualitySection.vue';
import AgentQualityLanding from '@/features/agents/components/quality/AgentQualityLanding.vue';
import { useAgentRunSidePane } from '@/features/agents/composables/useAgentRunSidePane';

vi.mock('@n8n/i18n', () => ({ useI18n: () => ({ baseText: (key: string) => key }) }));
const route = vi.hoisted(() => ({ query: {} as Record<string, string> }));
const triedRows = vi.hoisted(() => ({ value: [] as unknown[] }));
vi.mock('vue-router', () => ({
	useRoute: () => route,
	useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('@/features/agents/composables/useModelCatalog', () => ({
	useModelCatalog: () => ({ catalog: ref({}) }),
}));
vi.mock('@/features/agents/composables/useQualityModels', () => ({
	useQualityModels: () => ({
		exampleCount: computed(() => 0),
		tried: computed(() => triedRows.value),
		nowNumbers: computed(() => null),
		tryModels: computed(() => []),
		credentialsByProvider: computed(() => ({})),
		selectCredential: vi.fn(),
		catalogLoading: ref(false),
		tryPicked: vi.fn(),
		retry: vi.fn(),
		remove: vi.fn(),
		isChecking: computed(() => false),
		checkRun: computed(() => undefined),
	}),
}));
vi.mock('@/features/agents/agentQualityDecisions.store', () => ({
	useAgentQualityDecisionsStore: () => ({
		load: vi.fn(async () => {}),
		publishedFor: () => undefined,
		dismissalFor: () => undefined,
	}),
}));
vi.mock('@/features/agents/composables/useAgentPermissions', () => ({
	useAgentPermissions: () => ({ canUpdate: computed(() => false) }),
}));
vi.mock('@/features/agents/components/AgentModelComparisonReport.vue', () => ({
	default: {
		props: ['found'],
		template: '<div data-test-id="report" :data-found="found ?? \'\'" />',
	},
}));
vi.mock('@/features/agents/components/quality/AgentQualityLanding.vue', () => ({
	default: { props: ['selectedId', 'triedRows'], template: '<div />' },
}));

const numbers = { reached: 4, total: 4, costUsd: 0.01, durationMs: 1000 };
/** A row of one model of a scheduled check. Both rows share the comparison. */
const checkRow = (modelKey: string, hasResult: boolean) => ({
	modelKey,
	model: modelKey.split('@')[0],
	comparisonId: 'check',
	status: 'completed',
	error: null,
	numbers: hasResult ? numbers : null,
	baselineNumbers: { ...numbers, reached: 2 },
	tile: { phase: 'done', lines: [] },
	hasResult,
	removable: false,
});

describe('AgentQualitySection', () => {
	beforeEach(() => {
		route.query = {};
		triedRows.value = [];
	});

	it('describes the model in the URL when the rows of one check share the comparison', () => {
		triedRows.value = [checkRow('openai/x@c1', false), checkRow('openai/y@c1', true)];
		route.query = { comparison: 'check', candidate: 'openai/y@c1' };

		const wrapper = mount(AgentQualitySection, {
			props: { projectId: 'p-1', agentId: 'a-1', config: null },
		});

		expect(wrapper.find('[data-test-id="report"]').attributes('data-found')).not.toBe('');
		wrapper.unmount();
	});

	it('does not pick, apply or praise a model with no graded run', () => {
		const graded = checkRow('openai/x@c1', true);
		const ungraded = {
			...checkRow('openai/y@c1', true),
			numbers: { ...numbers, reached: 0, total: 0 },
		};
		triedRows.value = [graded, ungraded];
		route.query = { comparison: 'check', candidate: 'openai/y@c1' };
		const props = { projectId: 'p-1', agentId: 'a-1', config: null };

		const report = mount(AgentQualitySection, { props });
		// The numbers give no change in cost or time, and the goals have no change to tell.
		expect(report.find('[data-test-id="report"]').attributes('data-found')).toBe('');
		report.unmount();

		route.query = {};
		const home = mount(AgentQualitySection, { props });
		const landing = home.findComponent(AgentQualityLanding);
		expect(landing.props('selectedId')).toBe('openai/x@c1');
		expect(landing.props('triedRows')).toMatchObject([
			{ canApply: true, openable: true },
			{ canApply: false, openable: true },
		]);
		home.unmount();
	});

	it('closes the run in the side pane when the tab goes away', () => {
		const sidePane = useAgentRunSidePane();
		const wrapper = mount(AgentQualitySection, {
			props: { projectId: 'p-1', agentId: 'a-1', config: null },
		});
		sidePane.open({ threadId: 't-1', title: 'Refund question' });

		wrapper.unmount();

		expect(sidePane.openRun.value).toBeNull();
	});
});
