import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { Scope } from '@n8n/permissions';
import { mockedStore } from '@/__tests__/utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { useAgentPermissions, useCanExecuteAnyAgent } from '../composables/useAgentPermissions';

const PROJECT_ID = 'project-1';

const makeProject = (scopes: Scope[]): ProjectListItem => ({
	id: PROJECT_ID,
	name: 'Team Alpha',
	icon: { type: 'icon', value: 'folder' },
	type: ProjectTypes.Team,
	createdAt: '2024-01-01T00:00:00.000Z',
	updatedAt: '2024-01-01T00:00:00.000Z',
	role: 'project:editor',
	scopes,
});

describe('useAgentPermissions', () => {
	let projectsStore: ReturnType<typeof mockedStore<typeof useProjectsStore>>;
	let usersStore: ReturnType<typeof mockedStore<typeof useUsersStore>>;
	let sourceControlStore: ReturnType<typeof mockedStore<typeof useSourceControlStore>>;

	beforeEach(() => {
		setActivePinia(createTestingPinia());
		projectsStore = mockedStore(useProjectsStore);
		usersStore = mockedStore(useUsersStore);
		sourceControlStore = mockedStore(useSourceControlStore);
		projectsStore.myProjects = [];
		usersStore.currentUser = null;
		sourceControlStore.preferences = { branchReadOnly: false } as never;
	});

	it('grants permissions from project scopes when global scopes are absent', () => {
		projectsStore.myProjects = [
			makeProject([
				'agent:create',
				'agent:update',
				'agent:delete',
				'agent:publish',
				'agent:unpublish',
			]),
		];

		const { canCreate, canUpdate, canDelete, canPublish, canUnpublish } =
			useAgentPermissions(PROJECT_ID);

		expect(canCreate.value).toBe(true);
		expect(canUpdate.value).toBe(true);
		expect(canDelete.value).toBe(true);
		expect(canPublish.value).toBe(true);
		expect(canUnpublish.value).toBe(true);
	});

	it('grants permissions from global scopes when no project is found', () => {
		usersStore.currentUser = {
			globalScopes: [
				'agent:create',
				'agent:update',
				'agent:delete',
				'agent:publish',
				'agent:unpublish',
			],
		} as never;

		const { canCreate, canUpdate, canDelete, canPublish, canUnpublish } =
			useAgentPermissions(PROJECT_ID);

		expect(canCreate.value).toBe(true);
		expect(canUpdate.value).toBe(true);
		expect(canDelete.value).toBe(true);
		expect(canPublish.value).toBe(true);
		expect(canUnpublish.value).toBe(true);
	});

	it('grants permissions when either scope source allows the action', () => {
		projectsStore.myProjects = [makeProject(['agent:create', 'agent:update'])];
		usersStore.currentUser = {
			globalScopes: ['agent:delete'],
		} as never;

		const { canCreate, canUpdate, canDelete, canPublish } = useAgentPermissions(PROJECT_ID);

		expect(canCreate.value).toBe(true);
		expect(canUpdate.value).toBe(true);
		expect(canDelete.value).toBe(true);
		expect(canPublish.value).toBe(false);
	});

	it('returns false for every flag when no scopes match', () => {
		projectsStore.myProjects = [makeProject([])];
		usersStore.currentUser = { globalScopes: [] } as never;

		const { canCreate, canUpdate, canDelete, canPublish, canUnpublish } =
			useAgentPermissions(PROJECT_ID);

		expect(canCreate.value).toBe(false);
		expect(canUpdate.value).toBe(false);
		expect(canDelete.value).toBe(false);
		expect(canPublish.value).toBe(false);
		expect(canUnpublish.value).toBe(false);
	});

	// A project viewer holds execute and nothing else — the role that exists to look
	// at an agent and check it behaves, which is exactly what running evals is.
	it('grants execute to a role that cannot edit the agent', () => {
		projectsStore.myProjects = [makeProject(['agent:read', 'agent:list', 'agent:execute'])];

		const { canExecute, canUpdate } = useAgentPermissions(PROJECT_ID);

		expect(canExecute.value).toBe(true);
		expect(canUpdate.value).toBe(false);
	});

	it('withholds execute when neither scope source allows it', () => {
		projectsStore.myProjects = [makeProject(['agent:update'])];
		usersStore.currentUser = { globalScopes: [] } as never;

		expect(useAgentPermissions(PROJECT_ID).canExecute.value).toBe(false);
	});

	// A chat-only member holds execute but not read — canRead must count global
	// scopes too, so an instance owner sees the open-agent-page link even for a
	// project they are not an explicit member of.
	it('grants read from global scopes when no project is found', () => {
		usersStore.currentUser = { globalScopes: ['agent:read'] } as never;

		expect(useAgentPermissions(PROJECT_ID).canRead.value).toBe(true);
	});

	it('withholds read when neither scope source allows it', () => {
		projectsStore.myProjects = [makeProject(['agent:execute'])];
		usersStore.currentUser = { globalScopes: [] } as never;

		expect(useAgentPermissions(PROJECT_ID).canRead.value).toBe(false);
	});

	it('keeps read available in a read-only branch', () => {
		projectsStore.myProjects = [makeProject(['agent:read'])];
		sourceControlStore.preferences = { branchReadOnly: true } as never;

		expect(useAgentPermissions(PROJECT_ID).canRead.value).toBe(true);
	});

	// Running an agent writes no config, so a read-only branch is no reason to stop
	// it — unlike every mutating flag below.
	it('keeps execute available in a read-only branch', () => {
		projectsStore.myProjects = [makeProject(['agent:execute', 'agent:update'])];
		sourceControlStore.preferences = { branchReadOnly: true } as never;

		const { canExecute, canUpdate } = useAgentPermissions(PROJECT_ID);

		expect(canExecute.value).toBe(true);
		expect(canUpdate.value).toBe(false);
	});

	it('blocks every mutating flag when source control puts the branch in read-only mode', () => {
		projectsStore.myProjects = [
			makeProject([
				'agent:create',
				'agent:update',
				'agent:delete',
				'agent:publish',
				'agent:unpublish',
			]),
		];
		usersStore.currentUser = {
			globalScopes: [
				'agent:create',
				'agent:update',
				'agent:delete',
				'agent:publish',
				'agent:unpublish',
			],
		} as never;
		sourceControlStore.preferences = { branchReadOnly: true } as never;

		const { canCreate, canUpdate, canDelete, canPublish, canUnpublish } =
			useAgentPermissions(PROJECT_ID);

		expect(canCreate.value).toBe(false);
		expect(canUpdate.value).toBe(false);
		expect(canDelete.value).toBe(false);
		expect(canPublish.value).toBe(false);
		expect(canUnpublish.value).toBe(false);
	});
});

