<script lang="ts" setup>
import {
	computed,
	onBeforeUnmount,
	onMounted,
	ref,
	useCssModule,
	useTemplateRef,
	watch,
} from 'vue';
import { N8nDropdownMenu, N8nIconButton, type DropdownMenuItemProps } from '@n8n/design-system';
import WorkflowProductionChecklist from '@/app/components/WorkflowProductionChecklist.vue';
import HintPopover from '@/app/components/HintPopover.vue';
import type { WorkflowDataUpdate } from '@n8n/rest-api-client';
import { useToast } from '@n8n/composables/useToast';
import { useStorage } from '@n8n/composables/useStorage';
import { useI18n } from '@n8n/i18n';
import { createEventBus } from '@n8n/utils/event-bus';
import {
	WORKFLOW_MENU_ACTIONS,
	DUPLICATE_MODAL_KEY,
	WORKFLOW_SETTINGS_MODAL_KEY,
	WORKFLOW_SHARE_MODAL_KEY,
	EnterpriseEditionFeature,
	WORKFLOW_DESCRIPTION_MODAL_KEY,
	LOCAL_STORAGE_REVIEW_WITH_ASSISTANT_HINT_DISMISSED,
} from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { useRoute } from 'vue-router';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { usePromotionsEnabled } from '@/features/shared/promotions/usePromotionsEnabled';
import type { PermissionsRecord } from '@n8n/permissions';
import { useUIStore } from '@/app/stores/ui.store';
import type { IWorkflowToShare, IWorkflowDb } from '@/Interface';
import { telemetry } from '@/app/plugins/telemetry';
import router from '@/app/router';
import { sanitizeFilename } from '@n8n/utils/files/sanitize-filename';
import saveAs from 'file-saver';
import { nodeViewEventBus } from '@/app/event-bus';
import type { FolderShortInfo, WorkflowListEventMap } from '@/features/core/folders/folders.types';
import { useExecutionsStore } from '@/features/execution/executions/executions.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useTagsStore } from '@/features/shared/tags/tags.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { getWorkflowId } from '@/app/components/MainHeader/utils';
import { useCollaborationStore } from '@/features/collaboration/collaboration/collaboration.store';
import { useFavoritesStore } from '@/app/stores/favorites.store';
import { ResourceType } from '@/features/collaboration/projects/projects.utils';
import { useMoveResourceToProjectToast } from '@/features/collaboration/projects/composables/useMoveResourceToProjectToast';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useMcpJsonNudgeTrigger } from '@/experiments/mcpJsonNudge/composables/useMcpJsonNudgeTrigger';
import { useDependencies } from '@/app/composables/useDependencies';
import { useDependencyMenu } from '@/app/composables/useDependencyMenu';
import { useEditorContext } from '@/app/composables/useEditorContext';
import { useInstanceAiEditorCapability } from '@/app/composables/useInstanceAiEditorCapability';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useEmptyCanvasGroupsFlag } from '@/features/workflows/canvas/composables/useEmptyCanvasGroupsFlag';
import { removeEmptyCanvasGroupsFromWorkflowData } from '@/features/workflows/canvas/emptyGroup.utils';

// Dependency submenu ids (`<type>:<id>`) share the menu with the fixed actions.
type WorkflowMenuItem = DropdownMenuItemProps<WORKFLOW_MENU_ACTIONS | string>;

const props = defineProps<{
	workflowPermissions: PermissionsRecord['workflow'];
	isNewWorkflow: boolean;
	isArchived: IWorkflowDb['isArchived'];
	id: IWorkflowDb['id'];
	name: IWorkflowDb['name'];
	tags: readonly string[];
	currentFolder?: FolderShortInfo;
}>();

const importFileRef = ref<HTMLInputElement | undefined>();
const productionChecklistRef =
	useTemplateRef<InstanceType<typeof WorkflowProductionChecklist>>('productionChecklist');
const toast = useToast();
const locale = useI18n();
const route = useRoute();
const projectsStore = useProjectsStore();
const sourceControlStore = useSourceControlStore();
const { isEnabled: isPromotionsEnabled } = usePromotionsEnabled();
const collaborationStore = useCollaborationStore();
const workflowsListStore = useWorkflowsListStore();
const executionsStore = useExecutionsStore();
const uiStore = useUIStore();
const $style = useCssModule();
const rootStore = useRootStore();
const tagsStore = useTagsStore();
const settingsStore = useSettingsStore();
const usersStore = useUsersStore();
const moveWorkflowEventBus = createEventBus<WorkflowListEventMap>();
const { showMoveToProjectToast } = useMoveResourceToProjectToast();
const workflowTelemetry = useTelemetry();
const favoritesStore = useFavoritesStore();
const workflowDocumentStore = injectWorkflowDocumentStore();
const mcpJsonNudgeTrigger = useMcpJsonNudgeTrigger();
const { getDependencies, fetchDependencies, fetchDependencyCounts, hasDependencies } =
	useDependencies();
