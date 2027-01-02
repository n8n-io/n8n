import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import { ref, shallowRef, nextTick } from 'vue';
import { setActivePinia } from 'pinia';
import { flushPromises } from '@vue/test-utils';
import WorkflowProductionChecklist from '@/app/components/WorkflowProductionChecklist.vue';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { useEvaluationStore } from '@/features/ai/evaluation.ee/evaluation.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { actionTypes, useWorkflowSettingsCache } from '@/app/composables/useWorkflowsCache';
import { useUIStore } from '@/app/stores/ui.store';
import { useMessage } from '@/app/composables/useMessage';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useRouter } from 'vue-router';
import type { IWorkflowDb } from '@/Interface';
import type { SourceControlPreferences } from '@/features/integrations/sourceControl.ee/sourceControl.types';
import {
	WORKFLOW_SETTINGS_MODAL_KEY,
	WORKFLOW_ACTIVE_MODAL_KEY,
	MODAL_CONFIRM,
	ERROR_WORKFLOW_DOCS_URL,
	TIME_SAVED_DOCS_URL,
	EVALUATIONS_DOCS_URL,
	ERROR_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
} from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { INodeTypeDescription } from 'n8n-workflow';
import { createTestNode } from '@/__tests__/mocks';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { MCP_DOCS_PAGE_URL, MCP_SETTINGS_VIEW } from '@n8n/frontend-module-mcp';
import type { ChecklistCreditsItem } from '@/experiments/gatewayCreditsTopUpNudges/composables/useProductionChecklistCreditsItem';

const gatewayCreditsItemMock = ref<ChecklistCreditsItem | null>(null);
let gatewayCreditsWorkflowMock:
	| { workflowId: () => string | undefined; nodes: () => unknown[]; isPublished: () => boolean }
	| undefined;
vi.mock(
	'@/experiments/gatewayCreditsTopUpNudges/composables/useProductionChecklistCreditsItem',
	() => ({
		useProductionChecklistCreditsItem: (workflow: typeof gatewayCreditsWorkflowMock) => {
			gatewayCreditsWorkflowMock = workflow;
			return { item: gatewayCreditsItemMock };
		},
	}),
);
const openTopUpMock = vi.fn();
vi.mock('@/app/composables/useAiGatewayTopUp', () => ({
	useAiGatewayTopUp: () => ({ openTopUp: openTopUpMock }),
}));

vi.mock('vue-router', async (importOriginal) => {
	const actual = await importOriginal<typeof import('vue-router')>();
	return {
		...actual,
		useRouter: vi.fn(),
	};
});

vi.mock('@/app/composables/useWorkflowsCache', async (importOriginal) => ({
	actionTypes: (await importOriginal<typeof import('@/app/composables/useWorkflowsCache')>())
		.actionTypes,
	useWorkflowSettingsCache: vi.fn(),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: vi.fn(),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: vi.fn(),
}));

const mockEvaluationSetOutputsNodeExist = ref(false);
vi.mock('@/features/ai/evaluation.ee/composables/useWorkflowEvaluationState', () => ({
	useWorkflowEvaluationState: () => ({
		evaluationTriggerExists: ref(false),
		evaluationSetMetricsNodeExist: ref(false),
		evaluationSetOutputsNodeExist: mockEvaluationSetOutputsNodeExist,
		metricSourceByKey: ref({}),
	}),
}));

vi.mock('@n8n/i18n', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/i18n')>();
	return {
		...actual,
		useI18n: () => ({
			baseText: (key: string) => key,
		}),
		i18n: {
			...actual.i18n,
			baseText: (key: string) => key,
		},
	};
});

const mockWorkflow: IWorkflowDb = {
	id: 'test-workflow-id',
	name: 'Test Workflow',
	active: true,
	activeVersionId: 'v1',
	nodes: [],
	settings: {
		executionOrder: 'v1',
	},
	connections: {},
	versionId: '1',
	createdAt: Date.now(),
	updatedAt: Date.now(),
	isArchived: false,
};

const mockAINodeType: Partial<INodeTypeDescription> = {
	codex: {
		categories: ['AI'],
	},
};

const mockNonAINodeType: Partial<INodeTypeDescription> = {
	codex: {
		categories: ['Core Nodes'],
	},
};

// eslint-disable-next-line
let mockN8nSuggestedActionsProps: Record<string, any> = {};
// eslint-disable-next-line
let mockN8nSuggestedActionsEmits: Record<string, any> = {};

const mockN8nSuggestedActions = {
	name: 'N8nSuggestedActions',
	props: ['actions', 'ignoreAllLabel', 'popoverAlignment', 'open', 'title', 'notice'],
	emits: ['action-click', 'ignore-click', 'ignore-all', 'update:open'],
	// eslint-disable-next-line
	setup(props: any, { emit }: any) {
		// Store props in the outer variable
		mockN8nSuggestedActionsProps = props;

		// Store emit functions
		mockN8nSuggestedActionsEmits = {
			'action-click': (id: string) => emit('action-click', id),
			'ignore-click': (id: string) => emit('ignore-click', id),
			'ignore-all': () => emit('ignore-all'),
			'update:open': (open: boolean) => emit('update:open', open),
		};

		return { props };
	},
	template: '<div data-test-id="n8n-suggested-actions-stub" />',
};

const workflowDocumentStoreRef = shallowRef<ReturnType<typeof useWorkflowDocumentStore> | null>(
	null,
);

const renderComponent = createComponentRenderer(WorkflowProductionChecklist, {
	global: {
		provide: {
			[WorkflowDocumentStoreKey as symbol]: workflowDocumentStoreRef,
		},
		stubs: {
			N8nSuggestedActions: mockN8nSuggestedActions,
		},
	},
});

