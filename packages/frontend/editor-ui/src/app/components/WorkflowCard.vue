<script setup lang="ts">
import { computed, ref } from 'vue';
import {
	DUPLICATE_MODAL_KEY,
	MODAL_CONFIRM,
	WORKFLOW_SHARE_MODAL_KEY,
	WORKFLOW_HISTORY_VERSION_UNPUBLISH,
} from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useMessage } from '@/app/composables/useMessage';
import { useToast } from '@n8n/composables/useToast';
import { getResourcePermissions } from '@n8n/permissions';
import dateformat from 'dateformat';
import { useUIStore } from '@/app/stores/ui.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import TimeAgo from '@/app/components/TimeAgo.vue';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import ProjectCardBadge from '@/features/collaboration/projects/components/ProjectCardBadge.vue';
import DependencyPill from '@/app/components/DependencyPill.vue';
import PublicationIndicator from '@/app/components/PublicationIndicator.vue';
import { type BaseTextKey } from '@n8n/i18n';
// Experiment cleanup (169_clarify_publishing): restore `useI18n` from '@n8n/i18n' and `const locale = useI18n();`
import { useClarifyPublishingI18n } from '@/experiments/clarifyPublishing/composables/useClarifyPublishingI18n';
// EOF Experiment cleanup
import type { WorkflowListPublicationStatus } from '@n8n/api-types';
import type { StatusDotVariant } from '@n8n/design-system';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { ResourceType } from '@/features/collaboration/projects/projects.utils';
import type { EventBus } from '@n8n/utils/event-bus';
import type { WorkflowResource } from '@/Interface';
import type { IUser } from 'n8n-workflow';
import {
	type ProjectSharingData,
	ProjectTypes,
} from '@/features/collaboration/projects/projects.types';
import type { PathItem } from '@n8n/design-system';
import { useFoldersStore } from '@/features/core/folders/folders.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';

import {
	N8nActionDropdown,
	N8nBadge,
	N8nBreadcrumbs,
	N8nCard,
	N8nIcon,
	N8nTags,
	N8nText,
	N8nTooltip,
	type ActionDropdownItem,
} from '@n8n/design-system';
// Experiment cleanup: remove with openWorkflowInAssistant.
import OpenInAssistantCardButton from '@/experiments/openWorkflowInAssistant/components/OpenInAssistantCardButton.vue';
import { useOpenInAssistantCard } from '@/experiments/openWorkflowInAssistant/composables/useOpenInAssistantCard';
import WorkflowCardMcpToggle from '@/app/components/WorkflowCardMcpToggle.vue';
import { useMCPStore, useMcp } from '@n8n/frontend-module-mcp';
import { WontExecuteBadge } from '@n8n/frontend-module-type-availability-policies';
import { useWorkflowActivate } from '@/app/composables/useWorkflowActivate';
import { createEventBus } from '@n8n/utils/event-bus';
import { usePrivateCredentials } from '@/features/resolvers/composables/usePrivateCredentials';
import PrivateCredentialIcon from '@/features/resolvers/components/PrivateCredentialIcon.vue';
import { useDependencies } from '@/app/composables/useDependencies';
import { useSelfHealingEntry } from '@/features/shared/selfHealing/useSelfHealingEntry';
import { useSelfHealingStatus } from '@/features/shared/selfHealing/useSelfHealingStatus';

const WORKFLOW_LIST_ITEM_ACTIONS = {
	OPEN: 'open',
	SHARE: 'share',
	DUPLICATE: 'duplicate',
	DELETE: 'delete',
	ARCHIVE: 'archive',
	UNARCHIVE: 'unarchive',
	MOVE_TO_FOLDER: 'moveToFolder',
	ENABLE_MCP_ACCESS: 'enableMCPAccess',
	REMOVE_MCP_ACCESS: 'removeMCPAccess',
	UNPUBLISH: 'unpublish',
	PUBLISH: 'publish',
	TOGGLE_FAVORITE: 'toggleFavorite',
	CONFIGURE_SELF_HEALING: 'configureSelfHealing',
};

const props = withDefaults(
	defineProps<{
		data: WorkflowResource;
		readOnly?: boolean;
		workflowListEventBus?: EventBus;
		showOwnershipBadge?: boolean;
		isMcpEnabled?: boolean;
		isMcpModuleActive?: boolean;
		canManageInstanceMcp?: boolean;
		isWorkflowCardMcpToggleEnabled?: boolean;
		areFoldersEnabled?: boolean;
	}>(),
	{
		readOnly: false,
		workflowListEventBus: undefined,
		showOwnershipBadge: false,
		isMcpEnabled: false,
		isMcpModuleActive: false,
		canManageInstanceMcp: false,
		isWorkflowCardMcpToggleEnabled: false,
		areFoldersEnabled: false,
	},
);

