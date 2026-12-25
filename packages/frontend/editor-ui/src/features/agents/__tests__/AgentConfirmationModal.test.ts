import { createTestingPinia } from '@pinia/testing';
import { configure } from '@testing-library/vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useUIStore } from '@/app/stores/ui.store';

import AgentConfirmationModal from '@/features/agents/components/AgentConfirmationModal.vue';
import { AgentModalTestStub } from './utils/AgentModalTestStub';

configure({ testIdAttribute: 'data-testid' });

const MODAL_NAME = 'agentConfirmationModal';

const renderModal = createComponentRenderer(AgentConfirmationModal, {
	global: { stubs: { AgentModal: AgentModalTestStub } },
});

const data = {
	title: 'Archive "Copywriter"?',
	description: 'You can unarchive the agent later.',
	confirmButtonText: 'Archive',
	cancelButtonText: 'Cancel',
};

describe('AgentConfirmationModal', () => {
	beforeEach(() => {
		createTestingPinia({ stubActions: false });
		const uiStore = mockedStore(useUIStore);
		uiStore.openModal(MODAL_NAME);
		uiStore.closeModal = vi.fn();
	});

	it('shows the details under the description', () => {
		const { getByText } = renderModal({
			props: {
				modalName: MODAL_NAME,
				data: { ...data, details: h('p', 'Used by Sales tools') },
			},
		});

		expect(getByText('You can unarchive the agent later.')).toBeVisible();
		expect(getByText('Used by Sales tools')).toBeVisible();
	});

	it('shows only the description without details', () => {
		const { getByText, queryByText } = renderModal({
			props: { modalName: MODAL_NAME, data },
		});

		expect(getByText('You can unarchive the agent later.')).toBeVisible();
		expect(queryByText('Used by Sales tools')).not.toBeInTheDocument();
	});
});
