<script lang="ts" setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from '@n8n/i18n';

import { EnterpriseEditionFeature } from '@/app/constants';
import { MOVE_FOLDER_MODAL_KEY } from '../folders.constants';
import { useFoldersStore } from '../folders.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useDependencies } from '@/app/composables/useDependencies';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { type EventBus } from '@n8n/utils/event-bus';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import type {
	ProjectListItem,
	ProjectSharingData,
} from '@/features/collaboration/projects/projects.types';
import type { ChangeLocationSearchResult, WorkflowListEventMap } from '../folders.types';
import type {
	ICredentialsResponse,
	IUsedCredential,
} from '@/features/credentials/credentials.types';
import type { ResolvedDependency } from '@n8n/api-types';
import { getResourcePermissions } from '@n8n/permissions';
import MoveToFolderDropdown from './MoveToFolderDropdown.vue';
import ProjectMoveResourceModalCredentialsList from '@/features/collaboration/projects/components/ProjectMoveResourceModalCredentialsList.vue';
import ProjectSharing from '@/features/collaboration/projects/components/ProjectSharing.vue';
import {
	ResourceType,
	getTruncatedProjectName,
	splitName,
	useAvailableProjectSearch,
} from '@/features/collaboration/projects/projects.utils';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useToast } from '@n8n/composables/useToast';
import { I18nT } from 'vue-i18n';
import {
	TransferPolicyWarning,
	useTransferPreview,
	type TransferPreviewTarget,
} from '@n8n/frontend-module-type-availability-policies';
import PolicyViolationTypeIcon from '@/app/components/PolicyViolationTypeIcon.vue';
import { usePolicyViolationLabels } from '@/app/composables/usePolicyViolationLabels';
import { useUnpublishedByMoveToast } from '@/app/composables/useUnpublishedByMoveToast';

import {
	N8nButton,
	N8nCallout,
	N8nCheckbox,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';

defineOptions({ inheritAttrs: false });
/**
 * This modal is used to move a resource (folder or workflow) to a different folder.
 */

type Props = {
	modalName: string;
	data: {
		resourceType: 'folder' | 'workflow';
		resource: {
			id: string;
			name: string;
			parentFolderId?: string;
			sharedWithProjects?: ProjectSharingData[];
			homeProjectId?: string;
		};
		workflowListEventBus: EventBus<WorkflowListEventMap>;
	};
};

export interface SimpleFolder {
	id: string;
	name: string;
	type: string;
}

const props = defineProps<Props>();

const i18n = useI18n();

const foldersStore = useFoldersStore();
const projectsStore = useProjectsStore();
const uiStore = useUIStore();
const modalOpen = computed(() => uiStore.modalsById[props.modalName]?.open === true);

function closeDialog() {
	uiStore.closeModal(props.modalName);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) void closeDialog();
}
const credentialsStore = useCredentialsStore();
const workflowsListStore = useWorkflowsListStore();
const workflowsStore = useWorkflowsStore();
const settingsStore = useSettingsStore();
const { fetchDependencies, fetchFolderDependencies, getDependencies } = useDependencies();
const toast = useToast();
const { labelOf } = usePolicyViolationLabels();
const unpublishedByMoveToast = useUnpublishedByMoveToast();

const selectedFolder = ref<ChangeLocationSearchResult | null>(null);
const selectedProject = ref<ProjectSharingData | null>(projectsStore.currentProject);
const loading = ref(false);
const isPersonalProject = computed(() => {
	return selectedProject.value?.type === ProjectTypes.Personal;
});
const isOwnPersonalProject = computed(() => {
	return (
		selectedProject.value?.type === ProjectTypes.Personal &&
		selectedProject.value?.id === projectsStore.personalProject?.id
	);
});
const isTransferringOwnership = computed(() => {
	return selectedProject.value && selectedProject.value?.id !== projectsStore.currentProject?.id;
});

const workflowCount = ref(0);
const subFolderCount = ref(0);

const isSharingEnabled = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Sharing],
);
const shareUsedCredentials = ref(false);
const usedCredentials = ref<IUsedCredential[]>([]);
const allCredentials = ref<ICredentialsResponse[]>([]);
const shareableCredentials = computed(() =>
	allCredentials.value.filter(
		(credential) =>
			isTransferringOwnership.value &&
			isSharingEnabled.value &&
			getResourcePermissions(credential.scopes).credential.share &&
			usedCredentials.value.find((uc) => uc.id === credential.id),
	),
);
const unShareableCredentials = computed(() =>
	usedCredentials.value.reduce(
		(acc, uc) => {
			const credential = credentialsStore.getCredentialById(uc.id);
			const credentialPermissions = getResourcePermissions(credential?.scopes).credential;
			if (
				!credentialPermissions.share ||
				(isTransferringOwnership.value && !isSharingEnabled.value)
			) {
				if (credentialPermissions.read) {
					acc.push(credential);
				} else {
					acc.push(uc);
				}
			}
			return acc;
		},
		[] as Array<IUsedCredential | ICredentialsResponse>,
	),
);

