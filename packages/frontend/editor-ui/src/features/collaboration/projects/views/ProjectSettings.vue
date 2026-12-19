<script lang="ts" setup>
import { ProjectSelfHealingSection } from '@n8n/frontend-module-self-healing';
import type { Role } from '@n8n/permissions';
import type { ServiceAccountResponse } from '@n8n/api-types';
import { getServiceAccounts } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch, onBeforeMount, onMounted, nextTick } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { deepCopy } from 'n8n-workflow';
import { useDebounceFn, useEventListener } from '@vueuse/core';
import { matchesAllTerms } from '@n8n/utils/search/matches-all-terms';
import { useUsersStore } from '@n8n/stores/users.store';
import { useI18n } from '@n8n/i18n';
import { type ResourceCounts, useProjectsStore } from '../projects.store';
import { DEFAULT_PROJECT_ICON } from '../projects.constants';
import type { Project, ProjectRelation, ProjectMemberData } from '../projects.types';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { useToast } from '@n8n/composables/useToast';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { DEBOUNCE_TIME, MODAL_CANCEL, MODAL_CONFIRM } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useMessage } from '@/app/composables/useMessage';
import ProjectDeleteDialog from '../components/ProjectDeleteDialog.vue';
import ProjectRoleUpgradeDialog from '../components/ProjectRoleUpgradeDialog.vue';
import ProjectMembersTable from '../components/ProjectMembersTable.vue';
import { useRolesStore } from '@n8n/stores/roles.store';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { isIconOrEmoji, type IconOrEmoji } from '@n8n/design-system';
import type { TableOptions } from '@n8n/design-system/legacy';
import type { SelectOptionBase, SelectValue, UserAction } from '@n8n/design-system';
import { isProjectRole } from '@/app/utils/typeGuards';
import ProjectExternalSecrets from '../components/ProjectExternalSecrets.vue';
import ProjectSettingsCustomTelemetryTags from '../components/ProjectSettingsCustomTelemetryTags.vue';
import { getResourcePermissions } from '@n8n/permissions';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { useWorkflowReviewsFeature } from '@/features/workflow-reviews/composables/useWorkflowReviewsFeature';
import {
	useProjectSettingsPages,
	type ProjectSettingsPageId,
} from '../composables/useProjectSettingsPages';
import ProjectSettingsNav from '@/features/collaboration/projects/components/ProjectSettingsNav.vue';

import {
	N8nAlert,
	N8nButton,
	N8nEnterpriseReadinessBadge,
	N8nFormInput,
	N8nIcon,
	N8nIconPicker,
	N8nInput,
	N8nPreviewBadge,
	N8nSelect2,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSettingsSaveBar,
	N8nSettingsSection,
	N8nText,
	N8nTooltip,
	N8nUserSelect,
} from '@n8n/design-system';
type FormDataDiff = {
	name?: string;
	description?: string;
	role?: ProjectRelation[];
	memberAdded?: ProjectRelation[];
	memberRemoved?: ProjectRelation[];
};

const usersStore = useUsersStore();
const i18n = useI18n();
const projectsStore = useProjectsStore();
const rolesStore = useRolesStore();
const cloudPlanStore = useCloudPlanStore();
const settingsStore = useSettingsStore();
const rootStore = useRootStore();
const toast = useToast();
const message = useMessage();
const router = useRouter();
const telemetry = useTelemetry();
const documentTitle = useDocumentTitle();
const { isWorkflowReviewsEnabled, isInstanceApprovalRequired } = useWorkflowReviewsFeature();

const canUpdateProject = computed(
	() => !!getResourcePermissions(projectsStore.currentProject?.scopes).project.update,
);

/** Changing the membership list is gated separately from editing project details. */
const canManageMembers = computed(
	() => !!getResourcePermissions(projectsStore.currentProject?.scopes).project.manageMembers,
);

const route = useRoute();
const { pagesFor } = useProjectSettingsPages();
const settingsPages = computed(() =>
	projectsStore.currentProject ? pagesFor(projectsStore.currentProject) : [],
);
/** The page in the URL, or the first page the user can open. */
const activePage = computed(() => {
	const section = route.params.section;
	return settingsPages.value.find((page) => page.id === section) ?? settingsPages.value[0] ?? null;
});
const isPage = (id: ProjectSettingsPageId) => activePage.value?.id === id;

const OTEL_DOCS_URL = 'https://docs.n8n.io/hosting/logging-monitoring/opentelemetry/';

const showSaveError = (error: Error) => {
	toast.showError(error, i18n.baseText('projects.settings.save.error.title'));
};

const dialogVisible = ref(false);
const upgradeDialogVisible = ref(false);

const isDirty = ref(false);
// The inputs report their validity only while their page is open, so the name is checked here too.
const isNameValid = ref(true);
const isDescriptionValid = ref(true);
const isTelemetryTagsValid = ref(true);
const isValid = computed(
	() =>
		isNameValid.value &&
		!!formData.value.name?.trim() &&
		isDescriptionValid.value &&
		isTelemetryTagsValid.value,
);
const resourceCounts = ref<ResourceCounts>({
	credentials: -1,
	dataTables: -1,
	workflows: -1,
});
const formData = ref<
	Pick<Project, 'name' | 'description' | 'relations'> & {
		customTelemetryTags: NonNullable<Project['customTelemetryTags']>;
		defaultPool: string | null;
		requiredByProject: boolean;
	}