const { buildDependencyMenuItems, resolveDependencyMenuId, openDependency } = useDependencyMenu();
const emptyCanvasGroupsEnabled = useEmptyCanvasGroupsFlag();
const { instanceAi } = useEditorContext();
const instanceAiReady = useInstanceAiReady();
const instanceAiCapability = useInstanceAiEditorCapability();
const isWorkflowMenuOpen = ref(false);
const reviewHintDismissed = useStorage(LOCAL_STORAGE_REVIEW_WITH_ASSISTANT_HINT_DISMISSED);

// Only the editor host provides `openWorkflow`, so the entry point hides inside the Assistant.
const showReviewWithAssistant = computed(
	() =>
		instanceAi.value &&
		instanceAiReady.value &&
		!!instanceAiCapability.openWorkflow &&
		!props.isArchived,
);

// Prefetch the lightweight counts so the menu knows whether to show the entry.
watch(
	() => props.id,
	(id) => {
		if (!id || props.isNewWorkflow) return;
		void fetchDependencyCounts([id], 'workflow');
	},
	{ immediate: true },
);

const dependencyMenuChildren = computed<WorkflowMenuItem[]>(() => {
	const result = getDependencies(props.id, 'workflow');
	const items: WorkflowMenuItem[] = buildDependencyMenuItems(result?.dependencies ?? []);
	if (result && result.inaccessibleCount > 0) {
		items.push({
			id: 'dependency-inaccessible',
			label: locale.baseText('workflows.dependencies.hiddenNotice', {
				adjustToNumber: result.inaccessibleCount,
				interpolate: { count: String(result.inaccessibleCount) },
			}),
			disabled: true,
			divided: items.length > 0,
		});
	}
	// Details load when the menu opens; show a placeholder until they arrive
	if (items.length === 0) {
		items.push({
			id: 'dependency-loading',
			label: locale.baseText('generic.loading'),
			disabled: true,
		});
	}
	return items;
});

const onExecutionsTab = computed(() => {
	return [
		VIEWS.EXECUTION_HOME.toString(),
		VIEWS.WORKFLOW_EXECUTIONS.toString(),
		VIEWS.EXECUTION_PREVIEW,
	].includes((route.name as string) || '');
});

const collaborationReadOnly = computed(() => collaborationStore.shouldBeReadOnly);

const isSharingEnabled = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Sharing],
);

function addWorkflowMenuTestIds(item: WorkflowMenuItem): WorkflowMenuItem {
	return {
		...item,
		testId: `workflow-menu-item-${item.id}`,
		class: [item.class, item.disabled ? 'disabled' : undefined],
		children: item.children?.map(addWorkflowMenuTestIds),
	};
}

function handleFileImport() {
	const inputRef = importFileRef.value;
	if (inputRef?.files && inputRef.files.length !== 0) {
		const reader = new FileReader();
		reader.onload = () => {
			let workflowData: WorkflowDataUpdate;
			try {
				workflowData = JSON.parse(reader.result as string);
			} catch (error) {
				toast.showMessage({
					title: locale.baseText('mainSidebar.showMessage.handleFileImport.title'),
					message: locale.baseText('mainSidebar.showMessage.handleFileImport.message'),
					type: 'error',
				});
				return;
			} finally {
				reader.onload = null;
				inputRef.value = '';
			}

			// Gate here, at the emitter: NodeView's 'importWorkflowData' handler is shared with
			// the AI builder's version restore, which must not nudge.
			void mcpJsonNudgeTrigger.gate('import_file', () =>
				nodeViewEventBus.emit('importWorkflowData', {
					data: workflowData,
					warnRestrictedNodes: true,
				}),
			);
		};
		reader.readAsText(inputRef.files[0]);
	}
}

