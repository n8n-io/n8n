import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import { type MockedStore, mockedStore } from '@/__tests__/utils';
import WorkflowPublishModal from '@/features/workflows/components/WorkflowPublishModal.vue';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { WORKFLOW_PUBLISH_MODAL_KEY } from '@/app/constants';
import { CLARIFY_PUBLISHING_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { STORES } from '@n8n/stores';
import { cleanup, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { WEBHOOK_NODE_TYPE, NodeConnectionTypes, type INodeTypeDescription } from 'n8n-workflow';
import type { WorkflowVersion } from '@n8n/rest-api-client';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';

const mockPublishWorkflow = vi.fn();
const mockShowMessage = vi.fn();
const mockShowError = vi.fn();
const mockTelemetryTrack = vi.fn();

vi.mock('@/app/composables/useWorkflowActivate', () => ({
	useWorkflowActivate: () => ({
		publishWorkflow: mockPublishWorkflow,
	}),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showMessage: mockShowMessage,
		showError: mockShowError,
	}),
}));

vi.mock('@/app/plugins/telemetry', () => ({
	telemetry: {
		get track() {
			return mockTelemetryTrack;
		},
	},
}));

const initialState = {
	[STORES.SETTINGS]: {
		settings: {
			enterprise: {},
		},
	},
	[STORES.UI]: {
		modalStateById: {
			[WORKFLOW_PUBLISH_MODAL_KEY]: {
				open: true,
			},
		},
		modalStack: [WORKFLOW_PUBLISH_MODAL_KEY],
	},
};

const renderComponent = createComponentRenderer(WorkflowPublishModal, {
	pinia: createTestingPinia({ initialState, stubActions: false }),
	global: {
		stubs: {
			Dialog: {
				props: ['open', 'header'],
				template:
					'<div v-if="open" role="dialog"><h2 v-if="header">{{ header }}</h2><slot /></div>',
			},
			WorkflowVersionForm: {
				template: `
					<div>
						<input data-test-id="workflow-publish-version-name-input" @input="$emit('update:versionName', $event.target.value)" />
					</div>
				`,
				props: ['versionName', 'description', 'disabled'],
				methods: {
					focusInput: vi.fn(),
				},
			},
		},
	},
});

const WEBHOOK_NODE_TYPE_DESCRIPTION: INodeTypeDescription = {
	displayName: 'Webhook',
	name: WEBHOOK_NODE_TYPE,
	group: ['trigger'],
	version: 1,
	description: 'Starts the workflow when a webhook is called',
	defaults: { name: 'Webhook' },
	inputs: [],
	outputs: [NodeConnectionTypes.Main],
	properties: [],
	webhooks: [{ name: 'default', httpMethod: 'GET', path: '' }],
};