const resourceDependencies = ref<ResolvedDependency[]>([]);

const searchFn = useAvailableProjectSearch();
const filterFn = (p: ProjectListItem) =>
	!p.scopes || !!getResourcePermissions(p.scopes)[props.data.resourceType].create;

const resourceTypeLabel = computed(() => {
	return i18n.baseText(`generic.${props.data.resourceType}`).toLowerCase();
});

const title = computed(() => {
	return i18n.baseText('folders.move.modal.title', {
		interpolate: {
			folderName: props.data.resource.name,
			resourceTypeLabel: resourceTypeLabel.value,
		},
	});
});

const currentFolder = computed(() => {
	if (props.data.resourceType === 'workflow') {
		return;
	}
	return {
		id: props.data.resource.id,
		name: props.data.resource.name,
	};
});

const fetchCurrentFolderContents = async () => {
	if (!currentFolder.value || !projectsStore.currentProject) {
		return;
	}

	const { totalWorkflows, totalSubFolders } = await foldersStore.fetchFolderContent(
		projectsStore.currentProject.id,
		currentFolder.value.id,
	);

	workflowCount.value = totalWorkflows;
	subFolderCount.value = totalSubFolders;
};

watch(
	() => [selectedProject.value],
	() => {
		selectedFolder.value = null;
	},
);

watch(
	() => [currentFolder.value, selectedProject.value],
	() => {
		void fetchCurrentFolderContents();
	},
	{ immediate: true },
);

const onFolderSelected = (payload: ChangeLocationSearchResult) => {
	selectedFolder.value = payload;
};

const getPersonalProjectLabel = (projectName?: string | null) => {
	const { name } = splitName(projectName ?? '');
	const personalSpaceText = i18n.baseText('projects.sharing.personalSpace');
	return name ? `${name} (${personalSpaceText})` : personalSpaceText;
};

const targetProjectName = computed(() => {
	if (selectedProject.value?.type === ProjectTypes.Personal) {
		return getPersonalProjectLabel(selectedProject.value?.name);
	}

	return getTruncatedProjectName(selectedProject.value?.name);
});