>({
	name: '',
	description: '',
	relations: [],
	customTelemetryTags: [],
	defaultPool: null,
	requiredByProject: false,
});
// Used to skip one watcher sync after targeted server updates (e.g., immediate removal)
const suppressNextSync = ref(false);

const nameInput = ref<InstanceType<typeof N8nFormInput> | null>(null);

const projectIcon = ref<IconOrEmoji>({ ...DEFAULT_PROJECT_ICON });

const search = ref('');
const membersTableState = ref<TableOptions>({
	page: 0,
	itemsPerPage: 10,
	sortBy: [],
});

let latestUserSearchId = 0;
const userSearchResults = ref<typeof usersStore.allUsers>([]);

/**
 * Owners and admins can add standalone service accounts, with the feature flag on. The list of
 * service accounts leaves out the accounts of agents.
 */
const canAddServiceAccounts = computed(
	() =>
		settingsStore.isServiceAccountsEnabled &&
		hasPermission(['rbac'], { rbac: { scope: 'serviceAccount:list' } }),
);
const serviceAccountResults = ref<ServiceAccountResponse[]>([]);
/** Every service account that a search found. The users store does not hold service accounts. */
const knownServiceAccounts = ref(new Map<string, ServiceAccountResponse>());
/** A service account has no email, so the picker and the member list show this label there. */
const serviceAccountLabel = computed(() =>
	i18n.baseText('projects.settings.member.serviceAccount'),
);

function isServiceAccountMember(member: { id: string; kind?: 'person' | 'service' }) {
	return member.kind === 'service' || knownServiceAccounts.value.has(member.id);
}
const isLoadingUsers = ref(false);

const shouldFetchAllUsers = computed(
	() => hasPermission(['rbac'], { rbac: { scope: 'user:list' } }) || canManageMembers.value,
);

// Instance owners and admins reach every team project through their global
// role, so the backend lists them next to the real relations.
const implicitMembersById = computed(
	() =>
		new Map(
			(projectsStore.currentProject?.implicitMembers ?? []).map((member) => [member.id, member]),
		),
);

const usersList = computed(() => {
	const isAvailable = (id: string) =>
		// Adding them would create a relation that the member list gives no way to
		// remove again, and it would buy them nothing: they already have access.
		!(formData.value.relations || []).some((r) => r.id === id) &&
		!implicitMembersById.value.has(id);

	const people = userSearchResults.value.filter((user) => isAvailable(user.id));
	const serviceAccounts = serviceAccountResults.value
		.filter((account) => isAvailable(account.id))
		.map((account) => ({
			id: account.id,
			firstName: account.name,
			fullName: account.name,
			email: serviceAccountLabel.value,
			// The picker greys out a disabled account and marks it, as it does for a person.
			disabled: account.disabled,
		}));
	return [...people, ...serviceAccounts];
});

const firstLicensedRole = computed(
	() => rolesStore.processedProjectRoles.find((role) => role.licensed)?.slug,
);

const projectMembersActions = computed<Array<UserAction<ProjectMemberData>>>(() => {
	// Removing a member is part of managing the membership list, so it needs the
	// same scope as adding one — otherwise the action 403s from the API.
	if (rolesManaged.value || !canManageMembers.value) {
		return [];
	}
	return [
		{
			label: i18n.baseText('projects.settings.table.row.removeUser'),
			value: 'remove',
			guard: (member) =>
				member.id !== usersStore.currentUser?.id && member.role !== 'project:personalOwner',
		},
	];
});

const onAddMember = async (userId: string) => {
	if (!projectsStore.currentProject) return;
	const user = usersStore.usersById[userId];
	const serviceAccount = knownServiceAccounts.value.get(userId);
	if (!user && !serviceAccount) return;

	const role = firstLicensedRole.value;
	if (!role) return;

	// Optimistically update UI
	if (!formData.value.relations.find((r) => r.id === userId)) {
		formData.value.relations.push(
			serviceAccount
				? { id: userId, role, kind: 'service', firstName: serviceAccount.name }
				: { id: userId, role },
		);
	}

	try {
		suppressNextSync.value = true;
		await projectsStore.addMember(projectsStore.currentProject.id, { userId, role });
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('projects.settings.member.added.title'),
		});
		telemetry.track('User added member to project', {
			project_id: projectsStore.currentProject.id,
			target_user_id: userId,
			role,
		});
	} catch (error) {
		// Rollback optimistic change
		formData.value.relations = formData.value.relations.filter((r) => r.id !== userId);
		showSaveError(error);
	}
};

const onUpdateMemberRole = async ({ userId, role }: { userId: string; role: Role['slug'] }) => {
	if (!projectsStore.currentProject) {
		return;
	}

	const memberIndex = formData.value.relations.findIndex((r) => r.id === userId);
	if (memberIndex === -1) {
		return;
	}

	// Store original role for rollback
	const originalRole = formData.value.relations[memberIndex].role;

	// Update UI optimistically
	formData.value.relations[memberIndex].role = role;

	try {
		suppressNextSync.value = true;
		await projectsStore.updateMemberRole(projectsStore.currentProject.id, userId, role);
		void rolesStore.fetchRoles();
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('projects.settings.memberRole.updated.title'),
		});
		telemetry.track('User changed member role on project', {
			project_id: projectsStore.currentProject.id,
			target_user_id: userId,
			role,
		});
	} catch (error) {
		// Rollback to original role on API failure
		formData.value.relations[memberIndex].role = originalRole;
		toast.showError(error, i18n.baseText('projects.settings.memberRole.update.error.title'));
	}
};

