import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref, computed, reactive, shallowRef, defineComponent, h } from 'vue';
import { setActivePinia } from 'pinia';
import { useRoute } from 'vue-router';
import { createTestingPinia } from '@pinia/testing';
import { render } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';

import { useWorkflowInitialization } from './useWorkflowInitialization';
import { VIEWS } from '@n8n/frontend-constants/views';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useUIStore } from '@/app/stores/ui.store';
import { mockedStore } from '@/__tests__/utils';
import type { IWorkflowDb } from '@/Interface';
import { ResponseError } from '@n8n/rest-api-client';
import { useToast } from '@n8n/composables/useToast';
import * as workflowsApi from '@/app/api/workflows';
import { useWorkflowId } from '@/app/composables/useWorkflowId';
import {
	disposeWorkflowDocumentStore,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';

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

vi.mock('@/features/execution/executions/composables/useExecutionDebugging', () => ({
	useExecutionDebugging: vi.fn(() => ({
		applyExecutionData: vi.fn(),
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

const mockMatchCredentials = vi.hoisted(() => vi.fn());
const mockUpdateNodesCredentialsIssues = vi.hoisted(() => vi.fn());
vi.mock('@/app/composables/useNodeHelpers', () => ({
	useNodeHelpers: vi.fn(() => ({
		matchCredentials: mockMatchCredentials,
		updateNodesCredentialsIssues: mockUpdateNodesCredentialsIssues,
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

vi.mock('@/app/composables/useWorkflowId', () => ({
	useWorkflowId: vi.fn(() => ref('wf-1')),
}));

const mockNDVStore = vi.hoisted(() => ({}));
vi.mock('@/features/ndv/shared/ndv.store', () => ({
	useNDVStore: vi.fn(() => mockNDVStore),
	injectNDVStore: vi.fn(() => ({ value: mockNDVStore })),
	disposeNDVStore: vi.fn(),
}));

const mockWorkflowDocumentStore = vi.hoisted(() => ({
	allNodes: [] as unknown[],
	updateNodeById: vi.fn(),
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

const mockRoute = vi.hoisted(() => ({
	name: 'workflow' as string | symbol,
	params: {} as Record<string, unknown>,
	query: {} as Record<string, unknown>,
	meta: {} as Record<string, unknown>,
}));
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
		mockWorkflowDocumentStore.allNodes = [];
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

	describe('initializeData for a saved workflow', () => {
		function setup() {
			mockRoute.name = VIEWS.WORKFLOW;
			const credentialsStore = mockedStore(useCredentialsStore);
			const workflowsListStore = mockedStore(useWorkflowsListStore);
			workflowsListStore.activeWorkflows = [];
			credentialsStore.fetchUsableCredentials.mockResolvedValue([]);

			let init!: ReturnType<typeof useWorkflowInitialization>;
			renderWithComposable((composable) => {
				init = composable;
			});
			return { init, credentialsStore, workflowsListStore };
		}

		it('requests the credentials after the workflow, and opens it without them', async () => {
			const { init, credentialsStore, workflowsListStore } = setup();
			const credentials = Promise.withResolvers<never[]>();
			credentialsStore.fetchUsableCredentials.mockReturnValue(credentials.promise);
			const workflow = Promise.withResolvers<IWorkflowDb>();
			workflowsListStore.fetchWorkflow.mockReturnValue(workflow.promise);

			await init.initializeData();
			const opening = init.initializeWorkflow();
			await flushPromises();
			expect(credentialsStore.fetchUsableCredentials).not.toHaveBeenCalled();

			workflow.resolve({ id: 'wf-1' } as IWorkflowDb);
			await opening;

			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith(
				{ workflowId: 'wf-1' },
				expect.any(Promise),
			);
			expect(init.isLoading.value).toBe(false);
		});

		it('updates the credential names and issues when the credentials load', async () => {
			const node = { id: 'n1', name: 'A', credentials: { slackApi: { id: 'c1', name: 'Old' } } };
			mockWorkflowDocumentStore.allNodes = [node];
			mockMatchCredentials.mockImplementation((target: typeof node) => {
				target.credentials.slackApi = { id: 'c1', name: 'New' };
			});
			mockInitializeWorkspace.mockResolvedValueOnce({
				workflowDocumentStore: mockWorkflowDocumentStore,
			});
			const { init, credentialsStore } = setup();
			const credentials = Promise.withResolvers<boolean>();
			credentialsStore.isWaitingForUsableCredentials = true;
			credentialsStore.waitForUsableCredentials.mockReturnValue(credentials.promise);

			await init.initializeData();
			await init.openWorkflow({ id: 'wf-1', name: 'Saved' } as IWorkflowDb);
			expect(mockUpdateNodesCredentialsIssues).not.toHaveBeenCalled();

			credentials.resolve(true);
			await flushPromises();

			expect(mockWorkflowDocumentStore.updateNodeById).toHaveBeenCalledWith('n1', {
				credentials: { slackApi: { id: 'c1', name: 'New' } },
			});
			expect(node.credentials.slackApi.name).toBe('Old');
			expect(mockUpdateNodesCredentialsIssues).toHaveBeenCalled();
		});

		it('does not change a workflow that the user left during the load', async () => {
			const left = { ...mockWorkflowDocumentStore, allNodes: [{ id: 'n1', credentials: {} }] };
			mockInitializeWorkspace
				.mockResolvedValueOnce({ workflowDocumentStore: left })
				.mockResolvedValueOnce({ workflowDocumentStore: mockWorkflowDocumentStore });
			const { init, credentialsStore } = setup();
			const credentials = Promise.withResolvers<boolean>();
			credentialsStore.isWaitingForUsableCredentials = true;
			credentialsStore.waitForUsableCredentials.mockReturnValue(credentials.promise);

			await init.openWorkflow({ id: 'wf-1', name: 'First' } as IWorkflowDb);
			await init.openWorkflow({ id: 'wf-2', name: 'Second' } as IWorkflowDb);
			credentials.resolve(true);
			await flushPromises();

			expect(mockMatchCredentials).not.toHaveBeenCalled();
			// Only the open workflow gets the checks.
			expect(mockUpdateNodesCredentialsIssues).toHaveBeenCalledTimes(1);
		});

		it('checks the credential issues also when the credentials do not load', async () => {
			mockInitializeWorkspace.mockResolvedValueOnce({
				workflowDocumentStore: mockWorkflowDocumentStore,
			});
			const { init, credentialsStore } = setup();
			credentialsStore.isWaitingForUsableCredentials = true;
			credentialsStore.waitForUsableCredentials.mockResolvedValue(false);

			await init.initializeData();
			await init.openWorkflow({ id: 'wf-1', name: 'Saved' } as IWorkflowDb);
			await flushPromises();

			expect(mockUpdateNodesCredentialsIssues).toHaveBeenCalled();
			expect(mockMatchCredentials).not.toHaveBeenCalled();
		});

		it('requests the background data also when the workflow does not load', async () => {
			const { init, credentialsStore, workflowsListStore } = setup();
			workflowsListStore.fetchWorkflow.mockRejectedValue(new Error('failed'));

			await init.initializeData();
			await init.initializeWorkflow();

			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledTimes(1);
		});

		it('does not request the active workflows again when the list is loaded', async () => {
			const { init, workflowsListStore } = setup();
			workflowsListStore.activeWorkflows = ['wf-1'];

			await init.initializeData();
			await init.openWorkflow({ id: 'wf-1', name: 'Saved' } as IWorkflowDb);

			expect(workflowsListStore.fetchActiveWorkflows).not.toHaveBeenCalled();
		});
	});

	it('waits for the credentials of a new workflow', async () => {
		mockRoute.query = { new: 'true' };
		mockedStore(useProjectsStore).personalProject = { id: 'personal' } as Project;
		const credentialsStore = mockedStore(useCredentialsStore);
		const { promise, resolve } = Promise.withResolvers<never[]>();
		credentialsStore.fetchUsableCredentials.mockReturnValue(promise);
		let init!: ReturnType<typeof useWorkflowInitialization>;
		renderWithComposable((composable) => {
			init = composable;
		});

		let done = false;
		const initializing = init.initializeData().then(() => {
			done = true;
		});
		await flushPromises();
		expect(done).toBe(false);

		resolve([]);
		await initializing;
		expect(done).toBe(true);
	});

	describe('initializeData when the node types do not load', () => {
		it('shows the types-load error with the cause', async () => {
			const nodeTypesStore = mockedStore(useNodeTypesStore);
			const error = new Error('data worker failed');
			nodeTypesStore.loadNodeTypesIfNotLoaded.mockRejectedValueOnce(error);

			let initializeData!: () => Promise<void>;
			renderWithComposable((init) => {
				initializeData = init.initializeData;
			});
			await initializeData();

			const { showError } = vi.mocked(useToast).mock.results[0].value;
			expect(showError).toHaveBeenCalledWith(error, 'nodeView.showError.mounted1.title', {
				message: 'nodeView.showError.mounted1.message:',
			});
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

	describe('overlapping initialization runs', () => {
		function createDocumentStore(id: string) {
			return {
				...mockWorkflowDocumentStore,
				workflowId: id,
				setName: vi.fn(),
				setHomeProject: vi.fn(),
				setScopes: vi.fn(),
				setParentFolder: vi.fn(),
				setHydrated: vi.fn(),
				onNameChange: vi.fn(),
			};
		}

		async function startNewWorkflowThenOpenExisting() {
			const workflowIdRef = ref('new-wf');
			vi.mocked(useWorkflowId).mockReturnValueOnce(computed(() => workflowIdRef.value));
			const route = reactive({ ...mockRoute });
			route.query = { new: 'true' };
			route.meta = { nodeView: true };
			vi.mocked(useRoute).mockReturnValueOnce(route as unknown as ReturnType<typeof useRoute>);

			const newWorkflowStore = createDocumentStore('new-wf');
			const existingWorkflowStore = createDocumentStore('existing-wf');
			vi.mocked(useWorkflowDocumentStore).mockReturnValueOnce(
				newWorkflowStore as unknown as ReturnType<typeof useWorkflowDocumentStore>,
			);
			mockInitializeWorkspace.mockResolvedValueOnce({
				workflowDocumentStore: existingWorkflowStore,
			});

			const newWorkflowData = Promise.withResolvers<{ name: string; settings: object }>();
			vi.mocked(workflowsApi.getNewWorkflowData).mockReturnValueOnce(
				newWorkflowData.promise as ReturnType<typeof workflowsApi.getNewWorkflowData>,
			);
			const existingWorkflowData = Promise.withResolvers<IWorkflowDb>();
			mockedStore(useWorkflowsListStore).fetchWorkflow.mockReturnValueOnce(
				existingWorkflowData.promise,
			);

			let init!: ReturnType<typeof useWorkflowInitialization>;
			renderWithComposable((composable) => {
				init = composable;
			});

			const newWorkflowRun = init.initializeWorkflow(true);
			await flushPromises();
			workflowIdRef.value = 'existing-wf';
			route.query = {};
			const existingWorkflowRun = init.initializeWorkflow(true);

			return {
				init,
				existingWorkflowStore,
				newWorkflowRun,
				existingWorkflowRun,
				resolveNewWorkflow: () => newWorkflowData.resolve({ name: 'My workflow', settings: {} }),
				resolveExistingWorkflow: () =>
					existingWorkflowData.resolve({ id: 'existing-wf', name: 'Existing' } as IWorkflowDb),
			};
		}

		it('keeps loading until the latest run opens its workflow', async () => {
			const run = await startNewWorkflowThenOpenExisting();
			await flushPromises();

			run.resolveNewWorkflow();
			const newWorkflowCompleted = await run.newWorkflowRun;
			await flushPromises();

			const isLoadingAfterSupersededRun = run.init.isLoading.value;
			const initializedIdAfterSupersededRun = run.init.initializedWorkflowId.value;

			run.resolveExistingWorkflow();
			const existingWorkflowCompleted = await run.existingWorkflowRun;

			expect(newWorkflowCompleted).toBe(false);
			expect(existingWorkflowCompleted).toBe(true);
			expect(isLoadingAfterSupersededRun).toBe(true);
			expect(initializedIdAfterSupersededRun).toBeUndefined();
			expect(run.init.isLoading.value).toBe(false);
			expect(run.init.initializedWorkflowId.value).toBe('existing-wf');
			expect(run.init.currentWorkflowDocumentStore.value).toBe(run.existingWorkflowStore);
		});

		it('does not write to the newer workflow document from a superseded run', async () => {
			const run = await startNewWorkflowThenOpenExisting();
			await flushPromises();

			run.resolveExistingWorkflow();
			await run.existingWorkflowRun;
			run.resolveNewWorkflow();
			await run.newWorkflowRun;
			await flushPromises();

			expect(run.existingWorkflowStore.setName).not.toHaveBeenCalled();
			expect(run.existingWorkflowStore.setHomeProject).not.toHaveBeenCalled();
			expect(run.existingWorkflowStore.setHydrated).not.toHaveBeenCalled();
			expect(run.init.isLoading.value).toBe(false);
			expect(run.init.initializedWorkflowId.value).toBe('existing-wf');
			expect(run.init.currentWorkflowDocumentStore.value).toBe(run.existingWorkflowStore);
		});

		it('keeps the newer document store when a superseded run finishes opening its workflow', async () => {
			const workflowIdRef = ref('wf-x');
			vi.mocked(useWorkflowId).mockReturnValueOnce(computed(() => workflowIdRef.value));
			mockRoute.name = VIEWS.WORKFLOW;

			const storeX = createDocumentStore('wf-x');
			const storeY = createDocumentStore('wf-y');
			const workspaceX = Promise.withResolvers<{ workflowDocumentStore: typeof storeX }>();
			mockInitializeWorkspace
				.mockReturnValueOnce(workspaceX.promise)
				.mockResolvedValueOnce({ workflowDocumentStore: storeY });
			mockedStore(useWorkflowsListStore).fetchWorkflow.mockImplementation(
				async (id: string) => ({ id, name: id }) as IWorkflowDb,
			);
			const storeRef = shallowRef<typeof mockWorkflowDocumentStore | null>(null);

			let init!: ReturnType<typeof useWorkflowInitialization>;
			renderWithComposable((composable) => {
				init = composable;
			}, storeRef);

			const runX = init.initializeWorkflow(true);
			await flushPromises();
			workflowIdRef.value = 'wf-y';
			await init.initializeWorkflow(true);

			workspaceX.resolve({ workflowDocumentStore: storeX });
			await runX;

			expect(storeRef.value).toBe(storeY);
			expect(vi.mocked(disposeWorkflowDocumentStore)).toHaveBeenCalledWith(storeX);
			expect(vi.mocked(disposeWorkflowDocumentStore)).not.toHaveBeenCalledWith(storeY);
			expect(init.initializedWorkflowId.value).toBe('wf-y');
		});

		it('lets a forced refresh finish when an unforced run finds the workflow already initialized', async () => {
			mockRoute.name = VIEWS.WORKFLOW;
			const firstStore = createDocumentStore('wf-1');
			const refreshedStore = createDocumentStore('wf-1');
			mockInitializeWorkspace
				.mockResolvedValueOnce({ workflowDocumentStore: firstStore })
				.mockResolvedValueOnce({ workflowDocumentStore: refreshedStore });
			const refreshedWorkflow = Promise.withResolvers<IWorkflowDb>();
			mockedStore(useWorkflowsListStore)
				.fetchWorkflow.mockResolvedValueOnce({ id: 'wf-1', name: 'v1' } as IWorkflowDb)
				.mockReturnValueOnce(refreshedWorkflow.promise);
			const storeRef = shallowRef<typeof mockWorkflowDocumentStore | null>(null);

			let init!: ReturnType<typeof useWorkflowInitialization>;
			renderWithComposable((composable) => {
				init = composable;
			}, storeRef);

			await init.initializeWorkflow(true);
			const refresh = init.initializeWorkflow(true);
			await flushPromises();
			await init.initializeWorkflow(false);

			refreshedWorkflow.resolve({ id: 'wf-1', name: 'v2' } as IWorkflowDb);
			await refresh;

			expect(storeRef.value).toBe(refreshedStore);
			expect(init.isLoading.value).toBe(false);
		});

		it('does not open an in-flight workflow after a template blank redirect supersedes it', async () => {
			mockRoute.name = VIEWS.WORKFLOW;
			const workflowIdRef = ref('wf-x');
			vi.mocked(useWorkflowId).mockReturnValueOnce(computed(() => workflowIdRef.value));
			const workflowX = Promise.withResolvers<IWorkflowDb>();
			mockedStore(useWorkflowsListStore).fetchWorkflow.mockReturnValueOnce(workflowX.promise);
			const storeRef = shallowRef<typeof mockWorkflowDocumentStore | null>(null);

			let init!: ReturnType<typeof useWorkflowInitialization>;
			renderWithComposable((composable) => {
				init = composable;
			}, storeRef);

			const runX = init.initializeWorkflow(true);
			await flushPromises();
			useUIStore().isBlankRedirect = true;
			workflowIdRef.value = 'new-wf';
			await init.initializeWorkflow(true);

			workflowX.resolve({ id: 'wf-x', name: 'X' } as IWorkflowDb);
			const completed = await runX;

			expect(completed).toBe(false);
			expect(mockInitializeWorkspace).not.toHaveBeenCalled();
			expect(storeRef.value).toBeNull();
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
});