const onSubmit = async () => {
	if (!selectedProject.value || loading.value) {
		return;
	}

	const newParent: { id: string; name: string; type: 'folder' | 'project' } = selectedFolder.value
		? {
				id: selectedFolder.value.id,
				name: selectedFolder.value.name,
				type: selectedFolder.value.resource,
			}
		: {
				// When transferring resource to another user the folder selection is empty,
				// as we can't select a folder in another user's personal project.
				// Use project name as the fallback display name.
				id: selectedProject.value.id,
				name: targetProjectName.value,
				type: 'project',
			};

	// The project picker stays enabled while the move runs.
	const movedToProjectName = targetProjectName.value;
	loading.value = true;

	try {
		if (props.data.resourceType === 'folder') {
			if (selectedProject.value.id !== projectsStore.currentProject?.id) {
				// Transfer folder to another project
				const destinationParentFolderId =
					selectedFolder.value && selectedFolder.value.id !== selectedProject.value.id
						? selectedFolder.value.id
						: undefined;
				const shareCredentials = shareUsedCredentials.value
					? shareableCredentials.value.map((c) => c.id)
					: undefined;

				const result = await foldersStore.moveFolderToProject(
					projectsStore.currentProject?.id ?? '',
					props.data.resource.id,
					selectedProject.value.id,
					destinationParentFolderId,
					shareCredentials,
				);
				const skipToast = unpublishedByMoveToast.showForFolder(result, movedToProjectName);

				props.data.workflowListEventBus.emit('folder-transferred', {
					source: {
						projectId: projectsStore.currentProject?.id,
						folder: {
							id: props.data.resource.id,
							name: props.data.resource.name,
						},
					},
					destination: {
						projectId: selectedProject.value.id,
						parentFolder: {
							id: destinationParentFolderId,
							name:
								selectedFolder.value && selectedFolder.value.id !== selectedProject.value.id
									? selectedFolder.value.name
									: targetProjectName.value,
						},
						canAccess: isFolderSelectable.value,
					},
					skipToast,
				});
			} else {
				// Move folder within same project
				const newParentId = newParent.type === 'folder' ? newParent.id : '0';
				await foldersStore.moveFolder(
					projectsStore.currentProject?.id ?? '',
					props.data.resource.id,
					newParentId,
				);

				props.data.workflowListEventBus.emit('folder-moved', {
					newParent,
					folder: { id: props.data.resource.id, name: props.data.resource.name },
					options: { skipApiCall: true },
				});
			}
		} else {
			if (isTransferringOwnership.value) {
				// Transfer workflow to another project
				const destinationParentFolderId =
					selectedFolder.value && selectedFolder.value.id !== selectedProject.value.id
						? selectedFolder.value.id
						: undefined;
				const shareCredentials = shareUsedCredentials.value
					? shareableCredentials.value.map((c) => c.id)
					: undefined;

				const result = await projectsStore.moveResourceToProject(
					'workflow',
					props.data.resource.id,
					selectedProject.value.id,
					destinationParentFolderId,
					shareCredentials,
				);
				const skipToast = unpublishedByMoveToast.showForWorkflow(
					result,
					props.data.resource,
					movedToProjectName,
				);

				props.data.workflowListEventBus.emit('workflow-transferred', {
					source: {
						projectId: projectsStore.currentProject?.id,
						workflow: {
							id: props.data.resource.id,
							name: props.data.resource.name,
						},
					},
					destination: {
						projectId: selectedProject.value.id,
						parentFolder: {
							id: destinationParentFolderId,
							name:
								selectedFolder.value && selectedFolder.value.id !== selectedProject.value.id
									? selectedFolder.value.name
									: targetProjectName.value,
						},
						canAccess: isFolderSelectable.value,
					},
					toast: {
						targetProject: selectedProject.value as ProjectListItem,
						targetProjectName: targetProjectName.value,
						shareUsedCredentials: shareUsedCredentials.value,
						areAllUsedCredentialsShareable:
							shareableCredentials.value.length === usedCredentials.value.length,
					},
					skipToast,
				});
			} else {
				// Move workflow within same project
				const newParentFolderId = newParent.type === 'folder' ? newParent.id : '0';
				await workflowsStore.updateWorkflow(props.data.resource.id, {
					parentFolderId: newParentFolderId,
				});

				props.data.workflowListEventBus.emit('workflow-moved', {
					newParent,
					workflow: {
						id: props.data.resource.id,
						name: props.data.resource.name,
						oldParentId: props.data.resource.parentFolderId,
					},
					options: { skipApiCall: true },
				});
			}
		}

		uiStore.closeModal(MOVE_FOLDER_MODAL_KEY);
	} catch (error) {
		const errorTitleKey =
			props.data.resourceType === 'folder'
				? 'folders.move.error.title'
				: 'folders.move.workflow.error.title';
		toast.showError(error, i18n.baseText(errorTitleKey));
	} finally {
		loading.value = false;
	}
};

const descriptionMessage = computed(() => {
	let folderText = '';
	let workflowText = '';
	if (subFolderCount.value > 0) {
		folderText = i18n.baseText('folders.move.modal.folder.count', {
			interpolate: { count: subFolderCount.value },
		});
	}
	if (workflowCount.value > 0) {
		workflowText = i18n.baseText('folders.move.modal.workflow.count', {
			interpolate: { count: workflowCount.value },
		});
	}
	if (subFolderCount.value > 0 && workflowCount.value > 0) {
		folderText += ` ${i18n.baseText('folder.and.workflow.separator')} `;
	}

	return i18n.baseText('folders.move.modal.description', {
		interpolate: {
			folders: folderText ? ` ${folderText}` : '',
			workflows: workflowText ? ` ${workflowText}` : '',
		},
	});
});

const isResourceWorkflow = computed(() => props.data.resourceType === ResourceType.Workflow);

// If there is not current project (e.g. on the Overview page), default to the resource's home project
const currentResourceProjectId = computed(() => {
	return projectsStore.currentProject?.id ?? props.data.resource.homeProjectId;
});

// Deliberately not `isTransferringOwnership`: that one also picks the submit branch, and the
// Overview and Shared pages have no current project, so comparing against it there would route a
// same-project move down the transfer path.
const isChangingProject = computed(
	() => selectedProject.value && selectedProject.value.id !== currentResourceProjectId.value,
);

// Data tables belong to a single project and can't be shared, so they only survive a move if the
// destination already owns them.
const usedDataTables = computed(() =>
	isChangingProject.value
		? resourceDependencies.value.filter(
				(dep) => dep.type === 'dataTableId' && dep.projectId !== selectedProject.value?.id,
			)
		: [],
);