const emit = defineEmits<{
	'expand:tags': [];
	'click:tag': [tagId: string, e: PointerEvent];
	'workflow:deleted': [];
	'workflow:archived': [];
	'workflow:unarchived': [];
	'workflow:unpublished': [value: { id: string }];
	'workflow:published': [value: { id: string }];
	'workflow:active-toggle': [value: { id: string; active: boolean }];
	'action:move-to-folder': [
		value: {
			id: string;
			name: string;
			parentFolderId?: string;
			sharedWithProjects?: ProjectSharingData[];
			homeProjectId?: string;
		},
	];
}>();

const toast = useToast();
const message = useMessage();
// Experiment cleanup (169_clarify_publishing)
const locale = useClarifyPublishingI18n();
// EOF Experiment cleanup
const router = useRouter();
const route = useRoute();
const telemetry = useTelemetry();
const { isEnabled: isPrivateCredentialsEnabled } = usePrivateCredentials();
const { hasDependencies } = useDependencies();
const selfHealingEntry = useSelfHealingEntry();
const { getWorkflowStatus } = useSelfHealingStatus();

const uiStore = useUIStore();
const usersStore = useUsersStore();
const workflowsStore = useWorkflowsStore();
const workflowsListStore = useWorkflowsListStore();
const projectsStore = useProjectsStore();
const foldersStore = useFoldersStore();
const favoritesStore = useFavoritesStore();
const mcpStore = useMCPStore();
const mcp = useMcp();
const workflowActivate = useWorkflowActivate();
const hiddenBreadcrumbsItemsAsync = ref<Promise<PathItem[]>>(new Promise(() => {}));
const cachedHiddenBreadcrumbsItems = ref<PathItem[]>([]);

const resourceTypeLabel = computed(() => locale.baseText('generic.workflow').toLowerCase());
const currentUser = computed(() => usersStore.currentUser ?? ({} as IUser));
const workflowPermissions = computed(() => getResourcePermissions(props.data.scopes).workflow);

const globalPermissions = computed(
	() => getResourcePermissions(usersStore.currentUser?.globalScopes).workflow,
);
const projectPermissions = computed(
	() =>
		getResourcePermissions(
			projectsStore.myProjects?.find((p) => props.data.homeProject?.id === p.id)?.scopes,
		).workflow,
);

const canCreateWorkflow = computed(
	() => globalPermissions.value.create ?? projectPermissions.value.create,
);

const showCardBreadcrumbs = computed(() => {
	return props.showOwnershipBadge && !isSomeoneElsesWorkflow.value && cardBreadcrumbs.value.length;
});

const projectName = computed(() => {
	if (props.data.homeProject?.type === ProjectTypes.Personal) {
		return locale.baseText('projects.menu.personal');
	}
	return props.data.homeProject?.name;
});

const cardBreadcrumbs = computed<PathItem[]>(() => {
	if (props.data.parentFolder) {
		return [
			{
				id: props.data.parentFolder.id,
				name: props.data.parentFolder.name,
				label: props.data.parentFolder.name,
				href: router.resolve({
					name: VIEWS.PROJECTS_FOLDERS,
					params: {
						projectId: props.data.homeProject?.id,
						folderId: props.data.parentFolder.id,
					},
				}).fullPath,
			},
		];
	}
	return [];
});