describe('WorkflowProductionChecklist', () => {
	let router: ReturnType<typeof useRouter>;
	let workflowsCache: ReturnType<typeof useWorkflowSettingsCache>;
	let message: ReturnType<typeof useMessage>;
	let telemetry: ReturnType<typeof useTelemetry>;
	let evaluationStore: ReturnType<typeof useEvaluationStore>;
	let nodeTypesStore: ReturnType<typeof useNodeTypesStore>;
	let uiStore: ReturnType<typeof useUIStore>;
	let sourceControlStore: ReturnType<typeof useSourceControlStore>;
	let settingsStore: ReturnType<typeof useSettingsStore>;
	let usersStore: ReturnType<typeof useUsersStore>;

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		const workflowDocumentStore = useWorkflowDocumentStore(
			createWorkflowDocumentId(mockWorkflow.id),
		);
		workflowDocumentStore.setActiveState({ activeVersionId: 'v1', activeVersion: null });
		workflowDocumentStore.setSettings(mockWorkflow.settings ?? { executionOrder: 'v1' });
		workflowDocumentStoreRef.value = workflowDocumentStore;

		router = {
			push: vi.fn(),
		} as unknown as ReturnType<typeof useRouter>;
		(useRouter as ReturnType<typeof vi.fn>).mockReturnValue(router);

		workflowsCache = {
			isCacheLoading: ref(false),
			getMergedWorkflowSettings: vi.fn().mockResolvedValue({
				suggestedActions: {},
			}),
			getWorkflowSettings: vi.fn().mockResolvedValue({}),
			ignoreSuggestedAction: vi.fn().mockResolvedValue(undefined),
			ignoreAllSuggestedActionsForAllWorkflows: vi.fn().mockResolvedValue(undefined),
			updateFirstActivatedAt: vi.fn().mockResolvedValue(undefined),
		} as unknown as ReturnType<typeof useWorkflowSettingsCache>;
		(useWorkflowSettingsCache as ReturnType<typeof vi.fn>).mockReturnValue(workflowsCache);

		message = {
			confirm: vi.fn().mockResolvedValue(MODAL_CONFIRM),
		} as unknown as ReturnType<typeof useMessage>;
		(useMessage as ReturnType<typeof vi.fn>).mockReturnValue(message);

		telemetry = {
			track: vi.fn(),
		} as unknown as ReturnType<typeof useTelemetry>;
		(useTelemetry as ReturnType<typeof vi.fn>).mockReturnValue(telemetry);
	});

	afterEach(() => {
		vi.clearAllMocks();
		mockN8nSuggestedActionsProps = {};
		mockN8nSuggestedActionsEmits = {};
		mockEvaluationSetOutputsNodeExist.value = false;
		gatewayCreditsItemMock.value = null;
	});

	describe('Gateway credits action', () => {
		const creditsItem = {
			title: 'Turn on auto top-up',
			description: 'About 40 runs of this automation left.',
			actionLabel: 'Set auto top-up',
			variant: 'warning' as const,
			completed: false,
		};

		it('lists the credits action first and opens the top-up flow', async () => {
			gatewayCreditsItemMock.value = creditsItem;

			renderComponent({ pinia: createTestingPinia() });
			await vi.waitFor(() =>
				expect(mockN8nSuggestedActionsProps.actions?.length).toBeGreaterThan(0),
			);

			expect(mockN8nSuggestedActionsProps.actions[0]).toEqual({
				id: 'gatewayCredits',
				...creditsItem,
			});

			// The item reads the open workflow.
			expect(gatewayCreditsWorkflowMock?.isPublished()).toBe(true);
			expect(gatewayCreditsWorkflowMock?.workflowId()).toBe(
				workflowDocumentStoreRef.value?.workflowId,
			);
			expect(gatewayCreditsWorkflowMock?.nodes()).toEqual(workflowDocumentStoreRef.value?.allNodes);

			expect(openTopUpMock).not.toHaveBeenCalled();
			mockN8nSuggestedActionsEmits['action-click']('gatewayCredits');
			await nextTick();
			expect(openTopUpMock).toHaveBeenCalledWith({ source: 'production_checklist' });
		});

		it('hides the credits action when the user ignored it', async () => {
			gatewayCreditsItemMock.value = creditsItem;
			vi.mocked(workflowsCache.getMergedWorkflowSettings).mockResolvedValue({
				suggestedActions: { gatewayCredits: { ignored: true } },
			});

			renderComponent({ pinia: createTestingPinia() });
			await vi.waitFor(() => expect(workflowsCache.getMergedWorkflowSettings).toHaveBeenCalled());
			await nextTick();

			const ids = (mockN8nSuggestedActionsProps.actions ?? []).map(({ id }: { id: string }) => id);
			expect(ids).not.toContain('gatewayCredits');
		});

		it('hides the checklist when the user ignored all items before the credits action existed', async () => {
			gatewayCreditsItemMock.value = creditsItem;
			const olderTypes = actionTypes.filter((type) => type !== 'gatewayCredits');
			vi.mocked(workflowsCache.getMergedWorkflowSettings).mockResolvedValue({
				suggestedActions: Object.fromEntries(olderTypes.map((type) => [type, { ignored: true }])),
			});

			const { container } = renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() =>
				expect(
					container.querySelector('[data-test-id="n8n-suggested-actions-stub"]'),
				).not.toBeInTheDocument(),
			);
		});
	});

	describe('Action visibility', () => {
		it('should not render when workflow is inactive', () => {
			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			const { container } = renderComponent({ pinia: createTestingPinia() });

			expect(
				container.querySelector('[data-test-id="n8n-suggested-actions-stub"]'),
			).not.toBeInTheDocument();
		});

		it('should not render when cache is loading', () => {
			workflowsCache.isCacheLoading.value = true;

			const { container } = renderComponent({ pinia: createTestingPinia() });

			expect(
				container.querySelector('[data-test-id="n8n-suggested-actions-stub"]'),
			).not.toBeInTheDocument();
		});

		it('should show evaluations action when AI node exists and evaluations are enabled', async () => {
			const pinia = createTestingPinia();
			evaluationStore = useEvaluationStore(pinia);
			nodeTypesStore = useNodeTypesStore(pinia);

			vi.spyOn(evaluationStore, 'isEvaluationEnabled', 'get').mockReturnValue(true);
			mockEvaluationSetOutputsNodeExist.value = false;
			// @ts-expect-error - mocking readonly property
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(mockAINodeType as INodeTypeDescription);

			workflowDocumentStoreRef.value?.setNodes([
				createTestNode({ type: 'ai-node', typeVersion: 1 }),
			]);

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toEqual([
					{
						id: 'errorWorkflow',
						title: 'workflowProductionChecklist.errorWorkflow.title',
						description: 'workflowProductionChecklist.errorWorkflow.description',
						moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
						completed: false,
					},
					{
						id: 'evaluations',
						title: 'workflowProductionChecklist.evaluations.title',
						description: 'workflowProductionChecklist.evaluations.description',
						moreInfoLink: EVALUATIONS_DOCS_URL,
						completed: false,
					},
					{
						id: 'timeSaved',
						title: 'workflowProductionChecklist.timeSaved.title',
						description: 'workflowProductionChecklist.timeSaved.description',
						moreInfoLink: TIME_SAVED_DOCS_URL,
						completed: false,
					},
				]);
			});
		});

		it('should not show evaluations action when no AI node exists', async () => {
			const pinia = createTestingPinia();
			evaluationStore = useEvaluationStore(pinia);
			nodeTypesStore = useNodeTypesStore(pinia);

			vi.spyOn(evaluationStore, 'isEvaluationEnabled', 'get').mockReturnValue(true);
			// @ts-expect-error - mocking readonly property
			nodeTypesStore.getNodeType = vi
				.fn()
				.mockReturnValue(mockNonAINodeType as INodeTypeDescription);

			workflowDocumentStoreRef.value?.setNodes([
				createTestNode({ type: 'regular-node', typeVersion: 1 }),
			]);

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toEqual([
					{
						id: 'errorWorkflow',
						title: 'workflowProductionChecklist.errorWorkflow.title',
						description: 'workflowProductionChecklist.errorWorkflow.description',
						moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
						completed: false,
					},
					{
						id: 'timeSaved',
						title: 'workflowProductionChecklist.timeSaved.title',
						description: 'workflowProductionChecklist.timeSaved.description',
						moreInfoLink: TIME_SAVED_DOCS_URL,
						completed: false,
					},
				]);
			});
		});

		it('should show error workflow action and time saved when not ignored', async () => {
			renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toEqual([
					{
						id: 'errorWorkflow',
						title: 'workflowProductionChecklist.errorWorkflow.title',
						description: 'workflowProductionChecklist.errorWorkflow.description',
						moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
						completed: false,
					},
					{
						id: 'timeSaved',
						title: 'workflowProductionChecklist.timeSaved.title',
						description: 'workflowProductionChecklist.timeSaved.description',
						moreInfoLink: TIME_SAVED_DOCS_URL,
						completed: false,
					},
				]);
				expect(mockN8nSuggestedActionsProps.popoverAlignment).toBe('start');
			});
		});

		it('should hide actions that are ignored', async () => {
			workflowsCache.getMergedWorkflowSettings = vi.fn().mockResolvedValue({
				suggestedActions: {
					errorWorkflow: { ignored: true },
					timeSaved: { ignored: true },
				},
			});

			const { container } = renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(
					container.querySelector('[data-test-id="n8n-suggested-actions-stub"]'),
				).not.toBeInTheDocument();
			});
		});

		it('should hide time saved when workflow contains an enabled Error Trigger node', async () => {
			workflowDocumentStoreRef.value?.setNodes([
				createTestNode({
					type: ERROR_TRIGGER_NODE_TYPE,
					typeVersion: 1,
				}),
			]);

			renderComponent({ pinia: createTestingPinia() });

			await flushPromises();

			expect(mockN8nSuggestedActionsProps.actions ?? []).not.toContainEqual(
				expect.objectContaining({ id: 'errorWorkflow' }),
			);
			expect(mockN8nSuggestedActionsProps.actions ?? []).not.toContainEqual(
				expect.objectContaining({ id: 'timeSaved' }),
			);
		});

		it('should hide time saved when workflow contains an enabled Execute Workflow Trigger node', async () => {
			workflowDocumentStoreRef.value?.setNodes([
				createTestNode({
					type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
					typeVersion: 1,
				}),
			]);

			renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toContainEqual(
					expect.objectContaining({ id: 'errorWorkflow' }),
				);

				expect(mockN8nSuggestedActionsProps.actions).not.toContainEqual(
					expect.objectContaining({ id: 'timeSaved' }),
				);
			});
		});

		it('should show error workflow action when workflow contains a disabled Error Trigger node', async () => {
			workflowDocumentStoreRef.value?.setNodes([
				createTestNode({ type: ERROR_TRIGGER_NODE_TYPE, typeVersion: 1, disabled: true }),
			]);

			renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toEqual([
					{
						id: 'errorWorkflow',
						title: 'workflowProductionChecklist.errorWorkflow.title',
						description: 'workflowProductionChecklist.errorWorkflow.description',
						moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
						completed: false,
					},
					{
						id: 'timeSaved',
						title: 'workflowProductionChecklist.timeSaved.title',
						description: 'workflowProductionChecklist.timeSaved.description',
						moreInfoLink: TIME_SAVED_DOCS_URL,
						completed: false,
					},
				]);
			});
		});
	});

	describe('Action interactions', () => {
		it('should navigate to evaluations when evaluations action is clicked', async () => {
			const pinia = createTestingPinia();
			evaluationStore = useEvaluationStore(pinia);
			nodeTypesStore = useNodeTypesStore(pinia);

			vi.spyOn(evaluationStore, 'isEvaluationEnabled', 'get').mockReturnValue(true);
			// @ts-expect-error - mocking readonly property
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(mockAINodeType as INodeTypeDescription);

			workflowDocumentStoreRef.value?.setNodes([
				createTestNode({ type: 'ai-node', typeVersion: 1 }),
			]);

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
			});

			mockN8nSuggestedActionsEmits['action-click']('evaluations');

			await vi.waitFor(() => {
				expect(router.push).toHaveBeenCalledWith({
					name: VIEWS.EVALUATION_EDIT,
					params: { workflowId: mockWorkflow.id },
				});
			});
		});

		it('should open workflow settings modal when error workflow action is clicked', async () => {
			const pinia = createTestingPinia();
			uiStore = useUIStore(pinia);
			const openModalSpy = vi.spyOn(uiStore, 'openModal');

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
			});

			mockN8nSuggestedActionsEmits['action-click']('errorWorkflow');

			await vi.waitFor(() => {
				expect(openModalSpy).toHaveBeenCalledWith(WORKFLOW_SETTINGS_MODAL_KEY);
			});
		});

		it('should open workflow settings modal when time saved action is clicked', async () => {
			const pinia = createTestingPinia();
			uiStore = useUIStore(pinia);
			const openModalSpy = vi.spyOn(uiStore, 'openModal');

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
			});

			mockN8nSuggestedActionsEmits['action-click']('timeSaved');

			await vi.waitFor(() => {
				expect(openModalSpy).toHaveBeenCalledWith(WORKFLOW_SETTINGS_MODAL_KEY);
			});
		});

		it('should ignore specific action when ignore is clicked', async () => {
			renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
			});

			mockN8nSuggestedActionsEmits['ignore-click']('errorWorkflow');

			await vi.waitFor(() => {
				expect(workflowsCache.ignoreSuggestedAction).toHaveBeenCalledWith(
					mockWorkflow.id,
					'errorWorkflow',
				);
				expect(telemetry.track).toHaveBeenCalledWith('user clicked ignore suggested action', {
					actionId: 'errorWorkflow',
				});
			});
		});

		it('should ignore all actions after confirmation', async () => {
			renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
				expect(mockN8nSuggestedActionsProps.ignoreAllLabel).toBe(
					'workflowProductionChecklist.turnOffWorkflowSuggestions',
				);
			});

			mockN8nSuggestedActionsEmits['ignore-all']();

			await vi.waitFor(() => {
				expect(message.confirm).toHaveBeenCalled();
				// Includes the actions that this workflow does not show
				expect(workflowsCache.ignoreAllSuggestedActionsForAllWorkflows).toHaveBeenCalledWith([
					'evaluations',
					'errorWorkflow',
					'timeSaved',
					'workflow-mcp-access',
					'instance-mcp-access',
					'gatewayCredits',
				]);
				expect(telemetry.track).toHaveBeenCalledWith(
					'user clicked ignore suggested actions for all workflows',
				);
			});
		});

		it('should not ignore all actions if confirmation is cancelled', async () => {
			message.confirm = vi.fn().mockResolvedValue('cancel');

			renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
			});

			mockN8nSuggestedActionsEmits['ignore-all']();

			await vi.waitFor(() => {
				expect(message.confirm).toHaveBeenCalled();
				expect(workflowsCache.ignoreAllSuggestedActionsForAllWorkflows).not.toHaveBeenCalled();
				expect(telemetry.track).not.toHaveBeenCalledWith(
					'user clicked ignore suggested actions for all workflows',
				);
			});
		});
	});

	describe('Popover behavior', () => {
		it('should track when popover is opened via update:open event', async () => {
			renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
			});

			mockN8nSuggestedActionsEmits['update:open'](true);

			await vi.waitFor(() => {
				expect(telemetry.track).toHaveBeenCalledWith('user opened suggested actions checklist');
			});
		});

		it('should open popover automatically on first workflow activation', async () => {
			workflowsCache.getWorkflowSettings = vi.fn().mockResolvedValue({
				suggestedActions: {},
				firstActivatedAt: undefined,
			});

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			renderComponent({ pinia: createTestingPinia() });

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: 'v1',
				activeVersion: null,
			});

			await vi.waitFor(() => {
				expect(workflowsCache.updateFirstActivatedAt).toHaveBeenCalledWith(mockWorkflow.id);
			});

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.open).toBe(true);
			});
		});

		it('should not open popover or record first activation when auto-open is disabled', async () => {
			workflowsCache.getWorkflowSettings = vi.fn().mockResolvedValue({
				suggestedActions: {},
				firstActivatedAt: undefined,
			});

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			renderComponent({ pinia: createTestingPinia(), props: { disableAutoOpen: true } });
			await flushPromises();

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: 'v1',
				activeVersion: null,
			});
			await flushPromises();
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(mockN8nSuggestedActionsProps.open).toBe(false);
			expect(workflowsCache.getWorkflowSettings).not.toHaveBeenCalled();
			expect(workflowsCache.updateFirstActivatedAt).not.toHaveBeenCalled();
		});

		it('should open popover when auto-open is enabled after an activation while it was disabled', async () => {
			workflowsCache.getWorkflowSettings = vi.fn().mockResolvedValue({
				suggestedActions: {},
				firstActivatedAt: undefined,
			});

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			const { rerender } = renderComponent({
				pinia: createTestingPinia(),
				props: { disableAutoOpen: true },
			});
			await flushPromises();

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: 'v1',
				activeVersion: null,
			});
			await flushPromises();

			expect(workflowsCache.updateFirstActivatedAt).not.toHaveBeenCalled();

			await rerender({ disableAutoOpen: false });

			await vi.waitFor(() => {
				expect(workflowsCache.updateFirstActivatedAt).toHaveBeenCalledWith(mockWorkflow.id);
			});

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.open).toBe(true);
			});
		});

		it('should not open popover when auto-open is enabled without an activation while it was disabled', async () => {
			workflowsCache.getWorkflowSettings = vi.fn().mockResolvedValue({
				suggestedActions: {},
				firstActivatedAt: undefined,
			});

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			const { rerender } = renderComponent({
				pinia: createTestingPinia(),
				props: { disableAutoOpen: true },
			});
			await flushPromises();

			await rerender({ disableAutoOpen: false });
			await flushPromises();
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(mockN8nSuggestedActionsProps.open).not.toBe(true);
			expect(workflowsCache.updateFirstActivatedAt).not.toHaveBeenCalled();
		});

		it('should defer the activation when auto-open is disabled while settings load', async () => {
			let resolveSettings: (settings: object) => void = () => {};
			workflowsCache.getWorkflowSettings = vi
				.fn()
				.mockReturnValueOnce(
					new Promise((resolve) => {
						resolveSettings = resolve;
					}),
				)
				.mockResolvedValue({ firstActivatedAt: undefined });

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			const { rerender } = renderComponent({ pinia: createTestingPinia() });
			await flushPromises();

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: 'v1',
				activeVersion: null,
			});
			await flushPromises();
			expect(workflowsCache.getWorkflowSettings).toHaveBeenCalledTimes(1);

			await rerender({ disableAutoOpen: true });
			resolveSettings({ firstActivatedAt: undefined });
			await flushPromises();
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(mockN8nSuggestedActionsProps.open).not.toBe(true);
			expect(workflowsCache.updateFirstActivatedAt).not.toHaveBeenCalled();

			await rerender({ disableAutoOpen: false });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.open).toBe(true);
			});
			expect(workflowsCache.updateFirstActivatedAt).toHaveBeenCalledWith(mockWorkflow.id);
		});

		it('should defer the activation when auto-open is disabled before an open modal closes', async () => {
			workflowsCache.getWorkflowSettings = vi.fn().mockResolvedValue({
				firstActivatedAt: undefined,
			});

			const pinia = createTestingPinia();
			uiStore = useUIStore(pinia);
			// @ts-expect-error - mocking readonly property
			uiStore.isAnyModalOpen = true;

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			const { rerender } = renderComponent({ pinia });
			await flushPromises();

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: 'v1',
				activeVersion: null,
			});
			await flushPromises();

			await rerender({ disableAutoOpen: true });
			// @ts-expect-error - mocking readonly property
			uiStore.isAnyModalOpen = false;
			await flushPromises();
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(mockN8nSuggestedActionsProps.open).not.toBe(true);
			expect(workflowsCache.updateFirstActivatedAt).not.toHaveBeenCalled();

			await rerender({ disableAutoOpen: false });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.open).toBe(true);
			});
			expect(workflowsCache.updateFirstActivatedAt).toHaveBeenCalledWith(mockWorkflow.id);
		});

		it('should record the first activation only when the popover opens after a modal closes', async () => {
			workflowsCache.getWorkflowSettings = vi.fn().mockResolvedValue({
				firstActivatedAt: undefined,
			});

			const pinia = createTestingPinia();
			uiStore = useUIStore(pinia);
			// @ts-expect-error - mocking readonly property
			uiStore.isAnyModalOpen = true;

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			renderComponent({ pinia });
			await flushPromises();

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: 'v1',
				activeVersion: null,
			});
			await flushPromises();

			expect(mockN8nSuggestedActionsProps.open).not.toBe(true);
			expect(workflowsCache.updateFirstActivatedAt).not.toHaveBeenCalled();

			// @ts-expect-error - mocking readonly property
			uiStore.isAnyModalOpen = false;

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.open).toBe(true);
			});
			expect(workflowsCache.updateFirstActivatedAt).toHaveBeenCalledWith(mockWorkflow.id);
		});

		it('should not open popover automatically if workflow was previously activated', async () => {
			workflowsCache.getWorkflowSettings = vi.fn().mockResolvedValue({
				suggestedActions: {},
				firstActivatedAt: '2024-01-01',
			});

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			renderComponent({ pinia: createTestingPinia() });

			await flushPromises();

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: 'v1',
				activeVersion: null,
			});

			await vi.waitFor(() => {
				expect(workflowsCache.updateFirstActivatedAt).toHaveBeenCalledWith(mockWorkflow.id);
			});
			expect(mockN8nSuggestedActionsProps.open).toBe(false);
		});

		it('should not open popover if workflow was previously activated and becomes active before settings load', async () => {
			// Keep the mount-time settings read pending, as on a slow page load
			workflowsCache.getMergedWorkflowSettings = vi.fn().mockReturnValue(new Promise(() => {}));
			workflowsCache.getWorkflowSettings = vi.fn().mockResolvedValue({
				firstActivatedAt: '2024-01-01',
			});

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			renderComponent({ pinia: createTestingPinia() });

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: 'v1',
				activeVersion: null,
			});

			await vi.waitFor(() => {
				expect(workflowsCache.updateFirstActivatedAt).toHaveBeenCalledWith(mockWorkflow.id);
			});
			await flushPromises();

			expect(mockN8nSuggestedActionsProps.open).not.toBe(true);
		});

		it('should not open popover when activation modal is active', async () => {
			workflowsCache.getWorkflowSettings = vi.fn().mockResolvedValue({
				suggestedActions: {},
				firstActivatedAt: undefined,
			});

			const pinia = createTestingPinia();
			uiStore = useUIStore(pinia);

			Object.defineProperty(uiStore, 'isModalActiveById', {
				value: {
					[WORKFLOW_ACTIVE_MODAL_KEY]: true,
				},
				writable: true,
			});

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: null,
				activeVersion: null,
			});

			renderComponent({ pinia });

			await flushPromises();

			workflowDocumentStoreRef.value?.setActiveState({
				activeVersionId: 'v1',
				activeVersion: null,
			});
			await nextTick();

			await vi.waitFor(() => {
				expect(workflowsCache.updateFirstActivatedAt).toHaveBeenCalledWith(mockWorkflow.id);
			});

			expect(mockN8nSuggestedActionsProps.open).toBe(false);
		});

		it('should prevent opening popover when activation modal is active', async () => {
			const pinia = createTestingPinia();
			uiStore = useUIStore(pinia);

			Object.defineProperty(uiStore, 'isModalActiveById', {
				value: {
					[WORKFLOW_ACTIVE_MODAL_KEY]: true,
				},
				writable: true,
			});

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
			});

			mockN8nSuggestedActionsEmits['update:open'](true);

			expect(mockN8nSuggestedActionsProps.open).toBe(false);
		});

		// ADO-4969: with the publication service, activeVersionId is set as soon as
		// the publish request returns, but trigger registration can still fail. The
		// checklist must only auto-open once the lifecycle confirms the publication.
		describe('with the publication service enabled', () => {
			function renderWithPublicationService() {
				const pinia = createTestingPinia();
				settingsStore = useSettingsStore(pinia);
				vi.spyOn(settingsStore, 'isWorkflowPublicationServiceEnabled', 'get').mockReturnValue(true);

				workflowsCache.getWorkflowSettings = vi.fn().mockResolvedValue({
					suggestedActions: {},
					firstActivatedAt: undefined,
				});

				workflowDocumentStoreRef.value?.setActiveState({
					activeVersionId: null,
					activeVersion: null,
				});
				workflowDocumentStoreRef.value?.setPublicationStatus({ status: 'idle' });

				return renderComponent({ pinia });
			}

			function publishOptimistically() {
				// What publishWorkflow does when the publish request returns, before
				// the real outcome is known.
				workflowDocumentStoreRef.value?.setActiveState({
					activeVersionId: 'v1',
					activeVersion: null,
				});
				workflowDocumentStoreRef.value?.setPublicationStatus({ status: 'publishing' });
			}

			it('should not open popover or record first activation while still publishing', async () => {
				renderWithPublicationService();
				await flushPromises();

				publishOptimistically();
				await flushPromises();

				expect(mockN8nSuggestedActionsProps.open).toBe(false);
				expect(workflowsCache.updateFirstActivatedAt).not.toHaveBeenCalled();
			});

			it('should not open popover or record first activation when the publication fails', async () => {
				renderWithPublicationService();
				await flushPromises();

				publishOptimistically();
				await flushPromises();

				workflowDocumentStoreRef.value?.setPublicationStatus({
					status: 'failed',
					failures: [{ nodeId: 'n1', nodeName: 'Github Trigger', errorMessage: 'boom' }],
				});
				await flushPromises();

				expect(mockN8nSuggestedActionsProps.open).toBe(false);
				expect(workflowsCache.updateFirstActivatedAt).not.toHaveBeenCalled();
			});

			it('counts the workflow as published for the credits item once the publication is confirmed', async () => {
				renderWithPublicationService();
				await flushPromises();

				publishOptimistically();
				expect(gatewayCreditsWorkflowMock?.isPublished()).toBe(false);

				workflowDocumentStoreRef.value?.setPublicationStatus({ status: 'published' });
				expect(gatewayCreditsWorkflowMock?.isPublished()).toBe(true);
			});

			it('should open popover once the publication is confirmed', async () => {
				renderWithPublicationService();
				await flushPromises();

				publishOptimistically();
				await flushPromises();
				expect(mockN8nSuggestedActionsProps.open).toBe(false);

				workflowDocumentStoreRef.value?.setPublicationStatus({ status: 'published' });

				await vi.waitFor(() => {
					expect(workflowsCache.updateFirstActivatedAt).toHaveBeenCalledWith(mockWorkflow.id);
				});
				await vi.waitFor(() => {
					expect(mockN8nSuggestedActionsProps.open).toBe(true);
				});
			});

			it('should open popover on the first publication that succeeds after a failed one', async () => {
				renderWithPublicationService();
				await flushPromises();

				publishOptimistically();
				workflowDocumentStoreRef.value?.setPublicationStatus({
					status: 'failed',
					failures: [],
				});
				await flushPromises();
				expect(mockN8nSuggestedActionsProps.open).toBe(false);

				// User retries and this time registration succeeds
				workflowDocumentStoreRef.value?.setPublicationStatus({ status: 'publishing' });
				await flushPromises();
				workflowDocumentStoreRef.value?.setPublicationStatus({ status: 'published' });

				await vi.waitFor(() => {
					expect(mockN8nSuggestedActionsProps.open).toBe(true);
				});
				expect(workflowsCache.updateFirstActivatedAt).toHaveBeenCalledWith(mockWorkflow.id);
			});
		});
	});

	describe('Completion states', () => {
		it('should mark evaluations as completed when evaluation set outputs node exists', async () => {
			const pinia = createTestingPinia();
			evaluationStore = useEvaluationStore(pinia);
			nodeTypesStore = useNodeTypesStore(pinia);

			vi.spyOn(evaluationStore, 'isEvaluationEnabled', 'get').mockReturnValue(true);
			mockEvaluationSetOutputsNodeExist.value = true;
			// @ts-expect-error - mocking readonly property
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(mockAINodeType as INodeTypeDescription);

			workflowDocumentStoreRef.value?.setNodes([
				createTestNode({ type: 'ai-node', typeVersion: 1 }),
			]);

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toEqual([
					{
						id: 'errorWorkflow',
						title: 'workflowProductionChecklist.errorWorkflow.title',
						description: 'workflowProductionChecklist.errorWorkflow.description',
						moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
						completed: false,
					},
					{
						id: 'evaluations',
						title: 'workflowProductionChecklist.evaluations.title',
						description: 'workflowProductionChecklist.evaluations.description',
						moreInfoLink: EVALUATIONS_DOCS_URL,
						completed: true,
					},
					{
						id: 'timeSaved',
						title: 'workflowProductionChecklist.timeSaved.title',
						description: 'workflowProductionChecklist.timeSaved.description',
						moreInfoLink: TIME_SAVED_DOCS_URL,
						completed: false,
					},
				]);
			});
		});

		it('should mark error workflow as completed when error workflow is set', async () => {
			workflowDocumentStoreRef.value?.setSettings({
				executionOrder: 'v1',
				errorWorkflow: 'error-workflow-id',
			});

			renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toEqual([
					{
						id: 'errorWorkflow',
						title: 'workflowProductionChecklist.errorWorkflow.title',
						description: 'workflowProductionChecklist.errorWorkflow.description',
						moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
						completed: true,
					},
					{
						id: 'timeSaved',
						title: 'workflowProductionChecklist.timeSaved.title',
						description: 'workflowProductionChecklist.timeSaved.description',
						moreInfoLink: TIME_SAVED_DOCS_URL,
						completed: false,
					},
				]);
			});
		});

		it('should mark time saved as completed when time saved is set', async () => {
			workflowDocumentStoreRef.value?.setSettings({
				executionOrder: 'v1',
				timeSavedPerExecution: 10,
			});

			renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toEqual([
					{
						id: 'errorWorkflow',
						title: 'workflowProductionChecklist.errorWorkflow.title',
						description: 'workflowProductionChecklist.errorWorkflow.description',
						moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
						completed: false,
					},
					{
						id: 'timeSaved',
						title: 'workflowProductionChecklist.timeSaved.title',
						description: 'workflowProductionChecklist.timeSaved.description',
						moreInfoLink: TIME_SAVED_DOCS_URL,
						completed: true,
					},
				]);
			});
		});

		it('should mark time saved as completed when timeSavedPerExecution is in workflowDocumentStore but not in props.workflow.settings', async () => {
			// workflowDocumentStore is updated, but props.workflow is a stale snapshot
			const workflowDocumentStore = useWorkflowDocumentStore(
				createWorkflowDocumentId(mockWorkflow.id),
			);
			workflowDocumentStore.setSettings({
				executionOrder: 'v1',
				timeSavedPerExecution: 5,
				timeSavedMode: 'fixed',
			});
			workflowDocumentStoreRef.value = workflowDocumentStore;

			renderComponent({ pinia: createTestingPinia() });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toEqual([
					{
						id: 'errorWorkflow',
						title: 'workflowProductionChecklist.errorWorkflow.title',
						description: 'workflowProductionChecklist.errorWorkflow.description',
						moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
						completed: false,
					},
					{
						id: 'timeSaved',
						title: 'workflowProductionChecklist.timeSaved.title',
						description: 'workflowProductionChecklist.timeSaved.description',
						moreInfoLink: TIME_SAVED_DOCS_URL,
						completed: true,
					},
				]);
			});
		});

		it('should reactively update error workflow completion when workflow settings are saved', async () => {
			renderComponent({ pinia: createTestingPinia() });
			await flushPromises();

			expect(mockN8nSuggestedActionsProps.actions).toEqual([
				{
					id: 'errorWorkflow',
					title: 'workflowProductionChecklist.errorWorkflow.title',
					description: 'workflowProductionChecklist.errorWorkflow.description',
					moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
					completed: false,
				},
				{
					id: 'timeSaved',
					title: 'workflowProductionChecklist.timeSaved.title',
					description: 'workflowProductionChecklist.timeSaved.description',
					moreInfoLink: TIME_SAVED_DOCS_URL,
					completed: false,
				},
			]);

			workflowDocumentStoreRef.value?.setSettings({
				executionOrder: 'v1',
				errorWorkflow: 'error-workflow-id',
			});
			await nextTick();

			expect(mockN8nSuggestedActionsProps.actions).toEqual([
				{
					id: 'errorWorkflow',
					title: 'workflowProductionChecklist.errorWorkflow.title',
					description: 'workflowProductionChecklist.errorWorkflow.description',
					moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
					completed: true,
				},
				{
					id: 'timeSaved',
					title: 'workflowProductionChecklist.timeSaved.title',
					description: 'workflowProductionChecklist.timeSaved.description',
					moreInfoLink: TIME_SAVED_DOCS_URL,
					completed: false,
				},
			]);

			// Clearing the error workflow in settings strips DEFAULT before calling setSettings
			workflowDocumentStoreRef.value?.setSettings({
				executionOrder: 'v1',
			});
			await nextTick();

			expect(mockN8nSuggestedActionsProps.actions).toEqual([
				{
					id: 'errorWorkflow',
					title: 'workflowProductionChecklist.errorWorkflow.title',
					description: 'workflowProductionChecklist.errorWorkflow.description',
					moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
					completed: false,
				},
				{
					id: 'timeSaved',
					title: 'workflowProductionChecklist.timeSaved.title',
					description: 'workflowProductionChecklist.timeSaved.description',
					moreInfoLink: TIME_SAVED_DOCS_URL,
					completed: false,
				},
			]);
		});

		it('should reactively update time saved completion when workflow settings are saved', async () => {
			renderComponent({ pinia: createTestingPinia() });
			await flushPromises();

			expect(mockN8nSuggestedActionsProps.actions).toEqual([
				{
					id: 'errorWorkflow',
					title: 'workflowProductionChecklist.errorWorkflow.title',
					description: 'workflowProductionChecklist.errorWorkflow.description',
					moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
					completed: false,
				},
				{
					id: 'timeSaved',
					title: 'workflowProductionChecklist.timeSaved.title',
					description: 'workflowProductionChecklist.timeSaved.description',
					moreInfoLink: TIME_SAVED_DOCS_URL,
					completed: false,
				},
			]);

			workflowDocumentStoreRef.value?.setSettings({
				executionOrder: 'v1',
				timeSavedPerExecution: 10,
				timeSavedMode: 'fixed',
			});
			await nextTick();

			expect(mockN8nSuggestedActionsProps.actions).toEqual([
				{
					id: 'errorWorkflow',
					title: 'workflowProductionChecklist.errorWorkflow.title',
					description: 'workflowProductionChecklist.errorWorkflow.description',
					moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
					completed: false,
				},
				{
					id: 'timeSaved',
					title: 'workflowProductionChecklist.timeSaved.title',
					description: 'workflowProductionChecklist.timeSaved.description',
					moreInfoLink: TIME_SAVED_DOCS_URL,
					completed: true,
				},
			]);

			workflowDocumentStoreRef.value?.setSettings({
				executionOrder: 'v1',
			});
			await nextTick();

			expect(mockN8nSuggestedActionsProps.actions).toEqual([
				{
					id: 'errorWorkflow',
					title: 'workflowProductionChecklist.errorWorkflow.title',
					description: 'workflowProductionChecklist.errorWorkflow.description',
					moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
					completed: false,
				},
				{
					id: 'timeSaved',
					title: 'workflowProductionChecklist.timeSaved.title',
					description: 'workflowProductionChecklist.timeSaved.description',
					moreInfoLink: TIME_SAVED_DOCS_URL,
					completed: false,
				},
			]);
		});

		it('should reactively update workflow MCP access completion when workflow settings are saved', async () => {
			const pinia = createTestingPinia();
			settingsStore = useSettingsStore(pinia);

			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			vi.spyOn(settingsStore, 'moduleSettings', 'get').mockReturnValue({
				mcp: {
					mcpAccessEnabled: true,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
					skillsEnabled: false,
				},
			});

			renderComponent({ pinia });
			await flushPromises();

			expect(mockN8nSuggestedActionsProps.actions).toContainEqual({
				id: 'workflow-mcp-access',
				title: 'mcp.productionChecklist.title',
				description: 'mcp.productionChecklist.workflow.description',
				moreInfoLink: MCP_DOCS_PAGE_URL,
				completed: false,
			});

			workflowDocumentStoreRef.value?.setSettings({
				executionOrder: 'v1',
				availableInMCP: true,
			});
			await nextTick();

			expect(mockN8nSuggestedActionsProps.actions).toContainEqual({
				id: 'workflow-mcp-access',
				title: 'mcp.productionChecklist.title',
				description: 'mcp.productionChecklist.workflow.description',
				moreInfoLink: MCP_DOCS_PAGE_URL,
				completed: true,
			});

			workflowDocumentStoreRef.value?.setSettings({
				executionOrder: 'v1',
				availableInMCP: false,
			});
			await nextTick();

			expect(mockN8nSuggestedActionsProps.actions).toContainEqual({
				id: 'workflow-mcp-access',
				title: 'mcp.productionChecklist.title',
				description: 'mcp.productionChecklist.workflow.description',
				moreInfoLink: MCP_DOCS_PAGE_URL,
				completed: false,
			});
		});
	});

	describe('MCP Actions', () => {
		it('should not show MCP actions when MCP module is disabled', async () => {
			const pinia = createTestingPinia();
			settingsStore = useSettingsStore(pinia);
			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(false);

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toEqual([
					{
						id: 'errorWorkflow',
						title: 'workflowProductionChecklist.errorWorkflow.title',
						description: 'workflowProductionChecklist.errorWorkflow.description',
						moreInfoLink: ERROR_WORKFLOW_DOCS_URL,
						completed: false,
					},
					{
						id: 'timeSaved',
						title: 'workflowProductionChecklist.timeSaved.title',
						description: 'workflowProductionChecklist.timeSaved.description',
						moreInfoLink: TIME_SAVED_DOCS_URL,
						completed: false,
					},
				]);
			});
		});

		it('should show instance-level MCP action to admins when MCP is disabled at instance level and workflow is eligible', async () => {
			const pinia = createTestingPinia();
			settingsStore = useSettingsStore(pinia);
			usersStore = useUsersStore(pinia);

			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			vi.spyOn(settingsStore, 'moduleSettings', 'get').mockReturnValue({
				mcp: {
					mcpAccessEnabled: false,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
					skillsEnabled: false,
				},
			});
			vi.spyOn(usersStore, 'isAdmin', 'get').mockReturnValue(true);

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toContainEqual({
					id: 'instance-mcp-access',
					title: 'mcp.productionChecklist.title',
					description: 'mcp.productionChecklist.instance.description',
					moreInfoLink: MCP_DOCS_PAGE_URL,
					completed: false,
				});
			});
		});

		it('should not show instance-level MCP action to non-admins', async () => {
			const pinia = createTestingPinia();
			settingsStore = useSettingsStore(pinia);
			usersStore = useUsersStore(pinia);

			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			vi.spyOn(settingsStore, 'moduleSettings', 'get').mockReturnValue({
				mcp: {
					mcpAccessEnabled: false,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
					skillsEnabled: false,
				},
			});
			vi.spyOn(usersStore, 'isAdmin', 'get').mockReturnValue(false);
			vi.spyOn(usersStore, 'isInstanceOwner', 'get').mockReturnValue(false);

			renderComponent({ pinia });

			await vi.waitFor(() => {
				const actions = mockN8nSuggestedActionsProps.actions;
				expect(actions).toBeDefined();
				expect(actions.find((a: { id: string }) => a.id === 'instance-mcp-access')).toBeUndefined();
			});
		});

		it('should not show instance-level MCP action when ignored', async () => {
			const pinia = createTestingPinia();
			settingsStore = useSettingsStore(pinia);
			usersStore = useUsersStore(pinia);

			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			vi.spyOn(settingsStore, 'moduleSettings', 'get').mockReturnValue({
				mcp: {
					mcpAccessEnabled: false,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
					skillsEnabled: false,
				},
			});
			vi.spyOn(usersStore, 'isAdmin', 'get').mockReturnValue(true);

			workflowsCache.getMergedWorkflowSettings = vi.fn().mockResolvedValue({
				suggestedActions: {
					'instance-mcp-access': { ignored: true },
				},
			});

			renderComponent({ pinia });

			await vi.waitFor(() => {
				const actions = mockN8nSuggestedActionsProps.actions;
				expect(actions).toBeDefined();
				expect(actions.find((a: { id: string }) => a.id === 'instance-mcp-access')).toBeUndefined();
			});
		});

		it('should show workflow-level MCP action when workflow is eligible', async () => {
			const pinia = createTestingPinia();
			settingsStore = useSettingsStore(pinia);

			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			vi.spyOn(settingsStore, 'moduleSettings', 'get').mockReturnValue({
				mcp: {
					mcpAccessEnabled: true,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
					skillsEnabled: false,
				},
			});

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toContainEqual({
					id: 'workflow-mcp-access',
					title: 'mcp.productionChecklist.title',
					description: 'mcp.productionChecklist.workflow.description',
					moreInfoLink: MCP_DOCS_PAGE_URL,
					completed: false,
				});
			});
		});

		it('should mark workflow-level MCP action as completed when enabled in workflow settings', async () => {
			const pinia = createTestingPinia();
			settingsStore = useSettingsStore(pinia);

			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			vi.spyOn(settingsStore, 'moduleSettings', 'get').mockReturnValue({
				mcp: {
					mcpAccessEnabled: true,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
					skillsEnabled: false,
				},
			});

			workflowDocumentStoreRef.value?.setSettings({
				executionOrder: 'v1',
				availableInMCP: true,
			});

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toContainEqual({
					id: 'workflow-mcp-access',
					title: 'mcp.productionChecklist.title',
					description: 'mcp.productionChecklist.workflow.description',
					moreInfoLink: MCP_DOCS_PAGE_URL,
					completed: true,
				});
			});
		});

		it('should not show workflow-level MCP action when ignored', async () => {
			const pinia = createTestingPinia();
			settingsStore = useSettingsStore(pinia);

			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			vi.spyOn(settingsStore, 'moduleSettings', 'get').mockReturnValue({
				mcp: {
					mcpAccessEnabled: true,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
					skillsEnabled: false,
				},
			});

			workflowsCache.getMergedWorkflowSettings = vi.fn().mockResolvedValue({
				suggestedActions: {
					'workflow-mcp-access': { ignored: true },
				},
			});

			renderComponent({ pinia });

			await vi.waitFor(() => {
				const actions = mockN8nSuggestedActionsProps.actions;
				expect(actions).toBeDefined();
				expect(actions.find((a: { id: string }) => a.id === 'workflow-mcp-access')).toBeUndefined();
			});
		});

		it('should navigate to MCP settings when instance-mcp-access action is clicked', async () => {
			const pinia = createTestingPinia();
			settingsStore = useSettingsStore(pinia);
			usersStore = useUsersStore(pinia);

			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			vi.spyOn(settingsStore, 'moduleSettings', 'get').mockReturnValue({
				mcp: {
					mcpAccessEnabled: false,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
					skillsEnabled: false,
				},
			});
			vi.spyOn(usersStore, 'isAdmin', 'get').mockReturnValue(true);

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
			});

			mockN8nSuggestedActionsEmits['action-click']('instance-mcp-access');

			await vi.waitFor(() => {
				expect(router.push).toHaveBeenCalledWith({ name: MCP_SETTINGS_VIEW });
			});
		});

		it('should open workflow settings modal when workflow-mcp-access action is clicked', async () => {
			const pinia = createTestingPinia();
			settingsStore = useSettingsStore(pinia);
			uiStore = useUIStore(pinia);
			const openModalSpy = vi.spyOn(uiStore, 'openModal');

			vi.spyOn(settingsStore, 'isModuleActive').mockReturnValue(true);
			vi.spyOn(settingsStore, 'moduleSettings', 'get').mockReturnValue({
				mcp: {
					mcpAccessEnabled: true,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
					skillsEnabled: false,
				},
			});

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
			});

			mockN8nSuggestedActionsEmits['action-click']('workflow-mcp-access');

			await vi.waitFor(() => {
				expect(openModalSpy).toHaveBeenCalledWith(WORKFLOW_SETTINGS_MODAL_KEY);
			});
		});
	});

	describe('Notice functionality', () => {
		it('should pass notice prop when source control branch is read-only', async () => {
			const pinia = createTestingPinia();
			sourceControlStore = useSourceControlStore(pinia);

			sourceControlStore.preferences = {
				branchReadOnly: true,
			} as SourceControlPreferences;

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
				expect(mockN8nSuggestedActionsProps.notice).toBe(
					'workflowProductionChecklist.readOnlyNotice',
				);
			});
		});

		it('should not pass notice prop when source control branch is not read-only', async () => {
			const pinia = createTestingPinia();
			sourceControlStore = useSourceControlStore(pinia);

			sourceControlStore.preferences = {
				branchReadOnly: false,
			} as SourceControlPreferences;

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
				expect(mockN8nSuggestedActionsProps.notice).toBe('');
			});
		});

		it('should default to empty notice when source control preferences are undefined', async () => {
			const pinia = createTestingPinia();
			sourceControlStore = useSourceControlStore(pinia);

			sourceControlStore.preferences = {} as SourceControlPreferences;

			renderComponent({ pinia });

			await vi.waitFor(() => {
				expect(mockN8nSuggestedActionsProps.actions).toBeDefined();
				expect(mockN8nSuggestedActionsProps.notice).toBe('');
			});
		});
	});
});
