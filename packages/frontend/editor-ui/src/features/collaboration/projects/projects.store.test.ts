import { setActivePinia, createPinia } from 'pinia';
import { nextTick, reactive } from 'vue';
import { vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { useProjectsStore } from './projects.store';
import * as projectsApi from './projects.api';
import * as workflowsEEApi from '@/app/api/workflows.ee';
import * as credentialsEEApi from '@/features/credentials/credentials.ee.api';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import type { Project, ProjectListItem, ProjectType } from './projects.types';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import { ProjectTypes } from './projects.types';
import type { ProjectRole, Scope } from '@n8n/permissions';
import type { FrontendSettings, ProjectPoolSettingsResponse } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { ResponseError } from '@n8n/rest-api-client/utils';
import { AxiosError, type AxiosResponse } from 'axios';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import * as workflowReviewsApi from '@/features/workflow-reviews/workflowReviews.api';
import * as restApiClient from '@n8n/rest-api-client';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import * as credentialsApi from '@/features/credentials/credentials.api';
import * as workflowsApi from '@/app/api/workflows';
import * as dataTableApi from '@/features/core/dataTable/dataTable.api';
import * as collectionsApi from '@/features/shared/knowledge/collections.api';

type MockRoute = {
	params: Record<string, string>;
	query: Record<string, string>;
	path: string;
};

// Minimal router mock to satisfy useRoute usage in the store
const { mockRoute } = vi.hoisted(() => ({
	mockRoute: { params: {}, query: {}, path: '' } as MockRoute,
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRoute: () => reactive(mockRoute),
}));

vi.mock('./projects.api', () => ({
	updateProject: vi.fn(),
	getProject: vi.fn(),
	addProjectMembers: vi.fn(),
	updateProjectMemberRole: vi.fn(),
	deleteProjectMember: vi.fn(),
}));

vi.mock('@/app/api/workflows.ee', () => ({ moveWorkflowToProject: vi.fn() }));
vi.mock('@/features/workflow-reviews/workflowReviews.api', () => ({
	getProjectWorkflowReviewSettings: vi.fn(),
	updateProjectWorkflowReviewSettings: vi.fn(),
}));
vi.mock('@/features/credentials/credentials.ee.api', () => ({
	moveCredentialToProject: vi.fn(),
}));
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal()),
	getProjectPoolSettings: vi.fn(),
}));
vi.mock('@/features/credentials/credentials.api', async (importOriginal) => ({
	...(await importOriginal()),
	getAllCredentials: vi.fn(),
}));
vi.mock('@/app/api/workflows', async (importOriginal) => ({
	...(await importOriginal()),
	getWorkflows: vi.fn(),
}));
vi.mock('@/features/core/dataTable/dataTable.api', async (importOriginal) => ({
	...(await importOriginal()),
	fetchDataTablesApi: vi.fn(),
}));
vi.mock('@/features/shared/knowledge/collections.api', async (importOriginal) => ({
	...(await importOriginal()),
	fetchProjectCollectionCount: vi.fn(),
}));

// Typed mocked facade for the API module
const mockedProjectsApi = vi.mocked(projectsApi);

