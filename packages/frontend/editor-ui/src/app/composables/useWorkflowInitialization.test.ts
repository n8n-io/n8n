import { describe, it, expect, vi, beforeEach } from 'vitest';
import { shallowRef, defineComponent, h, reactive } from 'vue';
import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import { render } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';

import { useWorkflowInitialization } from './useWorkflowInitialization';
import { VIEWS } from '@/app/constants';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { mockedStore } from '@/__tests__/utils';
import type { IWorkflowDb } from '@/Interface';
import { ResponseError } from '@n8n/rest-api-client';

const mockSetDocumentTitle = vi.hoisted(() => vi.fn());
const mockResetDocumentTitle = vi.hoisted(() => vi.fn());
const mockSetTitle = vi.hoisted(() => vi.fn());

vi.mock('@/app/composables/useDocumentTitle', () => ({
	useDocumentTitle: vi.fn(() => ({
		set: mockSetTitle,
		reset: mockResetDocumentTitle,
		setDocumentTitle: mockSetDocumentTitle,
		getDocumentState: vi.fn(),
	})),
}));

const mockResetWorkspace = vi.hoisted(() => vi.fn());
const mockInitializeWorkspace = vi.hoisted(() =>
	vi.fn().mockResolvedValue({
		workflowDocumentStore: { workflowId: 'wf-1', workflowVersion: 1 },
	}),
);
const mockOpenWorkflowTemplate = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockOpenWorkflowTemplateFromJSON = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockFitView = vi.hoisted(() => vi.fn());

vi.mock('@/app/composables/useCanvasOperations', () => ({
	useCanvasOperations: vi.fn(() => ({
		resetWorkspace: mockResetWorkspace,
		initializeWorkspace: mockInitializeWorkspace,
		fitView: mockFitView,
		openWorkflowTemplate: mockOpenWorkflowTemplate,
		openWorkflowTemplateFromJSON: mockOpenWorkflowTemplateFromJSON,
	})),
}));

vi.mock('@/app/api/workflows', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/app/api/workflows')>()),
	getNewWorkflowData: vi.fn().mockResolvedValue({ name: 'New Workflow', settings: {} }),
}));

const mockApplyExecutionData = vi.hoisted(() => vi.fn());
const mockInvalidatePendingExecutionData = vi.hoisted(() => vi.fn());
vi.mock('@/features/execution/executions/composables/useExecutionDebugging', () => ({
	useExecutionDebugging: vi.fn(() => ({
		applyExecutionData: mockApplyExecutionData,
		invalidatePendingExecutionData: mockInvalidatePendingExecutionData,
	})),
}));

vi.mock('@/app/composables/useExternalHooks', () => ({
	useExternalHooks: vi.fn(() => ({
		run: vi.fn().mockResolvedValue(undefined),
	})),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: vi.fn(() => ({
		showError: vi.fn(),
		showMessage: vi.fn(),
	})),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: vi.fn(() => ({
		baseText: (key: string) => key,
	})),
}));

const mockBuilderStore = vi.hoisted(() => ({ streaming: false }));
vi.mock('@/features/ai/assistant/builder.store', () => ({
	useBuilderStore: vi.fn(() => mockBuilderStore),
}));

vi.mock('@/features/core/folders/composables/useParentFolder', () => ({
	useParentFolder: vi.fn(() => ({
		fetchParentFolder: vi.fn().mockResolvedValue(null),
	})),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: vi.fn(() => ({
		track: vi.fn(),
	})),
}));

const mockWorkflowId = vi.hoisted(() => ({ value: 'wf-1' }));
vi.mock('@/app/composables/useWorkflowId', () => ({
	useWorkflowId: vi.fn(() => mockWorkflowId),
}));

const mockNDVStore = vi.hoisted(() => ({}));
vi.mock('@/features/ndv/shared/ndv.store', () => ({
	useNDVStore: vi.fn(() => mockNDVStore),
	injectNDVStore: vi.fn(() => ({ value: mockNDVStore })),
	disposeNDVStore: vi.fn(),
}));

