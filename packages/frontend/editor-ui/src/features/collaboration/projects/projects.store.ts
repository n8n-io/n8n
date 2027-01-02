import { defineStore } from 'pinia';
import { ref, watch, computed } from 'vue';
import { useRoute } from 'vue-router';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import * as dataTableApi from '@/features/core/dataTable/dataTable.api';
import * as projectsApi from './projects.api';
import * as workflowsApi from '@/app/api/workflows';
import * as workflowsEEApi from '@/app/api/workflows.ee';
import * as credentialsApi from '@/features/credentials/credentials.api';
import * as credentialsEEApi from '@/features/credentials/credentials.ee.api';
import {
	getProjectPoolSettings,
	getProjectSecretProviderConnectionsByProjectId,
	updateProjectPoolSettings,
} from '@n8n/rest-api-client';
import type { Project, ProjectListItem, ProjectsCount } from './projects.types';
import { ProjectTypes } from './projects.types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { hasPermission } from '@/app/utils/rbac/permissions';
import type { IWorkflowDb } from '@/Interface';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { STORES } from '@n8n/stores';
import { ResponseError } from '@n8n/rest-api-client/utils';
import { isAxiosError } from 'axios';
import { useUsersStore } from '@n8n/stores/users.store';
import { getResourcePermissions } from '@n8n/permissions';
import type {
	CreateProjectDto,
	ProjectPoolSettingsResponse,
	ProjectWorkflowReviewSettingsResponse,
	SecretProviderConnection,
	UpdateProjectDto,
	UpdateProjectPoolSettingsDto,
	UpdateProjectWorkflowReviewSettingsDto,
	WorkflowTransferResult,
} from '@n8n/api-types';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { hasRole } from '@/app/utils/rbac/checks';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { fetchProjectCollectionCount } from '@/features/shared/knowledge/collections.api';
import {
	getProjectWorkflowReviewSettings,
	updateProjectWorkflowReviewSettings,
} from '@/features/workflow-reviews/workflowReviews.api';

export type ResourceCounts = {
	credentials: number;
	workflows: number;
	dataTables: number;
	/**
	 * The number of shared knowledge collections.
	 * It is missing when the collections can't be read, for example when the agents module is off.
	 */
	collections?: number;
};

function getHttpStatus(error: unknown): number | undefined {
	if (error instanceof ResponseError) {
		return error.httpStatusCode;
	}

	if (isAxiosError(error)) {
		return error.response?.status;
	}

	return undefined;
}