describe('useProjectsStore.updateProject (partial payloads)', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
	});

	const makeStoreWithProject = () => {
		const store = useProjectsStore();
		// Seed myProjects and currentProject with proper typings
		const now = new Date().toISOString();
		const listItem: ProjectListItem = {
			id: 'p1',
			name: 'A',
			description: 'desc',
			icon: { type: 'icon', value: 'layers' },
			type: ProjectTypes.Team,
			createdAt: now,
			updatedAt: now,
			role: 'project:admin' as ProjectRole,
			scopes: [] as Scope[],
		};
		store.myProjects = [listItem];

		const project: Project = {
			id: 'p1',
			name: 'A',
			description: 'desc',
			icon: { type: 'icon', value: 'layers' },
			type: ProjectTypes.Team,
			createdAt: now,
			updatedAt: now,
			relations: [
				{ id: 'u1', email: 'x@y.z', firstName: 'X', lastName: 'Y', role: 'project:editor' },
			],
			scopes: ['project:read' as Scope],
			rolesManaged: false,
		};
		store.currentProject = project;
		return store;
	};

	it('updates name only when provided', async () => {
		const store = makeStoreWithProject();
		mockedProjectsApi.updateProject.mockResolvedValue(undefined);

		await store.updateProject('p1', { name: 'B' });

		expect(mockedProjectsApi.updateProject).toHaveBeenCalledWith(expect.anything(), 'p1', {
			name: 'B',
		});
		expect(store.myProjects[0].name).toBe('B');
		expect(store.myProjects[0].description).toBe('desc');
		expect(store.currentProject?.name).toBe('B');
		expect(store.currentProject?.description).toBe('desc');
		// No relations refetch
		expect(mockedProjectsApi.getProject).not.toHaveBeenCalled();
	});

	it('includes customTelemetryTags in payload and updates currentProject when provided', async () => {
		const store = makeStoreWithProject();
		mockedProjectsApi.updateProject.mockResolvedValue(undefined);
		const tags = [{ key: 'env', value: 'production' }];

		await store.updateProject('p1', { customTelemetryTags: tags });

		expect(mockedProjectsApi.updateProject).toHaveBeenCalledWith(expect.anything(), 'p1', {
			customTelemetryTags: tags,
		});
		expect(store.currentProject?.customTelemetryTags).toEqual(tags);
	});

	it('updates icon in myProjects and currentProject when provided', async () => {
		const store = makeStoreWithProject();
		mockedProjectsApi.updateProject.mockResolvedValue(undefined);
		const newIcon = { type: 'emoji' as const, value: '🚀' };

		await store.updateProject('p1', { icon: newIcon });

		expect(store.myProjects[0].icon).toEqual(newIcon);
		expect(store.currentProject?.icon).toEqual(newIcon);
	});

	it('omits customTelemetryTags from payload when not provided', async () => {
		const store = makeStoreWithProject();
		mockedProjectsApi.updateProject.mockResolvedValue(undefined);

		await store.updateProject('p1', { name: 'B' });

		expect(mockedProjectsApi.updateProject).toHaveBeenCalledWith(expect.anything(), 'p1', {
			name: 'B',
		});
		expect(mockedProjectsApi.updateProject).not.toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			expect.objectContaining({ customTelemetryTags: expect.anything() }),
		);
	});

	it('updates description only when provided', async () => {
		const store = makeStoreWithProject();
		mockedProjectsApi.updateProject.mockResolvedValue(undefined);

		await store.updateProject('p1', { description: 'new-desc' });

		expect(mockedProjectsApi.updateProject).toHaveBeenCalledWith(expect.anything(), 'p1', {
			description: 'new-desc',
		});
		expect(store.myProjects[0].description).toBe('new-desc');
		expect(store.myProjects[0].name).toBe('A');
		expect(store.currentProject?.description).toBe('new-desc');
		expect(store.currentProject?.name).toBe('A');
		expect(mockedProjectsApi.getProject).not.toHaveBeenCalled();
	});

	it('addMember calls API and refreshes current project', async () => {
		const store = makeStoreWithProject();
		mockedProjectsApi.addProjectMembers.mockResolvedValue(undefined);
		const now = new Date().toISOString();
		const serverProject: Project = {
			id: 'p1',
			name: 'A',
			description: 'desc',
			icon: { type: 'icon', value: 'layers' },
			type: ProjectTypes.Team,
			createdAt: now,
			updatedAt: now,
			relations: [
				{ id: 'u1', email: 'x@y.z', firstName: 'X', lastName: 'Y', role: 'project:editor' },
				{ id: 'u2', email: 'a@b.c', firstName: 'A', lastName: 'B', role: 'project:viewer' },
			],
			scopes: ['project:read' as Scope],
			rolesManaged: false,
		};
		mockedProjectsApi.getProject.mockResolvedValue(serverProject);

		await store.addMember('p1', { userId: 'u2', role: 'project:viewer' });
		expect(mockedProjectsApi.addProjectMembers).toHaveBeenCalledWith(expect.anything(), 'p1', [
			{ userId: 'u2', role: 'project:viewer' },
		]);
		expect(mockedProjectsApi.getProject).toHaveBeenCalledWith(expect.anything(), 'p1');
		expect(store.currentProject?.relations.length).toBe(2);
	});

	it('updateMemberRole calls API and refreshes current project', async () => {
		const store = makeStoreWithProject();
		mockedProjectsApi.updateProjectMemberRole.mockResolvedValue(undefined);
		const now = new Date().toISOString();
		const serverProject: Project = {
			id: 'p1',
			name: 'A',
			description: 'desc',
			icon: { type: 'icon', value: 'layers' },
			type: ProjectTypes.Team,
			createdAt: now,
			updatedAt: now,
			relations: [
				{ id: 'u1', email: 'x@y.z', firstName: 'X', lastName: 'Y', role: 'project:viewer' },
			],
			scopes: ['project:read' as Scope],
			rolesManaged: false,
		};
		mockedProjectsApi.getProject.mockResolvedValue(serverProject);

		await store.updateMemberRole('p1', 'u1', 'project:viewer');
		expect(mockedProjectsApi.updateProjectMemberRole).toHaveBeenCalledWith(
			expect.anything(),
			'p1',
			'u1',
			'project:viewer',
		);
		expect(mockedProjectsApi.getProject).toHaveBeenCalledWith(expect.anything(), 'p1');
	});

	it('removeMember calls API and refreshes current project', async () => {
		const store = makeStoreWithProject();
		mockedProjectsApi.deleteProjectMember.mockResolvedValue(undefined);
		const now = new Date().toISOString();
		const serverProject: Project = {
			id: 'p1',
			name: 'A',
			description: 'desc',
			icon: { type: 'icon', value: 'layers' },
			type: ProjectTypes.Team,
			createdAt: now,
			updatedAt: now,
			relations: [],
			scopes: ['project:read' as Scope],
			rolesManaged: false,
		};
		mockedProjectsApi.getProject.mockResolvedValue(serverProject);

		await store.removeMember('p1', 'u1');
		expect(mockedProjectsApi.deleteProjectMember).toHaveBeenCalledWith(
			expect.anything(),
			'p1',
			'u1',
		);
		expect(mockedProjectsApi.getProject).toHaveBeenCalledWith(expect.anything(), 'p1');
		expect(store.currentProject?.relations.length).toBe(0);
	});
});

