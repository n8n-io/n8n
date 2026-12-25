import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { computed, ref } from 'vue';
import { EnterpriseEditionFeature } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { AGENTS_MODULE_NAME } from '@/features/agents/constants';
import { useCreateAgent } from '@/features/agents/composables/useCreateAgent';
import { INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';
import { useInstanceAiAvailable } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { sortByProperty } from '@n8n/utils/sort/sort-by-property';
import { useToast } from '@n8n/composables/useToast';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useFoldersStore } from '@/features/core/folders/folders.store';
import { foldersEventBus } from '@/features/core/folders/folders.eventBus';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { VARIABLE_MODAL_KEY } from '@/features/settings/environments.ee/environments.constants';
import { PROJECT_DATA_TABLES } from '@/features/core/dataTable/constants';
import { COMMUNITY_PLUS_ENROLLMENT_MODAL } from '@/features/settings/usage/usage.constants';
import { getResourcePermissions } from '@n8n/permissions';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import type { Scope } from '@n8n/permissions';
import type { RouteLocationRaw } from 'vue-router';
import { updatedIconSet, type IconName } from '@n8n/design-system';
import { useCreateApp } from '@n8n/frontend-module-apps';
import { useOpenCreateMcpServerDialog } from '@n8n/frontend-module-mcp-servers';
import { useCustomMcpServerNaming } from '@/experiments/customMcpServers/customMcpServerNaming';
import { customMcpServersEnabled } from '@/experiments/customMcpServers/customMcpServersEnabled';

type ProjectIcon = IconName | { type: 'icon'; value: IconName } | { type: 'emoji'; value: string };

const isIconName = (icon: unknown): icon is IconName =>
	typeof icon === 'string' && Object.keys(updatedIconSet).includes(icon);

const isProjectIcon = (icon: unknown): icon is ProjectIcon =>
	isIconName(icon) ||
	(typeof icon === 'object' &&
		icon !== null &&
		'value' in icon &&
		typeof icon.value === 'string' &&
		'type' in icon &&
		(icon.type === 'emoji' || (icon.type === 'icon' && isIconName(icon.value))));

type BaseItem = {
	id: string;
	title: string;
	disabled?: boolean;
	icon?: ProjectIcon;
	route?: RouteLocationRaw;
};

type Item = BaseItem & {
	submenu?: BaseItem[];
};

