import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { effectScope } from 'vue';
import { makeRestApiRequest, ResponseError } from '@n8n/rest-api-client';
import type { WorkflowHistory } from '@n8n/rest-api-client';
import type { FrontendSettings, PushMessage } from '@n8n/api-types';

import { createTestWorkflow } from '@/__tests__/mocks';
import {
	LOCAL_STORAGE_ACTIVATION_FLAG,
	WORKFLOW_ACTIVATION_CONFLICTING_WEBHOOK_MODAL_KEY,
	WORKFLOW_ACTIVE_MODAL_KEY,
	WORKFLOW_HISTORY_PUBLISH_MODAL_KEY,
	WORKFLOW_PUBLISH_MODAL_KEY,
} from '@/app/constants';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { consumePendingActivationModal } from '@/app/composables/workflowPublicationConfirmation';
import { useWorkflowActivate } from './useWorkflowActivate';

const mocks = vi.hoisted(() => ({
	showError: vi.fn(),
	showMessage: vi.fn(),
	track: vi.fn(),
	runHook: vi.fn(),
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/rest-api-client')>()),
	makeRestApiRequest: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mocks.showError, showMessage: mocks.showMessage }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mocks.track }),
}));

vi.mock('@/app/composables/useExternalHooks', () => ({
	useExternalHooks: () => ({ run: mocks.runHook }),
}));

const WORKFLOW_ID = 'wf-1';

const activeVersion: WorkflowHistory = {
	versionId: 'v2',
	authors: 'Ann',
	createdAt: '2026-01-01',
	updatedAt: '2026-01-01',
	workflowPublishHistory: [],
	name: 'Release',
	description: null,
};

const publishedWorkflow = createTestWorkflow({
	id: WORKFLOW_ID,
	active: true,
	versionId: 'v2',
	activeVersionId: 'v2',
	activeVersion,
	checksum: 'checksum-after',
});

type RequestHandler = (method: string, url: string, data: unknown) => unknown;

function routeRequests(handler: RequestHandler) {
	vi.mocked(makeRestApiRequest).mockImplementation(
		async (_context, method, url, data) => await handler(method, url, data),
	);
}

function openDocument(overrides: Parameters<typeof createTestWorkflow>[0] = {}) {
	const store = useWorkflowDocumentStore(createWorkflowDocumentId(WORKFLOW_ID));
	store.hydrate(
		createTestWorkflow({
			id: WORKFLOW_ID,
			versionId: 'v2',
			checksum: 'checksum-before',
			...overrides,
		}),
	);
	return store;
}

function cacheWorkflow(overrides: Parameters<typeof createTestWorkflow>[0] = {}) {
	useWorkflowsListStore().addWorkflow(
		createTestWorkflow({ id: WORKFLOW_ID, versionId: 'v2', ...overrides }),
	);
}

function setSettings(settings: Partial<FrontendSettings>) {
	useSettingsStore().settings = { ...settings } as FrontendSettings;
}

function emitPush(message: PushMessage) {
	for (const handler of [...usePushConnectionStore().onMessageReceivedHandlers]) handler(message);
}