describe('useProjectsStore.setProjectNavActiveIdByWorkflowHomeProject', () => {
	const route = reactive(mockRoute);

	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		route.params = {};
		route.query = {};
		route.path = '';
	});

	const now = new Date().toISOString();
	const makeProject = (id: string, type: ProjectType = ProjectTypes.Team): Project => ({
		id,
		name: `Project ${id}`,
		description: null,
		icon: { type: 'icon', value: 'layers' },
		type,
		createdAt: now,
		updatedAt: now,
		relations: [],
		scopes: [] as Scope[],
		rolesManaged: false,
	});

	const makeStore = () => {
		const store = useProjectsStore();
		store.personalProject = makeProject('personal-1', ProjectTypes.Personal);
		return store;
	};

	it('fetches the workflow home project when none is loaded', async () => {
		const store = makeStore();
		const teamProject = makeProject('team-1');
		mockedProjectsApi.getProject.mockResolvedValue(teamProject);

		await store.setProjectNavActiveIdByWorkflowHomeProject(teamProject);

		expect(mockedProjectsApi.getProject).toHaveBeenCalledWith(expect.anything(), 'team-1');
		expect(store.currentProject?.id).toBe('team-1');
		expect(store.projectNavActiveId).toBe('team-1');
	});

	it('fetches the workflow home project even when the route has a projectId query param', async () => {
		route.query = { projectId: 'team-1' };
		const store = makeStore();
		const teamProject = makeProject('team-1');
		mockedProjectsApi.getProject.mockResolvedValue(teamProject);

		await store.setProjectNavActiveIdByWorkflowHomeProject(teamProject);

		expect(mockedProjectsApi.getProject).toHaveBeenCalledWith(expect.anything(), 'team-1');
		expect(store.currentProject?.id).toBe('team-1');
	});

	it('replaces a previously loaded project that does not match the workflow home project', async () => {
		const store = makeStore();
		store.currentProject = makeProject('team-2');
		const teamProject = makeProject('team-1');
		mockedProjectsApi.getProject.mockResolvedValue(teamProject);

		await store.setProjectNavActiveIdByWorkflowHomeProject(teamProject);

		expect(mockedProjectsApi.getProject).toHaveBeenCalledWith(expect.anything(), 'team-1');
		expect(store.currentProject?.id).toBe('team-1');
	});

	it('marks a team workflow as shared when the user cannot read its home project', async () => {
		const store = makeStore();
		mockedProjectsApi.getProject.mockRejectedValueOnce(
			new ResponseError('Forbidden', { httpStatusCode: 403 }),
		);

		await store.setProjectNavActiveIdByWorkflowHomeProject(makeProject('team-1'));

		expect(store.currentProject).toBeNull();
		expect(store.projectNavActiveId).toBe('shared');
	});

	it('ignores a late 403 when a later call already set the nav for another workflow', async () => {
		const store = makeStore();
		let rejectFirst: (error: Error) => void = () => {};
		mockedProjectsApi.getProject.mockImplementationOnce(
			async () => await new Promise<Project>((_, reject) => (rejectFirst = reject)),
		);
		mockedProjectsApi.getProject.mockResolvedValueOnce(makeProject('team-2'));

		const first = store.setProjectNavActiveIdByWorkflowHomeProject(makeProject('team-1'));
		await store.setProjectNavActiveIdByWorkflowHomeProject(makeProject('team-2'));
		rejectFirst(new ResponseError('Forbidden', { httpStatusCode: 403 }));
		await first;

		expect(store.currentProject?.id).toBe('team-2');
		expect(store.projectNavActiveId).toBe('team-2');
	});

	it('rethrows other errors when it loads the workflow home project', async () => {
		const store = makeStore();
		mockedProjectsApi.getProject.mockRejectedValueOnce(
			new ResponseError('Error', { httpStatusCode: 500 }),
		);

		await expect(
			store.setProjectNavActiveIdByWorkflowHomeProject(makeProject('team-1')),
		).rejects.toThrow('Error');
	});

	it('does not refetch when the workflow home project is already loaded', async () => {
		const store = makeStore();
		store.currentProject = makeProject('team-1');

		await store.setProjectNavActiveIdByWorkflowHomeProject(makeProject('team-1'));

		expect(mockedProjectsApi.getProject).not.toHaveBeenCalled();
		expect(store.currentProject?.id).toBe('team-1');
	});

	it('sets the personal project as current for own personal workflows', async () => {
		route.query = { projectId: 'personal-1' };
		const store = makeStore();

		await store.setProjectNavActiveIdByWorkflowHomeProject(
			makeProject('personal-1', ProjectTypes.Personal),
		);

		expect(mockedProjectsApi.getProject).not.toHaveBeenCalled();
		expect(store.currentProject?.id).toBe('personal-1');
		expect(store.projectNavActiveId).toBe('personal-1');
	});

	it('marks workflows shared with the user as shared context', async () => {
		const store = makeStore();

		await store.setProjectNavActiveIdByWorkflowHomeProject(
			makeProject('other-personal', ProjectTypes.Personal),
			[makeProject('personal-1', ProjectTypes.Personal)],
		);

		expect(mockedProjectsApi.getProject).not.toHaveBeenCalled();
		expect(store.currentProject).toBeNull();
		expect(store.projectNavActiveId).toBe('shared');
	});

	it('clears the workflow project context when opening Reviews', async () => {
		const store = makeStore();
		store.currentProject = makeProject('team-1');
		await store.setProjectNavActiveIdByWorkflowHomeProject(store.currentProject);

		route.path = '/inbox';
		await nextTick();

		expect(store.projectNavActiveId).toBe('inbox');
		expect(store.currentProject).toBeNull();
	});
});

