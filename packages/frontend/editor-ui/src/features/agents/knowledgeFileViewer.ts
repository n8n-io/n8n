import type { KnowledgeFileViewerOptions } from '@n8n/frontend-module-sdk';

import { useUIStore } from '@/app/stores/ui.store';
import { AGENT_KNOWLEDGE_FILE_VIEWER_MODAL_KEY } from '@/features/agents/constants';

/** Opens the knowledge file viewer of the agent builder for a file that a module owns. */
export function openKnowledgeFileViewer(options: KnowledgeFileViewerOptions) {
	// The spread gives a plain object type, which the modal data record accepts.
	useUIStore().openModalWithData({
		name: AGENT_KNOWLEDGE_FILE_VIEWER_MODAL_KEY,
		data: { ...options },
	});
}
