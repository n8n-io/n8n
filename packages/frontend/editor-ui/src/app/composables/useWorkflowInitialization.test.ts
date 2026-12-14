import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref, shallowRef, defineComponent, h } from 'vue';
import { setActivePinia } from 'pinia';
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
import { mockedStore } from '@/__tests__/utils';
import { useToast } from '@n8n/composables/useToast';
import type { ICredentialType } from 'n8n-workflow';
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

	describe('type load failures', () => {
		const credentialType = { name: 'testApi', displayName: 'Test API', properties: [] };

		function setup(options?: Parameters<typeof useWorkflowInitialization>[0]) {
			let init!: ReturnType<typeof useWorkflowInitialization>;
			renderWithComposable(
				(value) => {
					init = value;
				},
				undefined,
				options,
			);
			const { showError } = vi.mocked(useToast).mock.results[0].value;
			return { init, showError };
		}

		it('shows the init toast for a type load failure without the option', async () => {
			mockedStore(useNodeTypesStore).loadNodeTypesIfNotLoaded.mockRejectedValueOnce(
				new Error('node types'),
			);
			const { init, showError } = setup();

			await init.initializeData();

			expect(showError).toHaveBeenCalledWith(
				expect.any(Error),
				'nodeView.showError.mounted1.title',
				expect.anything(),
			);
		});

		it('reports a node types failure without a toast when the option is set', async () => {
			mockedStore(useNodeTypesStore).loadNodeTypesIfNotLoaded.mockRejectedValueOnce(
				new Error('node types'),
			);
			const { init, showError } = setup({ showTypesLoadErrorInPlace: true });

			await init.initializeData();

			expect(showError).not.toHaveBeenCalled();
			expect(init.failedTypeLoads.value).toEqual({ nodeTypes: true, credentialTypes: false });
		});

		it('reports a credential types failure without a toast when the option is set', async () => {
			mockedStore(useCredentialsStore).fetchCredentialTypes.mockRejectedValueOnce(
				new Error('credential types'),
			);
			const { init, showError } = setup({ showTypesLoadErrorInPlace: true });

			await init.initializeData();

			expect(showError).not.toHaveBeenCalled();
			expect(init.failedTypeLoads.value).toEqual({ nodeTypes: false, credentialTypes: true });
		});

		it('still shows the init toast for other failures when the option is set', async () => {
			mockedStore(useWorkflowsListStore).fetchActiveWorkflows.mockRejectedValueOnce(
				new Error('active workflows'),
			);
			const { init, showError } = setup({ showTypesLoadErrorInPlace: true });

			await init.initializeData();

			expect(showError).toHaveBeenCalledWith(
				expect.any(Error),
				'nodeView.showError.mounted1.title',
				expect.anything(),
			);
			expect(init.failedTypeLoads.value).toEqual({ nodeTypes: false, credentialTypes: false });
		});

		it('reports no credential types failure when the store already holds the types', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.allCredentialTypes = [credentialType as ICredentialType];
			credentialsStore.fetchCredentialTypes.mockRejectedValueOnce(new Error('credential types'));
			const { init } = setup({ showTypesLoadErrorInPlace: true });

			await init.initializeData();

			expect(init.failedTypeLoads.value.credentialTypes).toBe(false);
		});

		it('clears a failure when the store fills without a retry', async () => {
			const nodeTypesStore = mockedStore(useNodeTypesStore);
			nodeTypesStore.loadNodeTypesIfNotLoaded.mockRejectedValueOnce(new Error('node types'));
			const { init } = setup({ showTypesLoadErrorInPlace: true });
			await init.initializeData();
			expect(init.failedTypeLoads.value.nodeTypes).toBe(true);

			nodeTypesStore.hasNodeTypes = true;

			expect(init.failedTypeLoads.value.nodeTypes).toBe(false);
		});

		it('retries the failed loads through the shared loads', async () => {
			const nodeTypesStore = mockedStore(useNodeTypesStore);
			const credentialsStore = mockedStore(useCredentialsStore);
			nodeTypesStore.loadNodeTypesIfNotLoaded
				.mockRejectedValueOnce(new Error('node types'))
				.mockImplementationOnce(async () => {
					nodeTypesStore.hasNodeTypes = true;
				});
			credentialsStore.fetchCredentialTypes
				.mockRejectedValueOnce(new Error('credential types'))
				.mockImplementationOnce(async () => {
					credentialsStore.allCredentialTypes = [credentialType as ICredentialType];
				});
			const { init } = setup({ showTypesLoadErrorInPlace: true });
			await init.initializeData();
			expect(init.failedTypeLoads.value).toEqual({ nodeTypes: true, credentialTypes: true });
			credentialsStore.fetchCredentialTypes.mockClear();

			await expect(init.retryTypeLoads()).resolves.toBe(true);

			expect(credentialsStore.fetchCredentialTypes).toHaveBeenCalledTimes(1);
			expect(credentialsStore.fetchCredentialTypes).toHaveBeenCalledWith(false);
			expect(nodeTypesStore.loadNodeTypesIfNotLoaded).toHaveBeenCalledTimes(2);
			expect(nodeTypesStore.getNodeTypes).not.toHaveBeenCalled();
			expect(init.failedTypeLoads.value).toEqual({ nodeTypes: false, credentialTypes: false });
		});

		it('keeps the failure when the retry fails', async () => {
			const nodeTypesStore = mockedStore(useNodeTypesStore);
			nodeTypesStore.loadNodeTypesIfNotLoaded.mockRejectedValue(new Error('node types'));
			const { init } = setup({ showTypesLoadErrorInPlace: true });
			await init.initializeData();

			await expect(init.retryTypeLoads()).resolves.toBe(false);

			expect(init.failedTypeLoads.value.nodeTypes).toBe(true);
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
});