describe('useProjectsStore.hasTeamProjectQuota', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	it('keeps team project quota available on a protected instance', () => {
		useSettingsStore().settings = {
			enterprise: { projects: { team: { limit: 1 } } },
		} as FrontendSettings;
		useSourceControlStore().setPreferences({ branchReadOnly: true });
		const store = useProjectsStore();

		expect(store.hasTeamProjectQuota).toBe(true);
		expect(store.canCreateProjects).toBe(false);
	});
});

describe('useProjectsStore.moveResourceToProject', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
	});

	it('should return the workflow transfer result from the API', async () => {
		const result = { unpublishReasons: [] };
		vi.mocked(workflowsEEApi.moveWorkflowToProject).mockResolvedValue(result);
		const store = useProjectsStore();

		const returned = await store.moveResourceToProject('workflow', 'w1', 'p2', 'f1', ['c1']);

		expect(returned).toBe(result);
		expect(workflowsEEApi.moveWorkflowToProject).toHaveBeenCalledWith(expect.anything(), 'w1', {
			destinationProjectId: 'p2',
			destinationParentFolderId: 'f1',
			shareCredentials: ['c1'],
		});
	});

	it('should move a credential and return undefined', async () => {
		vi.mocked(credentialsEEApi.moveCredentialToProject).mockResolvedValue(undefined);
		const store = useProjectsStore();
		const credentialsStore = useCredentialsStore();
		vi.spyOn(credentialsStore, 'fetchAllCredentials').mockResolvedValue([]);

		const returned = await store.moveResourceToProject('credential', 'c1', 'p2');

		expect(returned).toBeUndefined();
		expect(credentialsEEApi.moveCredentialToProject).toHaveBeenCalledWith(
			expect.anything(),
			'c1',
			'p2',
		);
		expect(workflowsEEApi.moveWorkflowToProject).not.toHaveBeenCalled();
		expect(credentialsStore.fetchAllCredentials).toHaveBeenCalled();
	});
});