const onTextInput = () => {
	isDirty.value = true;
};

const telemetryTagsRef = ref<InstanceType<typeof ProjectSettingsCustomTelemetryTags> | null>(null);

async function onRemoveMember(userId: string) {
	const current = projectsStore.currentProject;
	if (!current) return;

	const idx = formData.value.relations.findIndex((r) => r.id === userId);
	if (idx === -1) return;

	// Optimistically remove from UI
	const removed = formData.value.relations.splice(idx, 1)[0];

	// Only persist if user existed in server relations
	const isPersisted = current.relations.some((r) => r.id === userId);
	if (!isPersisted) return;

	try {
		// Prevent next sync from wiping unsaved edits
		suppressNextSync.value = true;
		await projectsStore.removeMember(current.id, userId);
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('projects.settings.member.removed.title'),
		});
		telemetry.track('User removed member from project', {
			project_id: current.id,
			target_user_id: userId,
		});
	} catch (error) {
		formData.value.relations.splice(idx, 0, removed);
		showSaveError(error);
	}
}

const onMembersListAction = async ({ action, userId }: { action: string; userId: string }) => {
	switch (action) {
		case 'remove':
			await onRemoveMember(userId);
			break;
		default:
			// no-op for now; future actions can be added here
			break;
	}
};

const resetFormData = () => {
	formData.value.relations = projectsStore.currentProject?.relations
		? deepCopy(projectsStore.currentProject.relations)
		: [];
	formData.value.name = projectsStore.currentProject?.name ?? '';
	formData.value.description = projectsStore.currentProject?.description ?? '';
	formData.value.customTelemetryTags = projectsStore.currentProject?.customTelemetryTags
		? deepCopy(projectsStore.currentProject.customTelemetryTags)
		: [];
	telemetryTagsRef.value?.resetTouched();
	formData.value.defaultPool = projectsStore.currentProjectPoolSettings?.defaultPool ?? null;
	resetWorkflowReviewFormData();
};

const hasWorkerPoolsChanges = (): boolean => {
	const stored = projectsStore.currentProjectPoolSettings?.defaultPool || null;
	// Treat empty string and null as equivalent (both mean "default queue")
	const current = formData.value.defaultPool || null;
	return current !== stored;
};

const onCancel = () => {
	resetFormData();
	isDirty.value = false;
};

const makeFormDataDiff = (): FormDataDiff => {
	const diff: FormDataDiff = {};
	if (!projectsStore.currentProject) {
		return diff;
	}

	if (formData.value.name !== projectsStore.currentProject.name) {
		diff.name = formData.value.name ?? '';
	}

	if (formData.value.description !== projectsStore.currentProject.description) {
		diff.description = formData.value.description ?? '';
	}

	if (formData.value.relations.length !== projectsStore.currentProject.relations.length) {
		diff.memberAdded = formData.value.relations.filter(
			(r) => !projectsStore.currentProject?.relations.find((cr) => cr.id === r.id),
		);
		diff.memberRemoved = projectsStore.currentProject.relations.filter(
			(cr) => !formData.value.relations.find((r) => r.id === cr.id),
		);
	}

	diff.role = formData.value.relations.filter((r) => {
		const currentRelation = projectsStore.currentProject?.relations.find((cr) => cr.id === r.id);
		return currentRelation?.role !== r.role && !diff.memberAdded?.find((ar) => ar.id === r.id);
	});

	return diff;
};

const sendTelemetry = (diff: FormDataDiff) => {
	const projectId = projectsStore.currentProject?.id;

	if (diff.name) {
		telemetry.track('User changed project name', { project_id: projectId, name: diff.name });
	}

	diff.memberAdded?.forEach((r) => {
		telemetry.track('User added member to project', {
			project_id: projectId,
			target_user_id: r.id,
			role: r.role,
		});
	});

	diff.memberRemoved?.forEach((r) => {
		telemetry.track('User removed member from project', {
			project_id: projectId,
			target_user_id: r.id,
		});
	});

	diff.role?.forEach((r) => {
		telemetry.track('User changed member role on project', {
			project_id: projectId,
			target_user_id: r.id,
			role: r.role,
		});
	});
};

const updateProject = async () => {
	if (!projectsStore.currentProject) {
		return;
	}
	try {
		const projectId = projectsStore.currentProject.id;
		const tasks: Array<Promise<void>> = [];

		tasks.push(
			projectsStore.updateProject(projectId, {
				name: formData.value.name ?? '',
				description: formData.value.description ?? '',
				...(settingsStore.isOtelCustomSpanAttributesEnabled
					? { customTelemetryTags: formData.value.customTelemetryTags }
					: {}),
			}),
		);

		if (hasWorkflowReviewChanges()) {
			tasks.push(
				projectsStore.updateCurrentProjectWorkflowReviewSettings(projectId, {
					requiredByProject: formData.value.requiredByProject,
				}),
			);
		}

		// While the pool settings load, the form can hold the pool of the previous project.
		if (isWorkerPoolsEnabled.value && !isLoadingPoolSettings.value && hasWorkerPoolsChanges()) {
			tasks.push(
				projectsStore.updateCurrentProjectPoolSettings(projectId, {
					defaultPool: formData.value.defaultPool ?? '',
				}),
			);
		}

		await Promise.all(tasks);
		isDirty.value = false;
	} catch (error) {
		showSaveError(error);
		throw error;
	}
};