const actions = computed(() => {
	const items: Array<ActionDropdownItem<string>> = [
		{
			label: locale.baseText('workflows.item.open'),
			id: WORKFLOW_LIST_ITEM_ACTIONS.OPEN,
		},
	];

	if (workflowPermissions.value.share) {
		items.push({
			label: locale.baseText('workflows.item.share'),
			id: WORKFLOW_LIST_ITEM_ACTIONS.SHARE,
		});
	}

	items.push({
		label: favoritesStore.isFavorite(props.data.id, 'workflow')
			? locale.baseText('favorites.remove')
			: locale.baseText('favorites.add'),
		id: WORKFLOW_LIST_ITEM_ACTIONS.TOGGLE_FAVORITE,
	});

	if (
		workflowPermissions.value.read &&
		canCreateWorkflow.value &&
		!props.readOnly &&
		!props.data.isArchived
	) {
		items.push({
			label: locale.baseText('workflows.item.duplicate'),
			id: WORKFLOW_LIST_ITEM_ACTIONS.DUPLICATE,
		});
	}

	// TODO: add test to verify that moving a readonly card is not possible
	if (
		!props.readOnly &&
		props.areFoldersEnabled &&
		(workflowPermissions.value.update ||
			(workflowPermissions.value.move && projectsStore.isTeamProjectFeatureEnabled)) &&
		route.name !== VIEWS.SHARED_WORKFLOWS
	) {
		items.push({
			label: locale.baseText('folders.actions.moveToFolder'),
			id: WORKFLOW_LIST_ITEM_ACTIONS.MOVE_TO_FOLDER,
		});
	}

	if (
		!isWorkflowPublished.value &&
		workflowPermissions.value.publish &&
		!props.readOnly &&
		!props.data.isArchived
	) {
		items.push({
			label: locale.baseText('menuActions.publish'),
			id: WORKFLOW_LIST_ITEM_ACTIONS.PUBLISH,
		});
	}

	if (
		isWorkflowPublished.value &&
		workflowPermissions.value.unpublish &&
		!props.readOnly &&
		!props.data.isArchived
	) {
		items.push({
			label: locale.baseText('menuActions.unpublish'),
			id: WORKFLOW_LIST_ITEM_ACTIONS.UNPUBLISH,
		});
	}

	if (canConfigureSelfHealing.value) {
		items.push({
			label: locale.baseText('workflows.item.configureSelfHealing'),
			id: WORKFLOW_LIST_ITEM_ACTIONS.CONFIGURE_SELF_HEALING,
		});
	}

	if (
		!props.isWorkflowCardMcpToggleEnabled &&
		props.isMcpEnabled &&
		workflowPermissions.value.update &&
		!props.readOnly &&
		!props.data.isArchived
	) {
		if (isAvailableInMCP.value) {
			items.push({
				label: locale.baseText('workflows.item.disableMCPAccess'),
				id: WORKFLOW_LIST_ITEM_ACTIONS.REMOVE_MCP_ACCESS,
				divided: true,
			});
		} else {
			items.push({
				label: locale.baseText('workflows.item.enableMCPAccess'),
				id: WORKFLOW_LIST_ITEM_ACTIONS.ENABLE_MCP_ACCESS,
				divided: true,
			});
		}
	}

	if (workflowPermissions.value.delete && !props.readOnly) {
		if (!props.data.isArchived) {
			items.push({
				label: locale.baseText('workflows.item.archive'),
				id: WORKFLOW_LIST_ITEM_ACTIONS.ARCHIVE,
				divided: true,
			});
		} else {
			items.push({
				label: locale.baseText('workflows.item.delete'),
				id: WORKFLOW_LIST_ITEM_ACTIONS.DELETE,
				divided: true,
			});
			items.push({
				label: locale.baseText('workflows.item.unarchive'),
				id: WORKFLOW_LIST_ITEM_ACTIONS.UNARCHIVE,
			});
		}
	}

	return items;
});
const formattedCreatedAtDate = computed(() => {
	const currentYear = new Date().getFullYear().toString();

	return dateformat(
		props.data.createdAt,
		`d mmmm${String(props.data.createdAt).startsWith(currentYear) ? '' : ', yyyy'}`,
	);
});

const canEditMcp = computed(
	() => Boolean(workflowPermissions.value.update) && !props.readOnly && !props.data.isArchived,
);

// Experiment cleanup: remove with openWorkflowInAssistant.
const openInAssistant = useOpenInAssistantCard(props);

// Optimistic state for the legacy 3-dot menu fallback (used when the
// 086_workflow_card_mcp_toggle experiment is off).
const mcpToggleStatus = ref<boolean | null>(null);

const isAvailableInMCP = computed(
	() => mcpToggleStatus.value ?? props.data.settings?.availableInMCP ?? false,
);

const showLegacyMcpIndicator = computed(
	() => !props.isWorkflowCardMcpToggleEnabled && props.isMcpEnabled && isAvailableInMCP.value,
);

const isSomeoneElsesWorkflow = computed(
	() =>
		props.data.homeProject?.type !== ProjectTypes.Team &&
		props.data.homeProject?.id !== projectsStore.personalProject?.id,
);

const isWorkflowPublished = computed(() => {
	return props.data.activeVersionId !== null;
});