const workflowMenuItems = computed<WorkflowMenuItem[]>(() => {
	const canEdit =
		(props.workflowPermissions.update === true &&
			!collaborationReadOnly.value &&
			!props.isArchived &&
			!sourceControlStore.preferences.branchReadOnly) ||
		props.isNewWorkflow;

	const nameAndMetadata: WorkflowMenuItem[] = [];

	if (
		!collaborationReadOnly.value &&
		!props.isArchived &&
		!sourceControlStore.preferences.branchReadOnly
	) {
		nameAndMetadata.push({
			id: WORKFLOW_MENU_ACTIONS.RENAME,
			label: locale.baseText('generic.rename'),
			icon: { type: 'icon', value: 'pencil' },
			disabled: props.workflowPermissions.update !== true,
			// Focus moves to the name input; returning it to the trigger blurs and ends the edit.
			suppressCloseAutoFocus: true,
		});
	}

	if (canEdit) {
		nameAndMetadata.push({
			id: WORKFLOW_MENU_ACTIONS.EDIT_DESCRIPTION,
			label: locale.baseText('menuActions.editDescriptionAndTags'),
			icon: { type: 'icon', value: 'tags' },
			disabled: !props.id,
		});
	}

	nameAndMetadata.push({
		id: WORKFLOW_MENU_ACTIONS.FAVORITE,
		label: favoritesStore.isFavorite(props.id, 'workflow')
			? locale.baseText('favorites.remove')
			: locale.baseText('favorites.add'),
		icon: { type: 'icon', value: 'star' },
		disabled: props.isNewWorkflow,
	});

	if (!props.isNewWorkflow && hasDependencies(props.id, 'workflow')) {
		nameAndMetadata.push({
			id: WORKFLOW_MENU_ACTIONS.DEPENDENCIES,
			label: locale.baseText('menuActions.dependencies'),
			icon: { type: 'icon', value: 'graph' },
			children: dependencyMenuChildren.value,
		});
	}

	const organization: WorkflowMenuItem[] = [];

	if (props.workflowPermissions.move && projectsStore.isTeamProjectFeatureEnabled) {
		organization.push({
			id: WORKFLOW_MENU_ACTIONS.CHANGE_OWNER,
			label: locale.baseText('workflows.item.changeOwner'),
			icon: { type: 'icon', value: 'corner-down-right' },
			disabled: props.isNewWorkflow,
		});
	}

	if (canEdit) {
		organization.push({
			id: WORKFLOW_MENU_ACTIONS.DUPLICATE,
			label: locale.baseText('menuActions.duplicate'),
			icon: { type: 'icon', value: 'copy' },
			disabled: !props.id,
		});
	}

	if (isSharingEnabled.value && props.workflowPermissions.share) {
		organization.push({
			id: WORKFLOW_MENU_ACTIONS.SHARE,
			label: locale.baseText('workflowDetails.share'),
			icon: { type: 'icon', value: 'share' },
		});
	}

	const importExport: WorkflowMenuItem[] = [
		{
			id: WORKFLOW_MENU_ACTIONS.DOWNLOAD,
			label: locale.baseText('menuActions.exportJson'),
			icon: { type: 'icon', value: 'arrow-block-up' },
		},
	];

	if (canEdit) {
		importExport.push({
			id: WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE,
			label: locale.baseText('menuActions.importJson'),
			icon: { type: 'icon', value: 'arrow-block-down' },
			disabled: onExecutionsTab.value,
		});
	}

	if (
		!isPromotionsEnabled.value &&
		hasPermission(['rbac'], { rbac: { scope: 'sourceControl:push' } })
	) {
		importExport.push({
			id: WORKFLOW_MENU_ACTIONS.PUSH,
			label: locale.baseText('menuActions.push'),
			icon: { type: 'icon', value: 'git-branch' },
			disabled:
				!sourceControlStore.isEnterpriseSourceControlEnabled ||
				onExecutionsTab.value ||
				sourceControlStore.preferences.branchReadOnly,
		});
	}

	const workflowTools: WorkflowMenuItem[] = [
		{
			id: WORKFLOW_MENU_ACTIONS.VERSION_HISTORY,
			label: locale.baseText('menuActions.versionHistory'),
			icon: { type: 'icon', value: 'history' },
			disabled: props.isNewWorkflow,
		},
		{
			id: WORKFLOW_MENU_ACTIONS.SETTINGS,
			label: locale.baseText('generic.settings'),
			icon: { type: 'icon', value: 'settings' },
			disabled: props.isNewWorkflow,
		},
	];

	if (onExecutionsTab.value) {
		workflowTools.unshift({
			id: WORKFLOW_MENU_ACTIONS.AUTO_EXPAND_GROUPS,
			label: locale.baseText('menuActions.autoExpandGroups'),
			icon: { type: 'icon', value: 'group' },
			checkbox: true,
			checked: executionsStore.expandGroupsByDefault,
			keepOpen: true,
		});
	}

	if (showReviewWithAssistant.value) {
		workflowTools.unshift({
			id: WORKFLOW_MENU_ACTIONS.REVIEW_WITH_ASSISTANT,
			label: locale.baseText('menuActions.reviewWithAssistant'),
			icon: { type: 'icon', value: 'n8n-assistant' },
			disabled: props.isNewWorkflow,
		});
	}

	if (!props.isNewWorkflow && productionChecklistRef.value?.hasActions) {
		workflowTools.push({
			id: WORKFLOW_MENU_ACTIONS.PRODUCTION_CHECKLIST,
			label: locale.baseText('menuActions.productionChecklist'),
			icon: { type: 'icon', value: 'list-checks' },
			suppressCloseAutoFocus: true,
		});
	}

	const lifecycle: WorkflowMenuItem[] = [];

	if (
		(props.workflowPermissions.delete === true &&
			!collaborationReadOnly.value &&
			!sourceControlStore.preferences.branchReadOnly) ||
		props.isNewWorkflow
	) {
		if (props.isArchived) {
			lifecycle.push({
				id: WORKFLOW_MENU_ACTIONS.UNARCHIVE,
				label: locale.baseText('menuActions.unarchive'),
				icon: { type: 'icon', value: 'archive-restore' },
				disabled: props.isNewWorkflow,
			});
			lifecycle.push({
				id: WORKFLOW_MENU_ACTIONS.DELETE,
				label: locale.baseText('menuActions.delete'),
				icon: { type: 'icon', value: 'trash-2' },
				disabled: props.isNewWorkflow,
				destructive: true,
			});
		} else {
			lifecycle.push({
				id: WORKFLOW_MENU_ACTIONS.ARCHIVE,
				label: locale.baseText('menuActions.archive'),
				icon: { type: 'icon', value: 'archive' },
				disabled: props.isNewWorkflow,
				destructive: true,
			});
		}
	}

	const groups = [nameAndMetadata, organization, importExport, workflowTools, lifecycle].filter(
		(group) => group.length > 0,
	);

	// A separator above the first item of every group but the first.
	return groups
		.flatMap((group, index) =>
			index === 0 ? group : group.map((item, i) => (i === 0 ? { ...item, divided: true } : item)),
		)
		.map(addWorkflowMenuTestIds);
});

