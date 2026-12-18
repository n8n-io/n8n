import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';

import AgentQualitySection from '@/features/agents/components/AgentQualitySection.vue';
import { useAgentRunSidePane } from '@/features/agents/composables/useAgentRunSidePane';

vi.mock('@n8n/i18n', () => ({ useI18n: () => ({ baseText: (key: string) => key }) }));
vi.mock('vue-router', () => ({
	useRoute: () => ({ query: {} }),
	useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('@/features/agents/composables/useModelCatalog', () => ({
	useModelCatalog: () => ({ catalog: ref({}) }),
}));
vi.mock('@/features/agents/composables/useQualityModels', () => ({
	useQualityModels: () => ({
		exampleCount: computed(() => 0),
		tried: computed(() => []),
		nowNumbers: computed(() => null),
		tryModels: computed(() => []),
		credentialsByProvider: computed(() => ({})),
		selectCredential: vi.fn(),
		catalogLoading: ref(false),
		tryPicked: vi.fn(),
		retry: vi.fn(),
		remove: vi.fn(),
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
	default: { template: '<div />' },
}));
vi.mock('@/features/agents/components/quality/AgentQualityLanding.vue', () => ({
	default: { template: '<div />' },
}));

describe('AgentQualitySection', () => {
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