// Keyed by the full status union so a new backend status is a compile error
// here instead of silently rendering as the green 'Published' dot.
const publicationIndicators: Record<
	WorkflowListPublicationStatus,
	{ variant: StatusDotVariant; labelKey: BaseTextKey; tooltipKey?: BaseTextKey }
> = {
	published: { variant: 'success', labelKey: 'workflows.published' },
	partial: {
		variant: 'warning',
		labelKey: 'workflows.publicationStatus.partial',
		tooltipKey: 'workflows.publicationStatus.partial.tooltip',
	},
	failed: {
		variant: 'danger',
		labelKey: 'workflows.publicationStatus.failed',
		tooltipKey: 'workflows.publicationStatus.failed.tooltip',
	},
};

// The server-derived status is authoritative when present; workflows with no
// settled trigger rows omit it and fall back to the legacy activeVersionId indicator.
const publicationIndicator = computed(() => {
	const state = props.data.publicationStatus ?? (isWorkflowPublished.value ? 'published' : null);
	if (state === null) return null;
	const { variant, labelKey, tooltipKey } = publicationIndicators[state];
	return {
		state,
		variant,
		label: locale.baseText(labelKey),
		tooltip: tooltipKey ? locale.baseText(tooltipKey) : null,
	};
});

const hasDynamicCredentials = computed(() => {
	return isPrivateCredentialsEnabled.value && props.data.hasResolvableCredentials;
});

const workflowHasDependencies = computed(() => hasDependencies(props.data.id, 'workflow'));

const selfHealingStatus = computed(() =>
	selfHealingEntry.isEnabled.value ? getWorkflowStatus(props.data.id) : undefined,
);

// A configuration cannot select an archived workflow. Wait until the status loads so the menu
// never routes an already-configured workflow to a new configuration form.
const canConfigureSelfHealing = computed(
	() =>
		!props.data.isArchived &&
		selfHealingStatus.value !== undefined &&
		selfHealingEntry.canConfigure(props.data.homeProject),
);

const selfHealingOpenFixCount = computed(() => selfHealingStatus.value?.openFixCount ?? 0);

const isSelfHealingCovered = computed(
	() => !props.data.isArchived && (selfHealingStatus.value?.covered ?? false),
);

const selfHealingFixesLocation = computed(() =>
	selfHealingEntry.getInboxFixLocation(selfHealingStatus.value?.latestOpenFix),
);

const selfHealingFixesLabel = computed(() =>
	locale.baseText('workflows.item.selfHealing.fixesToReview', {
		adjustToNumber: selfHealingOpenFixCount.value,
		interpolate: { count: String(selfHealingOpenFixCount.value) },
	}),
);

async function onClick(event?: KeyboardEvent | PointerEvent) {
	// Experiment cleanup: remove with openWorkflowInAssistant.
	if (openInAssistant(event)) return;

	if (event?.ctrlKey || event?.metaKey) {
		const route = router.resolve({
			name: VIEWS.WORKFLOW,
			params: { workflowId: props.data.id },
		});
		window.open(route.href, '_blank');

		return;
	}

	await router.push({
		name: VIEWS.WORKFLOW,
		params: { workflowId: props.data.id },
	});
}

function onClickTag(tagId: string, event: PointerEvent) {
	event.stopPropagation();
	emit('click:tag', tagId, event);
}

function onExpandTags() {
	emit('expand:tags');
}

async function onAction(action: string) {
	switch (action) {
		case WORKFLOW_LIST_ITEM_ACTIONS.OPEN:
			await onClick();
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.DUPLICATE:
			uiStore.openModalWithData({
				name: DUPLICATE_MODAL_KEY,
				data: {
					id: props.data.id,
					name: props.data.name,
					tags: (props.data.tags ?? []).map((tag) =>
						typeof tag !== 'string' && 'id' in tag ? tag.id : tag,
					),
					externalEventBus: props.workflowListEventBus,
					parentFolderId: props.data.parentFolder?.id,
				},
			});
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.SHARE:
			uiStore.openModalWithData({
				name: WORKFLOW_SHARE_MODAL_KEY,
				data: { id: props.data.id },
			});

			telemetry.track('User opened sharing modal', {
				workflow_id: props.data.id,
				user_id_sharer: currentUser.value.id,
				sub_view: 'Workflows listing',
			});
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.DELETE:
			await deleteWorkflow();
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.ARCHIVE:
			await archiveWorkflow();
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.UNARCHIVE:
			await unarchiveWorkflow();
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.MOVE_TO_FOLDER:
			emit('action:move-to-folder', {
				id: props.data.id,
				name: props.data.name,
				parentFolderId: props.data.parentFolder?.id,
				sharedWithProjects: props.data.sharedWithProjects,
				homeProjectId: props.data.homeProject?.id,
			});
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.UNPUBLISH:
			await unpublishWorkflow();
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.PUBLISH:
			await publishWorkflow();
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.ENABLE_MCP_ACCESS:
			await toggleMCPAccess(true);
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.REMOVE_MCP_ACCESS:
			await toggleMCPAccess(false);
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.TOGGLE_FAVORITE:
			await favoritesStore.toggleFavorite(props.data.id, 'workflow');
			break;
		case WORKFLOW_LIST_ITEM_ACTIONS.CONFIGURE_SELF_HEALING:
			await configureSelfHealing();
			break;
	}
}