describe('useCanExecuteAnyAgent', () => {
	let projectsStore: ReturnType<typeof mockedStore<typeof useProjectsStore>>;
	let usersStore: ReturnType<typeof mockedStore<typeof useUsersStore>>;

	beforeEach(() => {
		setActivePinia(createTestingPinia());
		projectsStore = mockedStore(useProjectsStore);
		usersStore = mockedStore(useUsersStore);
		projectsStore.myProjects = [];
		usersStore.currentUser = null;
	});

	it('grants execute from global scopes when the user has no projects', () => {
		usersStore.currentUser = { globalScopes: ['agent:execute'] } as never;

		expect(useCanExecuteAnyAgent().value).toBe(true);
	});

	it('grants execute from one project when global scopes do not include it', () => {
		usersStore.currentUser = { globalScopes: [] } as never;
		projectsStore.myProjects = [makeProject(['agent:execute'])];

		expect(useCanExecuteAnyAgent().value).toBe(true);
	});

	it('withholds execute when a project allows update but not execute', () => {
		usersStore.currentUser = { globalScopes: [] } as never;
		projectsStore.myProjects = [makeProject(['agent:update'])];

		expect(useCanExecuteAnyAgent().value).toBe(false);
	});

	it('withholds execute when the user and their projects are absent', () => {
		expect(useCanExecuteAnyAgent().value).toBe(false);
	});
});
