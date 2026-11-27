import { effectScope } from 'vue';
import { useWorkflowActivate } from './useWorkflowActivate';
import {
	WORKFLOW_ACTIVATION_CONFLICTING_WEBHOOK_MODAL_KEY,
	WORKFLOW_ACTIVE_MODAL_KEY,
	WORKFLOW_HISTORY_PUBLISH_MODAL_KEY,
	WORKFLOW_PUBLISH_MODAL_KEY,
} from '@/app/constants';

type PushHandler = (message: {
	type: string;
	data: { workflowId: string; activeVersionId: string };
}) => void;

const mocks = vi.hoisted(() => ({
	workflowsStore: {
		publishWorkflow: vi.fn(),
		setWorkflowActive: vi.fn(),
		setWorkflowInactive: vi.fn(),
		deactivateWorkflow: vi.fn(),
	},
	workflowsListStore: {
		getWorkflowById: vi.fn(),
		fetchWorkflow: vi.fn(),
	},
	pushHandlers: [] as Array<(message: unknown) => void>,
	uiStore: {
		openModal: vi.fn(),
		openModalWithData: vi.fn(),
		closeModal: vi.fn(),
	},
	settingsStore: {
		isWorkflowPublicationServiceEnabled: false,
		isMultiMain: false,
		settings: { workflowReviews: undefined as unknown },
		setWorkflowReviewsPolicy: vi.fn(),
	},
	documentStore: {
		hydrated: false,
		active: false,
		checksum: 'doc-checksum',
		versionData: null as { name: string | null; description: string | null } | null,
		setActiveState: vi.fn(),
		setPublicationStatus: vi.fn(),
		setVersionData: vi.fn(),
		setChecksum: vi.fn(),
	},
	externalHooksRun: vi.fn(),
	telemetryTrack: vi.fn(),
	showError: vi.fn(),
	requestWriteAccess: vi.fn(),
	fetchReviewStatus: vi.fn(),
	showPolicyViolationToast: vi.fn(),
	closePolicyViolationToast: vi.fn(),
	getPolicyViolations: vi.fn(),
	registerPendingActivationModal: vi.fn(),
	clearPendingActivationModal: vi.fn(),
	storageValue: { value: null as string | null },
}));

vi.mock('@/app/stores/workflows.store', () => ({
	useWorkflowsStore: () => mocks.workflowsStore,
}));
vi.mock('@/app/stores/workflowsList.store', () => ({
	useWorkflowsListStore: () => mocks.workflowsListStore,
}));
vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: () => ({
		addEventListener: (handler: (message: unknown) => void) => {
			mocks.pushHandlers.push(handler);
			return () => {
				const index = mocks.pushHandlers.indexOf(handler);
				if (index !== -1) mocks.pushHandlers.splice(index, 1);
			};
		},
	}),
}));
vi.mock('@/app/stores/ui.store', () => ({ useUIStore: () => mocks.uiStore }));
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore: () => mocks.settingsStore }));
vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: () => mocks.documentStore,
	createWorkflowDocumentId: (id: string) => `${id}@latest`,
}));
vi.mock('@/app/composables/useExternalHooks', () => ({
	useExternalHooks: () => ({ run: mocks.externalHooksRun }),
}));
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mocks.telemetryTrack }),
}));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mocks.showError }),
}));
vi.mock('@n8n/composables/useStorage', () => ({
	useStorage: () => mocks.storageValue,
}));
vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, opts?: { interpolate?: Record<string, string> }) =>
			opts?.interpolate ? `${key}:${JSON.stringify(opts.interpolate)}` : key,
	}),
}));
vi.mock('@/features/collaboration/collaboration/collaboration.store', () => ({
	useCollaborationStore: () => ({ requestWriteAccess: mocks.requestWriteAccess }),
}));
vi.mock('@/app/composables/useActivationError', () => ({
	useActivationError: (nodeId: { value: string | undefined }) => ({
		errorMessage: {
			get value() {
				return nodeId.value ? `error in ${nodeId.value}` : undefined;
			},
		},
	}),
}));
vi.mock('@/features/workflow-reviews/reviewStatus.store', () => ({
	useWorkflowReviewStatusStore: () => ({ fetchStatus: mocks.fetchReviewStatus }),
}));
vi.mock('@/app/composables/workflowPublicationConfirmation', () => ({
	registerPendingActivationModal: mocks.registerPendingActivationModal,
	clearPendingActivationModal: mocks.clearPendingActivationModal,
}));
vi.mock('@/app/composables/usePolicyViolationToast', () => ({
	usePolicyViolationToast: () => ({
		showPolicyViolationToast: mocks.showPolicyViolationToast,
		closePolicyViolationToast: mocks.closePolicyViolationToast,
	}),
}));
vi.mock('@n8n/frontend-module-type-availability-policies', () => ({
	getPolicyViolations: mocks.getPolicyViolations,
}));