let isHandingOff = false;

async function reviewWithAssistant() {
	// The hand-off saves the workflow first, so a second click must not start a second thread.
	if (isHandingOff) return;
	isHandingOff = true;
	// Using the item is enough: the hint must not point to it again.
	reviewHintDismissed.value = 'true';
	workflowTelemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_CLICKED_REVIEW_WITH_ASSISTANT, {
		source: 'workflow_menu',
		workflow_id: props.id,
	});
	try {
		await instanceAiCapability.openWorkflow?.('workflow_menu', {
			message:
				'Review this workflow and list what I could improve, such as the logic, error handling and settings. Do not change anything until I say so.',
			prefillType: 'handoff_workflow_review',
		});
	} finally {
		isHandingOff = false;
	}
}

function openDescriptionAndTagsModal(): void {
	const workflowId = getWorkflowId(props.id, route.params.workflowId);
	if (!workflowId) return;

	const workflowDescription =
		workflowDocumentStore?.value?.description ??
		workflowsListStore.getWorkflowById(workflowId)?.description;
	uiStore.openModalWithData({
		name: WORKFLOW_DESCRIPTION_MODAL_KEY,
		data: {
			workflowId,
			workflowName: props.name,
			workflowDescription,
			workflowTags: [...props.tags],
			isNewWorkflow: props.isNewWorkflow,
		},
	});
}

// Always refetch on open — cached entries may be stale (e.g. a credential
// deleted since the last fetch)
function onWorkflowMenuToggle(open: boolean): void {
	isWorkflowMenuOpen.value = open;
	if (!open || !props.id || props.isNewWorkflow) return;
	void fetchDependencies([props.id], 'workflow');
}

