import { createPinia, setActivePinia } from 'pinia';
import { useRootStore } from '@n8n/stores/useRootStore';

import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';

import { useTemplatesStore } from './templates.store';

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', async () => {
	const { ref } = await import('vue');
	return { useInstanceAiReady: () => ref(false) };
});

describe('templates.store', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	it('links to the website templates with the data of this instance', () => {
		useRootStore().setVersionCli('2.5.1');
		useWorkflowsListStore().activeWorkflows = ['workflow-1', 'workflow-2'];

		const url = new URL(useTemplatesStore().websiteTemplateRepositoryURL);

		expect(url.origin + url.pathname).toBe('https://n8n.io/workflows/');
		expect(Object.fromEntries(url.searchParams)).toEqual({
			utm_source: 'n8n_app',
			utm_medium: 'template_library',
			utm_instance: expect.stringContaining(window.location.origin),
			utm_n8n_version: '2.5.1',
			utm_awc: '2',
		});
	});
});