const WORKFLOW_ID = 'wf-1';
const VERSION_ID = 'v-2';

const publishedWorkflow = (overrides: Record<string, unknown> = {}) => ({
	id: WORKFLOW_ID,
	versionId: VERSION_ID,
	checksum: 'new-checksum',
	activeVersion: { versionId: VERSION_ID },
	...overrides,
});

const emitPush = (type: string, workflowId = WORKFLOW_ID, activeVersionId = VERSION_ID) => {
	for (const handler of [...mocks.pushHandlers]) {
		(handler as PushHandler)({ type, data: { workflowId, activeVersionId } });
	}
};

describe('useWorkflowActivate', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.pushHandlers.length = 0;
		mocks.settingsStore.isWorkflowPublicationServiceEnabled = false;
		mocks.settingsStore.isMultiMain = false;
		mocks.settingsStore.settings = { workflowReviews: undefined };
		Object.assign(mocks.documentStore, {
			hydrated: false,
			active: false,
			checksum: 'doc-checksum',
			versionData: null,
		});
		mocks.storageValue.value = null;
		mocks.workflowsListStore.getWorkflowById.mockReturnValue(undefined);
		mocks.getPolicyViolations.mockReturnValue(undefined);
	});

	describe('publishWorkflow', () => {
		it('publishes the workflow and applies the returned active state', async () => {
			mocks.workflowsStore.publishWorkflow.mockResolvedValue(publishedWorkflow());
			const { publishWorkflow, updatingWorkflowActivation } = useWorkflowActivate();

			const promise = publishWorkflow(WORKFLOW_ID, VERSION_ID, { name: 'n', description: 'd' });
			expect(updatingWorkflowActivation.value).toBe(true);
			const result = await promise;

			expect(result).toEqual({ success: true });
			expect(updatingWorkflowActivation.value).toBe(false);
			expect(mocks.requestWriteAccess).toHaveBeenCalled();
			expect(mocks.workflowsStore.publishWorkflow).toHaveBeenCalledWith(WORKFLOW_ID, {
				versionId: VERSION_ID,
				name: 'n',
				description: 'd',
				expectedChecksum: undefined,
			});
			expect(mocks.workflowsStore.setWorkflowActive).toHaveBeenCalledWith(
				WORKFLOW_ID,
				{ versionId: VERSION_ID },
				true,
			);
			expect(mocks.documentStore.setActiveState).toHaveBeenCalledWith({
				activeVersionId: VERSION_ID,
				activeVersion: { versionId: VERSION_ID },
			});
			expect(mocks.externalHooksRun).toHaveBeenCalledWith('workflow.published', {
				workflowId: WORKFLOW_ID,
				versionId: VERSION_ID,
			});
			expect(mocks.closePolicyViolationToast).toHaveBeenCalledWith('publish');
			expect(mocks.pushHandlers).toHaveLength(0);
		});

		it('sends the document checksum and updates version data when the document is hydrated', async () => {
			Object.assign(mocks.documentStore, {
				hydrated: true,
				versionData: { name: 'Version name', description: null },
			});
			mocks.workflowsStore.publishWorkflow.mockResolvedValue(publishedWorkflow());
			const { publishWorkflow } = useWorkflowActivate();

			await publishWorkflow(WORKFLOW_ID, VERSION_ID);

			expect(mocks.workflowsStore.publishWorkflow).toHaveBeenCalledWith(
				WORKFLOW_ID,
				expect.objectContaining({ expectedChecksum: 'doc-checksum' }),
			);
			expect(mocks.documentStore.setVersionData).toHaveBeenCalledWith({
				versionId: VERSION_ID,
				name: 'Version name',
				description: null,
			});
			expect(mocks.documentStore.setChecksum).toHaveBeenCalledWith('new-checksum');
		});

		it('does not update version data when the document is not hydrated', async () => {
			mocks.workflowsStore.publishWorkflow.mockResolvedValue(publishedWorkflow());
			const { publishWorkflow } = useWorkflowActivate();

			await publishWorkflow(WORKFLOW_ID, VERSION_ID);

			expect(mocks.documentStore.setVersionData).not.toHaveBeenCalled();
			expect(mocks.documentStore.setChecksum).not.toHaveBeenCalled();
		});

		it('fails when the response has no active version', async () => {
			mocks.workflowsStore.publishWorkflow.mockResolvedValue(
				publishedWorkflow({ activeVersion: null }),
			);
			const { publishWorkflow } = useWorkflowActivate();

			const result = await publishWorkflow(WORKFLOW_ID, VERSION_ID);

			expect(result).toEqual({ success: false, errorHandled: true });
			expect(mocks.showError).toHaveBeenCalled();
			expect(mocks.workflowsStore.setWorkflowActive).not.toHaveBeenCalled();
		});

		describe('first publish', () => {
			it('runs the activation hook and opens the activation modal', async () => {
				mocks.workflowsStore.publishWorkflow.mockResolvedValue(publishedWorkflow());
				const { publishWorkflow } = useWorkflowActivate();

				await publishWorkflow(WORKFLOW_ID, VERSION_ID);

				expect(mocks.externalHooksRun).toHaveBeenCalledWith(
					'workflowActivate.updateWorkflowActivation',
					{ workflow_id: WORKFLOW_ID, is_active: true, previous_status: false, ndv_input: false },
				);
				expect(mocks.uiStore.openModal).toHaveBeenCalledWith(WORKFLOW_ACTIVE_MODAL_KEY);
				expect(mocks.registerPendingActivationModal).not.toHaveBeenCalled();
			});

			it('does not open the activation modal when the user dismissed it before', async () => {
				mocks.storageValue.value = 'true';
				mocks.workflowsStore.publishWorkflow.mockResolvedValue(publishedWorkflow());
				const { publishWorkflow } = useWorkflowActivate();

				await publishWorkflow(WORKFLOW_ID, VERSION_ID);

				expect(mocks.uiStore.openModal).not.toHaveBeenCalled();
			});

			it.each([
				['publication service', 'isWorkflowPublicationServiceEnabled'],
				['multi-main', 'isMultiMain'],
			] as const)('defers the activation modal to the push with %s', async (_label, settingKey) => {
				mocks.settingsStore[settingKey] = true;
				mocks.workflowsStore.publishWorkflow.mockResolvedValue(publishedWorkflow());
				const { publishWorkflow } = useWorkflowActivate();

				await publishWorkflow(WORKFLOW_ID, VERSION_ID);

				expect(mocks.registerPendingActivationModal).toHaveBeenCalledWith(WORKFLOW_ID, VERSION_ID);
				expect(mocks.uiStore.openModal).not.toHaveBeenCalled();
			});
		});

		it('treats a workflow with an active version in the list cache as already published', async () => {
			mocks.workflowsListStore.getWorkflowById.mockReturnValue({
				activeVersion: { versionId: 'v-1' },
			});
			mocks.workflowsStore.publishWorkflow.mockResolvedValue(publishedWorkflow());
			const { publishWorkflow } = useWorkflowActivate();

			await publishWorkflow(WORKFLOW_ID, VERSION_ID);

			expect(mocks.externalHooksRun).not.toHaveBeenCalledWith(
				'workflowActivate.updateWorkflowActivation',
				expect.anything(),
			);
			expect(mocks.uiStore.openModal).not.toHaveBeenCalled();
		});

		it('reads the open document when the list cache misses the workflow', async () => {
			Object.assign(mocks.documentStore, { hydrated: true, active: true });
			mocks.workflowsStore.publishWorkflow.mockResolvedValue(publishedWorkflow());
			const { publishWorkflow } = useWorkflowActivate();

			await publishWorkflow(WORKFLOW_ID, VERSION_ID);

			expect(mocks.uiStore.openModal).not.toHaveBeenCalled();
		});

		it('sets the publishing status on the response path when the publication service is on', async () => {
			mocks.settingsStore.isWorkflowPublicationServiceEnabled = true;
			mocks.workflowsStore.publishWorkflow.mockResolvedValue(publishedWorkflow());
			const { publishWorkflow } = useWorkflowActivate();

			await publishWorkflow(WORKFLOW_ID, VERSION_ID);

			expect(mocks.documentStore.setPublicationStatus).toHaveBeenCalledWith({
				status: 'publishing',
			});
		});

		describe('confirmation by push', () => {
			it.each(['workflowActivated', 'workflowPartiallyActivated'])(
				'resolves on a matching %s push and refetches the workflow',
				async (type) => {
					mocks.settingsStore.isWorkflowPublicationServiceEnabled = true;
					mocks.workflowsStore.publishWorkflow.mockReturnValue(new Promise(() => {}));
					mocks.workflowsListStore.fetchWorkflow.mockResolvedValue(publishedWorkflow());
					const { publishWorkflow } = useWorkflowActivate();

					const promise = publishWorkflow(WORKFLOW_ID, VERSION_ID);
					emitPush(type);
					const result = await promise;

					expect(result).toEqual({ success: true });
					expect(mocks.workflowsListStore.fetchWorkflow).toHaveBeenCalledWith(WORKFLOW_ID);
					expect(mocks.workflowsStore.setWorkflowActive).toHaveBeenCalled();
					expect(mocks.documentStore.setPublicationStatus).not.toHaveBeenCalled();
					expect(mocks.pushHandlers).toHaveLength(0);
				},
			);

			it('ignores pushes for another workflow, another version or another type', async () => {
				let resolveResponse!: (value: unknown) => void;
				mocks.workflowsStore.publishWorkflow.mockReturnValue(
					new Promise((resolve) => {
						resolveResponse = resolve;
					}),
				);
				const { publishWorkflow } = useWorkflowActivate();

				const promise = publishWorkflow(WORKFLOW_ID, VERSION_ID);
				emitPush('workflowActivated', 'other-wf');
				emitPush('workflowActivated', WORKFLOW_ID, 'other-version');
				emitPush('workflowFailedToActivate');
				resolveResponse(publishedWorkflow());
				await promise;

				expect(mocks.workflowsListStore.fetchWorkflow).not.toHaveBeenCalled();
			});

			it('still succeeds when the refetch after the push fails', async () => {
				mocks.workflowsStore.publishWorkflow.mockReturnValue(new Promise(() => {}));
				mocks.workflowsListStore.fetchWorkflow.mockRejectedValue(new Error('network'));
				const { publishWorkflow } = useWorkflowActivate();

				const promise = publishWorkflow(WORKFLOW_ID, VERSION_ID);
				emitPush('workflowActivated');
				const result = await promise;

				expect(result).toEqual({ success: true });
				expect(mocks.workflowsStore.setWorkflowActive).not.toHaveBeenCalled();
				expect(mocks.externalHooksRun).toHaveBeenCalledWith('workflow.published', {
					workflowId: WORKFLOW_ID,
					versionId: VERSION_ID,
				});
			});

			it('removes the pending push listener when the scope is disposed', () => {
				mocks.workflowsStore.publishWorkflow.mockReturnValue(new Promise(() => {}));
				const scope = effectScope();
				scope.run(() => {
					void useWorkflowActivate().publishWorkflow(WORKFLOW_ID, VERSION_ID);
				});
				expect(mocks.pushHandlers).toHaveLength(1);

				scope.stop();

				expect(mocks.pushHandlers).toHaveLength(0);
			});
		});

		describe('errors', () => {
			it('opens the conflicting webhook modal on a 409 webhook conflict', async () => {
				const conflict = { workflowId: 'other-wf', webhookPath: 'path', method: 'GET' };
				mocks.workflowsStore.publishWorkflow.mockRejectedValue({
					errorCode: 409,
					hint: JSON.stringify([{ trigger: { type: 'n8n-nodes-base.webhook' }, conflict }]),
				});
				mocks.workflowsListStore.fetchWorkflow.mockResolvedValue({ name: 'Other workflow' });
				const { publishWorkflow } = useWorkflowActivate();

				const result = await publishWorkflow(WORKFLOW_ID, VERSION_ID);

				expect(result).toEqual({ success: false, errorHandled: true });
				expect(mocks.clearPendingActivationModal).toHaveBeenCalledWith(WORKFLOW_ID);
				expect(mocks.uiStore.openModalWithData).toHaveBeenCalledWith({
					name: WORKFLOW_ACTIVATION_CONFLICTING_WEBHOOK_MODAL_KEY,
					data: {
						triggerType: 'n8n-nodes-base.webhook',
						workflowName: 'Other workflow',
						...conflict,
					},
				});
				expect(mocks.showError).not.toHaveBeenCalled();
				expect(mocks.workflowsStore.setWorkflowInactive).not.toHaveBeenCalled();
			});

			it('falls back to the workflow id when the conflicting workflow cannot be fetched', async () => {
				mocks.workflowsStore.publishWorkflow.mockRejectedValue({
					errorCode: 409,
					hint: JSON.stringify([{ trigger: { type: 't' }, conflict: { workflowId: 'other-wf' } }]),
				});
				mocks.workflowsListStore.fetchWorkflow.mockRejectedValue(new Error('forbidden'));
				const { publishWorkflow } = useWorkflowActivate();

				await publishWorkflow(WORKFLOW_ID, VERSION_ID);

				expect(mocks.uiStore.openModalWithData).toHaveBeenCalledWith(
					expect.objectContaining({
						data: expect.objectContaining({ workflowName: 'other-wf' }),
					}),
				);
			});

			it.each([
				['invalid JSON hint', { errorCode: 409, hint: 'not json' }],
				['hint without trigger', { errorCode: 409, hint: JSON.stringify([{ foo: 1 }]) }],
				['empty hint array', { errorCode: 409, hint: '[]' }],
			])('shows a generic error for a 409 with %s', async (_label, error) => {
				mocks.workflowsStore.publishWorkflow.mockRejectedValue(error);
				const { publishWorkflow } = useWorkflowActivate();

				await publishWorkflow(WORKFLOW_ID, VERSION_ID);

				expect(mocks.uiStore.openModalWithData).not.toHaveBeenCalled();
				expect(mocks.showError).toHaveBeenCalled();
			});

			it('shows an error toast with the node message and marks the workflow inactive', async () => {
				const error = { message: 'boom', meta: { nodeId: 'node-1', description: 'details' } };
				mocks.workflowsStore.publishWorkflow.mockRejectedValue(error);
				const { publishWorkflow, updatingWorkflowActivation } = useWorkflowActivate();

				const result = await publishWorkflow(WORKFLOW_ID, VERSION_ID);

				expect(result).toEqual({ success: false, errorHandled: true });
				expect(updatingWorkflowActivation.value).toBe(false);
				expect(mocks.showError).toHaveBeenCalledWith(
					error,
					'workflowActivator.showError.title:{"newStateName":"published"}',
					{ message: 'error in node-1', description: 'details' },
				);
				expect(mocks.workflowsStore.setWorkflowInactive).toHaveBeenCalledWith(WORKFLOW_ID);
				expect(mocks.documentStore.setActiveState).toHaveBeenCalledWith({
					activeVersionId: null,
					activeVersion: null,
				});
				expect(mocks.closePolicyViolationToast).not.toHaveBeenCalled();
			});

			it('keeps the active state on a validation error', async () => {
				mocks.workflowsStore.publishWorkflow.mockRejectedValue({
					meta: { validationError: true },
				});
				const { publishWorkflow } = useWorkflowActivate();

				await publishWorkflow(WORKFLOW_ID, VERSION_ID);

				expect(mocks.showError).toHaveBeenCalled();
				expect(mocks.workflowsStore.setWorkflowInactive).not.toHaveBeenCalled();
				expect(mocks.documentStore.setActiveState).not.toHaveBeenCalled();
			});

			it('shows the policy violation toast and keeps the active state on policy violations', async () => {
				const violations = [{ subject: 'n8n-nodes-base.code' }];
				mocks.getPolicyViolations.mockReturnValue(violations);
				mocks.workflowsStore.publishWorkflow.mockRejectedValue({ meta: {} });
				const { publishWorkflow } = useWorkflowActivate();

				await publishWorkflow(WORKFLOW_ID, VERSION_ID);

				expect(mocks.showPolicyViolationToast).toHaveBeenCalledWith(
					violations,
					'typeAvailabilityPolicies.violations.publishTitle',
					'publish',
					`${WORKFLOW_ID}@latest`,
				);
				expect(mocks.showError).not.toHaveBeenCalled();
				expect(mocks.workflowsStore.setWorkflowInactive).not.toHaveBeenCalled();
			});

			it('enables the reviews policy and closes the publish modals when a review is required', async () => {
				mocks.settingsStore.settings = { workflowReviews: { requireApproval: true } };
				mocks.workflowsStore.publishWorkflow.mockRejectedValue({
					meta: { reason: 'review_required' },
				});
				const { publishWorkflow } = useWorkflowActivate();

				await publishWorkflow(WORKFLOW_ID, VERSION_ID);

				expect(mocks.settingsStore.setWorkflowReviewsPolicy).toHaveBeenCalledWith({
					requireApproval: true,
					enabled: true,
				});
				expect(mocks.fetchReviewStatus).toHaveBeenCalledWith(WORKFLOW_ID);
				expect(mocks.uiStore.closeModal).toHaveBeenCalledWith(WORKFLOW_PUBLISH_MODAL_KEY);
				expect(mocks.uiStore.closeModal).toHaveBeenCalledWith(WORKFLOW_HISTORY_PUBLISH_MODAL_KEY);
			});
		});
	});

	describe('unpublishWorkflowFromHistory', () => {
		it('deactivates the workflow, clears the active state and tracks the change', async () => {
			mocks.workflowsListStore.getWorkflowById.mockReturnValue({
				activeVersion: { versionId: 'v-1' },
			});
			mocks.workflowsStore.deactivateWorkflow.mockResolvedValue(undefined);
			const { unpublishWorkflowFromHistory, updatingWorkflowActivation } = useWorkflowActivate();

			const result = await unpublishWorkflowFromHistory(WORKFLOW_ID);

			const payload = {
				workflow_id: WORKFLOW_ID,
				is_active: false,
				previous_status: true,
				ndv_input: false,
			};
			expect(result).toBe(true);
			expect(updatingWorkflowActivation.value).toBe(false);
			expect(mocks.requestWriteAccess).toHaveBeenCalled();
			expect(mocks.telemetryTrack).toHaveBeenCalledWith('User set workflow active status', payload);
			expect(mocks.externalHooksRun).toHaveBeenCalledWith(
				'workflowActivate.updateWorkflowActivation',
				payload,
			);
			expect(mocks.workflowsStore.deactivateWorkflow).toHaveBeenCalledWith(WORKFLOW_ID, undefined);
			expect(mocks.documentStore.setActiveState).toHaveBeenCalledWith({
				activeVersionId: null,
				activeVersion: null,
			});
			expect(mocks.externalHooksRun).toHaveBeenCalledWith('workflow.unpublished', {
				workflowId: WORKFLOW_ID,
			});
		});

		it('sends the document checksum when the document is hydrated', async () => {
			mocks.documentStore.hydrated = true;
			mocks.workflowsStore.deactivateWorkflow.mockResolvedValue(undefined);
			const { unpublishWorkflowFromHistory } = useWorkflowActivate();

			await unpublishWorkflowFromHistory(WORKFLOW_ID);

			expect(mocks.workflowsStore.deactivateWorkflow).toHaveBeenCalledWith(
				WORKFLOW_ID,
				'doc-checksum',
			);
			expect(mocks.telemetryTrack).toHaveBeenCalledWith(
				'User set workflow active status',
				expect.objectContaining({ previous_status: false }),
			);
		});

		it('shows an error and returns false when deactivation fails', async () => {
			const error = new Error('fail');
			mocks.workflowsStore.deactivateWorkflow.mockRejectedValue(error);
			const { unpublishWorkflowFromHistory, updatingWorkflowActivation } = useWorkflowActivate();

			const result = await unpublishWorkflowFromHistory(WORKFLOW_ID);

			expect(result).toBe(false);
			expect(updatingWorkflowActivation.value).toBe(false);
			expect(mocks.showError).toHaveBeenCalledWith(
				error,
				'workflowActivator.showError.title:{"newStateName":"deactivated"}:',
			);
			expect(mocks.documentStore.setActiveState).not.toHaveBeenCalled();
			expect(mocks.externalHooksRun).not.toHaveBeenCalledWith(
				'workflow.unpublished',
				expect.anything(),
			);
		});
	});
});
