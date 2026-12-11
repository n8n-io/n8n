// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import type { ModalDefinition } from '@n8n/frontend-module-sdk';

import { UNPUBLISHED_WORKFLOWS_REMINDER_MODAL_KEY } from './constants';

export const UNPUBLISHED_WORKFLOWS_REMINDER_MODALS: ModalDefinition[] = [
	{
		key: UNPUBLISHED_WORKFLOWS_REMINDER_MODAL_KEY,
		component: async () => await import('./components/UnpublishedWorkflowsReminderModal.vue'),
		initialState: { open: false },
	},
];
// EOF Experiment cleanup