describe('WorkflowPublishModal', () => {
	let workflowsStore: MockedStore<typeof useWorkflowsStore>;
	let workflowsListStore: MockedStore<typeof useWorkflowsListStore>;
	let workflowDocumentStore: ReturnType<typeof useWorkflowDocumentStore>;

	beforeEach(() => {
		workflowsStore = mockedStore(useWorkflowsStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);

		// Register the webhook node type so workflowTriggerNodes computed recognises triggers
		const nodeTypesStore = useNodeTypesStore();
		nodeTypesStore.setNodeTypes([WEBHOOK_NODE_TYPE_DESCRIPTION]);

		workflowsStore.setWorkflowId('workflow-1');

		workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId('workflow-1'));
		workflowDocumentStore.setActiveState({
			activeVersionId: 'old-version',
			activeVersion: {
				versionId: 'old-version',
				authors: 'Test Author',
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
				workflowPublishHistory: [],
				name: 'Published Version',
				description: null,
			},
		});

		// Set versionId different from activeVersion.versionId so wfHasAnyChanges is true
		workflowDocumentStore.setVersionData({
			versionId: 'new-version',
			name: null,
			description: null,
		});

		// Add a trigger node to the document store so containsTrigger is true
		workflowDocumentStore.setNodes([
			{
				id: 'trigger-1',
				name: 'Webhook Trigger',
				type: WEBHOOK_NODE_TYPE,
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
				disabled: false,
			},
		]);

		mockPublishWorkflow.mockReset().mockResolvedValue({
			success: true,
			errorHandled: false,
		});

		useUIStore().openModal(WORKFLOW_PUBLISH_MODAL_KEY);
	});

	/** Mirrors the push handler that flips the document to "published" out of band. */
	function publishConfirmedByPush(versionId: string) {
		workflowDocumentStore.setActiveState({
			activeVersionId: versionId,
			activeVersion: {
				versionId,
				authors: 'Test Author',
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
				workflowPublishHistory: [],
				name: 'Published Version',
				description: null,
			},
		});
	}

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	describe('handlePublish with conflicting webhooks', () => {
		it('should not show warning when publish fails with a conflict but handled conflict error', async () => {
			mockPublishWorkflow.mockReset().mockResolvedValue({
				success: false,
				errorHandled: true,
			});
			workflowsListStore.fetchWorkflow.mockResolvedValue({
				id: 'conflicting-workflow-123',
				name: 'Conflicting Workflow Name',
				active: true,
				isArchived: false,
				createdAt: Date.now(),
				updatedAt: Date.now(),
				nodes: [],
				connections: {},
				versionId: 'version-123',
				activeVersionId: 'version-123',
			});

			const { getByTestId } = renderComponent();

			const versionInput = getByTestId('workflow-publish-version-name-input');
			await userEvent.type(versionInput, 'v1.0.0');

			await userEvent.click(getByTestId('workflow-publish-button'));

			await waitFor(() => {
				expect(mockPublishWorkflow).toHaveBeenCalled();
				expect(mockShowMessage).not.toHaveBeenCalled();
				expect(mockTelemetryTrack).not.toHaveBeenCalled();
			});
		});

		it('should not show duplicate warning when publish fails with handled error', async () => {
			mockPublishWorkflow.mockReset().mockResolvedValue({
				success: false,
				errorHandled: true,
			});

			const { getByTestId } = renderComponent();

			const versionInput = getByTestId('workflow-publish-version-name-input');
			await userEvent.type(versionInput, 'v1.0.0');

			await userEvent.click(getByTestId('workflow-publish-button'));

			await waitFor(() => {
				expect(mockPublishWorkflow).toHaveBeenCalled();
				expect(mockShowMessage).not.toHaveBeenCalled();
				expect(mockTelemetryTrack).not.toHaveBeenCalled();
			});
		});
	});

	describe('handlePublish without conflicts', () => {
		it('should proceed to publish when there are no conflicting webhooks', async () => {
			mockPublishWorkflow.mockReset().mockResolvedValue({
				success: true,
				errorHandled: false,
			});
			const { getByTestId } = renderComponent();

			const versionInput = getByTestId('workflow-publish-version-name-input');
			await userEvent.type(versionInput, 'v1.0.0');

			await userEvent.click(getByTestId('workflow-publish-button'));

			await waitFor(() => {
				expect(mockPublishWorkflow).toHaveBeenCalled();
				expect(mockShowMessage).not.toHaveBeenCalled();
				expect(mockTelemetryTrack).toHaveBeenCalledWith('User published version from canvas', {
					workflow_id: 'workflow-1',
				});
			});
		});
	});

	describe('publish never settles', () => {
		it('stops the spinner and reports the failure when publishWorkflow throws', async () => {
			mockPublishWorkflow.mockReset().mockRejectedValue(new Error('boom'));

			const { getByTestId } = renderComponent();

			await userEvent.type(getByTestId('workflow-publish-version-name-input'), 'v1.0.0');
			await userEvent.click(getByTestId('workflow-publish-button'));

			await waitFor(() => {
				expect(getByTestId('workflow-publish-cancel-button')).not.toBeDisabled();
			});
			expect(mockShowError).toHaveBeenCalled();
		});

		it('closes the modal and re-enables Cancel when the composable reports success', async () => {
			// The composable resolves this way whether the response arrived or a
			// push confirmed the publish first - the modal cannot tell the difference.
			mockPublishWorkflow.mockReset().mockResolvedValue({ success: true, errorHandled: false });

			const { getByTestId, queryByTestId } = renderComponent();

			await userEvent.type(getByTestId('workflow-publish-version-name-input'), 'v1.0.0');
			await userEvent.click(getByTestId('workflow-publish-button'));

			await waitFor(() => {
				expect(useUIStore().isModalActiveById[WORKFLOW_PUBLISH_MODAL_KEY]).not.toBe(true);
			});
			expect(queryByTestId('workflow-publish-cancel-button')).not.toBeInTheDocument();
		});

		it('does not claim "no changes to publish" while a publish is in flight', async () => {
			mockPublishWorkflow.mockReset().mockReturnValue(new Promise(() => {}));

			const { getByTestId, queryByTestId } = renderComponent();

			await userEvent.type(getByTestId('workflow-publish-version-name-input'), 'v1.0.0');
			await userEvent.click(getByTestId('workflow-publish-button'));

			// The push makes versionId and activeVersion.versionId match again, which the
			// change check reads as "nothing to publish" - the user just published it.
			publishConfirmedByPush('new-version');
			await waitFor(() => expect(mockPublishWorkflow).toHaveBeenCalled());

			expect(queryByTestId('workflow-publish-callout-no-changes')).not.toBeInTheDocument();
		});
	});

	it('says there is nothing to publish when a new version has the published content', async () => {
		const content = { nodes: [], connections: {}, nodeGroups: [] };
		const activeVersion: WorkflowVersion = {
			versionId: 'old-version',
			workflowId: 'workflow-1',
			authors: 'Test Author',
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			workflowPublishHistory: [],
			name: 'Published Version',
			description: null,
			...content,
		};
		workflowDocumentStore.setPublicationStatus({ status: 'idle' });
		workflowDocumentStore.setActiveState({ activeVersionId: 'old-version', activeVersion });
		workflowDocumentStore.setSavedContent({ versionId: 'new-version', ...content });

		const { findByTestId, getByTestId } = renderComponent();

		expect(await findByTestId('workflow-publish-callout-no-changes')).toBeInTheDocument();
		expect(getByTestId('workflow-publish-button')).toBeDisabled();
	});

	describe('re-attempt (partial / failed publication)', () => {
		// Set versionId === activeVersion.versionId so wfHasAnyChanges is false
		beforeEach(() => {
			workflowDocumentStore.setVersionData({
				versionId: 'old-version',
				name: null,
				description: null,
			});
		});

		it.each(['partial', 'failed'] as const)(
			'enables the Publish button and shows reattempt callout when status is "%s" with no changes',
			async (status) => {
				workflowDocumentStore.setPublicationStatus({ status });

				const { getByTestId, queryByTestId } = renderComponent();

				// Publish button is enabled (onMounted sets versionName, so wait for reactivity)
				await waitFor(() => {
					expect(getByTestId('workflow-publish-button')).not.toBeDisabled();
				});

				// reattempt callout is shown
				expect(getByTestId('workflow-publish-callout-reattempt')).toBeInTheDocument();

				// noChanges callout is NOT shown
				expect(queryByTestId('workflow-publish-callout-no-changes')).not.toBeInTheDocument();
			},
		);

		it('still blocks re-attempt when containsTrigger is false', async () => {
			workflowDocumentStore.setPublicationStatus({ status: 'partial' });
			workflowDocumentStore.setNodes([]);

			const { getByTestId } = renderComponent();

			await waitFor(() => {
				expect(getByTestId('workflow-publish-button')).toBeDisabled();
			});
		});

		it('still blocks re-attempt when hasNodeIssues is true', async () => {
			workflowDocumentStore.setPublicationStatus({ status: 'failed' });
			// Inject a node with a blocking issue
			workflowDocumentStore.setNodes([
				{
					id: 'trigger-1',
					name: 'Webhook Trigger',
					type: WEBHOOK_NODE_TYPE,
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
					disabled: false,
					issues: { parameters: { param: ['Required parameter is missing'] } },
				},
			]);

			const { getByTestId } = renderComponent();

			await waitFor(() => {
				expect(getByTestId('workflow-publish-button')).toBeDisabled();
			});
		});

		it('shows noChanges callout (not reattempt) in idle status with no changes', () => {
			// Ensure status is idle (not residual from prior tests)
			workflowDocumentStore.setPublicationStatus({ status: 'idle' });

			const { getByTestId, queryByTestId } = renderComponent();

			expect(getByTestId('workflow-publish-callout-no-changes')).toBeInTheDocument();
			expect(queryByTestId('workflow-publish-callout-reattempt')).not.toBeInTheDocument();
		});
	});

	// Experiment cleanup (169_clarify_publishing)
	describe('clarify publishing variant-b wording', () => {
		const setFlag = (value: string) => {
			usePostHog().overrides = { [CLARIFY_PUBLISHING_EXPERIMENT.name]: { value } };
		};

		afterEach(() => {
			usePostHog().overrides = {};
		});

		it('names the modal and its button "Update" for a published workflow', () => {
			setFlag('variant-b');

			const { getByTestId, getByRole } = renderComponent();

			expect(getByRole('heading')).toHaveTextContent('Update workflow');
			expect(getByTestId('workflow-publish-button')).toHaveTextContent('Update');
		});

		it('names the modal and its button "Turn on" for a workflow that is not published', () => {
			setFlag('variant-b');
			workflowDocumentStore.setActiveState({ activeVersionId: null, activeVersion: null });

			const { getByTestId, getByRole } = renderComponent();

			expect(getByRole('heading')).toHaveTextContent('Turn on workflow');
			expect(getByTestId('workflow-publish-button')).toHaveTextContent('Turn on');
		});

		it.each(['partial', 'failed'] as const)(
			'names the modal and its button "Turn on" after a %s publication',
			(status) => {
				setFlag('variant-b');
				workflowDocumentStore.setPublicationStatus({ status });

				const { getByTestId, getByRole } = renderComponent();

				expect(getByRole('heading')).toHaveTextContent('Turn on workflow');
				expect(getByTestId('workflow-publish-button')).toHaveTextContent('Turn on');

				workflowDocumentStore.setPublicationStatus({ status: 'idle' });
			},
		);

		it('keeps the regular wording for the control arm', () => {
			setFlag('control');

			const { getByTestId, getByRole } = renderComponent();

			expect(getByRole('heading')).toHaveTextContent('Publish workflow');
			expect(getByTestId('workflow-publish-button')).toHaveTextContent('Publish');
		});
	});
	// EOF Experiment cleanup
});