export const useGlobalEntityCreation = () => {
	const CREATE_PROJECT_ID = 'create-project';
	const WORKFLOWS_MENU_ID = 'workflow';
	const CREDENTIALS_MENU_ID = 'credential';
	const VARIABLE_MENU_ID = 'variable';
	const DATA_TABLE_MENU_ID = 'data-table';
	const AGENTS_MENU_ID = 'agent';
	const APPS_MENU_ID = 'app';
	const MCP_SERVERS_MENU_ID = 'mcp-server';
	const INSTANCE_AI_THREAD_MENU_ID = 'instance-ai-thread';
	const FOLDER_MENU_ID = 'folder';
	const DEFAULT_ICON: IconName = 'layers';

	const settingsStore = useSettingsStore();
	const cloudPlanStore = useCloudPlanStore();
	const projectsStore = useProjectsStore();
	const sourceControlStore = useSourceControlStore();
	const usersStore = useUsersStore();
	const uiStore = useUIStore();
	const foldersStore = useFoldersStore();

	const router = useRouter();
	const i18n = useI18n();
	const toast = useToast();
	const telemetry = useTelemetry();
	const { createAgent } = useCreateAgent();
	const { createApp } = useCreateApp();
	const openCreateMcpServerDialog = useOpenCreateMcpServerDialog();
	const mcpServerNaming = useCustomMcpServerNaming();

	const isCreatingProject = ref(false);

	const folderProject = computed(
		() => projectsStore.currentProject ?? projectsStore.personalProject,
	);

	const displayProjects = computed(() =>
		sortByProperty(
			'name',
			projectsStore.myProjects.filter((p) => p.type === 'team'),
		),
	);

	const disabledWorkflow = (scopes: Scope[] = []): boolean =>
		sourceControlStore.preferences.branchReadOnly ||
		!getResourcePermissions(scopes).workflow.create;

	const disabledCredential = (scopes: Scope[] = []): boolean =>
		sourceControlStore.preferences.branchReadOnly ||
		!getResourcePermissions(scopes).credential.create;

	const disabledAgent = (scopes: Scope[] = []): boolean =>
		sourceControlStore.preferences.branchReadOnly || !getResourcePermissions(scopes).agent?.create;

	const isAgentsModuleActive = computed(() => settingsStore.isModuleActive(AGENTS_MODULE_NAME));
	const isAppsModuleActive = computed(() => settingsStore.isAppsEnabled);
	const disabledApp = (scopes: Scope[] = []): boolean =>
		sourceControlStore.preferences.branchReadOnly || !getResourcePermissions(scopes).app?.create;

	// The flag and the admin switch.
	const isMcpServersEnabled = computed(() => customMcpServersEnabled());
	const disabledMcpServer = (scopes: Scope[] = []): boolean =>
		sourceControlStore.preferences.branchReadOnly ||
		!getResourcePermissions(scopes).mcpServer?.create;

	const isInstanceAiAvailable = useInstanceAiAvailable();

	const instanceAiThreadItem = computed<Item | null>(() =>
		isInstanceAiAvailable.value
			? {
					id: INSTANCE_AI_THREAD_MENU_ID,
					title: i18n.baseText('projects.menu.create.instanceAiThread'),
					route: { name: INSTANCE_AI_VIEW },
				}
			: null,
	);

	const disabledDataTable = (scopes: Scope[] = []): boolean =>
		sourceControlStore.preferences.branchReadOnly ||
		!getResourcePermissions(scopes).dataTable?.create;

	const variableScopeSubmenu = computed<BaseItem[]>(() => {
		const readOnly = sourceControlStore.preferences.branchReadOnly;
		return [
			{ id: 'variable-title', title: i18n.baseText('projects.menu.create.in'), disabled: true },
			{
				id: 'variable-global',
				title: i18n.baseText('variables.modal.scope.global'),
				icon: 'database',
				disabled:
					readOnly ||
					!getResourcePermissions(usersStore.currentUser?.globalScopes).variable?.create,
			},
			{
				id: 'variable-personal',
				title: i18n.baseText('projects.menu.personal'),
				icon: 'user',
				disabled:
					readOnly ||
					!getResourcePermissions(projectsStore.personalProject?.scopes).projectVariable?.create,
			},
			...displayProjects.value.map((project) => ({
				id: `variable-${project.id}`,
				title: project.name as string,
				icon: isProjectIcon(project.icon) ? project.icon : DEFAULT_ICON,
				disabled: readOnly || !getResourcePermissions(project.scopes).projectVariable?.create,
			})),
		];
	});

	const variableItem = computed<Item | null>(() => {
		if (!settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables]) return null;
		const readOnly = sourceControlStore.preferences.branchReadOnly;
		return {
			id: VARIABLE_MENU_ID,
			title: i18n.baseText('projects.menu.create.variable'),
			disabled: readOnly,
			...(!readOnly && { submenu: variableScopeSubmenu.value }),
		};
	});

	const dataTableScopeSubmenu = computed<BaseItem[]>(() => [
		{ id: 'data-table-title', title: i18n.baseText('projects.menu.create.in'), disabled: true },
		{
			id: 'data-table-personal',
			title: i18n.baseText('projects.menu.personal'),
			icon: 'user',
			disabled: disabledDataTable(projectsStore.personalProject?.scopes),
			route: {
				name: PROJECT_DATA_TABLES,
				params: { projectId: projectsStore.personalProject?.id, new: 'new' },
			},
		},
		...displayProjects.value.map((project) => ({
			id: `data-table-${project.id}`,
			title: project.name as string,
			icon: isProjectIcon(project.icon) ? project.icon : DEFAULT_ICON,
			disabled: disabledDataTable(project.scopes),
			route: {
				name: PROJECT_DATA_TABLES,
				params: { projectId: project.id, new: 'new' },
			},
		})),
	]);

	const dataTableItem = computed<Item | null>(() => {
		if (!settingsStore.isDataTableFeatureEnabled) return null;
		const readOnly = sourceControlStore.preferences.branchReadOnly;
		if (displayProjects.value.length === 0) {
			return {
				id: DATA_TABLE_MENU_ID,
				title: i18n.baseText('projects.menu.create.dataTable'),
				disabled: disabledDataTable(projectsStore.personalProject?.scopes),
				route: {
					name: PROJECT_DATA_TABLES,
					params: { projectId: projectsStore.personalProject?.id, new: 'new' },
				},
			};
		}
		return {
			id: DATA_TABLE_MENU_ID,
			title: i18n.baseText('projects.menu.create.dataTable'),
			disabled: readOnly,
			...(!readOnly && { submenu: dataTableScopeSubmenu.value }),
		};
	});

	const folderItem = computed<Item | null>(() => {
		const canUserRegisterCommunityPlus = getResourcePermissions(
			usersStore.currentUser?.globalScopes,
		).community.register;
		const folderProjectPermissions = getResourcePermissions(folderProject.value?.scopes).folder;

		if (
			!settingsStore.isFoldersFeatureEnabled &&
			(settingsStore.deploymentType !== 'default' || !canUserRegisterCommunityPlus)
		) {
			return null;
		}

		return {
			id: FOLDER_MENU_ID,
			title: i18n.baseText('projects.menu.create.folder'),
			disabled:
				settingsStore.isFoldersFeatureEnabled &&
				(sourceControlStore.preferences.branchReadOnly || !folderProjectPermissions.create),
		};
	});

	const menu = computed<Item[]>(() => {
		const workflowTitle = i18n.baseText('projects.menu.create.workflow');
		const credentialTitle = i18n.baseText('projects.menu.create.credential');
		const agentTitle = i18n.baseText('projects.menu.create.agent');
		const appTitle = i18n.baseText('projects.menu.create.app');
		const mcpServerTitle = mcpServerNaming.text('menuCreate');
		const projectTitle = i18n.baseText('projects.menu.create.project');
		const instanceAiTrailing = instanceAiThreadItem.value ? [instanceAiThreadItem.value] : [];
		const variableTrailing = variableItem.value ? [variableItem.value] : [];
		const dataTableTrailing = dataTableItem.value ? [dataTableItem.value] : [];
		const folderTrailing = folderItem.value ? [folderItem.value] : [];

		// Community
		if (!projectsStore.isTeamProjectFeatureEnabled) {
			return [
				{
					id: 'workflow',
					title: workflowTitle,
					route: {
						name: VIEWS.NEW_WORKFLOW,
						query: {
							projectId: projectsStore.personalProject?.id,
						},
					},
				},
				{
					id: 'credential',
					title: credentialTitle,
					route: {
						name: VIEWS.CREDENTIALS,
						params: {
							projectId: projectsStore.personalProject?.id,
							credentialId: 'create',
						},
					},
				},
				...folderTrailing,
				...variableTrailing,
				...dataTableTrailing,
				...(isAgentsModuleActive.value
					? [
							{
								id: AGENTS_MENU_ID,
								title: agentTitle,
							},
						]
					: []),
				...(isAppsModuleActive.value
					? [
							{
								id: APPS_MENU_ID,
								title: appTitle,
								disabled: disabledApp(projectsStore.personalProject?.scopes),
							},
						]
					: []),
				...(isMcpServersEnabled.value
					? [
							{
								id: MCP_SERVERS_MENU_ID,
								title: mcpServerTitle,
								disabled: disabledMcpServer(projectsStore.personalProject?.scopes),
							},
						]
					: []),
				{
					id: CREATE_PROJECT_ID,
					title: projectTitle,
					disabled: true,
				},
				...instanceAiTrailing,
			];
		}

		// Team feature enabled but no team projects: skip submenus
		if (displayProjects.value.length === 0) {
			return [
				{
					id: WORKFLOWS_MENU_ID,
					title: workflowTitle,
					disabled:
						sourceControlStore.preferences.branchReadOnly ||
						disabledWorkflow(projectsStore.personalProject?.scopes),
					route: {
						name: VIEWS.NEW_WORKFLOW,
						query: { projectId: projectsStore.personalProject?.id },
					},
				},
				{
					id: CREDENTIALS_MENU_ID,
					title: credentialTitle,
					disabled:
						sourceControlStore.preferences.branchReadOnly ||
						disabledCredential(projectsStore.personalProject?.scopes),
					route: {
						name: VIEWS.PROJECTS_CREDENTIALS,
						params: { projectId: projectsStore.personalProject?.id, credentialId: 'create' },
					},
				},
				...folderTrailing,
				...variableTrailing,
				...dataTableTrailing,
				...(isAgentsModuleActive.value
					? [
							{
								id: AGENTS_MENU_ID,
								title: agentTitle,
								disabled: disabledAgent(projectsStore.personalProject?.scopes),
							},
						]
					: []),
				...(isAppsModuleActive.value
					? [
							{
								id: APPS_MENU_ID,
								title: appTitle,
								disabled: disabledApp(projectsStore.personalProject?.scopes),
							},
						]
					: []),
				...(isMcpServersEnabled.value
					? [
							{
								id: MCP_SERVERS_MENU_ID,
								title: mcpServerTitle,
								disabled: disabledMcpServer(projectsStore.personalProject?.scopes),
							},
						]
					: []),
				{
					id: CREATE_PROJECT_ID,
					title: projectTitle,
					disabled:
						!projectsStore.canCreateProjects || !projectsStore.hasPermissionToCreateProjects,
				},
				...instanceAiTrailing,
			] satisfies Item[];
		}

		// global
		return [
			{
				id: WORKFLOWS_MENU_ID,
				title: workflowTitle,
				disabled: sourceControlStore.preferences.branchReadOnly,

				...(!sourceControlStore.preferences.branchReadOnly && {
					submenu: [
						{
							id: 'workflow-title',
							title: i18n.baseText('projects.menu.create.in'),
							disabled: true,
						},
						{
							id: 'workflow-personal',
							title: i18n.baseText('projects.menu.personal'),
							icon: 'user',
							disabled: disabledWorkflow(projectsStore.personalProject?.scopes),
							route: {
								name: VIEWS.NEW_WORKFLOW,
								query: { projectId: projectsStore.personalProject?.id },
							},
						},
						...displayProjects.value.map((project) => ({
							id: `workflow-${project.id}`,
							title: project.name as string,
							icon: isProjectIcon(project.icon) ? project.icon : DEFAULT_ICON,
							disabled: disabledWorkflow(project.scopes),
							route: {
								name: VIEWS.NEW_WORKFLOW,
								query: { projectId: project.id },
							},
						})),
					],
				}),
			},
			{
				id: CREDENTIALS_MENU_ID,
				title: credentialTitle,
				disabled: sourceControlStore.preferences.branchReadOnly,
				...(!sourceControlStore.preferences.branchReadOnly && {
					submenu: [
						{
							id: 'credential-title',
							title: i18n.baseText('projects.menu.create.in'),
							disabled: true,
						},
						{
							id: 'credential-personal',
							title: i18n.baseText('projects.menu.personal'),
							icon: 'user',
							disabled: disabledCredential(projectsStore.personalProject?.scopes),
							route: {
								name: VIEWS.PROJECTS_CREDENTIALS,
								params: { projectId: projectsStore.personalProject?.id, credentialId: 'create' },
							},
						},
						...displayProjects.value.map((project) => ({
							id: `credential-${project.id}`,
							title: project.name as string,
							icon: isProjectIcon(project.icon) ? project.icon : DEFAULT_ICON,
							disabled: disabledCredential(project.scopes),
							route: {
								name: VIEWS.PROJECTS_CREDENTIALS,
								params: { projectId: project.id, credentialId: 'create' },
							},
						})),
					],
				}),
			},
			...variableTrailing,
			...folderTrailing,
			...dataTableTrailing,
			...(isAgentsModuleActive.value
				? [
						{
							id: AGENTS_MENU_ID,
							title: agentTitle,
							disabled: sourceControlStore.preferences.branchReadOnly,
							...(!sourceControlStore.preferences.branchReadOnly && {
								submenu: [
									{
										id: 'agent-title',
										title: i18n.baseText('projects.menu.create.in'),
										disabled: true,
									},
									{
										id: 'agent-personal',
										title: i18n.baseText('projects.menu.personal'),
										icon: 'user' as const,
										disabled: disabledAgent(projectsStore.personalProject?.scopes),
									},
									...displayProjects.value.map((project) => ({
										id: `agent-${project.id}`,
										title: project.name as string,
										icon: isProjectIcon(project.icon) ? project.icon : DEFAULT_ICON,
										disabled: disabledAgent(project.scopes),
									})),
								],
							}),
						},
					]
				: []),
			...(isAppsModuleActive.value
				? [
						{
							id: APPS_MENU_ID,
							title: appTitle,
							disabled: sourceControlStore.preferences.branchReadOnly,
							...(!sourceControlStore.preferences.branchReadOnly && {
								submenu: [
									{
										id: 'app-title',
										title: i18n.baseText('projects.menu.create.in'),
										disabled: true,
									},
									{
										id: 'app-personal',
										title: i18n.baseText('projects.menu.personal'),
										icon: 'user' as const,
										disabled: disabledApp(projectsStore.personalProject?.scopes),
									},
									...displayProjects.value.map((project) => ({
										id: `app-${project.id}`,
										title: project.name as string,
										icon: isProjectIcon(project.icon) ? project.icon : DEFAULT_ICON,
										disabled: disabledApp(project.scopes),
									})),
								],
							}),
						},
					]
				: []),
			...(isMcpServersEnabled.value
				? [
						{
							id: MCP_SERVERS_MENU_ID,
							title: mcpServerTitle,
							disabled: sourceControlStore.preferences.branchReadOnly,
							...(!sourceControlStore.preferences.branchReadOnly && {
								submenu: [
									{
										id: 'mcp-server-title',
										title: i18n.baseText('projects.menu.create.in'),
										disabled: true,
									},
									{
										id: 'mcp-server-personal',
										title: i18n.baseText('projects.menu.personal'),
										icon: 'user' as const,
										disabled: disabledMcpServer(projectsStore.personalProject?.scopes),
									},
									...displayProjects.value.map((project) => ({
										id: `mcp-server-${project.id}`,
										title: project.name as string,
										icon: isProjectIcon(project.icon) ? project.icon : DEFAULT_ICON,
										disabled: disabledMcpServer(project.scopes),
									})),
								],
							}),
						},
					]
				: []),
			{
				id: CREATE_PROJECT_ID,
				title: projectTitle,
				disabled: !projectsStore.canCreateProjects || !projectsStore.hasPermissionToCreateProjects,
			},
			...instanceAiTrailing,
		] satisfies Item[];
	});

	const createProject = async (uiContext?: string) => {
		isCreatingProject.value = true;

		try {
			const newProject = await projectsStore.createProject({
				name: i18n.baseText('projects.settings.newProjectName'),
				icon: { type: 'icon', value: DEFAULT_ICON },
				uiContext,
			});
			await router.push({ name: VIEWS.PROJECT_SETTINGS, params: { projectId: newProject.id } });
			toast.showMessage({
				title: i18n.baseText('projects.settings.save.successful.title', {
					interpolate: { projectName: newProject.name as string },
				}),
				type: 'success',
			});
		} catch (error) {
			toast.showError(error, i18n.baseText('projects.error.title'));
		} finally {
			isCreatingProject.value = false;
		}
	};

	const createFolder = async () => {
		const project = folderProject.value;
		if (!project) return;

		const parentName =
			project.type === 'personal'
				? i18n.baseText('projects.menu.personal')
				: (project.name ?? i18n.baseText('commandBar.projects.unnamed'));
		uiStore.openCreateFolderModal(parentName, async (folderName) => {
			try {
				const newFolder = await foldersStore.createFolder(folderName, project.id);
				const newFolderURL = router.resolve({
					name: VIEWS.PROJECTS_FOLDERS,
					params: { projectId: project.id, folderId: newFolder.id },
				}).href;
				toast.showToast({
					title: i18n.baseText('folders.add.success.title'),
					message: i18n.baseText('folders.add.success.message', {
						interpolate: { link: newFolderURL, folderName: newFolder.name },
					}),
					type: 'success',
				});
				foldersEventBus.emit('folder-created', { projectId: project.id });
				telemetry.track(TELEMETRY_EVENT.PLATFORM.USER_CREATED_FOLDER, {
					resource_type: 'workflow',
					folder_id: newFolder.id,
				});
			} catch (error) {
				toast.showError(error, i18n.baseText('folders.create.error.title'));
			}
		});
	};

	const handleSelect = (id: string) => {
		if (id === FOLDER_MENU_ID) {
			if (!settingsStore.isFoldersFeatureEnabled) {
				uiStore.openModalWithData({
					name: COMMUNITY_PLUS_ENROLLMENT_MODAL,
					data: {
						customHeading: i18n.baseText('folders.registeredCommunity.cta.heading'),
					},
				});
			} else {
				void createFolder();
			}
			return;
		}

		if (id.startsWith('variable-') && id !== 'variable-title') {
			const projectId =
				id === 'variable-global'
					? ''
					: id === 'variable-personal'
						? (projectsStore.personalProject?.id ?? '')
						: id.slice('variable-'.length);
			uiStore.openModalWithData({ name: VARIABLE_MODAL_KEY, data: { mode: 'new', projectId } });
			telemetry.track('User clicked sidebar add variable button');
			return;
		}

		if (id.startsWith(DATA_TABLE_MENU_ID) && id !== 'data-table-title') {
			telemetry.track('User clicked sidebar add data table button');
			return;
		}

		// Agent items carry no `route` — the id is minted here, at click time,
		// instead of once when the (long-lived) menu computed re-evaluates.
		if (id === AGENTS_MENU_ID || (id.startsWith('agent-') && id !== 'agent-title')) {
			const projectId =
				id === AGENTS_MENU_ID || id === 'agent-personal'
					? (projectsStore.personalProject?.id ?? '')
					: id.slice('agent-'.length);
			createAgent('dropdown', projectId);
			return;
		}

		if (id === APPS_MENU_ID || (id.startsWith('app-') && id !== 'app-title')) {
			const projectId =
				id === APPS_MENU_ID || id === 'app-personal'
					? (projectsStore.personalProject?.id ?? '')
					: id.slice('app-'.length);
			createApp(projectId);
			return;
		}

		if (id === MCP_SERVERS_MENU_ID || (id.startsWith('mcp-server-') && id !== 'mcp-server-title')) {
			const projectId =
				id === MCP_SERVERS_MENU_ID || id === 'mcp-server-personal'
					? (projectsStore.personalProject?.id ?? '')
					: id.slice('mcp-server-'.length);
			void openCreateMcpServerDialog(projectId);
			return;
		}

		if (id !== CREATE_PROJECT_ID) return;

		if (projectsStore.canCreateProjects && projectsStore.hasPermissionToCreateProjects) {
			void createProject('universal_button');
			return;
		}

		void usePageRedirectionHelper().goToUpgrade('rbac', 'upgrade-rbac');
	};

	const projectsLimitReachedMessage = computed(() => {
		if (!projectsStore.hasPermissionToCreateProjects) {
			return i18n.baseText('projects.create.permissionDenied');
		}

		if (settingsStore.isCloudDeployment) {
			return i18n.baseText('projects.create.limitReached.cloud', {
				interpolate: {
					planName: cloudPlanStore.currentPlanData?.displayName ?? '',
					limit: projectsStore.teamProjectsLimit,
				},
			});
		}

		if (!projectsStore.isTeamProjectFeatureEnabled) {
			return i18n.baseText('projects.create.limitReached.self');
		}

		return i18n.baseText('projects.create.limitReached', {
			interpolate: {
				limit: projectsStore.teamProjectsLimit,
			},
		});
	});

	const createProjectAppendSlotName = computed(() => `item.append.${CREATE_PROJECT_ID}`);
	const createWorkflowsAppendSlotName = computed(() => `item.append.${WORKFLOWS_MENU_ID}`);
	const createCredentialsAppendSlotName = computed(() => `item.append.${CREDENTIALS_MENU_ID}`);
	const hasPermissionToCreateProjects = projectsStore.hasPermissionToCreateProjects;

	const upgradeLabel = computed(() => {
		if (settingsStore.isCloudDeployment) {
			return i18n.baseText('generic.upgrade');
		}

		if (!projectsStore.isTeamProjectFeatureEnabled) {
			return i18n.baseText('generic.enterprise');
		}

		return i18n.baseText('generic.upgrade');
	});

	return {
		menu,
		handleSelect,
		createProjectAppendSlotName,
		createWorkflowsAppendSlotName,
		createCredentialsAppendSlotName,
		projectsLimitReachedMessage,
		hasPermissionToCreateProjects,
		upgradeLabel,
		createProject,
		isCreatingProject,
		displayProjects,
	};
};
