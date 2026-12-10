import type { CollectionPickerOptions } from '@n8n/frontend-module-sdk';

import { useUIStore } from '@/app/stores/ui.store';
import { AGENT_COLLECTION_PICKER_MODAL_KEY } from '@/features/agents/constants';

/**
 * Opens the collection picker of the agent builder for a target that is not an agent. The target
 * lists its collections and adds or removes them through the callbacks of `options`.
 */
export function openCollectionPicker(options: CollectionPickerOptions) {
	// The spread gives a plain object type, which the modal data record accepts.
	useUIStore().openModalWithData({ name: AGENT_COLLECTION_PICKER_MODAL_KEY, data: { ...options } });
}