const isSaving = ref(false);

const onSubmit = async () => {
	if (!isDirty.value || !isValid.value || isSaving.value) {
		return;
	}
	isSaving.value = true;
	try {
		await updateProject();
		const diff = makeFormDataDiff();
		sendTelemetry(diff);
		toast.showMessage({
			title: i18n.baseText('projects.settings.save.successful.title', {
				interpolate: { projectName: formData.value.name ?? '' },
			}),
			type: 'success',
		});
	} catch (error) {
		// Error already handled and displayed by updateProject()
		// Just prevent success toast/telemetry from executing
	} finally {
		isSaving.value = false;
	}
};

const onDelete = async () => {
	if (projectsStore.currentProjectId) {
		resourceCounts.value = await projectsStore.getResourceCounts(projectsStore.currentProjectId);
	}

	dialogVisible.value = true;
};

const onConfirmDelete = async (transferId?: string) => {
	try {
		if (projectsStore.currentProject) {
			const projectName = projectsStore.currentProject?.name ?? '';
			await projectsStore.deleteProject(projectsStore.currentProject.id, transferId);
			// The project no longer exists, so its pending edits cannot be saved
			isDirty.value = false;
			await router.push({ name: VIEWS.HOMEPAGE });
			toast.showMessage({
				title: i18n.baseText('projects.settings.delete.successful.title', {
					interpolate: { projectName },
				}),
				type: 'success',
			});
			dialogVisible.value = true;
		}
	} catch (error) {
		toast.showError(error, i18n.baseText('projects.settings.delete.error.title'));
	}
};

const selectProjectNameIfMatchesDefault = () => {
	if (formData.value.name === i18n.baseText('projects.settings.newProjectName')) {
		nameInput.value?.inputRef?.focus();
		nameInput.value?.inputRef?.select();
	}
};

const onIconUpdated = async () => {
	if (!projectsStore.currentProject) return;
	try {
		await projectsStore.updateProject(projectsStore.currentProject.id, {
			icon: projectIcon.value,
		});
		toast.showMessage({
			title: i18n.baseText('projects.settings.icon.update.successful.title'),
			type: 'success',
		});
	} catch (error) {
		showSaveError(error);
	}
};

const isWorkerPoolsEnabled = computed(() => settingsStore.isWorkerPoolsEnabled);

/** A select item can't hold an empty value, so the default queue gets its own. */
const DEFAULT_POOL = 'default-queue';

const workerPoolItems = computed<Array<SelectOptionBase<string>>>(() => [
	{ value: DEFAULT_POOL, label: i18n.baseText('projects.settings.workerPools.defaultQueue') },
	...(projectsStore.currentProjectPoolSettings?.availablePools ?? []).map((pool) => ({
		value: pool,
		label: pool,
	})),
]);

const onDefaultPoolUpdate = (value: SelectValue | undefined) => {
	formData.value.defaultPool = value === undefined || value === DEFAULT_POOL ? null : String(value);
	onTextInput();
};

const isLoadingPoolSettings = ref(false);
const { next: nextPoolSettingsFetch } = useLatestFetch();

const resetPoolSettingsFormData = () => {
	formData.value.defaultPool = projectsStore.currentProjectPoolSettings?.defaultPool ?? null;
};

const canConfigureWorkflowReviews = computed(
	() =>
		canUpdateProject.value &&
		isWorkflowReviewsEnabled.value &&
		projectsStore.currentProject?.type === ProjectTypes.Team,
);

// Hidden until the stored value loads, so a failed load never shows or saves "off".
const showWorkflowReviewSettings = computed(
	() =>
		canConfigureWorkflowReviews.value &&
		projectsStore.currentProjectWorkflowReviewSettings !== null,
);

const isLockedByInstance = computed(
	() =>
		isInstanceApprovalRequired.value ||
		projectsStore.currentProjectWorkflowReviewSettings?.requiredByInstance === true,
);

function resetWorkflowReviewFormData() {
	formData.value.requiredByProject =
		projectsStore.currentProjectWorkflowReviewSettings?.requiredByProject ?? false;
}

function hasWorkflowReviewChanges(): boolean {
	return (
		showWorkflowReviewSettings.value &&
		!isLockedByInstance.value &&
		formData.value.requiredByProject !==
			projectsStore.currentProjectWorkflowReviewSettings?.requiredByProject
	);
}

type RequireApprovalOption = 'perWorkflow' | 'always';

const requireApprovalOptions = computed<Array<SelectOptionBase<RequireApprovalOption>>>(() => [
	{
		value: 'perWorkflow',
		label: i18n.baseText('projects.settings.workflowReviews.requireApproval.option.perWorkflow'),
	},
	{
		value: 'always',
		label: i18n.baseText('projects.settings.workflowReviews.requireApproval.option.always'),
	},
]);

