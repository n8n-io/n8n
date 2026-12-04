// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { defineComponent } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useUnpublishedWorkflowsReminderStore } from '@/experiments/unpublishedWorkflowsReminder/stores/unpublishedWorkflowsReminder.store';

import UnpublishedWorkflowsReminderModal from './UnpublishedWorkflowsReminderModal.vue';

const continueWorkflow = vi.fn();
vi.mock(
	'@/experiments/unpublishedWorkflowsReminder/composables/useUnpublishedWorkflowsReminderHandoff',
	() => ({
		useUnpublishedWorkflowsReminderHandoff: () => ({ continueWorkflow }),
	}),
);

// Like N8nDialog: the close button emits `update:open` with `false`.
const DialogStub = defineComponent({
	props: ['header', 'open'],
	emits: ['update:open'],
	template: `
		<div>
			<h1>{{ header }}</h1>
			<slot />
			<button data-test-id="modal-x" @click="$emit('update:open', false)" />
		</div>
	`,
});

const renderComponent = createComponentRenderer(UnpublishedWorkflowsReminderModal, {
	pinia: createTestingPinia(),
	global: { stubs: { Dialog: DialogStub, DialogBody: { template: '<div><slot /></div>' } } },
});

const rows = [
	{
		id: 'a',
		name: 'Invoice sync',
		status: 'failed' as const,
		updatedAt: '2026-11-20',
		testedAt: '2026-11-19T10:00:00.000Z',
		position: 1,
	},
	{
		id: 'b',
		name: 'Lead alerts',
		status: 'ready' as const,
		updatedAt: '2026-11-19',
		testedAt: '2026-11-19T10:00:00.000Z',
		position: 2,
	},
];

describe('UnpublishedWorkflowsReminderModal', () => {
	let store: ReturnType<typeof mockedStore<typeof useUnpublishedWorkflowsReminderStore>>;

	beforeEach(() => {
		vi.clearAllMocks();
		continueWorkflow.mockResolvedValue(undefined);
		store = mockedStore(useUnpublishedWorkflowsReminderStore);
		store.modalWorkflows = rows;
	});

	it('hands off the clicked workflow and does not count it as a close', async () => {
		const { getAllByTestId } = renderComponent();

		await userEvent.click(getAllByTestId('unpublished-workflows-reminder-action')[1]);

		expect(continueWorkflow).toHaveBeenCalledWith(rows[1], 'modal');
		expect(store.trackModalClosed).not.toHaveBeenCalled();
	});

	it('tracks a close from the close button', async () => {
		const { getByTestId } = renderComponent();

		await userEvent.click(getByTestId('modal-x'));

		expect(store.trackModalClosed).toHaveBeenCalledOnce();
	});
});
// EOF Experiment cleanup