const transferPreviewTarget = computed((): TransferPreviewTarget | null => {
	if (!isChangingProject.value) return null;
	if (props.data.resourceType === 'workflow') {
		return { resourceType: 'workflow', id: props.data.resource.id };
	}
	if (!currentResourceProjectId.value) return null;
	return {
		resourceType: 'folder',
		id: props.data.resource.id,
		projectId: currentResourceProjectId.value,
	};
});

const { preview: transferPreview } = useTransferPreview(
	transferPreviewTarget,
	() => selectedProject.value?.id,
);

const isFolderSelectable = computed(() => {
	return isOwnPersonalProject.value || !isPersonalProject.value;
});

onMounted(async () => {
	if (!projectsStore.isTeamProjectFeatureEnabled) {
		selectedProject.value = projectsStore.personalProject;
	}
	if (isResourceWorkflow.value) {
		const [workflow, credentials] = await Promise.all([
			workflowsListStore.fetchWorkflow(props.data.resource.id),
			credentialsStore.fetchAllCredentials(),
			fetchDependencies([props.data.resource.id], 'workflow'),
		]);

		usedCredentials.value = workflow?.usedCredentials ?? [];
		allCredentials.value = credentials;
		resourceDependencies.value =
			getDependencies(props.data.resource.id, 'workflow')?.dependencies ?? [];
	} else {
		if (projectsStore.currentProject?.id && currentFolder.value?.id) {
			const [used, credentials, dependencies] = await Promise.all([
				foldersStore.fetchFolderUsedCredentials(
					projectsStore.currentProject.id,
					currentFolder.value.id,
				),
				credentialsStore.fetchAllCredentials(),
				fetchFolderDependencies(projectsStore.currentProject.id, currentFolder.value.id),
			]);

			usedCredentials.value = used;
			allCredentials.value = credentials;
			resourceDependencies.value = dependencies;
		}
	}
});
</script>