describe('useProjectsStore workflow review settings', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		mockRoute.params = { projectId: 'p1' };
	});

	afterEach(() => {
		mockRoute.params = {};
	});

	it('loads and saves the workflow review settings of a project', async () => {
		vi.mocked(workflowReviewsApi.getProjectWorkflowReviewSettings).mockResolvedValue({
			requiredByProject: false,
			requiredByInstance: false,
		});
		vi.mocked(workflowReviewsApi.updateProjectWorkflowReviewSettings).mockResolvedValue({
			requiredByProject: true,
			requiredByInstance: false,
		});
		const store = useProjectsStore();

		await store.fetchProjectWorkflowReviewSettings('p1');
		expect(store.currentProjectWorkflowReviewSettings).toEqual({
			requiredByProject: false,
			requiredByInstance: false,
		});

		await store.updateCurrentProjectWorkflowReviewSettings('p1', { requiredByProject: true });

		expect(workflowReviewsApi.updateProjectWorkflowReviewSettings).toHaveBeenCalledWith(
			expect.anything(),
			'p1',
			{ requiredByProject: true },
		);
		expect(store.currentProjectWorkflowReviewSettings).toEqual({
			requiredByProject: true,
			requiredByInstance: false,
		});
	});

	it('keeps the loaded value while the same project loads it again', async () => {
		vi.mocked(workflowReviewsApi.getProjectWorkflowReviewSettings).mockResolvedValue({
			requiredByProject: true,
			requiredByInstance: false,
		});
		const store = useProjectsStore();
		await store.fetchProjectWorkflowReviewSettings('p1');

		const reload = store.fetchProjectWorkflowReviewSettings('p1');

		expect(store.currentProjectWorkflowReviewSettings).toEqual({
			requiredByProject: true,
			requiredByInstance: false,
		});
		await reload;
	});

	it('clears the previous project value while a new project loads', async () => {
		vi.mocked(workflowReviewsApi.getProjectWorkflowReviewSettings).mockResolvedValue({
			requiredByProject: true,
			requiredByInstance: false,
		});
		const store = useProjectsStore();
		await store.fetchProjectWorkflowReviewSettings('p1');

		mockRoute.params = { projectId: 'p2' };
		const load = store.fetchProjectWorkflowReviewSettings('p2');

		expect(store.currentProjectWorkflowReviewSettings).toBeNull();
		await load;
	});

	it('clears the previous project value when the fetch for a new project fails', async () => {
		vi.mocked(workflowReviewsApi.getProjectWorkflowReviewSettings)
			.mockResolvedValueOnce({ requiredByProject: true, requiredByInstance: false })
			.mockRejectedValueOnce(new Error('network down'));
		const store = useProjectsStore();
		await store.fetchProjectWorkflowReviewSettings('p1');

		mockRoute.params = { projectId: 'p2' };
		await expect(store.fetchProjectWorkflowReviewSettings('p2')).rejects.toThrow('network down');

		expect(store.currentProjectWorkflowReviewSettings).toBeNull();
	});

	it('drops a response for a project that is no longer current', async () => {
		vi.mocked(workflowReviewsApi.getProjectWorkflowReviewSettings).mockResolvedValue({
			requiredByProject: true,
			requiredByInstance: false,
		});
		const store = useProjectsStore();
		const fetch = store.fetchProjectWorkflowReviewSettings('p1');

		mockRoute.params = { projectId: 'p2' };
		await fetch;

		expect(store.currentProjectWorkflowReviewSettings).toBeNull();
	});

	it('drops a saved value for a project that is no longer current', async () => {
		vi.mocked(workflowReviewsApi.updateProjectWorkflowReviewSettings).mockResolvedValue({
			requiredByProject: true,
			requiredByInstance: false,
		});
		const store = useProjectsStore();
		const save = store.updateCurrentProjectWorkflowReviewSettings('p1', {
			requiredByProject: true,
		});

		mockRoute.params = { projectId: 'p2' };
		await save;

		expect(store.currentProjectWorkflowReviewSettings).toBeNull();
	});
});