async function configureSelfHealing() {
	const configurationId = selfHealingStatus.value?.configurationId ?? null;
	if (configurationId !== null) {
		await selfHealingEntry.openConfiguration({
			project: props.data.homeProject,
			configurationId,
			source: 'workflow_card_menu',
			workflowId: props.data.id,
		});
		return;
	}

	await selfHealingEntry.openNewConfiguration({
		project: props.data.homeProject,
		source: 'workflow_card_menu',
		prefill: {
			scope: 'selected',
			workflowIds: [props.data.id],
		},
		workflowId: props.data.id,
	});
}

function onSelfHealingFixesClick() {
	const target = selfHealingStatus.value?.latestOpenFix;
	selfHealingEntry.trackEntry({
		source: 'workflow_card_badge',
		action: 'view_fix',
		projectId: props.data.homeProject?.id ?? target?.projectId,
		workflowId: props.data.id,
		resultId: target?.resultId,
	});
}

async function publishWorkflow() {
	// The list item does not carry versionId; fetch the full workflow to get it.
	const workflow = await workflowsListStore.fetchWorkflow(props.data.id);
	if (!workflow.versionId) {
		toast.showMessage({
			title: locale.baseText('workflows.item.publish.notAvailable'),
			type: 'warning',
		});
		return;
	}

	const result = await workflowActivate.publishWorkflow(props.data.id, workflow.versionId, {
		name: props.data.name,
	});
	if (result.success) {
		emit('workflow:published', { id: props.data.id });
	}
}

async function unpublishWorkflow() {
	if (!props.data.activeVersionId) {
		toast.showMessage({
			title: locale.baseText('workflowHistory.action.unpublish.notAvailable'),
			type: 'warning',
		});
		return;
	}

	const unpublishEventBus = createEventBus();
	unpublishEventBus.once('unpublish', async () => {
		const success = await workflowActivate.unpublishWorkflowFromHistory(props.data.id);
		uiStore.closeModal(WORKFLOW_HISTORY_VERSION_UNPUBLISH);
		if (success) {
			// Emit event to update workflow list
			emit('workflow:unpublished', { id: props.data.id });

			toast.showMessage({
				title: locale.baseText('workflowHistory.action.unpublish.success.title'),
				type: 'success',
			});
		}
	});

	uiStore.openModalWithData({
		name: WORKFLOW_HISTORY_VERSION_UNPUBLISH,
		data: {
			workflowId: props.data.id,
			workflowName: props.data.name,
			eventBus: unpublishEventBus,
		},
	});
}

async function toggleMCPAccess(enabled: boolean) {
	try {
		await mcpStore.toggleWorkflowMcpAccess(props.data.id, enabled);
		mcpToggleStatus.value = enabled;
		if (enabled) {
			mcp.trackMcpAccessEnabledForWorkflow(props.data.id);
		}
	} catch (error) {
		toast.showError(error, locale.baseText('workflowSettings.toggleMCP.error.title'));
	}
}

async function deleteWorkflow() {
	await deleteWorkflowById(props.data.id, props.data.name);
}