describe('useWorkflowActivate', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		localStorage.clear();
		vi.mocked(makeRestApiRequest).mockReset();
		mocks.showError.mockReset();
		mocks.showMessage.mockReset().mockReturnValue({ close: vi.fn() });
		mocks.track.mockReset();
		mocks.runHook.mockReset();
		setSettings({});
	});

	afterEach(() => {
		consumePendingActivationModal(WORKFLOW_ID, 'v2');
	});

	describe('publishWorkflow', () => {
		it('publishes a first version, updates the open document and opens the success modal', async () => {
			const documentStore = openDocument();
			cacheWorkflow();
			const requests: unknown[] = [];
			let finishRequest: (value: unknown) => void = () => {};
			routeRequests(async (method, url, data) => {
				requests.push({ method, url, data });
				return await new Promise((resolve) => {
					finishRequest = resolve;
				});
			});
			const { publishWorkflow, updatingWorkflowActivation } = useWorkflowActivate();

			const pending = publishWorkflow(WORKFLOW_ID, 'v2', { name: 'Release', description: 'Notes' });

			expect(updatingWorkflowActivation.value).toBe(true);
			finishRequest(publishedWorkflow);
			const result = await pending;

			expect(result).toEqual({ success: true });
			expect(updatingWorkflowActivation.value).toBe(false);
			expect(requests).toEqual([
				{
					method: 'POST',
					url: `/workflows/${WORKFLOW_ID}/activate`,
					data: {
						versionId: 'v2',
						name: 'Release',
						description: 'Notes',
						expectedChecksum: 'checksum-before',
					},
				},
			]);
			expect(useWorkflowsListStore().getWorkflowById(WORKFLOW_ID)?.activeVersionId).toBe('v2');
			expect(documentStore.activeVersionId).toBe('v2');
			expect(documentStore.checksum).toBe('checksum-after');
			expect(documentStore.versionId).toBe('v2');
			expect(documentStore.publicationStatus).toBe('idle');
			expect(useUIStore().modalsById[WORKFLOW_ACTIVE_MODAL_KEY].open).toBe(true);
			expect(mocks.runHook).toHaveBeenCalledWith('workflowActivate.updateWorkflowActivation', {
				workflow_id: WORKFLOW_ID,
				is_active: true,
				previous_status: false,
				ndv_input: false,
			});
			expect(mocks.runHook).toHaveBeenCalledWith('workflow.published', {
				workflowId: WORKFLOW_ID,
				versionId: 'v2',
			});
		});

		it.each([
			{
				case: 'the workflow already has a published version',
				setup: () => cacheWorkflow({ active: true, activeVersion }),
			},
			{
				case: 'the user hid the success modal',
				setup: () => {
					cacheWorkflow();
					localStorage.setItem(LOCAL_STORAGE_ACTIVATION_FLAG, 'true');
				},
			},
		])('does not open the success modal when $case', async ({ setup }) => {
			setup();
			routeRequests(() => publishedWorkflow);
			const { publishWorkflow } = useWorkflowActivate();

			const result = await publishWorkflow(WORKFLOW_ID, 'v2');

			expect(result).toEqual({ success: true });
			expect(useUIStore().modalsById[WORKFLOW_ACTIVE_MODAL_KEY].open).toBe(false);
		});

		it('reads the open document when the list cache misses the workflow', async () => {
			openDocument({ active: true, activeVersionId: 'v1' });
			routeRequests(() => publishedWorkflow);
			const { publishWorkflow } = useWorkflowActivate();

			await publishWorkflow(WORKFLOW_ID, 'v2');

			expect(useUIStore().modalsById[WORKFLOW_ACTIVE_MODAL_KEY].open).toBe(false);
			expect(mocks.runHook).not.toHaveBeenCalledWith(
				'workflowActivate.updateWorkflowActivation',
				expect.anything(),
			);
		});

		it('defers the success modal to the push and marks the document as publishing with the publication service', async () => {
			setSettings({ useWorkflowPublicationService: true });
			const documentStore = openDocument();
			cacheWorkflow();
			routeRequests(() => publishedWorkflow);
			const { publishWorkflow } = useWorkflowActivate();

			const result = await publishWorkflow(WORKFLOW_ID, 'v2');

			expect(result).toEqual({ success: true });
			expect(useUIStore().modalsById[WORKFLOW_ACTIVE_MODAL_KEY].open).toBe(false);
			expect(documentStore.publicationStatus).toBe('publishing');
			expect(consumePendingActivationModal(WORKFLOW_ID, 'v2')).toBe(true);
		});

		it('accepts a matching push before the response and refetches the workflow', async () => {
			setSettings({ useWorkflowPublicationService: true });
			const documentStore = openDocument();
			documentStore.setPublicationStatus({ status: 'published' });
			cacheWorkflow();
			routeRequests(async (method, url) => {
				if (method === 'GET' && url === `/workflows/${WORKFLOW_ID}`) return publishedWorkflow;
				return await new Promise(() => {});
			});
			const { publishWorkflow } = useWorkflowActivate();

			const pending = publishWorkflow(WORKFLOW_ID, 'v2');
			emitPush({
				type: 'workflowActivated',
				data: { workflowId: 'other', activeVersionId: 'v2' },
			} as PushMessage);
			emitPush({
				type: 'workflowActivated',
				data: { workflowId: WORKFLOW_ID, activeVersionId: 'v1' },
			} as PushMessage);
			emitPush({
				type: 'workflowActivated',
				data: { workflowId: WORKFLOW_ID, activeVersionId: 'v2' },
			} as PushMessage);
			const result = await pending;

			expect(result).toEqual({ success: true });
			expect(documentStore.activeVersionId).toBe('v2');
			expect(documentStore.checksum).toBe('checksum-after');
			expect(documentStore.publicationStatus).toBe('published');
			expect(usePushConnectionStore().onMessageReceivedHandlers).toHaveLength(0);
		});

		it('removes a pending push listener when its scope is disposed', () => {
			cacheWorkflow();
			routeRequests(async () => await new Promise(() => {}));
			const scope = effectScope();
			const { publishWorkflow } = scope.run(() => useWorkflowActivate())!;

			void publishWorkflow(WORKFLOW_ID, 'v2');
			expect(usePushConnectionStore().onMessageReceivedHandlers).toHaveLength(1);
			scope.stop();

			expect(usePushConnectionStore().onMessageReceivedHandlers).toHaveLength(0);
		});

		it('marks the workflow unpublished and shows an error when the response has no active version', async () => {
			setSettings({ useWorkflowPublicationService: true });
			const documentStore = openDocument({ active: true, activeVersionId: 'v1' });
			cacheWorkflow();
			routeRequests(() => ({ ...publishedWorkflow, activeVersion: null }));
			const { publishWorkflow, updatingWorkflowActivation } = useWorkflowActivate();

			const result = await publishWorkflow(WORKFLOW_ID, 'v2');

			expect(result).toEqual({ success: false, errorHandled: true });
			expect(updatingWorkflowActivation.value).toBe(false);
			expect(mocks.showError).toHaveBeenCalledWith(
				new Error('Failed to publish workflow'),
				'Workflow could not be published',
				{ message: undefined, description: undefined },
			);
			expect(documentStore.activeVersionId).toBeNull();
			expect(consumePendingActivationModal(WORKFLOW_ID, 'v2')).toBe(false);
		});

		it('keeps the active state when the server rejects the version as invalid', async () => {
			const documentStore = openDocument({ active: true, activeVersionId: 'v1' });
			routeRequests(() => {
				throw new ResponseError('Invalid', {
					meta: { validationError: true, description: 'Fix the trigger' },
				});
			});
			const { publishWorkflow } = useWorkflowActivate();

			const result = await publishWorkflow(WORKFLOW_ID, 'v2');

			expect(result).toEqual({ success: false, errorHandled: true });
			expect(mocks.showError).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'Invalid' }),
				'Workflow could not be published',
				{ message: undefined, description: 'Fix the trigger' },
			);
			expect(documentStore.activeVersionId).toBe('v1');
		});

		it('opens the conflicting webhook modal with the name of the other workflow', async () => {
			cacheWorkflow();
			const trigger = { type: 'n8n-nodes-base.webhook', name: 'Webhook' };
			const conflict = { workflowId: 'wf-other', webhookPath: 'hook', method: 'GET' };
			routeRequests((method, url) => {
				if (method === 'GET' && url === '/workflows/wf-other') {
					return createTestWorkflow({ id: 'wf-other', name: 'Other workflow' });
				}
				throw new ResponseError('Conflict', {
					errorCode: 409,
					hint: JSON.stringify([{ trigger, conflict }]),
				});
			});
			const { publishWorkflow } = useWorkflowActivate();

			const result = await publishWorkflow(WORKFLOW_ID, 'v2');

			expect(result).toEqual({ success: false, errorHandled: true });
			expect(useUIStore().modalsById[WORKFLOW_ACTIVATION_CONFLICTING_WEBHOOK_MODAL_KEY]).toEqual(
				expect.objectContaining({
					open: true,
					data: {
						triggerType: 'n8n-nodes-base.webhook',
						workflowName: 'Other workflow',
						workflowId: 'wf-other',
						webhookPath: 'hook',
						method: 'GET',
					},
				}),
			);
			expect(mocks.showError).not.toHaveBeenCalled();
		});

		it('shows a normal error for a 409 without a webhook conflict hint', async () => {
			routeRequests(() => {
				throw new ResponseError('Conflict', { errorCode: 409, hint: 'not json' });
			});
			const { publishWorkflow } = useWorkflowActivate();

			await publishWorkflow(WORKFLOW_ID, 'v2');

			expect(useUIStore().modalsById[WORKFLOW_ACTIVATION_CONFLICTING_WEBHOOK_MODAL_KEY].open).toBe(
				false,
			);
			expect(mocks.showError).toHaveBeenCalledTimes(1);
		});

		it('turns on reviews and closes the publish modals when the server requires a review', async () => {
			const uiStore = useUIStore();
			uiStore.openModal(WORKFLOW_PUBLISH_MODAL_KEY);
			uiStore.openModal(WORKFLOW_HISTORY_PUBLISH_MODAL_KEY);
			routeRequests((method) => {
				if (method === 'POST') {
					throw new ResponseError('Review required', { meta: { reason: 'review_required' } });
				}
				return { count: 0, data: [] };
			});
			const { publishWorkflow } = useWorkflowActivate();

			const result = await publishWorkflow(WORKFLOW_ID, 'v2');

			expect(result).toEqual({ success: false, errorHandled: true });
			expect(useSettingsStore().settings.workflowReviews).toEqual({ enabled: true });
			expect(uiStore.modalsById[WORKFLOW_PUBLISH_MODAL_KEY].open).toBe(false);
			expect(uiStore.modalsById[WORKFLOW_HISTORY_PUBLISH_MODAL_KEY].open).toBe(false);
			expect(mocks.showError).toHaveBeenCalledTimes(1);
		});

		it('shows the policy violations and keeps the active state when a policy blocks the publish', async () => {
			const documentStore = openDocument({ active: true, activeVersionId: 'v1' });
			routeRequests(() => {
				throw new ResponseError('Blocked', {
					meta: {
						violations: [
							{
								kind: 'node-type-unavailable',
								checkId: 'node-type-availability',
								message: 'Node type is blocked',
								subject: 'n8n-nodes-base.slack',
								subjectType: 'nodeType',
								scope: 'instance',
							},
						],
					},
				});
			});
			const { publishWorkflow } = useWorkflowActivate();

			await publishWorkflow(WORKFLOW_ID, 'v2');

			expect(mocks.showMessage).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Problem publishing workflow', type: 'error' }),
				false,
			);
			expect(mocks.showError).not.toHaveBeenCalled();
			expect(documentStore.activeVersionId).toBe('v1');
		});
	});

	describe('unpublishWorkflowFromHistory', () => {
		it('deactivates the workflow, clears the active state and reports it', async () => {
			const documentStore = openDocument({ active: true, activeVersionId: 'v1' });
			cacheWorkflow({ active: true, activeVersion });
			const requests: unknown[] = [];
			routeRequests((method, url, data) => {
				requests.push({ method, url, data });
				return { ...publishedWorkflow, active: false, activeVersion: null };
			});
			const { unpublishWorkflowFromHistory, updatingWorkflowActivation } = useWorkflowActivate();

			const result = await unpublishWorkflowFromHistory(WORKFLOW_ID);

			expect(result).toBe(true);
			expect(updatingWorkflowActivation.value).toBe(false);
			expect(requests).toEqual([
				{
					method: 'POST',
					url: `/workflows/${WORKFLOW_ID}/deactivate`,
					data: { expectedChecksum: 'checksum-before' },
				},
			]);
			expect(documentStore.activeVersionId).toBeNull();
			expect(useWorkflowsListStore().getWorkflowById(WORKFLOW_ID)?.activeVersion).toBeNull();
			expect(mocks.track).toHaveBeenCalledWith('User set workflow active status', {
				workflow_id: WORKFLOW_ID,
				is_active: false,
				previous_status: true,
				ndv_input: false,
			});
			expect(mocks.runHook).toHaveBeenCalledWith('workflow.unpublished', {
				workflowId: WORKFLOW_ID,
			});
		});

		it('shows an error and keeps the active state when the request fails', async () => {
			const documentStore = openDocument({ active: true, activeVersionId: 'v1' });
			routeRequests(() => {
				throw new Error('Network down');
			});
			const { unpublishWorkflowFromHistory, updatingWorkflowActivation } = useWorkflowActivate();

			const result = await unpublishWorkflowFromHistory(WORKFLOW_ID);

			expect(result).toBe(false);
			expect(updatingWorkflowActivation.value).toBe(false);
			expect(mocks.showError).toHaveBeenCalledWith(
				new Error('Network down'),
				'Workflow could not be deactivated:',
			);
			expect(documentStore.activeVersionId).toBe('v1');
			expect(mocks.runHook).not.toHaveBeenCalledWith('workflow.unpublished', expect.anything());
		});
	});
});