describe('useProjectsStore pool settings', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		mockRoute.params = { projectId: 'p1' };
	});

	afterEach(() => {
		mockRoute.params = {};
	});

	it('drops a response for a project that is no longer current', async () => {
		vi.mocked(restApiClient.getProjectPoolSettings).mockResolvedValue({
			defaultPool: 'pool-a',
			availablePools: ['pool-a'],
		});
		const store = useProjectsStore();
		const fetch = store.fetchProjectPoolSettings('p1');

		mockRoute.params = { projectId: 'p2' };
		await fetch;

		expect(store.currentProjectPoolSettings).toBeNull();
	});

	it('drops a response from an older fetch for the same project', async () => {
		const olderFetch = createDeferredPromise<ProjectPoolSettingsResponse>();
		vi.mocked(restApiClient.getProjectPoolSettings)
			.mockReturnValueOnce(olderFetch.promise)
			.mockResolvedValueOnce({ defaultPool: 'pool-b', availablePools: ['pool-a', 'pool-b'] });
		const store = useProjectsStore();
		const olderFetchDone = store.fetchProjectPoolSettings('p1');
		await store.fetchProjectPoolSettings('p1');

		olderFetch.resolve({ defaultPool: 'pool-a', availablePools: ['pool-a'] });
		await olderFetchDone;

		expect(store.currentProjectPoolSettings).toEqual({
			defaultPool: 'pool-b',
			availablePools: ['pool-a', 'pool-b'],
		});
	});
});

describe('useProjectsStore.getResourceCounts', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		vi.mocked(credentialsApi.getAllCredentials).mockResolvedValue([mock<ICredentialsResponse>()]);
		vi.mocked(workflowsApi.getWorkflows).mockResolvedValue(
			mock<Awaited<ReturnType<typeof workflowsApi.getWorkflows>>>({ count: 2 }),
		);
		vi.mocked(dataTableApi.fetchDataTablesApi).mockResolvedValue(
			mock<Awaited<ReturnType<typeof dataTableApi.fetchDataTablesApi>>>({ count: 0 }),
		);
	});

	it('counts the collections of the project', async () => {
		vi.mocked(collectionsApi.fetchProjectCollectionCount).mockResolvedValue(1);

		const counts = await useProjectsStore().getResourceCounts('project-1');

		expect(counts).toEqual({ credentials: 1, workflows: 2, dataTables: 0, collections: 1 });
	});

	it('still counts the other resources when the collections cannot be read', async () => {
		vi.mocked(collectionsApi.fetchProjectCollectionCount).mockRejectedValue(
			new ResponseError('Forbidden', { httpStatusCode: 403 }),
		);

		const counts = await useProjectsStore().getResourceCounts('project-1');

		expect(counts).toEqual({ credentials: 1, workflows: 2, dataTables: 0 });
	});

	it('still counts the other resources when the knowledge module is off', async () => {
		vi.mocked(collectionsApi.fetchProjectCollectionCount).mockRejectedValue(
			new AxiosError(
				'Request failed with status code 404',
				'ERR_BAD_REQUEST',
				undefined,
				undefined,
				{
					status: 404,
					data: '<!DOCTYPE html>',
				} as AxiosResponse,
			),
		);

		const counts = await useProjectsStore().getResourceCounts('project-1');

		expect(counts).toEqual({ credentials: 1, workflows: 2, dataTables: 0 });
	});

	it('fails when the collection count fails for an unexpected reason', async () => {
		vi.mocked(collectionsApi.fetchProjectCollectionCount).mockRejectedValue(
			new ResponseError('Internal Server Error', { httpStatusCode: 500 }),
		);

		await expect(useProjectsStore().getResourceCounts('project-1')).rejects.toThrow(
			'Internal Server Error',
		);
	});
});