async function deleteWorkflowById(id: WorkflowResource['id'], name: WorkflowResource['name']) {
	const deleteConfirmed = await message.confirm(
		locale.baseText('mainSidebar.confirmMessage.workflowDelete.message', {
			interpolate: { workflowName: name },
		}),
		locale.baseText('mainSidebar.confirmMessage.workflowDelete.headline'),
		{
			type: 'warning',
			confirmButtonText: locale.baseText(
				'mainSidebar.confirmMessage.workflowDelete.confirmButtonText',
			),
			cancelButtonText: locale.baseText(
				'mainSidebar.confirmMessage.workflowDelete.cancelButtonText',
			),
		},
	);

	if (deleteConfirmed !== MODAL_CONFIRM) {
		return;
	}

	try {
		await workflowsListStore.deleteWorkflow(id);
	} catch (error) {
		toast.showError(error, locale.baseText('generic.deleteWorkflowError'));
		return;
	}

	// Reset tab title since workflow is deleted.
	toast.showMessage({
		title: locale.baseText('mainSidebar.showMessage.handleSelect1.title', {
			interpolate: { workflowName: name },
		}),
		type: 'success',
	});
	emit('workflow:deleted');
}

async function archiveWorkflow() {
	if (props.data.active) {
		const archiveConfirmed = await message.confirm(
			locale.baseText('mainSidebar.confirmMessage.workflowArchive.message', {
				interpolate: { workflowName: props.data.name },
			}),
			locale.baseText('mainSidebar.confirmMessage.workflowArchive.headline'),
			{
				type: 'warning',
				confirmButtonText: locale.baseText(
					'mainSidebar.confirmMessage.workflowArchive.confirmButtonText',
				),
				cancelButtonText: locale.baseText(
					'mainSidebar.confirmMessage.workflowArchive.cancelButtonText',
				),
			},
		);

		if (archiveConfirmed !== MODAL_CONFIRM) {
			return;
		}
	}

	const archivedWorkflowId = props.data.id;
	const archivedWorkflowName = props.data.name;

	try {
		await workflowsStore.archiveWorkflow(archivedWorkflowId);
	} catch (error) {
		toast.showError(error, locale.baseText('generic.archiveWorkflowError'));
		return;
	}

	toast.showToast({
		title: locale.baseText('mainSidebar.showMessage.handleArchive.title', {
			interpolate: { workflowName: archivedWorkflowName },
		}),
		message: `<a href="#" data-test-id="archive-toast-delete-permanently-link">${locale.baseText('mainSidebar.showMessage.handleArchive.message')}</a>`,
		onClick: (event) => {
			if (event?.target instanceof HTMLAnchorElement) {
				event.preventDefault();
				void deleteWorkflowById(archivedWorkflowId, archivedWorkflowName);
			}
		},
		type: 'success',
	});
	emit('workflow:archived');
}

async function unarchiveWorkflow() {
	try {
		await workflowsStore.unarchiveWorkflow(props.data.id);
	} catch (error) {
		toast.showError(error, locale.baseText('generic.unarchiveWorkflowError'));
		return;
	}

	toast.showMessage({
		title: locale.baseText('mainSidebar.showMessage.handleUnarchive.title', {
			interpolate: { workflowName: props.data.name },
		}),
		type: 'success',
	});
	emit('workflow:unarchived');
}

const fetchHiddenBreadCrumbsItems = async () => {
	if (!props.data.homeProject?.id || !projectName.value || !props.data.parentFolder) {
		hiddenBreadcrumbsItemsAsync.value = Promise.resolve([]);
	} else {
		if (cachedHiddenBreadcrumbsItems.value.length) {
			hiddenBreadcrumbsItemsAsync.value = Promise.resolve(cachedHiddenBreadcrumbsItems.value);
			return;
		}
		const loadedItem = foldersStore.getHiddenBreadcrumbsItems(
			{ id: props.data.homeProject.id, name: projectName.value },
			props.data.parentFolder.id,
		);
		hiddenBreadcrumbsItemsAsync.value = loadedItem;
		cachedHiddenBreadcrumbsItems.value = await loadedItem;
	}
};

const onBreadcrumbItemClick = async (item: PathItem) => {
	if (item.href) {
		await router.push(item.href);
	}
};

const tags = computed(
	() =>
		props.data.tags?.map((tag) => (typeof tag === 'string' ? { id: tag, name: tag } : tag)) ?? [],
);
</script>