const mockWorkflowDocumentStore = vi.hoisted(() => ({
	workflowId: 'wf-1',
	workflowVersion: 1,
	name: 'New Workflow',
	setName: vi.fn(),
	setHomeProject: vi.fn(),
	setScopes: vi.fn(),
	setParentFolder: vi.fn(),
	setHydrated: vi.fn(),
	onNameChange: vi.fn(),
}));
vi.mock('@/app/stores/workflowDocument.store', async (importOriginal) => ({
	// Keeps the real `deriveHomeProject` so the recovery-path test below
	// exercises actual derivation logic, not a hand-rolled stand-in.
	...(await importOriginal<typeof import('@/app/stores/workflowDocument.store')>()),
	useWorkflowDocumentStore: vi.fn(() => mockWorkflowDocumentStore),
	createWorkflowDocumentId: vi.fn((id: string) => id),
	disposeWorkflowDocumentStore: vi.fn(),
}));

const mockRoute = reactive<{
	name: string | symbol;
	params: Record<string, unknown>;
	query: Record<string, unknown>;
	meta: Record<string, unknown>;
}>({
	name: 'workflow',
	params: {},
	query: {},
	meta: {},
});
const mockRouter = vi.hoisted(() => ({
	replace: vi.fn(),
	push: vi.fn(),
}));
vi.mock('vue-router', async (importOriginal) => {
	const actual = (await importOriginal()) as object;
	return {
		...actual,
		useRoute: vi.fn(() => mockRoute),
		useRouter: vi.fn(() => mockRouter),
	};
});

function renderWithComposable(
	callback: (init: ReturnType<typeof useWorkflowInitialization>) => void,
	workflowDocumentStoreRef = shallowRef<typeof mockWorkflowDocumentStore | null>(
		mockWorkflowDocumentStore,
	),
	options?: Parameters<typeof useWorkflowInitialization>[0],
) {
	const TestComponent = defineComponent({
		setup() {
			const init = useWorkflowInitialization(options);
			callback(init);
			return () => h('div');
		},
	});

	return render(TestComponent, {
		global: {
			provide: {
				[WorkflowDocumentStoreKey as symbol]: workflowDocumentStoreRef,
			},
		},
	});
}

