import { defineComponent } from 'vue';
import { waitFor } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import type { KnowledgeFileViewerOptions } from '@n8n/frontend-module-sdk';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { MODAL_CANCEL, MODAL_CONFIRM } from '@/app/constants';
import { useUIStore } from '@/app/stores/ui.store';
import AgentKnowledgeFileViewerModal from '@/features/agents/components/AgentKnowledgeFileViewerModal.vue';
import { AGENT_KNOWLEDGE_FILE_VIEWER_MODAL_KEY } from '@/features/agents/constants';

const { openAgentConfirmationModal } = vi.hoisted(() => ({
	openAgentConfirmationModal: vi.fn(),
}));
vi.mock('@/features/agents/composables/useAgentConfirmationModal', () => ({
	useAgentConfirmationModal: () => ({ openAgentConfirmationModal }),
}));

/** The viewer, reduced to the props it gets and the delete it sends. */
let viewerProps: Record<string, unknown> = {};
let emitDelete: () => void = () => {};
const ViewerStub = defineComponent({
	props: ['open', 'file', 'loadContent', 'source', 'canDelete', 'deleting'],
	emits: ['delete', 'update:open'],
	setup(props, { emit }) {
		emitDelete = () => emit('delete');
		return () => {
			viewerProps = { ...props };
			return null;
		};
	},
});

const renderComponent = createComponentRenderer(AgentKnowledgeFileViewerModal, {
	global: { stubs: { AgentKnowledgeFileModal: ViewerStub } },
});

const file = {
	id: 'f1',
	fileName: 'policy.md',
	mimeType: 'text/markdown',
	fileSizeBytes: 20,
	createdAt: '2026-01-01T00:00:00.000Z',
};

function render(data: KnowledgeFileViewerOptions) {
	const pinia = createTestingPinia();
	const uiStore = mockedStore(useUIStore);
	uiStore.modalsById = {
		[AGENT_KNOWLEDGE_FILE_VIEWER_MODAL_KEY]: { open: true },
	} as unknown as typeof uiStore.modalsById;
	renderComponent({ pinia, props: { modalName: AGENT_KNOWLEDGE_FILE_VIEWER_MODAL_KEY, data } });
	return uiStore;
}

describe('AgentKnowledgeFileViewerModal', () => {
	beforeEach(() => {
		viewerProps = {};
		openAgentConfirmationModal.mockReset().mockResolvedValue(MODAL_CONFIRM);
	});

	it('shows the file of the module in the viewer, and loads its text through the module', async () => {
		const loadContent = vi.fn().mockResolvedValue({ content: 'Refunds', truncated: false });
		render({ source: 'mcp_server', file, loadContent });

		await waitFor(() => expect(viewerProps.file).toEqual(file));
		expect(viewerProps).toMatchObject({ source: 'mcp_server', open: true, canDelete: false });
		await expect((viewerProps.loadContent as () => Promise<unknown>)()).resolves.toEqual({
			content: 'Refunds',
			truncated: false,
		});
	});

	it('closes after the module deleted the file', async () => {
		const onDelete = vi.fn().mockResolvedValue(true);
		const uiStore = render({ source: 'mcp_server', file, loadContent: vi.fn(), onDelete });
		await waitFor(() => expect(viewerProps.canDelete).toBe(true));

		emitDelete();

		await waitFor(() =>
			expect(uiStore.closeModal).toHaveBeenCalledWith(AGENT_KNOWLEDGE_FILE_VIEWER_MODAL_KEY),
		);
		expect(onDelete).toHaveBeenCalledOnce();
		expect(openAgentConfirmationModal).toHaveBeenCalledWith(
			expect.objectContaining({
				title: 'Delete policy.md?',
				description:
					'AI clients connected to this server stop getting policy.md. This can’t be undone.',
			}),
		);
	});

	it('deletes nothing when the user cancels the confirmation', async () => {
		openAgentConfirmationModal.mockResolvedValue(MODAL_CANCEL);
		const onDelete = vi.fn().mockResolvedValue(true);
		const uiStore = render({ source: 'mcp_server', file, loadContent: vi.fn(), onDelete });
		await waitFor(() => expect(viewerProps.canDelete).toBe(true));

		emitDelete();

		await waitFor(() => expect(openAgentConfirmationModal).toHaveBeenCalledOnce());
		expect(onDelete).not.toHaveBeenCalled();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
	});

	it('stays open when the delete fails', async () => {
		const onDelete = vi.fn().mockResolvedValue(false);
		const uiStore = render({ source: 'mcp_server', file, loadContent: vi.fn(), onDelete });
		await waitFor(() => expect(viewerProps.canDelete).toBe(true));

		emitDelete();

		await waitFor(() => expect(viewerProps.deleting).toBe(false));
		expect(onDelete).toHaveBeenCalledOnce();
		expect(uiStore.closeModal).not.toHaveBeenCalled();
	});
});