const requireApproval = computed<RequireApprovalOption>(() =>
	isLockedByInstance.value || formData.value.requiredByProject ? 'always' : 'perWorkflow',
);

const onRequireApprovalUpdate = (value: SelectValue | undefined) => {
	formData.value.requiredByProject = value === 'always';
	onTextInput();
};

// Skip one sync after targeted updates (e.g. removal) to preserve unsaved edits.
// Also the single hook reacting to the project becoming available (it loads asynchronously on a
// direct page load), so project-scoped data like the pool settings is fetched here too.
watch(
	() => projectsStore.currentProject,
	async (project, previousProject) => {
		if (suppressNextSync.value) {
			suppressNextSync.value = false;
			return;
		}
		// A section change updates the route, so the store fetches the same project again. Keep
		// the unsaved edits: the user did not leave the project settings.
		if (isDirty.value && project && project.id === previousProject?.id) {
			return;
		}
		resetFormData();
		await nextTick();
		selectProjectNameIfMatchesDefault();
		if (projectsStore.currentProject?.icon && isIconOrEmoji(projectsStore.currentProject.icon)) {
			projectIcon.value = projectsStore.currentProject.icon;
		}

		const projectId = projectsStore.currentProjectId;
		if (projectId && canConfigureWorkflowReviews.value) {
			void projectsStore
				.fetchProjectWorkflowReviewSettings(projectId)
				.catch(() => {
					// Non-fatal; the store stays cleared, so the setting stays hidden.
				})
				.finally(() => {
					// A late response for the previous project must not reset the current form.
					if (projectsStore.currentProjectId === projectId) resetWorkflowReviewFormData();
				});
		}
		if (canUpdateProject.value && projectId && isWorkerPoolsEnabled.value) {
			isLoadingPoolSettings.value = true;
			const isLatestPoolSettingsFetch = nextPoolSettingsFetch();
			await projectsStore
				.fetchProjectPoolSettings(projectId)
				.catch(() => {
					// Non-fatal; store has been cleared, fall back to defaults below.
				})
				.finally(() => {
					if (!isLatestPoolSettingsFetch()) return;
					resetPoolSettingsFormData();
					isLoadingPoolSettings.value = false;
				});
		}
	},
	{ immediate: true },
);

// Add users property to the relation objects,
// So that the table has access to the full user data
const relationUsers = computed<ProjectMemberData[]>(() => {
	const implicitMembers = implicitMembersById.value;
	const currentUserId = usersStore.currentUser?.id;

	const rows: ProjectMemberData[] = formData.value.relations.map((relation) => {
		const user = usersStore.usersById[relation.id];
		// Ensure type safety for UI display while preserving original role in formData
		const safeRole: Role['slug'] = isProjectRole(relation.role) ? relation.role : 'project:viewer';
		const implicitMember = implicitMembers.get(relation.id);
		const serviceAccount = isServiceAccountMember(relation);

		return {
			...user,
			...relation,
			role: safeRole,
			firstName:
				relation?.firstName ??
				user?.firstName ??
				knownServiceAccounts.value.get(relation.id)?.name ??
				null,
			lastName: relation?.lastName ?? user?.lastName ?? null,
			// A service account has no email. The label tells that the member is one.
			email: serviceAccount ? serviceAccountLabel.value : (relation?.email ?? user?.email ?? null),
			isCurrentUser: relation.id === currentUserId,
			...(implicitMember && {
				alwaysHasAccess: true,
				instanceRole: implicitMember.globalRole,
			}),
		};
	});

	// Append the implicit members who hold no relation, so the existing rows keep
	// their order.
	const rowIds = new Set(rows.map((row) => row.id));
	for (const member of implicitMembers.values()) {
		if (rowIds.has(member.id)) continue;
		rows.push({
			id: member.id,
			firstName: member.firstName ?? null,
			lastName: member.lastName ?? null,
			email: member.email ?? null,
			role: member.globalRole.slug,
			isPendingUser: usersStore.usersById[member.id]?.isPendingUser ?? false,
			isCurrentUser: member.id === currentUserId,
			alwaysHasAccess: true,
			instanceRole: member.globalRole,
		});
	}

	return rows;
});

const matchesUser = (
	query: string,
	user: { firstName?: string | null; lastName?: string | null; email?: string | null },
) => matchesAllTerms(query, [user.firstName, user.lastName, user.email]);

const filteredMembers = computed(() =>
	relationUsers.value.filter((member) => matchesUser(search.value, member)),
);

const memberSortName = (member: ProjectMemberData) =>
	`${member.firstName ?? ''} ${member.lastName ?? ''}`.trim() || (member.email ?? '');

// The project creator comes first and the current user second, so both are
// always on page one. Pending users have no name, so they sort by email.
const sortedMembers = computed(() => {
	const creatorId = projectsStore.currentProject?.creatorId;
	const currentUserId = usersStore.currentUser?.id;
	const rank = (member: ProjectMemberData) => {
		if (creatorId && member.id === creatorId) return 0;
		if (member.id === currentUserId) return 1;
		return 2;
	};

	return [...filteredMembers.value].sort(
		(a, b) =>
			rank(a) - rank(b) ||
			memberSortName(a).localeCompare(memberSortName(b), undefined, { sensitivity: 'base' }),
	);
});

