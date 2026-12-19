import { describe, expect } from 'vitest';
import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';
import { faker } from '@faker-js/faker';
import { createRouter, createWebHistory, RouterLink } from 'vue-router';
import {
	randomInt,
	type ExecutionSummary,
	type AnnotationVote,
	type WorkflowExecuteMode,
} from 'n8n-workflow';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUIStore } from '@/app/stores/ui.store';
import { DEBUG_PAYWALL_MODAL_KEY } from '@/features/execution/executions/executions.constants';
import WorkflowExecutionsPreview from './WorkflowExecutionsPreview.vue';
import { EnterpriseEditionFeature } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import { DEFAULT_AGENT_PERSONALISATION } from '@n8n/api-types';
import { WorkflowIdKey } from '@/app/constants/injectionKeys';
import { LOCAL_STORAGE_EXECUTIONS_EXPAND_GROUPS } from '@/app/constants/localStorage';
import { useExecutionsStore } from '@/features/execution/executions/executions.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { useWorkflowHistoryStore } from '@/features/workflows/workflowHistory/workflowHistory.store';
import type { IWorkflowDb } from '@/Interface';
import { createExecutionDataId, useExecutionDataStore } from '@/app/stores/executionData.store';
import type { ExecutionSummaryWithScopes, IExecutionResponse } from '../../executions.types';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import { mockedStore } from '@/__tests__/utils';
import type { ExecutionAgentRun, ExecutionRunBy, FrontendSettings } from '@n8n/api-types';
import { STORES } from '@n8n/stores';
import { nextTick, computed, ref } from 'vue';
import type { WorkflowVersion } from '@n8n/rest-api-client/api/workflowHistory';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { setSelfHealingAvailability } from '@/features/shared/selfHealing/selfHealing.test.utils';
import {
	clearSelfHealingStatusCache,
	useSelfHealingStatus,
} from '@/features/shared/selfHealing/useSelfHealingStatus';

const assistantReady = ref(true);
const { startThread, track, getExecutionSelfHealingStatuses } = vi.hoisted(() => ({
	startThread: vi.fn(),
	track: vi.fn(),
	getExecutionSelfHealingStatuses: vi.fn(),
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => assistantReady,
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiHandoff', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('@/features/ai/instanceAi/composables/useInstanceAiHandoff')
	>()),
	useInstanceAiHandoff: () => ({ startThread, showOpenFailed: vi.fn() }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

vi.mock('@/features/shared/selfHealing/selfHealing.api', () => ({
	getWorkflowSelfHealingStatuses: vi.fn(),
	getExecutionSelfHealingStatuses,
}));

const showMessage = vi.fn();
const showError = vi.fn();
const showToast = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage, showError, showToast }),
}));

// Force the add-to-dataset action available so tests can assert the
// execution status/mode gating in the component itself.
vi.mock('@/features/ai/evaluation.ee/composables/useAddExecutionToDataset', () => ({
	useAddExecutionToDataset: () => ({
		isFeatureEnabled: ref(true),
		hasDataTableConfig: ref(true),
		fetchDataTableConfigs: vi.fn(),
		openModal: vi.fn(),
	}),
}));

const routes = [
	{ path: '/', name: 'home', component: { template: '<div></div>' } },
	{
		path: '/workflow/:workflowId/debug/:executionId',
		name: VIEWS.EXECUTION_DEBUG,
		component: { template: '<div></div>' },
	},
	{
		path: '/workflow/:workflowId/executions/:executionId',
		name: VIEWS.EXECUTION_PREVIEW,
		component: { template: '<div></div>' },
	},
	{
		path: '/workflow/:workflowId/history/:versionId?',
		name: VIEWS.WORKFLOW_HISTORY,
		component: { template: '<div></div>' },
	},
	{
		path: '/inbox/assistant-results/:resultId',
		name: 'InboxAssistantResult',
		component: { template: '<div></div>' },
	},
	{
		path: '/projects/:projectId/agents/:agentId',
		name: AGENT_BUILDER_VIEW,
		component: { template: '<div></div>' },
	},
];

const router = createRouter({
	history: createWebHistory(),
	routes,
});

const generateUndefinedNullOrString = () => {
	switch (randomInt(4)) {
		case 0:
			return undefined;
		case 1:
			return null;
		case 2:
			return faker.string.uuid();
		case 3:
			return '';
		default:
			return undefined;
	}
};