async function onWorkflowMenuSelect(action: WORKFLOW_MENU_ACTIONS | string): Promise<void> {
	const dependency = resolveDependencyMenuId(
		getDependencies(props.id, 'workflow')?.dependencies ?? [],
		action,
	);
	if (dependency) {
		workflowTelemetry.track('User clicked dependency pill item', {
			source: 'workflow_menu',
			dependency_type: dependency.type,
		});
		openDependency(dependency);
		return;
	}

	switch (action) {
		case WORKFLOW_MENU_ACTIONS.AUTO_EXPAND_GROUPS: {
			executionsStore.expandGroupsByDefault = !executionsStore.expandGroupsByDefault;
			break;
		}
		case WORKFLOW_MENU_ACTIONS.EDIT_DESCRIPTION: {
			openDescriptionAndTagsModal();
			break;
		}
		case WORKFLOW_MENU_ACTIONS.DUPLICATE: {
			uiStore.openModalWithData({
				name: DUPLICATE_MODAL_KEY,
				data: {
					id: props.id,
					name: props.name,
					tags: props.tags,
					parentFolderId: props.currentFolder?.id,
				},
			});
			break;
		}
		case WORKFLOW_MENU_ACTIONS.RENAME: {
			nodeViewEventBus.emit('renameWorkflow');
			break;
		}
		case WORKFLOW_MENU_ACTIONS.PRODUCTION_CHECKLIST: {
			// Open after the dropdown unmounts so the floating layers do not overlap.
			requestAnimationFrame(() => productionChecklistRef.value?.open());
			break;
		}
		case WORKFLOW_MENU_ACTIONS.REVIEW_WITH_ASSISTANT: {
			await reviewWithAssistant();
			break;
		}
		case WORKFLOW_MENU_ACTIONS.VERSION_HISTORY: {
			void router.push({
				name: VIEWS.WORKFLOW_HISTORY,
				params: { workflowId: props.id },
			});
			break;
		}
		case WORKFLOW_MENU_ACTIONS.DOWNLOAD: {
			if (!workflowDocumentStore?.value) {
				throw new Error('Cannot download workflow: workflow document store is unavailable');
			}
			const workflowData = workflowDocumentStore.value.serialize();
			const { tags, ...data } = workflowData;
			const exportData: IWorkflowToShare = {
				...data,
				meta: {
					...data.meta,
					instanceId: rootStore.instanceId,
				},
				tags: (tags ?? []).map((tagId) => {
					const { usageCount, ...tag } = tagsStore.tagsById[tagId];

					return tag;
				}),
			};
			if (!emptyCanvasGroupsEnabled.value) {
				removeEmptyCanvasGroupsFromWorkflowData(exportData);
			}

			const blob = new Blob([JSON.stringify(exportData, null, 2)], {
				type: 'application/json;charset=utf-8',
			});

			let name = props.name || 'unsaved_workflow';
			name = sanitizeFilename(name);

			// Inside the gate: an export abandoned via "Connect n8n" must not count as exported.
			await mcpJsonNudgeTrigger.gate('export', () => {
				telemetry.track('User exported workflow', { workflow_id: workflowData.id });
				saveAs(blob, name + '.json');
			});
			break;
		}
		case WORKFLOW_MENU_ACTIONS.IMPORT_FROM_FILE: {
			nodeViewEventBus.emit('importWorkflowFromFile');
			break;
		}
		case WORKFLOW_MENU_ACTIONS.PUSH: {
			try {
				// Navigate to route with sourceControl param - modal will handle data loading and loading states
				void router.push({
					query: {
						...route.query,
						sourceControl: 'push',
					},
				});
			} catch (error) {
				// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
				switch (error.message) {
					case 'source_control_not_connected':
						toast.showError(
							{ ...error, message: '' },
							locale.baseText('settings.sourceControl.error.not.connected.title'),
							{ message: locale.baseText('settings.sourceControl.error.not.connected.message') },
						);
						break;
					default:
						toast.showError(error, locale.baseText('error'));
				}
			}

			break;
		}
		case WORKFLOW_MENU_ACTIONS.SETTINGS: {
			uiStore.openModal(WORKFLOW_SETTINGS_MODAL_KEY);
			break;
		}
		case WORKFLOW_MENU_ACTIONS.SHARE: {
			uiStore.openModalWithData({
				name: WORKFLOW_SHARE_MODAL_KEY,
				data: { id: props.id },
			});

			workflowTelemetry.track('User opened sharing modal', {
				workflow_id: props.id,
				user_id_sharer: usersStore.currentUser?.id,
				sub_view: route.name === VIEWS.WORKFLOWS ? 'Workflows listing' : 'Workflow editor',
			});
			break;
		}
		case WORKFLOW_MENU_ACTIONS.ARCHIVE: {
			nodeViewEventBus.emit('archiveWorkflow');
			break;
		}
		case WORKFLOW_MENU_ACTIONS.UNARCHIVE: {
			nodeViewEventBus.emit('unarchiveWorkflow');
			break;
		}
		case WORKFLOW_MENU_ACTIONS.DELETE: {
			nodeViewEventBus.emit('deleteWorkflow');
			break;
		}
		case WORKFLOW_MENU_ACTIONS.FAVORITE: {
			await favoritesStore.toggleFavorite(props.id, 'workflow');
			break;
		}
		case WORKFLOW_MENU_ACTIONS.CHANGE_OWNER: {
			const workflowId = getWorkflowId(props.id, route.params.workflowId);
			if (!workflowId) {
				return;
			}
			const workflow = workflowsListStore.workflowsById[workflowId];

			const navigateAway = async () => await router.push({ name: VIEWS.WORKFLOWS });
			moveWorkflowEventBus.once('workflow-transferred', async (event) => {
				await navigateAway();
				showMoveToProjectToast({
					resourceType: ResourceType.Workflow,
					resourceTypeLabel: locale.baseText('generic.workflow').toLowerCase(),
					resourceName: event.source.workflow.name,
					targetProject: event.toast.targetProject,
					targetProjectName: event.toast.targetProjectName,
					destinationFolderId: event.destination.parentFolder.id,
					shareUsedCredentials: event.toast.shareUsedCredentials,
					areAllUsedCredentialsShareable: event.toast.areAllUsedCredentialsShareable,
				});
			});

			uiStore.openMoveToFolderModal(
				'workflow',
				{
					id: workflow.id,
					name: workflow.name,
					parentFolderId: props.currentFolder?.id,
					sharedWithProjects: workflow.sharedWithProjects,
					homeProjectId: workflow.homeProject?.id,
				},
				moveWorkflowEventBus,
			);
			break;
		}
		default:
			break;
	}
}