const membersPageData = computed(() => {
	const { page, itemsPerPage } = membersTableState.value;
	const start = page * itemsPerPage;
	return {
		items: sortedMembers.value.slice(start, start + itemsPerPage),
		count: sortedMembers.value.length,
	};
});

// Step back when a removal empties the last page.
watch(
	() => sortedMembers.value.length,
	(count) => {
		const { page, itemsPerPage } = membersTableState.value;
		if (page > 0 && page * itemsPerPage >= count) {
			membersTableState.value.page = Math.max(0, Math.ceil(count / itemsPerPage) - 1);
		}
	},
);

const SEARCH_THRESHOLD = 10;
const shouldShowSearch = computed(() => relationUsers.value.length >= SEARCH_THRESHOLD);

// Clear search when input becomes hidden to avoid filtering with no way to clear
watch(shouldShowSearch, (show) => {
	if (!show && search.value) {
		search.value = '';
	}
});

// The filter applies on each keystroke, so the page must reset at the same time.
const onSearch = (value: string) => {
	search.value = value;
	membersTableState.value.page = 0;
};

const onUpdateMembersTableOptions = (options: TableOptions) => {
	membersTableState.value = options;
};

const searchUsers = async (query: string) => {
	const searchId = ++latestUserSearchId;

	isLoadingUsers.value = true;
	try {
		const projectId = projectsStore.currentProject?.id;
		if (!projectId) {
			userSearchResults.value = [];
			return;
		}

		const filter: Record<string, string> = {};
		if (query.trim()) {
			filter.fullText = query;
		}
		if (!shouldFetchAllUsers.value) {
			filter.projectId = projectId;
		}

		let serviceAccounts: ServiceAccountResponse[] = [];
		if (canAddServiceAccounts.value) {
			// The people must not depend on the service accounts. Their list can fail, for example
			// when the oauth-server module is off, and the picker then lists the people only.
			const [users, list] = await Promise.allSettled([
				usersStore.fetchUsers({ take: 50, filter }),
				getServiceAccounts(rootStore.restApiContext, {
					skip: 0,
					take: 50,
					search: query.trim() || undefined,
				}),
			]);
			if (users.status === 'rejected') throw users.reason;
			if (list.status === 'fulfilled') serviceAccounts = list.value.items;
		} else {
			// With the flag off, only the users load, as before.
			await usersStore.fetchUsers({ take: 50, filter });
		}
		// Only the latest request may set the results and the loading state.
		if (searchId !== latestUserSearchId) return;

		userSearchResults.value = usersStore.allUsers.filter((user) => matchesUser(query, user));
		serviceAccountResults.value = serviceAccounts;
		for (const account of serviceAccounts) knownServiceAccounts.value.set(account.id, account);
	} catch (error) {
		if (searchId !== latestUserSearchId) return;
		toast.showError(error, i18n.baseText('projects.settings.users.search.error'));
	} finally {
		if (searchId === latestUserSearchId) isLoadingUsers.value = false;
	}
};

const debouncedUserSearch = useDebounceFn(searchUsers, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));

onBeforeMount(async () => {
	if (!canManageMembers.value) return;
	await searchUsers('');
});

const rolesManaged = computed(() => projectsStore.currentProject?.rolesManaged ?? false);

// The icon saves on change, but the other fields need "Save". Warn before the user loses them.
useEventListener(window, 'beforeunload', (event) => {
	if (isDirty.value) {
		event.preventDefault();
	}
});

onBeforeRouteLeave(async (_to, _from, next) => {
	if (!isDirty.value) {
		next();
		return;
	}

	const response = await message.confirm(
		i18n.baseText('generic.unsavedWork.confirmMessage.message'),
		{
			title: i18n.baseText('generic.unsavedWork.confirmMessage.headline'),
			type: 'warning',
			confirmButtonText: i18n.baseText('generic.unsavedWork.confirmMessage.confirmButtonText'),
			cancelButtonText: i18n.baseText('generic.unsavedWork.confirmMessage.cancelButtonText'),
			showClose: true,
		},
	);

	if (response === MODAL_CONFIRM) {
		// An invalid form or a failed save stays dirty, so the user stays on the page
		if (isValid.value) {
			await onSubmit();
		}
		next(!isDirty.value);
		return;
	}

	if (response === MODAL_CANCEL) {
		onCancel();
		next();
		return;
	}

	next(false);
});

onMounted(async () => {
	documentTitle.set(i18n.baseText('projects.settings'));

	if (!canUpdateProject.value && !canManageMembers.value) return;

	selectProjectNameIfMatchesDefault();
	await rolesStore.fetchRoles();
});
</script>