<template>
	<N8nCard
		:class="{
			[$style.cardLink]: true,
			[$style.cardArchived]: data.isArchived,
		}"
		data-test-id="workflow-card"
		hoverable
		@click="onClick"
	>
		<template #header>
			<N8nText
				tag="h2"
				bold
				:class="{
					[$style.cardHeading]: true,
					[$style.cardHeadingArchived]: data.isArchived,
				}"
				data-test-id="workflow-card-name"
			>
				{{ data.name }}
				<N8nBadge v-if="!workflowPermissions.update" class="ml-3xs" variant="outline">
					{{ locale.baseText('workflows.item.readonly') }}
				</N8nBadge>
			</N8nText>
		</template>
		<div :class="$style.cardDescription">
			<span v-show="data">
				{{ locale.baseText('workflows.item.updated') }}
				<TimeAgo :date="String(data.updatedAt)" />
			</span>
			<span v-show="data" :class="$style.divider">|</span>
			<span v-show="data">
				{{ locale.baseText('workflows.item.created') }} {{ formattedCreatedAtDate }}
			</span>
			<span v-if="showLegacyMcpIndicator" :class="$style.divider">|</span>
			<span
				v-show="showLegacyMcpIndicator"
				:class="$style.legacyMcpIndicator"
				data-test-id="workflow-card-mcp"
			>
				<N8nTooltip placement="right" :content="locale.baseText('workflows.item.availableInMCP')">
					<N8nIcon icon="mcp" size="medium" />
				</N8nTooltip>
			</span>
			<span v-if="hasDynamicCredentials" :class="$style.divider">|</span>
			<span
				v-if="hasDynamicCredentials"
				:class="$style.privateCredentialIndicator"
				data-test-id="workflow-card-private-credential"
			>
				<PrivateCredentialIcon
					:tooltip-title="locale.baseText('workflows.dynamic.tooltipTitle')"
					:tooltip-text="locale.baseText('workflows.dynamic.tooltip')"
					size="small"
				/>
			</span>
			<span v-if="data.tags && data.tags.length > 0" v-show="data" :class="$style.cardTags">
				<N8nTags
					:tags="tags"
					:truncate-at="3"
					truncate
					data-test-id="workflow-card-tags"
					@click:tag="onClickTag"
					@expand="onExpandTags"
				/>
			</span>
		</div>
		<template #append>
			<div :class="$style.cardActions" @click.stop>
				<DependencyPill
					v-if="workflowHasDependencies"
					resource-type="workflow"
					:resource-id="data.id"
					source="workflow_card"
					data-test-id="workflow-card-dependencies"
				/>
				<RouterLink
					v-if="selfHealingOpenFixCount > 0"
					:to="selfHealingFixesLocation"
					:class="$style.selfHealingFixesLink"
					data-test-id="workflow-card-self-healing-fixes"
					data-attr="workflow-card-self-healing-fixes"
					@click="onSelfHealingFixesClick"
				>
					<N8nBadge variant="warning" leading-icon="shield-check">
						{{ selfHealingFixesLabel }}
					</N8nBadge>
				</RouterLink>
				<N8nTooltip
					v-else-if="isSelfHealingCovered"
					:content="locale.baseText('workflows.item.selfHealing.covered')"
					placement="top"
					as-child
				>
					<span
						:class="$style.selfHealingShield"
						tabindex="0"
						role="img"
						:aria-label="locale.baseText('workflows.item.selfHealing.covered')"
						data-test-id="workflow-card-self-healing-shield"
					>
						<N8nIcon icon="shield-check" size="medium" color="text-light" />
					</span>
				</N8nTooltip>
				<WontExecuteBadge
					v-if="data.executionBlockedBy?.length"
					:causes="data.executionBlockedBy"
				/>
				<ProjectCardBadge
					v-if="showOwnershipBadge"
					:class="{ [$style.cardBadge]: true, [$style['with-breadcrumbs']]: showCardBreadcrumbs }"
					:resource="data"
					:resource-type="ResourceType.Workflow"
					:resource-type-label="resourceTypeLabel"
					:personal-project="projectsStore.personalProject"
					:show-badge-border="false"
				>
					<div v-if="showCardBreadcrumbs" :class="$style.breadcrumbs">
						<N8nBreadcrumbs
							:items="cardBreadcrumbs"
							:hidden-items="
								data.parentFolder?.parentFolderId !== null ? hiddenBreadcrumbsItemsAsync : undefined
							"
							:path-truncated="data.parentFolder?.parentFolderId !== null"
							:highlight-last-item="false"
							hidden-items-trigger="hover"
							theme="small"
							data-test-id="workflow-card-breadcrumbs"
							@tooltip-opened="fetchHiddenBreadCrumbsItems"
							@item-selected="onBreadcrumbItemClick"
						>
							<template #prepend></template>
						</N8nBreadcrumbs>
					</div>
				</ProjectCardBadge>
				<N8nText
					v-if="data.isArchived"
					color="text-light"
					size="small"
					bold
					class="ml-s mr-s"
					data-test-id="workflow-card-archived"
				>
					{{ locale.baseText('workflows.item.archived') }}
				</N8nText>
				<PublicationIndicator
					v-else-if="publicationIndicator"
					:variant="publicationIndicator.variant"
					:label="publicationIndicator.label"
					:tooltip="publicationIndicator.tooltip"
					:data-state="publicationIndicator.state"
					data-test-id="workflow-card-publish-indicator"
				/>
				<WorkflowCardMcpToggle
					v-if="props.isWorkflowCardMcpToggleEnabled"
					:workflow-id="data.id"
					:available-in-mcp="data.settings?.availableInMCP ?? false"
					:can-edit="canEditMcp"
					:is-mcp-enabled="props.isMcpEnabled"
					:is-mcp-module-active="props.isMcpModuleActive"
					:can-manage-instance-mcp="props.canManageInstanceMcp"
				/>
				<!-- Experiment cleanup: remove with openWorkflowInAssistant. -->
				<OpenInAssistantCardButton :workflow="data" :read-only="readOnly" />
				<span data-test-id="workflow-card-actions">
					<N8nActionDropdown
						:items="actions"
						placement="bottom-end"
						activator-icon-size="medium"
						@select="onAction"
					/>
				</span>
			</div>
		</template>
	</N8nCard>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/breakpoints';