onMounted(() => {
	nodeViewEventBus.on('addTag', openDescriptionAndTagsModal);
});

onBeforeUnmount(() => {
	nodeViewEventBus.off('addTag', openDescriptionAndTagsModal);
});

defineExpose({
	importFileRef,
});
</script>
<template>
	<div :class="[$style.group]">
		<input
			ref="importFileRef"
			:class="$style.hiddenInput"
			type="file"
			data-test-id="workflow-import-input"
			@change="handleFileImport()"
		/>
		<!-- The zero-size anchor pins the checklist popover (start-aligned, no offset)
		 to the canvas top-left corner, 16px in from the header's bottom-left edge. -->
		<span :class="$style.checklistAnchor">
			<WorkflowProductionChecklist
				v-if="!isNewWorkflow"
				ref="productionChecklist"
				hide-trigger
				:disable-auto-open="onExecutionsTab"
			/>
		</span>
		<!-- The dropdown root renders no element, so a span anchors the hint. A comment inside the slot would become the anchor. -->
		<HintPopover
			:storage-key="LOCAL_STORAGE_REVIEW_WITH_ASSISTANT_HINT_DISMISSED"
			:active="showReviewWithAssistant && !isNewWorkflow && !isWorkflowMenuOpen"
			:title="locale.baseText('menuActions.reviewWithAssistant.hint.title')"
			:body="locale.baseText('menuActions.reviewWithAssistant.hint.body')"
			test-id="review-with-assistant-hint"
		>
			<span :class="$style.hintTarget">
				<!-- sub-menu-max-height: ~12 rows of 32px; a longer submenu (e.g. dependencies) scrolls -->
				<N8nDropdownMenu
					:items="workflowMenuItems"
					data-test-id="workflow-menu"
					content-test-id="workflow-menu"
					extra-popper-class="ignore-key-press-canvas"
					placement="bottom-start"
					max-height="var(--reka-dropdown-menu-content-available-height)"
					:sub-menu-max-height="384"
					@select="onWorkflowMenuSelect"
					@update:model-value="onWorkflowMenuToggle"
				>
					<template #trigger>
						<N8nIconButton
							variant="ghost"
							size="medium"
							icon="ellipsis"
							icon-size="large"
							:aria-label="locale.baseText('node.moreActions')"
						/>
					</template>
				</N8nDropdownMenu>
			</span>
		</HintPopover>
	</div>
</template>
<style lang="scss" module>
.group {
	display: flex;
}
.checklistAnchor {
	position: absolute;
	top: calc(100% + var(--spacing--sm));
	left: var(--spacing--sm);
}
.hiddenInput {
	display: none;
}
.hintTarget {
	display: flex;
}
</style>
