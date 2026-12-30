import { createPinia, setActivePinia } from 'pinia';
import { effectScope, ref } from 'vue';
import { flushPromises } from '@vue/test-utils';

import { WORKFLOW_PUBLISH_MODAL_KEY } from '@/app/constants';
import { useUIStore } from '@/app/stores/ui.store';
import { generateVersionLabelFromId } from '@/features/workflows/workflowHistory/utils';

import { useSkipPublishModal } from './useSkipPublishModal';

const publishWorkflow = vi.fn();
const showMessage = vi.fn();
const showError = vi.fn();

const document = {
	versionId: 'v2',
	activeVersion: { versionId: 'v1' } as { versionId: string } | undefined,
	workflowTriggerNodes: [{}] as unknown[],
	hasPublishBlockingIssues: false,
	publicationStatus: undefined as string | undefined,
	versionData: undefined as { name?: string; description?: string } | undefined,
	setVersionData: vi.fn(),
};

vi.mock('@/app/composables/useWorkflowActivate', () => ({
	useWorkflowActivate: () => ({ publishWorkflow }),
}));

vi.mock('@/app/stores/workflowDocument.store', () => ({
	createWorkflowDocumentId: (id: string) => id,
	useWorkflowDocumentStore: () => document,
}));

vi.mock('@/app/utils/nodeTypesUtils', () => ({
	getActivatableTriggerNodes: (nodes: unknown[]) => nodes,
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage, showError }),
}));

function setUp(workflowId: string | null = 'wf-1') {
	const scope = effectScope();
	scope.run(() => useSkipPublishModal(ref(workflowId ?? undefined)));
	return { uiStore: useUIStore(), scope };
}

const openPublishModal = (uiStore: ReturnType<typeof useUIStore>) =>
	uiStore.openModalWithData({ name: WORKFLOW_PUBLISH_MODAL_KEY, data: {} });

const isModalOpen = (uiStore: ReturnType<typeof useUIStore>) =>
	uiStore.modalsById[WORKFLOW_PUBLISH_MODAL_KEY]?.open === true;

describe('useSkipPublishModal', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		publishWorkflow.mockResolvedValue({ success: true, errorHandled: false });

		document.versionId = 'v2';
		document.activeVersion = { versionId: 'v1' };
		document.workflowTriggerNodes = [{}];
		document.hasPublishBlockingIssues = false;
		document.publicationStatus = undefined;
		document.versionData = undefined;
	});

	it('closes the dialog at once and publishes with the default version name', async () => {
		const { uiStore, scope } = setUp();

		openPublishModal(uiStore);

		expect(isModalOpen(uiStore)).toBe(false);
		await flushPromises();
		expect(publishWorkflow).toHaveBeenCalledWith('wf-1', 'v2', {
			name: generateVersionLabelFromId('v2'),
			description: '',
		});
		expect(document.setVersionData).toHaveBeenCalledWith({
			versionId: 'v2',
			name: generateVersionLabelFromId('v2'),
			description: '',
		});
		scope.stop();
	});

	it('keeps the name and the description that the version has already', async () => {
		document.versionData = { name: 'First digest', description: 'Daily' };
		const { uiStore, scope } = setUp();

		openPublishModal(uiStore);
		await flushPromises();

		expect(publishWorkflow).toHaveBeenCalledWith('wf-1', 'v2', {
			name: 'First digest',
			description: 'Daily',
		});
		scope.stop();
	});

	it.each([
		{ reason: 'a node has an issue', change: () => (document.hasPublishBlockingIssues = true) },
		{ reason: 'there is no trigger', change: () => (document.workflowTriggerNodes = []) },
		{
			reason: 'there is nothing new to publish',
			change: () => (document.activeVersion = { versionId: 'v2' }),
		},
	])('leaves the dialog open when $reason, so it can say why', async ({ change }) => {
		change();
		const { uiStore, scope } = setUp();

		openPublishModal(uiStore);
		await flushPromises();

		expect(isModalOpen(uiStore)).toBe(true);
		expect(publishWorkflow).not.toHaveBeenCalled();
		scope.stop();
	});

	it('publishes again after a failed publication', async () => {
		document.activeVersion = { versionId: 'v2' };
		document.publicationStatus = 'failed';
		const { uiStore, scope } = setUp();

		openPublishModal(uiStore);
		await flushPromises();

		expect(publishWorkflow).toHaveBeenCalledTimes(1);
		scope.stop();
	});

	it('warns when the publish fails and nothing has said why', async () => {
		publishWorkflow.mockResolvedValue({ success: false, errorHandled: false });
		const { uiStore, scope } = setUp();

		openPublishModal(uiStore);
		await flushPromises();

		expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
		expect(document.setVersionData).not.toHaveBeenCalled();
		scope.stop();
	});

	it('shows an error when the publish throws', async () => {
		const failure = new Error('failed');
		publishWorkflow.mockRejectedValue(failure);
		const { uiStore, scope } = setUp();

		openPublishModal(uiStore);
		await flushPromises();

		expect(showError).toHaveBeenCalledWith(failure, expect.any(String));
		scope.stop();
	});

	it('does nothing before the workflow exists', async () => {
		const { uiStore, scope } = setUp(null);

		openPublishModal(uiStore);
		await flushPromises();

		expect(isModalOpen(uiStore)).toBe(true);
		expect(publishWorkflow).not.toHaveBeenCalled();
		scope.stop();
	});
});