export const useProjectsStore = defineStore(STORES.PROJECTS, () => {
	const route = useRoute();
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();
	const credentialsStore = useCredentialsStore();
	const usersStore = useUsersStore();
	const sourceControlStore = useSourceControlStore();

	const projects = ref<ProjectListItem[]>([]);
	const myProjects = ref<ProjectListItem[]>([]);
	const personalProject = ref<Project | null>(null);
	const currentProject = ref<Project | null>(null);
	const currentProjectPoolSettings = ref<ProjectPoolSettingsResponse | null>(null);
	const { next: nextPoolSettingsFetch } = useLatestFetch();
	const currentProjectWorkflowReviewSettings = ref<ProjectWorkflowReviewSettingsResponse | null>(
		null,
	);
	const projectsCount = ref<ProjectsCount>({
		personal: 0,
		team: 0,
		public: 0,
	});
	const projectNavActiveIdState = ref<string | string[] | null>(null);

	const globalProjectPermissions = computed(
		() => getResourcePermissions(usersStore.currentUser?.globalScopes).project,
	);
	const availableProjects = computed(() =>
		globalProjectPermissions.value.list ? projects.value : myProjects.value,
	);

	const currentProjectId = computed(
		() =>
			(route.params?.projectId as string | undefined) ??
			(route.query?.projectId as string | undefined) ??
			currentProject.value?.id,
	);
	const isProjectHome = computed(() => route.path.includes('home'));
	const personalProjects = computed(() =>
		projects.value.filter((p) => p.type === ProjectTypes.Personal),
	);
	const teamProjects = computed(() => projects.value.filter((p) => p.type === ProjectTypes.Team));
	const teamProjectsLimit = computed(() => settingsStore.settings.enterprise.projects.team.limit);
	const isTeamProjectFeatureEnabled = computed<boolean>(() => teamProjectsLimit.value !== 0);
	const hasUnlimitedProjects = computed<boolean>(() => teamProjectsLimit.value === -1);
	const isTeamProjectLimitExceeded = computed<boolean>(
		() => projectsCount.value.team >= teamProjectsLimit.value,
	);
	const hasTeamProjectQuota = computed<boolean>(
		() =>
			hasUnlimitedProjects.value ||
			(isTeamProjectFeatureEnabled.value && !isTeamProjectLimitExceeded.value),
	);
	const canCreateProjects = computed<boolean>(
		() => hasTeamProjectQuota.value && !sourceControlStore.preferences.branchReadOnly,
	);
	const hasPermissionToCreateProjects = computed(() =>
		hasPermission(['rbac'], { rbac: { scope: 'project:create' } }),
	);
	const canViewProjects = computed(
		() => !settingsStore.isChatFeatureEnabled || !hasRole(['global:chatUser']),
	);

	const projectNavActiveId = computed<string | string[] | null>({
		get: () => route?.params?.projectId ?? projectNavActiveIdState.value,
		set: (value: string | string[] | null) => {
			projectNavActiveIdState.value = value;
		},
	});

	const setCurrentProject = (project: Project | null) => {
		currentProject.value = project;
	};

	const getAllProjects = async () => {
		projects.value = await projectsApi.getAllProjects(rootStore.restApiContext);
	};

	const getMyProjects = async () => {
		myProjects.value = await projectsApi.getMyProjects(rootStore.restApiContext);
	};

	const getPersonalProject = async () => {
		personalProject.value = await projectsApi.getPersonalProject(rootStore.restApiContext);
	};

	const getAvailableProjects = async () => {
		if (globalProjectPermissions.value.list) {
			await getAllProjects();
		} else {
			await getMyProjects();
		}
	};

	const searchProjects = async (params: {
		search?: string;
		take?: number;
		skip?: number;
		type?: 'personal' | 'team';
		activated?: boolean;
	}) => {
		return await projectsApi.searchProjects(rootStore.restApiContext, params);
	};

	const searchShareableProjects = async (params: {
		search?: string;
		take?: number;
		skip?: number;
		type?: 'personal' | 'team';
		activated?: boolean;
		includeServiceAccounts?: boolean;
	}) => {
		return await projectsApi.searchShareableProjects(rootStore.restApiContext, params);
	};

	const fetchProject = async (id: string) =>
		await projectsApi.getProject(rootStore.restApiContext, id);

	const getProject = async (id: string) => {
		currentProject.value = await fetchProject(id);
	};

	async function fetchAndSetProject(projectId: string) {
		if (projectId && currentProject.value?.id !== projectId) {
			const project = await fetchProject(projectId);
			setCurrentProject(project);
		}
	}

	async function refreshCurrentProject() {
		if (currentProjectId.value && currentProject.value?.id !== currentProjectId.value) {
			await fetchAndSetProject(currentProjectId.value);
		}
	}

	const createProject = async (project: CreateProjectDto): Promise<Project> => {
		const newProject = await projectsApi.createProject(rootStore.restApiContext, project);
		await getProjectsCount();
		myProjects.value = [...myProjects.value, newProject as unknown as ProjectListItem];
		return newProject;
	};

	const updateProject = async (id: Project['id'], projectData: UpdateProjectDto): Promise<void> => {
		const { name, icon, description, customTelemetryTags } = projectData;
		const payload: UpdateProjectDto = {};
		if (name !== undefined) payload.name = name;
		if (icon !== undefined) payload.icon = icon;
		if (description !== undefined) payload.description = description;
		if (customTelemetryTags !== undefined) payload.customTelemetryTags = customTelemetryTags;
		await projectsApi.updateProject(rootStore.restApiContext, id, payload);
		const projectIndex = myProjects.value.findIndex((p) => p.id === id);
		if (projectIndex !== -1) {
			if (name !== undefined) myProjects.value[projectIndex].name = name;
			if (icon !== undefined) myProjects.value[projectIndex].icon = icon;
			if (description !== undefined) myProjects.value[projectIndex].description = description;
		}
		if (currentProject.value) {
			if (name !== undefined) currentProject.value.name = name;
			if (icon !== undefined) currentProject.value.icon = icon;
			if (description !== undefined) currentProject.value.description = description;
			if (customTelemetryTags !== undefined)
				currentProject.value.customTelemetryTags = customTelemetryTags;
		}
		if (name !== undefined) {
			useFavoritesStore().renameFavorite(id, 'project', name);
		}
	};

	const fetchProjectPoolSettings = async (projectId: string): Promise<void> => {
		const isLatestPoolSettingsFetch = nextPoolSettingsFetch();
		currentProjectPoolSettings.value = null;
		const settings = await getProjectPoolSettings(rootStore.restApiContext, projectId);
		if (isLatestPoolSettingsFetch() && currentProjectId.value === projectId) {
			currentProjectPoolSettings.value = settings;
		}
	};

	const updateCurrentProjectPoolSettings = async (
		projectId: string,
		dto: UpdateProjectPoolSettingsDto,
	): Promise<void> => {
		currentProjectPoolSettings.value = await updateProjectPoolSettings(
			rootStore.restApiContext,
			projectId,
			dto,
		);
	};

	// The project that the loaded workflow review settings belong to.
	let workflowReviewSettingsProjectId: string | undefined;

	const fetchProjectWorkflowReviewSettings = async (projectId: string): Promise<void> => {
		// Each route change reloads the project. A reload of the same project keeps the loaded
		// settings, so the settings pages that depend on them do not disappear for a moment.
		if (workflowReviewSettingsProjectId !== projectId) {
			currentProjectWorkflowReviewSettings.value = null;
			workflowReviewSettingsProjectId = undefined;
		}
		const settings = await getProjectWorkflowReviewSettings(rootStore.restApiContext, projectId);
		// Drop a response that arrives after the user switched to another project.
		if (currentProjectId.value === projectId) {
			currentProjectWorkflowReviewSettings.value = settings;
			workflowReviewSettingsProjectId = projectId;
		}
	};

	const updateCurrentProjectWorkflowReviewSettings = async (
		projectId: string,
		dto: UpdateProjectWorkflowReviewSettingsDto,
	): Promise<void> => {
		const settings = await updateProjectWorkflowReviewSettings(
			rootStore.restApiContext,
			projectId,
			dto,
		);
		if (currentProjectId.value === projectId) {
			currentProjectWorkflowReviewSettings.value = settings;
			workflowReviewSettingsProjectId = projectId;
		}
	};

	const addMember = async (
		projectId: string,
		{ userId, role }: { userId: string; role: string },
	): Promise<void> => {
		await projectsApi.addProjectMembers(rootStore.restApiContext, projectId, [{ userId, role }]);
		await getProject(projectId);
	};

	const updateMemberRole = async (
		projectId: string,
		userId: string,
		role: string,
	): Promise<void> => {
		await projectsApi.updateProjectMemberRole(rootStore.restApiContext, projectId, userId, role);
		await getProject(projectId);
	};

	const removeMember = async (projectId: string, userId: string): Promise<void> => {
		await projectsApi.deleteProjectMember(rootStore.restApiContext, projectId, userId);
		await getProject(projectId);
	};

	const deleteProject = async (projectId: string, transferId?: string): Promise<void> => {
		await projectsApi.deleteProject(rootStore.restApiContext, projectId, transferId);
		await getProjectsCount();
		myProjects.value = myProjects.value.filter((p) => p.id !== projectId);
	};

	const getProjectsCount = async () => {
		projectsCount.value = await projectsApi.getProjectsCount(rootStore.restApiContext);
	};

	const setProjectNavActiveIdByWorkflowHomeProject = async (
		workflowHomeProject?: IWorkflowDb['homeProject'],
		sharedWithProjects?: IWorkflowDb['sharedWithProjects'],
	) => {
		// For personal shared workflows, we need to show "Shared with you"
		const isSharedWithMe =
			personalProject.value?.id !== workflowHomeProject?.id &&
			workflowHomeProject?.type === ProjectTypes.Personal &&
			sharedWithProjects?.some((project) => project.id === personalProject.value?.id);

		if (isSharedWithMe) {
			projectNavActiveId.value = 'shared';
			setCurrentProject(null);
			return;
		}

		if (workflowHomeProject?.type === ProjectTypes.Personal) {
			// Handle personal projects
			const isOwnPersonalProject = personalProject.value?.id === workflowHomeProject?.id;
			// If it's current user's personal project, set it as current project
			if (isOwnPersonalProject) {
				projectNavActiveId.value = workflowHomeProject?.id ?? null;
				currentProject.value = personalProject.value;
				return;
			} else {
				// Else default to overview page
				projectNavActiveId.value = 'home';
				return;
			}
		}

		// Handle team projects
		projectNavActiveId.value = workflowHomeProject?.id ?? null;
		// Compare against the loaded project, not currentProjectId: a `?projectId=` query param
		// makes currentProjectId truthy without currentProject ever being fetched
		if (workflowHomeProject?.id && currentProject.value?.id !== workflowHomeProject.id) {
			try {
				await getProject(workflowHomeProject.id);
			} catch (error) {
				// A user with a share on the workflow and no role in its home project cannot read it.
				if (!(error instanceof ResponseError) || error.httpStatusCode !== 403) throw error;
				// A later call for another workflow owns the nav now.
				if (projectNavActiveId.value !== workflowHomeProject.id) return;
				projectNavActiveId.value = 'shared';
				setCurrentProject(null);
			}
		}
	};

	const moveResourceToProject = async (
		resourceType: 'workflow' | 'credential' | 'dataTable',
		resourceId: string,
		projectId: string,
		parentFolderId?: string,
		shareCredentials?: string[],
	): Promise<WorkflowTransferResult | undefined> => {
		if (resourceType === 'workflow') {
			return await workflowsEEApi.moveWorkflowToProject(rootStore.restApiContext, resourceId, {
				destinationProjectId: projectId,
				destinationParentFolderId: parentFolderId,
				shareCredentials,
			});
		}

		await credentialsEEApi.moveCredentialToProject(rootStore.restApiContext, resourceId, projectId);
		await credentialsStore.fetchAllCredentials({ projectId: currentProjectId.value });
		return undefined;
	};

	const countProjectCollections = async (projectId: string): Promise<number | undefined> => {
		try {
			return await fetchProjectCollectionCount(rootStore.restApiContext, projectId);
		} catch (error) {
			// Make sure that an unexpected error stops the dialog, so a project never looks empty by mistake.
			// A 404 without a JSON body comes when the knowledge module is off.
			const httpStatus = getHttpStatus(error);
			const isCountUnavailable = httpStatus === 403 || httpStatus === 404;
			if (!isCountUnavailable) {
				throw error;
			}

			return undefined;
		}
	};

	const getResourceCounts = async (projectId: string): Promise<ResourceCounts> => {
		const [credentials, workflows, dataTables, collections] = await Promise.all([
			credentialsApi.getAllCredentials(rootStore.restApiContext, { filter: { projectId } }),
			workflowsApi.getWorkflows(rootStore.restApiContext, { projectId }),
			dataTableApi.fetchDataTablesApi(rootStore.restApiContext, projectId),
			countProjectCollections(projectId),
		]);

		return {
			credentials: credentials.length,
			workflows: workflows.count,
			dataTables: dataTables.count,
			...(collections === undefined ? {} : { collections }),
		};
	};

	const getProjectSecretProviders = async (
		projectId: string,
	): Promise<SecretProviderConnection[]> => {
		return await getProjectSecretProviderConnectionsByProjectId(
			rootStore.restApiContext,
			projectId,
		);
	};

	watch(
		route,
		async (newRoute) => {
			projectNavActiveId.value = null;

			if (newRoute?.path?.includes('home')) {
				projectNavActiveId.value = 'home';
				setCurrentProject(null);
			}

			if (newRoute?.path?.includes('shared')) {
				projectNavActiveId.value = 'shared';
				setCurrentProject(null);
			}

			if (newRoute?.path?.includes('assistant')) {
				projectNavActiveId.value = 'instance-ai';
				setCurrentProject(null);
			}

			if (newRoute?.path?.includes('/inbox')) {
				projectNavActiveId.value = 'inbox';
				setCurrentProject(null);
			}

			if (newRoute?.path?.includes('workflow/')) {
				if (currentProjectId.value) {
					projectNavActiveId.value = currentProjectId.value;
				} else {
					projectNavActiveId.value = 'home';
				}
			}

			if (!newRoute?.params?.projectId) {
				return;
			}

			await getProject(newRoute.params.projectId as string);
		},
		{ immediate: true },
	);

	return {
		projects,
		availableProjects,
		myProjects,
		personalProject,
		currentProject,
		currentProjectId,
		isProjectHome,
		personalProjects,
		teamProjects,
		teamProjectsLimit,
		hasUnlimitedProjects,
		hasTeamProjectQuota,
		canCreateProjects,
		canViewProjects,
		hasPermissionToCreateProjects,
		isTeamProjectFeatureEnabled,
		globalProjectPermissions,
		projectNavActiveId,
		setCurrentProject,
		searchProjects,
		searchShareableProjects,
		getAllProjects,
		getMyProjects,
		getPersonalProject,
		getAvailableProjects,
		getProject,
		fetchProject,
		fetchAndSetProject,
		refreshCurrentProject,
		createProject,
		updateProject,
		currentProjectPoolSettings,
		fetchProjectPoolSettings,
		updateCurrentProjectPoolSettings,
		currentProjectWorkflowReviewSettings,
		fetchProjectWorkflowReviewSettings,
		updateCurrentProjectWorkflowReviewSettings,
		addMember,
		updateMemberRole,
		removeMember,
		deleteProject,
		getProjectsCount,
		setProjectNavActiveIdByWorkflowHomeProject,
		moveResourceToProject,
		getResourceCounts,
		getProjectSecretProviders,
	};
});