<template>
	<N8nDialog
		:open="modalOpen"
		size="medium"
		:header="title"
		:data-test-id="`${MOVE_FOLDER_MODAL_KEY}-modal`"
		@update:open="onDialogOpenUpdate"
	>
		<N8nDialogBody>
			<N8nDialogDescription
				v-if="props.data.resourceType === 'folder' && (workflowCount > 0 || subFolderCount > 0)"
				data-test-id="move-modal-description"
			>
				{{ descriptionMessage }}
			</N8nDialogDescription>
			<div v-if="projectsStore.isTeamProjectFeatureEnabled" :class="$style.content">
				<div :class="$style.block">
					<N8nText color="text-dark">
						{{ i18n.baseText('folders.move.modal.project.label') }}
					</N8nText>
					<ProjectSharing
						v-model="selectedProject"
						class="pt-2xs"
						:search-fn="searchFn"
						:filter-fn="filterFn"
						:placeholder="i18n.baseText('folders.move.modal.project.placeholder')"
					/>
					<TransferPolicyWarning
						v-if="transferPreview && selectedProject"
						:class="$style.calloutSpacing"
						:preview="transferPreview"
						:resource-type="props.data.resourceType"
						:project-id="selectedProject.id"
						:project-name="targetProjectName"
						:label-of="labelOf"
					>
						<template #icon="{ violation }">
							<PolicyViolationTypeIcon :violation="violation" />
						</template>
					</TransferPolicyWarning>
				</div>

				<div v-if="isTransferringOwnership" :class="$style.block">
					<N8nText>
						<I18nT keypath="projects.move.resource.modal.message.sharingNote" scope="global">
							<template #note>
								<strong>{{
									i18n.baseText('projects.move.resource.modal.message.note')
								}}</strong></template
							>
							<template #resourceTypeLabel> {{ resourceTypeLabel }}</template>
						</I18nT>
						<div
							v-if="props.data.resource.sharedWithProjects?.length ?? 0 > 0"
							:class="$style.textBlock"
						>
							{{
								i18n.baseText('projects.move.resource.modal.message.sharingInfo', {
									adjustToNumber: props.data.resource.sharedWithProjects?.length,
									interpolate: {
										count: props.data.resource.sharedWithProjects?.length ?? 0,
									},
								})
							}}
						</div>
					</N8nText>
				</div>
			</div>
			<div v-if="selectedProject && isFolderSelectable" :class="$style.block">
				<N8nText color="text-dark">
					{{ i18n.baseText('folders.move.modal.folder.label') }}
				</N8nText>
				<MoveToFolderDropdown
					:selected-location="selectedFolder"
					:selected-project-id="selectedProject.id"
					:current-project-id="currentResourceProjectId"
					:current-folder-id="currentFolder?.id"
					:parent-folder-id="props.data.resource.parentFolderId"
					:exclude-only-parent="props.data.resourceType === 'workflow'"
					@location:selected="onFolderSelected"
					@load:error="toast.showError($event, i18n.baseText('folders.open.error.title'))"
				/>
			</div>
			<N8nCheckbox
				v-if="shareableCredentials.length"
				v-model="shareUsedCredentials"
				:class="$style.textBlock"
				data-test-id="move-modal-share-credentials-checkbox"
			>
				<template #label>
					<I18nT
						:keypath="
							data.resourceType === 'workflow'
								? 'folders.move.modal.message.usedCredentials.workflow'
								: 'folders.move.modal.message.usedCredentials.folder'
						"
						scope="global"
					>
						<template #usedCredentials>
							<N8nTooltip placement="top">
								<span :class="$style.tooltipText">
									{{
										i18n.baseText('projects.move.resource.modal.message.usedCredentials.number', {
											adjustToNumber: shareableCredentials.length,
											interpolate: { count: shareableCredentials.length },
										})
									}}
								</span>
								<template #content>
									<ProjectMoveResourceModalCredentialsList
										:current-project-id="projectsStore.currentProjectId"
										:credentials="shareableCredentials"
									/>
								</template>
							</N8nTooltip>
						</template>
					</I18nT>
				</template>
			</N8nCheckbox>
			<N8nCallout
				v-if="shareableCredentials.length && !shareUsedCredentials"
				:class="$style.calloutSpacing"
				theme="warning"
				data-test-id="move-modal-used-credentials-warning"
			>
				{{ i18n.baseText('folders.move.modal.message.usedCredentials.warning') }}
			</N8nCallout>
			<div v-if="unShareableCredentials.length" :class="$style.textBlock">
				<I18nT
					keypath="projects.move.resource.modal.message.unAccessibleCredentials.note"
					scope="global"
				>
					<template #credentials>
						<N8nTooltip placement="top">
							<span :class="$style.tooltipText">{{
								i18n.baseText('projects.move.resource.modal.message.unAccessibleCredentials')
							}}</span>
							<template #content>
								<ProjectMoveResourceModalCredentialsList
									:current-project-id="projectsStore.currentProjectId"
									:credentials="unShareableCredentials"
								/>
							</template>
						</N8nTooltip>
					</template>
				</I18nT>
			</div>
			<N8nCallout
				v-if="usedDataTables.length"
				theme="warning"
				:class="$style.calloutSpacing"
				data-test-id="move-modal-data-tables-warning"
			>
				<I18nT
					:keypath="
						data.resourceType === 'workflow'
							? 'folders.move.modal.message.usedDataTables.workflow'
							: 'folders.move.modal.message.usedDataTables.folder'
					"
					scope="global"
				>
					<template #dataTables>
						<N8nTooltip placement="top">
							<span :class="$style.tooltipText">{{
								i18n.baseText('folders.move.modal.message.usedDataTables.count', {
									adjustToNumber: usedDataTables.length,
									interpolate: { count: usedDataTables.length },
								})
							}}</span>
							<template #content>
								<ul :class="$style.dataTablesList">
									<li v-for="dataTable in usedDataTables" :key="dataTable.id">
										{{ dataTable.name }}
									</li>
								</ul>
							</template>
						</N8nTooltip>
					</template>
				</I18nT>
			</N8nCallout>
		</N8nDialogBody>
		<N8nDialogFooter>
			<div :class="$style.footer">
				<N8nButton
					variant="outline"
					:label="i18n.baseText('generic.cancel')"
					:disabled="loading"
					float="right"
					data-test-id="cancel-move-folder-button"
					@click="closeDialog"
				/>
				<N8nButton
					:disabled="(!selectedFolder && isFolderSelectable) || loading"
					:loading="loading"
					:label="
						i18n.baseText('folders.move.modal.confirm', {
							interpolate: {
								resourceTypeLabel: resourceTypeLabel,
							},
						})
					"
					float="right"
					data-test-id="confirm-move-folder-button"
					@click="onSubmit"
				/>
			</div>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style module lang="scss">
.block {
	margin-bottom: var(--spacing--sm);
}

.footer {
	display: flex;
	gap: var(--spacing--2xs);
	justify-content: flex-end;
}

.tooltipText {
	text-decoration: underline;
}

.calloutSpacing {
	margin-top: var(--spacing--sm);
}

.dataTablesList {
	list-style-type: none;
	padding: 0;
	margin: 0;
}
</style>