describe('useWorkflowInitialization', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
		vi.clearAllMocks();
		mockBuilderStore.streaming = false;
		mockWorkflowId.value = 'wf-1';
		mockRoute.name = 'workflow';
		mockRoute.params = {};
		mockRoute.query = {};
		mockRoute.meta = {};
		mockRouter.replace.mockResolvedValue(undefined);
		mockRouter.push.mockResolvedValue(undefined);
	});

	describe('document title', () => {
		it('sets the title to the workflow name when an existing workflow is opened', async () => {
			let openWorkflow!: (data: IWorkflowDb) => Promise<void>;
			renderWithComposable((init) => {
				openWorkflow = init.openWorkflow;
			});

			await openWorkflow({ id: 'wf-1', name: 'My Test Workflow' } as IWorkflowDb);

			expect(mockSetDocumentTitle).toHaveBeenCalledWith('My Test Workflow', 'IDLE');
			expect(mockResetDocumentTitle).not.toHaveBeenCalled();
		});

		it('sets the AI_BUILDING title when builder is streaming', async () => {
			mockBuilderStore.streaming = true;

			let openWorkflow!: (data: IWorkflowDb) => Promise<void>;
			renderWithComposable((init) => {
				openWorkflow = init.openWorkflow;
			});

			await openWorkflow({ id: 'wf-1', name: 'My Test Workflow' } as IWorkflowDb);

			expect(mockSetDocumentTitle).toHaveBeenCalledWith('My Test Workflow', 'AI_BUILDING');
		});

		it('sets the title to the new workflow name on a fresh editor', async () => {
			let initializeWorkspaceForNewWorkflow!: () => Promise<void>;
			renderWithComposable((init) => {
				initializeWorkspaceForNewWorkflow = init.initializeWorkspaceForNewWorkflow;
			});

			await initializeWorkspaceForNewWorkflow();

			expect(mockSetDocumentTitle).toHaveBeenCalledWith('New Workflow', 'IDLE');
		});

		it('marks a fresh workflow document hydrated after initialization', async () => {
			let initializeWorkspaceForNewWorkflow!: () => Promise<void>;
			renderWithComposable((init) => {
				initializeWorkspaceForNewWorkflow = init.initializeWorkspaceForNewWorkflow;
			});

			await initializeWorkspaceForNewWorkflow();

			expect(mockWorkflowDocumentStore.setHydrated).toHaveBeenCalledWith(true);
		});
	});

	describe('initializeData', () => {
		it('waits for the shared node types load and sends no second request', async () => {
			const nodeTypesStore = mockedStore(useNodeTypesStore);
			const { promise, resolve } = Promise.withResolvers<void>();
			nodeTypesStore.loadNodeTypesIfNotLoaded.mockReturnValueOnce(promise);

			let initializeData!: () => Promise<void>;
			renderWithComposable((init) => {
				initializeData = init.initializeData;
			});

			let done = false;
			const initializing = initializeData().then(() => {
				done = true;
			});
			await flushPromises();

			expect(nodeTypesStore.loadNodeTypesIfNotLoaded).toHaveBeenCalledTimes(1);
			expect(nodeTypesStore.getNodeTypes).not.toHaveBeenCalled();
			expect(done).toBe(false);

			resolve();
			await initializing;
			expect(done).toBe(true);
		});
	});

	describe('new workflow home project', () => {
		function initializeNewWorkflow() {
			let initializeWorkspaceForNewWorkflow!: () => Promise<void>;
			renderWithComposable((init) => {
				initializeWorkspaceForNewWorkflow = init.initializeWorkspaceForNewWorkflow;
			});
			return initializeWorkspaceForNewWorkflow();
		}

		it('uses the project that refreshCurrentProject resolves', async () => {
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.personalProject = { id: 'personal-project-id' } as Project;
			// A `?projectId=` deep link only lands in the store when this call resolves.
			projectsStore.currentProject = null;
			projectsStore.refreshCurrentProject.mockImplementation(async () => {
				projectsStore.currentProject = { id: 'team-project-id' } as Project;
			});

			await initializeNewWorkflow();

			expect(mockWorkflowDocumentStore.setHomeProject).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'team-project-id' }),
			);
		});

		it('falls back to the personal project when no project is current', async () => {
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.personalProject = { id: 'personal-project-id' } as Project;
			projectsStore.currentProject = null;

			await initializeNewWorkflow();

			expect(mockWorkflowDocumentStore.setHomeProject).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'personal-project-id' }),
			);
		});
	});

	describe('existing workflow route', () => {
		async function openExistingWorkflow(query: Record<string, string>) {
			mockRoute.name = VIEWS.WORKFLOW;
			mockRoute.params = { workflowId: 'wf-1' };
			mockRoute.query = query;
			const workflowsListStore = mockedStore(useWorkflowsListStore);
			workflowsListStore.fetchWorkflow.mockResolvedValue({ id: 'wf-1' } as IWorkflowDb);

			let init!: ReturnType<typeof useWorkflowInitialization>;
			renderWithComposable((composable) => {
				init = composable;
			});
			await init.initializeWorkspaceForExistingWorkflow('wf-1');

			return workflowsListStore.fetchWorkflow;
		}

		it('removes the query of a new workflow from the URL before it loads', async () => {
			const fetchWorkflow = await openExistingWorkflow({ projectId: 'former-project', foo: 'bar' });

			expect(mockRouter.replace).toHaveBeenCalledWith({
				name: VIEWS.WORKFLOW,
				params: { workflowId: 'wf-1' },
				query: { new: undefined, projectId: undefined, parentFolderId: undefined, foo: 'bar' },
			});
			expect(mockRouter.replace.mock.invocationCallOrder[0]).toBeLessThan(
				fetchWorkflow.mock.invocationCallOrder[0],
			);
		});
	});

	describe('workflow load failure', () => {
		async function failToOpenWorkflow(options?: Parameters<typeof useWorkflowInitialization>[0]) {
			const error = new ResponseError('Forbidden', { httpStatusCode: 403 });
			mockedStore(useWorkflowsListStore).fetchWorkflow.mockRejectedValue(error);

			let init!: ReturnType<typeof useWorkflowInitialization>;
			renderWithComposable(
				(composable) => {
					init = composable;
				},
				undefined,
				options,
			);
			await init.initializeWorkspaceForExistingWorkflow('wf-1');
			return error;
		}

		it('opens the access page when the user cannot access the workflow', async () => {
			await failToOpenWorkflow();

			expect(mockRouter.replace).toHaveBeenCalledWith({
				name: VIEWS.ENTITY_UNAUTHORIZED,
				params: { entityType: 'workflow' },
			});
		});

		it('passes the error to onLoadError and stays on the page', async () => {
			const onLoadError = vi.fn();

			const error = await failToOpenWorkflow({ onLoadError });

			expect(onLoadError).toHaveBeenCalledWith(error, 'wf-1');
			expect(mockRouter.replace).not.toHaveBeenCalled();
			expect(mockRouter.push).not.toHaveBeenCalled();
		});
	});

	describe('template import permissions', () => {
		function importTemplate() {
			mockRoute.name = VIEWS.TEMPLATE_IMPORT;
			mockRoute.params = { id: '11204' };

			let handleTemplateImportRoute!: () => Promise<boolean>;
			renderWithComposable((init) => {
				handleTemplateImportRoute = init.handleTemplateImportRoute;
			});
			return handleTemplateImportRoute();
		}

		it('populates scopes and home project on the document store', async () => {
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.personalProject = {
				id: 'personal-project-id',
				scopes: ['workflow:update', 'workflow:publish'],
			} as Project;
			projectsStore.currentProject = null;

			const handled = await importTemplate();

			expect(handled).toBe(true);
			expect(mockOpenWorkflowTemplate).toHaveBeenCalledWith('11204');
			expect(mockWorkflowDocumentStore.setHomeProject).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'personal-project-id' }),
			);
			expect(mockWorkflowDocumentStore.setScopes).toHaveBeenCalledWith([
				'workflow:update',
				'workflow:publish',
			]);
		});

		it('prefers the project that refreshCurrentProject resolves', async () => {
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.personalProject = {
				id: 'personal-project-id',
				scopes: ['workflow:read'],
			} as Project;
			projectsStore.currentProject = null;
			projectsStore.refreshCurrentProject.mockImplementation(async () => {
				projectsStore.currentProject = {
					id: 'team-project-id',
					scopes: ['workflow:update'],
				} as Project;
			});

			await importTemplate();

			expect(mockWorkflowDocumentStore.setHomeProject).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'team-project-id' }),
			);
			expect(mockWorkflowDocumentStore.setScopes).toHaveBeenCalledWith(['workflow:update']);
		});

		it('falls back to the loaded projects when the project refresh fails', async () => {
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.personalProject = {
				id: 'personal-project-id',
				scopes: ['workflow:update'],
			} as Project;
			projectsStore.currentProject = null;
			projectsStore.refreshCurrentProject.mockRejectedValue(new Error('network error'));

			const handled = await importTemplate();

			expect(handled).toBe(true);
			expect(mockWorkflowDocumentStore.setScopes).toHaveBeenCalledWith(['workflow:update']);
		});

		it('does not stamp a store that was replaced during the project refresh', async () => {
			mockRoute.name = VIEWS.TEMPLATE_IMPORT;
			mockRoute.params = { id: '11204' };

			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.personalProject = {
				id: 'personal-project-id',
				scopes: ['workflow:update'],
			} as Project;
			const storeRef = shallowRef<typeof mockWorkflowDocumentStore | null>(
				mockWorkflowDocumentStore,
			);
			projectsStore.refreshCurrentProject.mockImplementation(async () => {
				storeRef.value = null;
			});

			let handleTemplateImportRoute!: () => Promise<boolean>;
			renderWithComposable((init) => {
				handleTemplateImportRoute = init.handleTemplateImportRoute;
			}, storeRef);
			await handleTemplateImportRoute();

			expect(mockWorkflowDocumentStore.setHomeProject).not.toHaveBeenCalled();
			expect(mockWorkflowDocumentStore.setScopes).not.toHaveBeenCalled();
		});
	});

	describe('recovery path (initializeWorkspace failure)', () => {
		it('derives homeProject from the shared relation when the license-gated field is absent', async () => {
			mockInitializeWorkspace.mockRejectedValueOnce(new Error('boom'));

			let openWorkflow!: (data: IWorkflowDb) => Promise<void>;
			renderWithComposable((init) => {
				openWorkflow = init.openWorkflow;
			});

			const ownerProject = { id: 'proj-1', name: 'Acme', type: 'team' };
			await openWorkflow({
				id: 'wf-1',
				name: 'My Test Workflow',
				shared: [{ role: 'workflow:owner', project: ownerProject }],
			} as unknown as IWorkflowDb);

			expect(mockWorkflowDocumentStore.setHomeProject).toHaveBeenCalledWith(ownerProject);
		});

		it('prefers the license-gated homeProject when present', async () => {
			mockInitializeWorkspace.mockRejectedValueOnce(new Error('boom'));

			let openWorkflow!: (data: IWorkflowDb) => Promise<void>;
			renderWithComposable((init) => {
				openWorkflow = init.openWorkflow;
			});

			const homeProject = { id: 'proj-2', name: 'Direct', type: 'team' };
			await openWorkflow({
				id: 'wf-1',
				name: 'My Test Workflow',
				homeProject,
			} as unknown as IWorkflowDb);

			expect(mockWorkflowDocumentStore.setHomeProject).toHaveBeenCalledWith(homeProject);
		});
	});

	describe('handleDebugModeRoute', () => {
		it('marks debug mode active and sets DEBUG title when applyExecutionData keeps the debug route', async () => {
			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { executionId: 'exec-1' };
			mockApplyExecutionData.mockResolvedValueOnce(undefined);

			let handleDebugModeRoute!: () => Promise<void>;
			renderWithComposable((init) => {
				handleDebugModeRoute = init.handleDebugModeRoute;
			});

			const executionStateStore = useWorkflowExecutionStateStore(createWorkflowDocumentId('wf-1'));
			await handleDebugModeRoute();

			expect(mockApplyExecutionData).toHaveBeenCalledWith('exec-1');
			expect(executionStateStore.setIsInDebugMode).toHaveBeenCalledWith(true);
			expect(mockSetDocumentTitle).toHaveBeenCalledWith('New Workflow', 'DEBUG');
		});

		it('does not mark debug mode active or set DEBUG title when applyExecutionData redirects away', async () => {
			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { executionId: 'exec-1' };
			mockApplyExecutionData.mockImplementationOnce(async () => {
				mockRoute.name = VIEWS.EXECUTION_PREVIEW;
			});

			let handleDebugModeRoute!: () => Promise<void>;
			renderWithComposable((init) => {
				handleDebugModeRoute = init.handleDebugModeRoute;
			});

			const executionStateStore = useWorkflowExecutionStateStore(createWorkflowDocumentId('wf-1'));
			await handleDebugModeRoute();

			expect(mockApplyExecutionData).toHaveBeenCalledWith('exec-1');
			expect(executionStateStore.setIsInDebugMode).not.toHaveBeenCalled();
			expect(mockSetDocumentTitle).not.toHaveBeenCalled();
		});

		it('does not mark debug mode active or set DEBUG title when the active workflow changes during applyExecutionData', async () => {
			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { executionId: 'exec-1' };
			const workflowDocumentStoreRef = shallowRef<typeof mockWorkflowDocumentStore | null>(
				mockWorkflowDocumentStore,
			);
			mockApplyExecutionData.mockImplementationOnce(async () => {
				workflowDocumentStoreRef.value = {
					...mockWorkflowDocumentStore,
					workflowId: 'wf-2',
					name: 'Other Workflow',
				};
			});

			let handleDebugModeRoute!: () => Promise<void>;
			renderWithComposable((init) => {
				handleDebugModeRoute = init.handleDebugModeRoute;
			}, workflowDocumentStoreRef);

			const executionStateStore = useWorkflowExecutionStateStore(createWorkflowDocumentId('wf-1'));
			await handleDebugModeRoute();

			expect(mockApplyExecutionData).toHaveBeenCalledWith('exec-1');
			expect(executionStateStore.setIsInDebugMode).not.toHaveBeenCalled();
			expect(mockSetDocumentTitle).not.toHaveBeenCalled();
		});

		it('skips debug mode handling when loading an existing workflow fails on a debug route', async () => {
			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { workflowId: 'wf-1', executionId: 'exec-1' };
			mockedStore(useWorkflowsListStore).fetchWorkflow.mockRejectedValueOnce(
				new ResponseError('Server error', { httpStatusCode: 500 }),
			);

			let initializeWorkflow!: () => Promise<void>;
			renderWithComposable((init) => {
				initializeWorkflow = init.initializeWorkflow;
			}, shallowRef(null));

			await initializeWorkflow();

			expect(mockRouter.push).toHaveBeenCalledWith({ name: VIEWS.NEW_WORKFLOW });
			expect(mockApplyExecutionData).not.toHaveBeenCalled();
			expect(mockSetDocumentTitle).not.toHaveBeenCalled();
		});

		it('skips debug mode handling when the loaded workflow document does not match the target workflowId', async () => {
			mockWorkflowId.value = 'wf-2';
			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { workflowId: 'wf-2', executionId: 'exec-2' };

			let handleDebugModeRoute!: () => Promise<void>;
			renderWithComposable((init) => {
				handleDebugModeRoute = init.handleDebugModeRoute;
			});

			const wf1StateStore = useWorkflowExecutionStateStore(createWorkflowDocumentId('wf-1'));
			const wf2StateStore = useWorkflowExecutionStateStore(createWorkflowDocumentId('wf-2'));
			await handleDebugModeRoute();

			expect(mockApplyExecutionData).not.toHaveBeenCalled();
			expect(wf1StateStore.setIsInDebugMode).not.toHaveBeenCalled();
			expect(wf2StateStore.setIsInDebugMode).not.toHaveBeenCalled();
			expect(mockSetDocumentTitle).not.toHaveBeenCalled();
		});

		it('does not mark debug mode active or set DEBUG title when the route workflowId changes during applyExecutionData', async () => {
			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { workflowId: 'wf-1', executionId: 'exec-1' };
			mockApplyExecutionData.mockImplementationOnce(async () => {
				mockWorkflowId.value = 'wf-2';
				mockRoute.params = { workflowId: 'wf-2', executionId: 'exec-1' };
			});

			let handleDebugModeRoute!: () => Promise<void>;
			renderWithComposable((init) => {
				handleDebugModeRoute = init.handleDebugModeRoute;
			});

			const executionStateStore = useWorkflowExecutionStateStore(createWorkflowDocumentId('wf-1'));
			await handleDebugModeRoute();

			expect(mockApplyExecutionData).toHaveBeenCalledWith('exec-1');
			expect(executionStateStore.setIsInDebugMode).not.toHaveBeenCalled();
			expect(mockSetDocumentTitle).not.toHaveBeenCalled();
		});

		it('does not mark debug mode active from a superseded overlapping handleDebugModeRoute call', async () => {
			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { workflowId: 'wf-1', executionId: 'exec-1' };
			const firstCallDeferred = Promise.withResolvers<void>();
			const secondCallDeferred = Promise.withResolvers<void>();
			mockApplyExecutionData
				.mockReturnValueOnce(firstCallDeferred.promise)
				.mockReturnValueOnce(secondCallDeferred.promise);

			let handleDebugModeRoute!: () => Promise<void>;
			renderWithComposable((init) => {
				handleDebugModeRoute = init.handleDebugModeRoute;
			});

			const executionStateStore = useWorkflowExecutionStateStore(createWorkflowDocumentId('wf-1'));
			const firstCall = handleDebugModeRoute();
			const secondCall = handleDebugModeRoute();

			firstCallDeferred.resolve();
			await firstCall;

			expect(executionStateStore.setIsInDebugMode).not.toHaveBeenCalled();
			expect(mockSetDocumentTitle).not.toHaveBeenCalled();

			mockRoute.name = VIEWS.EXECUTION_PREVIEW;
			secondCallDeferred.resolve();
			await secondCall;

			expect(executionStateStore.setIsInDebugMode).not.toHaveBeenCalled();
			expect(mockSetDocumentTitle).not.toHaveBeenCalled();
		});

		it('invalidates a pending debug route call when unmounted and remounted on the same debug route', async () => {
			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { workflowId: 'wf-1', executionId: 'exec-1' };
			const firstCallDeferred = Promise.withResolvers<void>();
			mockApplyExecutionData.mockReturnValueOnce(firstCallDeferred.promise);
			const workflowDocumentStoreRef = shallowRef<typeof mockWorkflowDocumentStore | null>(
				mockWorkflowDocumentStore,
			);

			let firstInit!: ReturnType<typeof useWorkflowInitialization>;
			const firstRender = renderWithComposable((init) => {
				firstInit = init;
			}, workflowDocumentStoreRef);

			const executionStateStore = useWorkflowExecutionStateStore(createWorkflowDocumentId('wf-1'));
			const firstCall = firstInit.handleDebugModeRoute();

			// Navigate away to another layout (cleanup + unmount) and remount on the same debug route.
			mockRoute.name = VIEWS.HOMEPAGE;
			mockRoute.params = {};
			firstInit.cleanup();
			firstRender.unmount();

			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { workflowId: 'wf-1', executionId: 'exec-1' };
			workflowDocumentStoreRef.value = mockWorkflowDocumentStore;
			renderWithComposable(() => {}, workflowDocumentStoreRef);

			firstCallDeferred.resolve();
			await firstCall;

			expect(mockInvalidatePendingExecutionData).toHaveBeenCalled();
			expect(executionStateStore.setIsInDebugMode).not.toHaveBeenCalled();
			expect(mockSetDocumentTitle).not.toHaveBeenCalled();
		});

		it('invalidates a pending debug route call when switching workflows and returning before fetch finishes', async () => {
			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { workflowId: 'wf-1', executionId: 'exec-1' };
			const debugCallDeferred = Promise.withResolvers<void>();
			const wf2FetchDeferred = Promise.withResolvers<IWorkflowDb>();
			mockApplyExecutionData.mockReturnValueOnce(debugCallDeferred.promise);
			mockedStore(useWorkflowsListStore).fetchWorkflow.mockReturnValueOnce(
				wf2FetchDeferred.promise,
			);

			let init!: ReturnType<typeof useWorkflowInitialization>;
			renderWithComposable((composable) => {
				init = composable;
			});

			const executionStateStore = useWorkflowExecutionStateStore(createWorkflowDocumentId('wf-1'));
			const firstDebugCall = init.handleDebugModeRoute();

			// Switch to wf-2 (starting a reload while currentWorkflowDocumentStore is still wf-1)
			// and return to wf-1's debug route before wf-2's fetch completes.
			mockWorkflowId.value = 'wf-2';
			mockRoute.name = VIEWS.WORKFLOW;
			mockRoute.params = { workflowId: 'wf-2' };
			const wf2Init = init.initializeWorkflow(true);
			await flushPromises();

			mockWorkflowId.value = 'wf-1';
			mockRoute.name = VIEWS.EXECUTION_DEBUG;
			mockRoute.params = { workflowId: 'wf-1', executionId: 'exec-1' };

			debugCallDeferred.resolve();
			await firstDebugCall;

			expect(mockInvalidatePendingExecutionData).toHaveBeenCalled();
			expect(executionStateStore.setIsInDebugMode).not.toHaveBeenCalled();
			expect(mockSetDocumentTitle).not.toHaveBeenCalled();

			wf2FetchDeferred.resolve({
				id: 'wf-2',
				name: 'WF 2',
				nodes: [],
				connections: {},
			} as unknown as IWorkflowDb);
			await wf2Init;
		});
	});
});