<template>
	<!-- The settings pages list in a column on the page, next to the open page. -->
	<div :class="$style.shell">
		<ProjectSettingsNav />
		<N8nSettingsLayout :class="$style.page" data-test-id="project-settings-container">
			<N8nSettingsPageHeader
				v-if="activePage"
				:title="activePage.label"
				:description="activePage.description"
				:show-docs-link="isPage('span-attributes')"
				:docs-url="OTEL_DOCS_URL"
				data-test-id="project-settings-page-header"
			>
				<template v-if="isPage('self-healing')" #titleTrailing>
					<N8nPreviewBadge size="xsmall" data-test-id="self-healing-preview-badge" />
					<N8nEnterpriseReadinessBadge
						v-if="settingsStore.isEnterprisePlan"
						size="xsmall"
						data-test-id="self-healing-enterprise-readiness-badge"
					/>
				</template>
			</N8nSettingsPageHeader>

			<form :class="$style.form" @submit.prevent="onSubmit">
				<template v-if="canUpdateProject && isPage('general')">
					<N8nSettingsSection>
						<N8nSettingsRowGroup>
							<N8nSettingsRow layout="vertical">
								<template #info>
									<N8nText tag="label" for="projectName" bold size="medium" color="text-dark">
										{{ i18n.baseText('projects.settings.name') }}
									</N8nText>
								</template>
								<template #action>
									<div :class="$style.projectName">
										<N8nIconPicker
											v-model="projectIcon"
											:button-tooltip="i18n.baseText('projects.settings.iconPicker.button.tooltip')"
											show-color-picker
											@update:model-value="onIconUpdated"
										/>
										<N8nFormInput
											id="projectName"
											ref="nameInput"
											v-model="formData.name"
											label=""
											type="text"
											name="name"
											required
											data-test-id="project-settings-name-input"
											:class="$style.projectNameInput"
											@enter="onSubmit"
											@input="onTextInput"
											@validate="isNameValid = $event"
										/>
									</div>
								</template>
							</N8nSettingsRow>
							<N8nSettingsRow layout="vertical">
								<template #info>
									<N8nText
										tag="label"
										for="projectDescription"
										bold
										size="medium"
										color="text-dark"
									>
										{{ i18n.baseText('projects.settings.description') }}
									</N8nText>
								</template>
								<template #action>
									<N8nFormInput
										id="projectDescription"
										v-model="formData.description"
										label=""
										name="description"
										type="textarea"
										:maxlength="512"
										:autosize="{ minRows: 3, maxRows: 8 }"
										data-test-id="project-settings-description-input"
										:class="$style.projectDescriptionInput"
										@enter="onSubmit"
										@input="onTextInput"
										@validate="isDescriptionValid = $event"
									/>
								</template>
							</N8nSettingsRow>
						</N8nSettingsRowGroup>
					</N8nSettingsSection>

					<N8nSettingsSection :title="i18n.baseText('projects.settings.danger.title')">
						<N8nSettingsRowGroup>
							<N8nSettingsRow
								:title="i18n.baseText('projects.settings.danger.deleteProject')"
								:description="i18n.baseText('projects.settings.danger.message')"
							>
								<template #action>
									<N8nButton
										variant="destructive"
										native-type="button"
										data-test-id="project-settings-delete-button"
										@click.stop.prevent="onDelete"
										>{{ i18n.baseText('projects.settings.danger.deleteButton') }}</N8nButton
									>
								</template>
							</N8nSettingsRow>
						</N8nSettingsRowGroup>
					</N8nSettingsSection>
				</template>

				<N8nSettingsSection v-if="(canUpdateProject || canManageMembers) && isPage('members')">
					<div :class="$style.membersInputRow">
						<N8nUserSelect
							id="projectMembers"
							:class="$style.userSelect"
							size="large"
							:users="usersList"
							:current-user-id="usersStore.currentUser?.id"
							:placeholder="i18n.baseText('workflows.shareModal.select.placeholder')"
							data-test-id="project-members-select"
							remote
							:remote-method="debouncedUserSearch"
							:loading="isLoadingUsers"
							:disabled="rolesManaged || !canManageMembers"
							@update:model-value="onAddMember"
						>
							<template #prefix>
								<N8nIcon icon="search" />
							</template>
						</N8nUserSelect>
						<N8nInput
							v-if="shouldShowSearch"
							:class="$style.search"
							:model-value="search"
							:placeholder="i18n.baseText('projects.settings.members.search.placeholder')"
							clearable
							data-test-id="project-members-search"
							@update:model-value="onSearch"
						>
							<template #prefix>
								<N8nIcon icon="search" />
							</template>
						</N8nInput>
					</div>
					<N8nAlert
						v-if="rolesManaged"
						type="info"
						:title="i18n.baseText('settings.projectRolesManaged.description')"
						data-test-id="project-roles-managed-notice"
					/>
					<div v-if="relationUsers.length > 0" :class="$style.membersTableContainer">
						<ProjectMembersTable
							v-model:table-options="membersTableState"
							data-test-id="project-members-table"
							:data="membersPageData"
							:current-user-id="usersStore.currentUser?.id"
							:project-roles="rolesStore.processedProjectRoles"
							:actions="projectMembersActions"
							:can-edit-role="!rolesManaged && canManageMembers"
							@update:options="onUpdateMembersTableOptions"
							@update:role="onUpdateMemberRole"
							@show-role-upgrade-dialog="upgradeDialogVisible = true"
							@action="onMembersListAction"
						/>
					</div>
				</N8nSettingsSection>

				<N8nSettingsSection
					v-if="canUpdateProject && isPage('reviews') && showWorkflowReviewSettings"
				>
					<N8nSettingsRowGroup>
						<N8nSettingsRow>
							<template #info>
								<N8nText bold size="medium" color="text-dark">
									{{ i18n.baseText('projects.settings.workflowReviews.publishReviews.title') }}
									<N8nPreviewBadge class="ml-4xs" />
								</N8nText>
								<N8nText size="small" color="text-light">
									{{
										i18n.baseText('projects.settings.workflowReviews.publishReviews.description')
									}}
								</N8nText>
							</template>
						</N8nSettingsRow>
						<N8nSettingsRow
							:title="i18n.baseText('projects.settings.workflowReviews.requireApproval.title')"
						>
							<template #action>
								<N8nTooltip :disabled="!isLockedByInstance" placement="top">
									<template #content>
										{{ i18n.baseText('workflowReviews.enforcement.lockedByInstance') }}
									</template>
									<!-- A disabled select gets no hover events, so the wrapper takes them. -->
									<span :class="{ [$style.lockedControl]: isLockedByInstance }">
										<N8nSelect2
											:model-value="requireApproval"
											:items="requireApprovalOptions"
											size="medium"
											:disabled="isLockedByInstance"
											:aria-label="
												i18n.baseText('projects.settings.workflowReviews.requireApproval.title')
											"
											data-test-id="project-settings-require-approval-select"
											@update:model-value="onRequireApprovalUpdate"
										/>
									</span>
								</N8nTooltip>
							</template>
						</N8nSettingsRow>
					</N8nSettingsRowGroup>
				</N8nSettingsSection>

				<ProjectExternalSecrets v-if="isPage('external-secrets')" :class="$style.externalSecrets" />

				<ProjectSelfHealingSection
					v-if="isPage('self-healing') && projectsStore.currentProject"
					:project-id="projectsStore.currentProject.id"
				/>

				<N8nSettingsSection v-if="canUpdateProject && isPage('worker-pool')">
					<N8nSettingsRowGroup>
						<N8nSettingsRow
							:title="i18n.baseText('projects.settings.workerPools.runOn')"
							:description="i18n.baseText('projects.settings.workerPools.help')"
						>
							<template #action>
								<N8nSelect2
									:class="$style.poolSelect"
									:model-value="formData.defaultPool || DEFAULT_POOL"
									:items="workerPoolItems"
									:disabled="isLoadingPoolSettings"
									size="medium"
									:aria-label="i18n.baseText('projects.settings.workerPools.runOn')"
									data-test-id="project-settings-worker-pool-select"
									@update:model-value="onDefaultPoolUpdate"
								/>
							</template>
						</N8nSettingsRow>
					</N8nSettingsRowGroup>
				</N8nSettingsSection>

				<N8nSettingsSection v-if="canUpdateProject && isPage('span-attributes')">
					<ProjectSettingsCustomTelemetryTags
						ref="telemetryTagsRef"
						v-model="formData.customTelemetryTags"
						hide-description
						@update:model-value="onTextInput"
						@validate="isTelemetryTagsValid = $event"
					/>
				</N8nSettingsSection>
			</form>

			<ProjectDeleteDialog
				v-model="dialogVisible"
				:current-project="projectsStore.currentProject"
				:resource-counts="resourceCounts"
				@confirm-delete="onConfirmDelete"
			/>
			<ProjectRoleUpgradeDialog
				v-model="upgradeDialogVisible"
				:limit="projectsStore.teamProjectsLimit"
				:plan-name="cloudPlanStore.currentPlanData?.displayName"
			/>

			<N8nSettingsSaveBar
				:visible="isDirty"
				:saving="isSaving"
				:save-disabled="!isValid"
				floating
				save-shortcut
				data-test-id="project-settings-save-bar"
				@save="onSubmit"
				@discard="onCancel"
			/>
		</N8nSettingsLayout>
	</div>