@use '@n8n/design-system/css/mixins/focus';

.cardLink {
	padding: 0;
	align-items: stretch;
}

.cardHeading {
	display: flex;
	align-items: center;
	font-size: var(--font-size--sm);
	word-break: break-word;
	padding: var(--spacing--sm) 0 0 var(--spacing--sm);
}

.cardHeadingArchived {
	color: var(--color--text--tint-1);
}

.description-popper {
	min-width: 300px;
}

.cardDescription {
	min-height: var(--spacing--xl);
	display: flex;
	align-items: center;
	padding: 0 0 var(--spacing--sm) var(--spacing--sm);
	font-size: var(--font-size--2xs);
	color: var(--color--text--tint-1);
	gap: var(--spacing--2xs);
}

.cardTags {
	display: inline-block;
	margin-top: var(--spacing--4xs);
}

.legacyMcpIndicator {
	display: inline-flex;
	align-items: center;
}

.divider {
	// Standalone flex item so the row `gap` applies evenly on both sides.
	user-select: none;
}

.privateCredentialIndicator {
	display: inline-flex;
	align-items: center;
}

.selfHealingFixesLink {
	display: inline-flex;
	text-decoration: none;
	border-radius: var(--radius--2xs);
	outline: none;

	&:hover {
		opacity: 0.85;
	}

	&:active {
		opacity: 0.75;
	}

	&:focus-visible {
		@include focus.focus-ring-with-border;
	}
}

.selfHealingShield {
	display: inline-flex;
	align-items: center;
	border-radius: var(--radius--2xs);

	&:focus-visible {
		@include focus.focus-ring-with-border;
	}
}

.cardActions {
	display: flex;
	gap: var(--spacing--2xs);
	flex-direction: row;
	justify-content: center;
	align-items: center;
	align-self: stretch;
	padding: 0 var(--spacing--sm) 0 0;
	cursor: default;
}

.cardBadge {
	background-color: var(--color--background--light-3);
	border-radius: var(--radius--full);
}

.cardBadge.with-breadcrumbs {
	:global(.n8n-badge) {
		padding-right: 0;
	}
	:global(.n8n-breadcrumbs) {
		padding-left: var(--spacing--5xs);
	}
}

.cardArchived {
	background-color: var(--color--background--light-2);
	border-color: var(--color--foreground--tint-1);
	color: var(--color--text);
}

@include breakpoints.breakpoint('sm-and-down') {
	.cardLink {
		--card--padding: 0 var(--spacing--sm) var(--spacing--sm);
		--card--append--width: 100%;

		flex-direction: column;
	}

	.cardActions {
		width: 100%;
		padding: 0 var(--spacing--sm) var(--spacing--sm);
		justify-content: end;
	}

	.cardBadge,
	.breadcrumbs {
		margin-right: auto;
	}
}

@include breakpoints.breakpoint('xs-only') {
	.breadcrumbs > div {
		flex-direction: column;
	}
}
</style>