const executionDataFactory = (
	tags: Array<{ id: string; name: string }> = [],
): ExecutionSummaryWithScopes => ({
	id: faker.string.uuid(),
	finished: faker.datatype.boolean(),
	mode: faker.helpers.arrayElement(['manual', 'trigger']),
	createdAt: faker.date.past(),
	startedAt: faker.date.past(),
	stoppedAt: faker.date.past(),
	workflowId: faker.number.int().toString(),
	workflowName: faker.string.sample(),
	status: faker.helpers.arrayElement(['error', 'success']),
	nodeExecutionStatus: {},
	retryOf: generateUndefinedNullOrString(),
	retrySuccessId: generateUndefinedNullOrString(),
	scopes: ['workflow:update'],
	annotation: { tags, vote: 'up' },
});

const renderComponent = createComponentRenderer(WorkflowExecutionsPreview, {
	global: {
		stubs: {
			// UN STUB router-link
			RouterLink,
			// The preview canvas loads and evicts per-execution data stores on mount,
			// which would clobber the state these tests seed.
			ExecutionPreviewHost: {
				props: ['expandGroupsByDefault'],
				template:
					'<div data-test-id="execution-preview-host" :data-expand-groups="expandGroupsByDefault" />',
			},
			// Reka UI tooltips don't open in jsdom, so expose the props the component
			// passes and assert the wiring instead of driving the popup.
			N8nTooltip: {
				name: 'N8nTooltip',
				props: ['disabled', 'content'],
				template:
					'<div :data-tooltip-disabled="disabled" :data-tooltip-content="content"><slot /></div>',
			},
		},
		plugins: [router],
		provide: {
			[WorkflowIdKey]: computed(() => 'test-workflow-id'),
		},
	},
});