</template>

<style lang="scss" module>
.shell {
	display: flex;
	align-items: stretch;
	// The content area centers its child, so the shell fills it to keep the column on the edge.
	width: 100%;
	min-height: 100%;
}

.page {
	flex: 1;
	min-width: 0;
}

.form {
	display: flex;
	flex-direction: column;
}

.projectName {
	display: flex;
	gap: var(--spacing--2xs);
	width: 100%;

	.projectNameInput {
		flex: 1;
	}
}

.projectDescriptionInput {
	width: 100%;
}

/* Ensure textarea uses regular UI font, not monospace */
.projectDescriptionInput :global(textarea) {
	font-family: var(--font-family);
}

.externalSecrets {
	max-width: 100%;
	overflow: hidden;
}

.lockedControl {
	display: inline-flex;

	> * {
		pointer-events: none;
	}
}

.poolSelect {
	min-width: 13rem;
}

.membersInputRow {
	display: flex;
	justify-content: space-between;
	align-items: center;
	gap: var(--spacing--md);
}

.membersTableContainer {
	:global(.table-scroll) {
		scrollbar-gutter: auto;
	}
}

.search {
	max-width: 300px;
	flex-shrink: 0;
}

.userSelect {
	flex: 1;
	min-width: 0;
}

/* N8nSelect still resolves its sizes to the legacy element-plus heights (large = 42px),
   so it never lines up with N8nInput. Pin the picker to the token N8nInput "large" uses,
   which is the height of every other input on this page. */
.userSelect :global(.el-select .el-input__inner) {
	height: var(--height--lg);
	min-height: var(--height--lg);
	line-height: var(--height--lg);
}
</style>