describe('WorkflowExecutionsPreview.vue', () => {
	const executionData: ExecutionSummary = executionDataFactory();

	beforeEach(() => {
		createTestingPinia({
			initialState: {
				[STORES.SETTINGS]: {
					settings: {
						enterprise: {
							[EnterpriseEditionFeature.AdvancedExecutionFilters]: true,
						},
					},
				},
				[STORES.EXECUTIONS]: {
					activeExecution: executionData,
				},
			},
		});
	});

	test.each([
		[false, [], '/'],
		[false, ['workflow:update'], '/'],
		[true, [], '/'],
		[true, ['workflow:read'], '/'],
		[true, ['workflow:update'], `/workflow/${executionData.workflowId}/debug/${executionData.id}`],
	])(
		'when debug enterprise feature is %s with workflow scopes %s it should handle debug link click accordingly',
		async (availability, scopes, path) => {
			const settingsStore = mockedStore(useSettingsStore);
			const workflowsListStore = mockedStore(useWorkflowsListStore);

			settingsStore.settings.enterprise = {
				...(settingsStore.settings.enterprise ?? {}),
				[EnterpriseEditionFeature.DebugInEditor]: availability,
			} as FrontendSettings['enterprise'];

			workflowsListStore.getWorkflowById.mockReturnValue({ scopes } as IWorkflowDb);

			await router.push('/');

			const { getByTestId } = renderComponent({ props: { execution: executionData } });

			const debugControl = getByTestId('execution-debug-button').closest('a, button');
			expect(debugControl?.tagName).toBe(scopes.includes('workflow:update') ? 'A' : 'BUTTON');
			await userEvent.click(getByTestId('execution-debug-button'));
			await nextTick();

			expect(router.currentRoute.value.path).toBe(path);
			if (!availability && scopes.includes('workflow:update')) {
				expect(useUIStore().openModalWithData).toHaveBeenCalledWith(
					expect.objectContaining({ name: DEBUG_PAYWALL_MODAL_KEY }),
				);
			}
		},
	);

	it('keeps the debug URL available for modified clicks', async () => {
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings.enterprise = {
			...settingsStore.settings.enterprise,
			[EnterpriseEditionFeature.DebugInEditor]: true,
		} as FrontendSettings['enterprise'];
		mockedStore(useWorkflowsListStore).getWorkflowById.mockReturnValue({
			scopes: ['workflow:update'],
		} as IWorkflowDb);
		await router.push('/');
		const { getByTestId } = renderComponent({ props: { execution: executionData } });
		const link = getByTestId('execution-debug-button').closest('a')!;
		expect(link).toHaveAttribute(
			'href',
			`/workflow/${executionData.workflowId}/debug/${executionData.id}`,
		);
		for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { button: 1 }]) {
			const event = new MouseEvent('click', { ...modifiers, bubbles: true, cancelable: true });
			link.dispatchEvent(event);
			expect(event.defaultPrevented).toBe(false);
			expect(router.currentRoute.value.path).toBe('/');
		}
	});

	test.each([
		{
			state: 'archived',
			isArchived: true,
			branchReadOnly: false,
			collaborationReadOnly: false,
			reason: 'This workflow is archived. Unarchive it to make changes.',
		},
		{
			state: 'on a protected instance',
			isArchived: false,
			branchReadOnly: true,
			collaborationReadOnly: false,
			reason: 'Workflows are read-only in protected instances.',
		},
		{
			state: 'open for editing elsewhere',
			isArchived: false,
			branchReadOnly: false,
			collaborationReadOnly: true,
			reason: 'Someone is editing this workflow. Try again when they finish.',
		},
	])(
		'disables the debug button when the workflow is $state',
		async ({ isArchived, branchReadOnly, collaborationReadOnly, reason }) => {
			const settingsStore = mockedStore(useSettingsStore);
			settingsStore.settings.enterprise = {
				...settingsStore.settings.enterprise,
				[EnterpriseEditionFeature.DebugInEditor]: true,
			} as FrontendSettings['enterprise'];
			mockedStore(useWorkflowsListStore).getWorkflowById.mockReturnValue({
				scopes: ['workflow:update'],
				isArchived,
			} as IWorkflowDb);
			mockedStore(useSourceControlStore).preferences.branchReadOnly = branchReadOnly;
			mockedStore(useCollaborationStore).shouldBeReadOnly = collaborationReadOnly;
			await router.push('/');

			const { getByTestId } = renderComponent({ props: { execution: executionData } });
			await userEvent.click(getByTestId('execution-debug-button'));

			expect(router.currentRoute.value.path).toBe('/');
			expect(getByTestId('execution-debug-button')).toHaveAttribute('aria-disabled', 'true');
			expect(getByTestId('execution-debug-button').closest('a')).toBeNull();
			const tooltip = getByTestId('execution-debug-button').closest('[data-tooltip-content]');
			expect(tooltip).toHaveAttribute('data-tooltip-content', reason);
		},
	);

	it('disables the stop execution button when the user cannot update', () => {
		const { getByTestId } = renderComponent({
			props: { execution: { ...executionData, status: 'running' } },
		});

		expect(getByTestId('stop-execution')).toBeDisabled();
	});

	it('restores the saved group preference and updates the open preview when it changes', async () => {
		localStorage.setItem(LOCAL_STORAGE_EXECUTIONS_EXPAND_GROUPS, 'true');
		try {
			const { getByTestId } = renderComponent({ props: { execution: executionData } });
			const host = getByTestId('execution-preview-host');
			expect(host).toHaveAttribute('data-expand-groups', 'true');

			useExecutionsStore().expandGroupsByDefault = false;
			await nextTick();
			expect(host).toHaveAttribute('data-expand-groups', 'false');
		} finally {
			localStorage.removeItem(LOCAL_STORAGE_EXECUTIONS_EXPAND_GROUPS);
		}
	});

	it('shows the add-to-dataset button for a successful non-evaluation execution', () => {
		const { getByTestId } = renderComponent({
			props: { execution: { ...executionData, status: 'success', mode: 'manual' } },
		});

		expect(getByTestId('execution-preview-add-to-dataset-button')).toBeInTheDocument();
	});

	it('enables the add-to-dataset button when the user can update the workflow', () => {
		const workflowsListStore = mockedStore(useWorkflowsListStore);
		workflowsListStore.getWorkflowById.mockReturnValue({
			scopes: ['workflow:update'],
		} as IWorkflowDb);

		const { getByTestId } = renderComponent({
			props: { execution: { ...executionData, status: 'success', mode: 'manual' } },
		});

		expect(getByTestId('execution-preview-add-to-dataset-button')).toBeEnabled();
	});

	it('disables the add-to-dataset button when the user cannot update the workflow', () => {
		const workflowsListStore = mockedStore(useWorkflowsListStore);
		workflowsListStore.getWorkflowById.mockReturnValue({
			scopes: ['workflow:read'],
		} as IWorkflowDb);

		const { getByTestId } = renderComponent({
			props: { execution: { ...executionData, status: 'success', mode: 'manual' } },
		});

		expect(getByTestId('execution-preview-add-to-dataset-button')).toBeDisabled();
	});

	it('enables the delete button when the user can delete executions', () => {
		const workflowsListStore = mockedStore(useWorkflowsListStore);
		workflowsListStore.getWorkflowById.mockReturnValue({
			scopes: ['execution:delete'],
		} as IWorkflowDb);

		const { getByTestId } = renderComponent({
			props: { execution: { ...executionData, status: 'success', mode: 'manual' } },
		});

		expect(getByTestId('execution-preview-delete-button')).toBeEnabled();
	});

	it('disables the delete button when the user can edit the workflow but not delete its executions', () => {
		const workflowsListStore = mockedStore(useWorkflowsListStore);
		workflowsListStore.getWorkflowById.mockReturnValue({
			scopes: ['workflow:read', 'workflow:update', 'workflow:execute'],
		} as IWorkflowDb);

		const { getByTestId } = renderComponent({
			props: { execution: { ...executionData, status: 'success', mode: 'manual' } },
		});

		expect(getByTestId('execution-preview-delete-button')).toBeDisabled();
	});

	it('hides the add-to-dataset button for evaluation-mode executions', () => {
		const { queryByTestId } = renderComponent({
			props: { execution: { ...executionData, status: 'success', mode: 'evaluation' } },
		});

		expect(queryByTestId('execution-preview-add-to-dataset-button')).toBeNull();
	});

	it('hides the add-to-dataset button for non-successful executions', () => {
		const { queryByTestId } = renderComponent({
			props: { execution: { ...executionData, status: 'error', mode: 'manual' } },
		});

		expect(queryByTestId('execution-preview-add-to-dataset-button')).toBeNull();
	});

	it('should display vote buttons when annotation is enabled', async () => {
		// Set up the test with annotation enabled
		const pinia = createTestingPinia({
			initialState: {
				[STORES.SETTINGS]: {
					settings: {
						enterprise: {
							[EnterpriseEditionFeature.AdvancedExecutionFilters]: true,
						},
					},
				},
				[STORES.EXECUTIONS]: {
					activeExecution: executionData,
				},
			},
		});

		const { getByTestId } = renderComponent({
			props: { execution: executionData },
			pinia,
		});

		await nextTick();

		// Should show vote buttons container
		const voteButtons = getByTestId('execution-preview-vote-buttons');
		expect(voteButtons).toBeInTheDocument();

		// Should contain two button elements (thumbs up and thumbs down)
		const buttons = voteButtons.querySelectorAll('button');
		expect(buttons).toHaveLength(2);
	});

	it('should show active vote state', async () => {
		const executionWithUpVote = {
			...executionData,
			annotation: {
				tags: [],
				vote: 'up' as AnnotationVote,
			},
		};

		// Set up the test with an up vote
		const pinia = createTestingPinia({
			initialState: {
				[STORES.SETTINGS]: {
					settings: {
						enterprise: {
							[EnterpriseEditionFeature.AdvancedExecutionFilters]: true,
						},
					},
				},
				[STORES.EXECUTIONS]: {
					activeExecution: executionWithUpVote,
				},
			},
		});

		const { getByTestId } = renderComponent({
			props: { execution: executionWithUpVote },
			pinia,
		});

		await nextTick();

		const voteButtons = getByTestId('execution-preview-vote-buttons');
		expect(voteButtons).toBeInTheDocument();

		// Should have two buttons for voting
		const buttons = voteButtons.querySelectorAll('button');
		expect(buttons).toHaveLength(2);
	});

	it('should display highlighted data dropdown when custom data exists', async () => {
		const executionWithCustomData = {
			...executionData,
			customData: { key1: 'value1', key2: 'value2' },
		};

		// Set up the test with custom data
		const pinia = createTestingPinia({
			initialState: {
				[STORES.SETTINGS]: {
					settings: {
						enterprise: {
							[EnterpriseEditionFeature.AdvancedExecutionFilters]: true,
						},
					},
				},
				[STORES.EXECUTIONS]: {
					activeExecution: executionWithCustomData,
				},
			},
		});

		const { getByTestId } = renderComponent({
			props: { execution: executionWithCustomData },
			pinia,
		});

		await nextTick();

		const ellipsisButton = getByTestId('execution-preview-ellipsis-button');
		expect(ellipsisButton).toBeInTheDocument();
		expect(getByTestId('annotation-tags-container')).toBeInTheDocument();
		expect(getByTestId('execution-preview-vote-buttons')).toBeInTheDocument();

		// Should show badge with custom data count
		const badge = ellipsisButton.querySelector('.badge');
		expect(badge).toBeInTheDocument();
		expect(badge?.textContent).toBe('2');
	});

	it('should not show badge when no custom data exists', async () => {
		// Set up the test without custom data
		const pinia = createTestingPinia({
			initialState: {
				[STORES.SETTINGS]: {
					settings: {
						enterprise: {
							[EnterpriseEditionFeature.AdvancedExecutionFilters]: true,
						},
					},
				},
				[STORES.EXECUTIONS]: {
					activeExecution: executionData,
				},
			},
		});

		const { getByTestId } = renderComponent({
			props: { execution: executionData },
			pinia,
		});

		await nextTick();

		const ellipsisButton = getByTestId('execution-preview-ellipsis-button');
		expect(ellipsisButton).toBeInTheDocument();

		// Should not show badge when no custom data
		const badge = ellipsisButton.querySelector('.badge');
		expect(badge).not.toBeInTheDocument();
	});

	it('should not show vote buttons when annotation is disabled', async () => {
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings.enterprise = {
			...settingsStore.settings.enterprise,
			[EnterpriseEditionFeature.AdvancedExecutionFilters]: false,
		} as FrontendSettings['enterprise'];

		const { queryByTestId } = renderComponent({
			props: { execution: executionData },
		});

		await nextTick();

		// Should not show vote buttons when annotation is disabled
		expect(queryByTestId('execution-preview-vote-buttons')).not.toBeInTheDocument();
	});

	it('should not show annotation features when annotation is disabled', async () => {
		const settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings.enterprise = {
			...settingsStore.settings.enterprise,
			[EnterpriseEditionFeature.AdvancedExecutionFilters]: false,
		} as FrontendSettings['enterprise'];

		const { queryByTestId } = renderComponent({
			props: { execution: executionData },
		});

		await nextTick();

		// Should not show annotation-related elements
		expect(queryByTestId('annotation-tags-container')).not.toBeInTheDocument();
		expect(queryByTestId('execution-preview-ellipsis-button')).not.toBeInTheDocument();
	});

	describe('execution data size', () => {
		it('shows the combined json + binary size in human-readable form', async () => {
			const { getByTestId } = renderComponent({
				props: {
					execution: {
						...executionData,
						status: 'success',
						jsonSizeBytes: 100 * 1024,
						binaryDataSizeBytes: 44 * 1024,
					},
				},
			});

			await nextTick();

			expect(getByTestId('execution-preview-id').textContent).toContain('144KB');
		});

		it('omits the size segment when both sizes are zero/undefined', async () => {
			const { getByTestId } = renderComponent({
				props: {
					execution: { ...executionData, status: 'success' },
				},
			});

			await nextTick();

			const header = getByTestId('execution-preview-id').textContent ?? '';
			expect(header).toContain('ID#');
			expect(header).not.toContain('KB');
			expect(header).not.toContain('MB');
		});
	});

	describe('workflow version link', () => {
		const makeVersion = (overrides: Partial<WorkflowVersion> = {}): WorkflowVersion => ({
			versionId: faker.string.uuid(),
			workflowId: executionData.workflowId,
			name: null,
			description: null,
			authors: 'test',
			createdAt: '2025-10-10T10:24:00.000Z',
			updatedAt: '2025-10-10T10:24:00.000Z',
			nodes: [],
			connections: {},
			workflowPublishHistory: [],
			...overrides,
		});

		it('should not show when execution has no workflowVersionId', async () => {
			const { queryByTestId } = renderComponent({
				props: { execution: executionData },
			});

			await nextTick();

			expect(queryByTestId('execution-preview-version-link')).not.toBeInTheDocument();
		});

		it('should show with named version', async () => {
			const versionId = faker.string.uuid();

			const workflowHistoryStore = mockedStore(useWorkflowHistoryStore);
			workflowHistoryStore.getWorkflowVersion.mockResolvedValue(
				makeVersion({ versionId, name: 'My release v2' }),
			);

			const { findByTestId } = renderComponent({
				props: { execution: { ...executionData, workflowVersionId: versionId } },
			});

			const versionLink = await findByTestId('execution-preview-version-link');
			expect(versionLink).toBeInTheDocument();
			expect(versionLink.textContent?.trim()).toContain('My release v2');
			expect(versionLink.getAttribute('href')).toContain(
				`/workflow/${executionData.workflowId}/history/${versionId}`,
			);
		});

		it('should show with autosave label when version has no name', async () => {
			const versionId = faker.string.uuid();

			const workflowHistoryStore = mockedStore(useWorkflowHistoryStore);
			workflowHistoryStore.getWorkflowVersion.mockResolvedValue(makeVersion({ versionId }));

			const { findByTestId } = renderComponent({
				props: { execution: { ...executionData, workflowVersionId: versionId } },
			});

			const versionLink = await findByTestId('execution-preview-version-link');
			expect(versionLink).toBeInTheDocument();
			expect(versionLink.textContent?.trim()).toContain('Autosave');
			expect(versionLink.getAttribute('href')).toContain(
				`/workflow/${executionData.workflowId}/history/${versionId}`,
			);
		});

		it('should not apply stale async response when execution changes during fetch', async () => {
			const staleVersionId = faker.string.uuid();
			const freshVersionId = faker.string.uuid();

			const staleVersion = makeVersion({ versionId: staleVersionId, name: 'Stale version' });
			const freshVersion = makeVersion({
				versionId: freshVersionId,
				name: 'Fresh version',
				createdAt: '2025-10-11T10:24:00.000Z',
				updatedAt: '2025-10-11T10:24:00.000Z',
			});

			const deferred = Promise.withResolvers<WorkflowVersion>();

			const workflowHistoryStore = mockedStore(useWorkflowHistoryStore);
			// First call (stale) hangs, second call (fresh) resolves immediately
			workflowHistoryStore.getWorkflowVersion
				.mockReturnValueOnce(deferred.promise)
				.mockResolvedValueOnce(freshVersion);

			const { rerender, findByTestId } = renderComponent({
				props: { execution: { ...executionData, workflowVersionId: staleVersionId } },
			});

			// Switch to a different execution before the first fetch resolves
			await rerender({
				execution: { ...executionData, workflowVersionId: freshVersionId },
			});

			const versionLink = await findByTestId('execution-preview-version-link');
			expect(versionLink.textContent?.trim()).toContain('Fresh version');

			// Now resolve the stale request — it should NOT overwrite the fresh version
			deferred.resolve(staleVersion);
			await nextTick();
			await nextTick();

			expect(versionLink.textContent?.trim()).toContain('Fresh version');
			expect(versionLink.textContent?.trim()).not.toContain('Stale version');
		});

		it('should not show when version fetch fails', async () => {
			const versionId = faker.string.uuid();
			const workflowHistoryStore = mockedStore(useWorkflowHistoryStore);
			workflowHistoryStore.getWorkflowVersion.mockRejectedValue(new Error('Not found'));

			const { queryByTestId } = renderComponent({
				props: { execution: { ...executionData, workflowVersionId: versionId } },
			});

			await nextTick();
			// Wait for the async watch to settle
			await nextTick();

			expect(workflowHistoryStore.getWorkflowVersion).toHaveBeenCalledWith(
				executionData.workflowId,
				versionId,
			);
			expect(queryByTestId('execution-preview-version-link')).not.toBeInTheDocument();
		});
	});

	describe('redacted execution data', () => {
		const previewPath = `/workflow/${executionData.workflowId}/executions/${executionData.id}`;
		const debugPath = `/workflow/${executionData.workflowId}/debug/${executionData.id}`;

		// The store exposes `execution` as readonly, so state seeding does not work.
		// Run the real actions instead and fill it the way the preview does.
		const seedExecution = (redactionInfo?: {
			isRedacted: boolean;
			reason: string;
			canReveal: boolean;
		}) => {
			useExecutionDataStore(createExecutionDataId(executionData.id)).setExecution({
				id: executionData.id,
				data: { resultData: { runData: {} }, redactionInfo },
			} as unknown as IExecutionResponse);
		};

		beforeEach(async () => {
			createTestingPinia({
				initialState: {
					[STORES.SETTINGS]: {
						settings: {
							enterprise: {
								[EnterpriseEditionFeature.AdvancedExecutionFilters]: true,
								[EnterpriseEditionFeature.DebugInEditor]: true,
							},
						},
					},
				},
				stubActions: false,
			});

			// Keyed by the workflow id the renderer injects, so the real
			// getWorkflowById grants the update permission the button needs.
			useWorkflowsListStore().workflowsById['test-workflow-id'] = {
				scopes: ['workflow:update'],
			} as IWorkflowDb;

			await router.push(previewPath);
		});

		// The copy never names the reason: end-user credential data is unrevealable to
		// everyone but the executing user, so a permissions claim would be wrong there.
		test.each(['workflow_redaction_policy', 'dynamic_credentials'])(
			'should block the debug button and explain why for reason %s',
			async (reason) => {
				seedExecution({ isRedacted: true, reason, canReveal: false });

				const { getByTestId } = renderComponent({ props: { execution: executionData } });

				await userEvent.click(getByTestId('execution-debug-button'));
				expect(router.currentRoute.value.path).toBe(previewPath);

				const tooltip = getByTestId('execution-debug-button').closest('[data-tooltip-content]');
				expect(tooltip?.getAttribute('data-tooltip-disabled')).toBe('false');
				expect(tooltip?.getAttribute('data-tooltip-content')).toBe(
					'This execution data is redacted and cannot be revealed, so it cannot be pinned in the editor.',
				);
			},
		);

		it('should allow debugging when the data can be revealed', async () => {
			seedExecution({ isRedacted: true, reason: 'policy', canReveal: true });

			const { getByTestId } = renderComponent({ props: { execution: executionData } });

			expect(
				getByTestId('execution-debug-button')
					.closest('[data-tooltip-disabled]')
					?.getAttribute('data-tooltip-disabled'),
			).toBe('true');

			await userEvent.click(getByTestId('execution-debug-button'));

			expect(router.currentRoute.value.path).toBe(debugPath);
		});

		it('should allow debugging when the data is not redacted', async () => {
			seedExecution();

			const { getByTestId } = renderComponent({ props: { execution: executionData } });

			await userEvent.click(getByTestId('execution-debug-button'));

			expect(router.currentRoute.value.path).toBe(debugPath);
		});
	});

	describe('execution start timestamp time zone', () => {
		beforeEach(() => {
			vi.stubEnv('TZ', 'Europe/Berlin');
			vi.useFakeTimers({
				now: new Date('2026-10-27T12:00:00.000Z'),
				toFake: ['Date'],
			});
		});

		afterEach(() => {
			vi.useRealTimers();
			vi.unstubAllEnvs();
		});

		it('renders the execution header start time with the local time zone label and run duration', () => {
			const { getByTestId } = renderComponent({
				props: {
					execution: {
						...executionData,
						status: 'error',
						createdAt: new Date('2026-10-27T10:20:28.000Z'),
						startedAt: new Date('2026-10-27T10:20:28.000Z'),
						stoppedAt: new Date('2026-10-27T10:23:12.000Z'),
					},
				},
			});

			expect(getByTestId('execution-time').textContent?.trim()).toBe('Oct 27, 11:20:28 GMT+1');
			expect(getByTestId('execution-preview-label').textContent?.trim()).toBe('Error');
			expect(getByTestId('execution-preview-id').textContent).toContain('2m 44s');
		});
	});
	describe('fix actions', () => {
		const failedExecution = {
			...executionData,
			id: 'exec-1',
			workflowId: 'wf-1',
			workflowName: 'Invoice sync',
			status: 'error',
		} as ExecutionSummary;

		beforeEach(() => {
			clearSelfHealingStatusCache();
			setSelfHealingAvailability();
			assistantReady.value = true;
			startThread.mockClear();
			track.mockClear();
			getExecutionSelfHealingStatuses.mockReset().mockResolvedValue({});
			mockedStore(useWorkflowsListStore).getWorkflowById.mockReturnValue({
				homeProject: { id: 'proj-team' },
			} as IWorkflowDb);
		});

		it('replaces Fix with Assistant with View fix when a fix is ready', async () => {
			getExecutionSelfHealingStatuses.mockResolvedValue({
				'exec-1': {
					resultId: 'res-1',
					projectId: 'proj-1',
					workflowId: 'wf-1',
					outcome: 'fix_ready',
				},
			});
			await useSelfHealingStatus().fetchExecutionStatuses(['exec-1']);
			await router.push('/');
			const { getByTestId, queryByTestId } = renderComponent({
				props: { execution: failedExecution },
			});

			expect(queryByTestId('execution-preview-fix-with-assistant-button')).not.toBeInTheDocument();

			await userEvent.click(getByTestId('execution-preview-view-fix-button'));

			await waitFor(() =>
				expect(router.currentRoute.value.fullPath).toBe(
					'/inbox/assistant-results/res-1?projectId=proj-1&workflowId=wf-1',
				),
			);
			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
				{
					source: 'execution_preview_header',
					action: 'view_fix',
					project_id: 'proj-1',
					workflow_id: 'wf-1',
					execution_id: 'exec-1',
					result_id: 'res-1',
				},
			);
		});

		it('asks the Assistant to fix a failed execution that has no fix', async () => {
			await useSelfHealingStatus().fetchExecutionStatuses(['exec-1']);
			const { getByTestId, queryByTestId } = renderComponent({
				props: { execution: failedExecution },
			});

			expect(queryByTestId('execution-preview-view-fix-button')).not.toBeInTheDocument();

			await userEvent.click(getByTestId('execution-preview-fix-with-assistant-button'));

			await waitFor(() =>
				expect(startThread).toHaveBeenCalledWith(
					'proj-team',
					'The execution failed. Look into what went wrong and help me fix it.',
					{ kind: 'prefill', prefillType: 'handoff_execution_error' },
					{
						source: 'execution_preview',
						origin: 'internal',
						sourceContext: { workflowId: 'wf-1', executionId: 'exec-1' },
					},
					[{ type: 'workflow', id: 'wf-1', name: 'Invoice sync', executionId: 'exec-1' }],
				),
			);
		});

		it.each([
			['the execution succeeded', 'success', true],
			['the Assistant is not ready', 'error', false],
		] as const)('offers no fix action when %s', (_, status, ready) => {
			assistantReady.value = ready;
			const { queryByTestId } = renderComponent({
				props: { execution: { ...failedExecution, status } },
			});

			expect(queryByTestId('execution-preview-fix-with-assistant-button')).not.toBeInTheDocument();
			expect(queryByTestId('execution-preview-view-fix-button')).not.toBeInTheDocument();
		});
	});

	describe('agent run', () => {
		const previewPath = `/workflow/${executionData.workflowId}/executions/${executionData.id}`;

		const seedRunBy = (runBy?: ExecutionRunBy | null, mode: WorkflowExecuteMode = 'manual') => {
			useExecutionDataStore(createExecutionDataId(executionData.id)).setExecution({
				id: executionData.id,
				mode,
				data: { resultData: { runData: {} } },
				runBy,
			} as unknown as IExecutionResponse);
		};
		const seedAgentRun = (agent: ExecutionAgentRun) => seedRunBy({ kind: 'agent', agent });

		beforeEach(async () => {
			createTestingPinia({ stubActions: false });
			await router.push(previewPath);
		});

		it('links to the agent when the viewer can open it', () => {
			seedAgentRun({
				status: 'found',
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Support Agent',
				canOpen: true,
				personalisation: DEFAULT_AGENT_PERSONALISATION,
			});

			const { getByTestId } = renderComponent({ props: { execution: executionData } });

			const row = getByTestId('execution-preview-agent-run');
			expect(row).toHaveTextContent('Started by Support Agent');
			expect(within(row).getByRole('link', { name: 'Support Agent' })).toHaveAttribute(
				'href',
				'/projects/project-1/agents/agent-1',
			);
		});

		it('shows the agent name without a link when the viewer cannot open it', () => {
			seedAgentRun({
				status: 'found',
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Support Agent',
				canOpen: false,
				personalisation: DEFAULT_AGENT_PERSONALISATION,
			});

			const { getByTestId } = renderComponent({ props: { execution: executionData } });

			const row = getByTestId('execution-preview-agent-run');
			expect(row).toHaveTextContent('Started by Support Agent');
			expect(within(row).queryByRole('link')).not.toBeInTheDocument();
		});

		it('shows "Started by a deleted agent" when the agent no longer exists', () => {
			seedAgentRun({ status: 'deleted' });

			const { getByTestId } = renderComponent({ props: { execution: executionData } });

			const row = getByTestId('execution-preview-agent-run');
			expect(row).toHaveTextContent('Started by a deleted agent');
			expect(within(row).queryByRole('link')).not.toBeInTheDocument();
		});

		it.each([
			[
				'a found agent',
				{
					status: 'found' as const,
					agentId: 'agent-1',
					projectId: 'project-1',
					name: 'Support Agent',
					canOpen: false,
					personalisation: DEFAULT_AGENT_PERSONALISATION,
				},
				/Started by Support Agent for .*Alice Ng/,
			],
			[
				'a deleted agent',
				{ status: 'deleted' as const },
				'Started by a deleted agent for Alice Ng',
			],
		])('names the person who asked %s', (_case, agentRun, text) => {
			seedAgentRun({ ...agentRun, requestedBy: { name: 'Alice Ng' } });

			const { getByTestId } = renderComponent({ props: { execution: executionData } });

			expect(getByTestId('execution-preview-agent-run')).toHaveTextContent(text);
		});

		it('shows nothing for a manual execution with no recorded account', () => {
			seedRunBy(null, 'manual');

			const { queryByTestId } = renderComponent({ props: { execution: executionData } });

			expect(queryByTestId('execution-preview-agent-run')).not.toBeInTheDocument();
		});

		it('names the source when no account started the execution', () => {
			seedRunBy(null, 'webhook');

			const { getByTestId } = renderComponent({ props: { execution: executionData } });

			expect(getByTestId('execution-preview-agent-run')).toHaveTextContent('Started by a webhook');
		});

		it('names no source for an entry that another endpoint stored without runBy', () => {
			// For example the last successful run, which the editor loads when a workflow opens.
			seedRunBy(undefined, 'integrated');

			const { queryByTestId } = renderComponent({ props: { execution: executionData } });

			expect(queryByTestId('execution-preview-agent-run')).not.toBeInTheDocument();
		});

		it('shows the user from the execution, also when the list does not have it', () => {
			seedRunBy({ kind: 'user', firstName: 'Ada', lastName: 'Lovelace' });

			const { getByTestId } = renderComponent({ props: { execution: executionData } });

			const row = getByTestId('execution-preview-agent-run');
			expect(row).toHaveTextContent(/^Started by /);
			expect(within(row).getByText('Ada Lovelace')).toBeInTheDocument();
		});

		it('reads who started the execution from the execution, not from the list entry', () => {
			seedRunBy({ kind: 'agent', agent: { status: 'deleted' } });

			const { getByTestId } = renderComponent({
				props: {
					execution: {
						...executionData,
						runBy: { kind: 'user', firstName: 'Ada', lastName: 'Lovelace' },
					} as typeof executionData,
				},
			});

			expect(getByTestId('execution-preview-agent-run')).toHaveTextContent(
				'Started by a deleted agent',
			);
		});
	});
});
