<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import EnterpriseEdition from '@/app/components/EnterpriseEdition.ee.vue';
import { EnterpriseEditionFeature, MODAL_CONFIRM, WORKFLOW_SHARE_MODAL_KEY } from '@/app/constants';
import { getResourcePermissions } from '@n8n/permissions';
import { useMessage } from '@/app/composables/useMessage';
import { useToast } from '@n8n/composables/useToast';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useWorkflowsEEStore } from '@/app/stores/workflows.ee.store';
import type { ITelemetryTrackProperties } from 'n8n-workflow';
import type { BaseTextKey } from '@n8n/i18n';
import ProjectSharing from '@/features/collaboration/projects/components/ProjectSharing.vue';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { ProjectSharingData, Project } from '@/features/collaboration/projects/projects.types';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { useRemoteProjectSearch } from '@/features/collaboration/projects/projects.utils';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import { useI18n } from '@n8n/i18n';
import { telemetry } from '@/app/plugins/telemetry';
import { useWorkflowSaving } from '@/app/composables/useWorkflowSaving';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { I18nT } from 'vue-i18n';
import WorkflowSharingList, { type WorkflowSharingEntry } from './WorkflowSharingList.vue';

import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInfoTip,
	N8nText,
} from '@n8n/design-system';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
	data: {
		id: string;
	};
}>();

const { data } = props;

const workflowsStore = useWorkflowsStore();
const workflowsListStore = useWorkflowsListStore();
const settingsStore = useSettingsStore();
const uiStore = useUIStore();
const workflowsEEStore = useWorkflowsEEStore();
const projectsStore = useProjectsStore();

const toast = useToast();
const message = useMessage();
const pageRedirectionHelper = usePageRedirectionHelper();
const i18n = useI18n();
const router = useRouter();
const route = useRoute();
const workflowSaving = useWorkflowSaving({ router });

const workflowDocumentStore = computed(() =>
	useWorkflowDocumentStore(createWorkflowDocumentId(data.id)),
);
const workflowListEntry = computed(() => workflowsListStore.workflowsById[data.id]);
const workflowId = computed(() => data.id);
const workflowName = computed(
	() => workflowListEntry.value?.name ?? workflowDocumentStore.value.name,
);
const workflowHomeProject = computed(
	() => workflowListEntry.value?.homeProject ?? workflowDocumentStore.value.homeProject,
);
const workflowScopes = computed(
	() => workflowListEntry.value?.scopes ?? workflowDocumentStore.value.scopes,
);
const workflowSharedWithProjects = computed(
	() =>
		workflowDocumentStore.value?.sharedWithProjects ?? workflowListEntry.value?.sharedWithProjects,
);
const loading = ref(true);
const saving = ref(false);
let initializationPromise: Promise<void> | undefined;
const modalOpen = computed(() => uiStore.modalsById[WORKFLOW_SHARE_MODAL_KEY]?.open === true);
const sharedWithProjects = ref([
	...(workflowSharedWithProjects.value ?? []),
] as ProjectSharingData[]);
const savedProjects = ref([...sharedWithProjects.value]);
const teamProject = ref(null as Project | null);

/** People who have access now, then people who get access on save. */
const sharingEntries = computed((): WorkflowSharingEntry[] => {
	const currentIds = new Set(sharedWithProjects.value.map(({ id }) => id));
	const savedIds = new Set(savedProjects.value.map(({ id }) => id));
	return [
		...savedProjects.value.map(
			(project): WorkflowSharingEntry => ({
				project,
				status: currentIds.has(project.id) ? 'shared' : 'removed',
			}),
		),
		...sharedWithProjects.value
			.filter(({ id }) => !savedIds.has(id))
			.map((project): WorkflowSharingEntry => ({ project, status: 'added' })),
	];
});
const isDirty = computed(() => sharingEntries.value.some(({ status }) => status !== 'shared'));

const isSharingEnabled = computed(
	() => settingsStore.isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Sharing],
);

const isHomeTeamProject = computed(() => workflowHomeProject.value?.type === ProjectTypes.Team);

const modalTitle = computed(() => {
	if (isHomeTeamProject.value) {
		return i18n.baseText('workflows.shareModal.title.static', {
			interpolate: { projectName: workflowHomeProject.value?.name ?? '' },
		});
	}

	if (canChangeSharing.value && workflowName.value) {
		return i18n.baseText('workflows.shareModal.title', {
			interpolate: { name: workflowName.value },
		});
	}

	return i18n.baseText(
		isSharingEnabled.value
			? (uiStore.contextBasedTranslationKeys.workflows.sharing.title as BaseTextKey)
			: (uiStore.contextBasedTranslationKeys.workflows.sharing.unavailable.title as BaseTextKey),
		{
			interpolate: {
				name: workflowName.value,
			},
		},
	);
});

const workflowPermissions = computed(() => {
	return getResourcePermissions(workflowScopes.value).workflow;
});

const canChangeSharing = computed(
	() => isSharingEnabled.value && !isHomeTeamProject.value && !!workflowPermissions.value.share,
);

const isPersonalSpaceRestricted = computed(
	() =>
		workflowHomeProject.value?.type === ProjectTypes.Personal &&
		workflowHomeProject.value?.id === projectsStore.personalProject?.id &&
		!workflowPermissions.value.share,
);

const workflowOwnerName = computed(() =>
	workflowsEEStore.getWorkflowOwnerName(`${workflowId.value}`),
);

// Ask the endpoint for personal projects only. It returns one page with team
// projects sorted first, so filtering on the client alone can leave the picker
// with no user to select.
const searchFn = useRemoteProjectSearch({ type: ProjectTypes.Personal });
const filterFn = (project: ProjectListItem) =>
	project.type === ProjectTypes.Personal && project.id !== workflowHomeProject.value?.id;

const numberOfMembersInHomeTeamProject = computed(() => teamProject.value?.relations.length ?? 0);

const trackTelemetry = (eventName: string, data: ITelemetryTrackProperties) => {
	telemetry.track(eventName, {
		workflow_id: workflowId.value,
		...data,
	});
};

const onProjectAdded = (project: ProjectSharingData) => {
	trackTelemetry('User selected sharee to add', {
		project_id_sharer: workflowHomeProject.value?.id,
		project_id_sharee: project.id,
	});
};

const onProjectRemoved = (project: ProjectSharingData) => {
	trackTelemetry('User selected sharee to remove', {
		project_id_sharer: workflowHomeProject.value?.id,
		project_id_sharee: project.id,
	});
};

const removeProject = (project: ProjectSharingData) => {
	sharedWithProjects.value = sharedWithProjects.value.filter(({ id }) => id !== project.id);
	onProjectRemoved(project);
};

const restoreProject = (project: ProjectSharingData) => {
	sharedWithProjects.value = [...sharedWithProjects.value, project];
	onProjectAdded(project);
};

const onSave = async () => {
	if (loading.value) {
		return;
	}

	loading.value = true;
	saving.value = true;
	// The server stores this list, so the stores must record the same one.
	const submittedProjects = [...sharedWithProjects.value];

	const saveWorkflowPromise = async () => {
		if (!workflowsStore.isWorkflowSaved[workflowId.value]) {
			const parentFolderId = route.query.folderId as string | undefined;
			const workflowId = await workflowSaving.saveAsNewWorkflow({ parentFolderId });
			if (!workflowId) {
				throw new Error(i18n.baseText('workflows.shareModal.onSave.error.title'));
			}
			return workflowId;
		} else {
			return workflowId.value;
		}
	};

	try {
		const workflowId = await saveWorkflowPromise();
		await workflowsEEStore.saveWorkflowSharedWith({
			workflowId,
			sharedWithProjects: submittedProjects,
		});
		useWorkflowDocumentStore(createWorkflowDocumentId(workflowId)).setSharedWithProjects(
			submittedProjects,
		);

		toast.showMessage({
			title: i18n.baseText('workflows.shareModal.onSave.success.title'),
		});
		savedProjects.value = submittedProjects;
		void closeDialog();
	} catch (error) {
		toast.showError(error, i18n.baseText('workflows.shareModal.onSave.error.title'));
	} finally {
		loading.value = false;
		saving.value = false;
	}
};

async function closeDialog() {
	if (uiStore.modalsById[WORKFLOW_SHARE_MODAL_KEY]?.open !== true) return;
	const shouldClose = await onCloseModal();
	if (shouldClose === false) return;
	uiStore.closeModal(WORKFLOW_SHARE_MODAL_KEY);
}

/** Cancel names the outcome, so it does not ask about unsaved changes. */
function discardAndClose() {
	sharedWithProjects.value = [...savedProjects.value];
	uiStore.closeModal(WORKFLOW_SHARE_MODAL_KEY);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) void closeDialog();
}

// The focus trap otherwise focuses the user select, which opens its dropdown over the list.
function focusDialogInsteadOfSelect(event: Event) {
	event.preventDefault();
	if (event.target instanceof HTMLElement) event.target.focus();
}

const onCloseModal = async (): Promise<boolean> => {
	if (isDirty.value) {
		const shouldSave = await message.confirm(
			i18n.baseText('workflows.shareModal.saveBeforeClose.message'),
			i18n.baseText('workflows.shareModal.saveBeforeClose.title'),
			{
				type: 'warning',
				confirmButtonText: i18n.baseText('workflows.shareModal.saveBeforeClose.confirmButtonText'),
				cancelButtonText: i18n.baseText('workflows.shareModal.saveBeforeClose.cancelButtonText'),
			},
		);

		if (shouldSave === MODAL_CONFIRM) {
			await initializationPromise;
			await onSave();
			return false;
		}
	}

	return true;
};

const goToUpgrade = () => {
	void pageRedirectionHelper.goToUpgrade('workflow_sharing', 'upgrade-workflow-sharing');
};

const initialize = async () => {
	if (isSharingEnabled.value) {
		// Fetch workflow if it exists and is not new
		if (workflowsStore.isWorkflowSaved[workflowId.value]) {
			await workflowsListStore.fetchWorkflow(workflowId.value);
		}

		if (isHomeTeamProject.value && workflowHomeProject.value) {
			teamProject.value = await projectsStore.fetchProject(workflowHomeProject.value.id);
		}
	}

	loading.value = false;
};

onMounted(async () => {
	initializationPromise = initialize();
	await initializationPromise;
});
</script>

<template>
	<N8nDialog
		:open="modalOpen"
		size="medium"
		:header="modalTitle"
		@update:open="onDialogOpenUpdate"
		@open-auto-focus="focusDialogInsteadOfSelect"
	>
		<N8nDialogBody :class="$style.body" data-test-id="workflowShare-modal">
			<div v-if="!isSharingEnabled" :class="$style.container">
				<N8nText>
					{{
						i18n.baseText(
							uiStore.contextBasedTranslationKeys.workflows.sharing.unavailable.description.modal,
						)
					}}
				</N8nText>
			</div>
			<template v-else>
				<N8nInfoTip
					v-if="!workflowPermissions.share && !isHomeTeamProject && !isPersonalSpaceRestricted"
					:bold="false"
					class="mb-s"
				>
					{{
						i18n.baseText('workflows.shareModal.info.sharee', {
							interpolate: { workflowOwnerName },
						})
					}}
				</N8nInfoTip>
				<EnterpriseEdition :features="[EnterpriseEditionFeature.Sharing]">
					<div v-if="workflowHomeProject" :class="$style.sharing">
						<div v-if="canChangeSharing || isPersonalSpaceRestricted">
							<ProjectSharing
								v-model="sharedWithProjects"
								hide-list
								show-suffix
								:home-project="workflowHomeProject"
								:search-fn="searchFn"
								:filter-fn="filterFn"
								:readonly="!canChangeSharing || saving"
								:static="!canChangeSharing"
								:disabled-tooltip="
									isPersonalSpaceRestricted
										? i18n.baseText('workflows.shareModal.info.personalSpaceRestricted')
										: undefined
								"
								:placeholder="i18n.baseText('workflows.shareModal.select.placeholder')"
								:empty-options-text="i18n.baseText('workflows.shareModel.select.notFound')"
								@project-added="onProjectAdded"
							/>
							<N8nText
								v-if="canChangeSharing"
								tag="p"
								step="2xs"
								color="text-light"
								:class="$style.hint"
							>
								{{
									i18n.baseText(
										settingsStore.isSmtpSetup
											? 'workflows.shareModal.info.editAccess.email'
											: 'workflows.shareModal.info.editAccess',
									)
								}}
							</N8nText>
						</div>
						<WorkflowSharingList
							:home-project="workflowHomeProject"
							:entries="sharingEntries"
							:viewer-project-id="projectsStore.personalProject?.id"
							:readonly="!canChangeSharing"
							:disabled="saving"
							@remove="removeProject"
							@restore="restoreProject"
						/>
						<N8nInfoTip v-if="isHomeTeamProject" :bold="false">
							<I18nT keypath="workflows.shareModal.info.members" tag="span" scope="global">
								<template #projectName>
									{{ workflowHomeProject?.name }}
								</template>
								<template #members>
									<strong>
										{{
											i18n.baseText('workflows.shareModal.info.members.number', {
												interpolate: {
													number: String(numberOfMembersInHomeTeamProject),
												},
												adjustToNumber: numberOfMembersInHomeTeamProject,
											})
										}}
									</strong>
								</template>
							</I18nT>
						</N8nInfoTip>
					</div>
					<template #fallback>
						<N8nText>
							<I18nT
								:keypath="
									uiStore.contextBasedTranslationKeys.workflows.sharing.unavailable.description
										.tooltip
								"
								tag="span"
								scope="global"
							>
								<template #action />
							</I18nT>
						</N8nText>
					</template>
				</EnterpriseEdition>
			</template>
		</N8nDialogBody>

		<N8nDialogFooter>
			<N8nButton v-if="!isSharingEnabled" @click="goToUpgrade">
				{{
					i18n.baseText(uiStore.contextBasedTranslationKeys.workflows.sharing.unavailable.button)
				}}
			</N8nButton>
			<template v-else-if="canChangeSharing">
				<N8nButton
					variant="outline"
					:disabled="saving"
					data-test-id="workflow-sharing-modal-cancel-button"
					@click="discardAndClose"
				>
					{{ i18n.baseText('generic.cancel') }}
				</N8nButton>
				<N8nButton
					:loading="loading"
					:disabled="!isDirty"
					data-test-id="workflow-sharing-modal-save-button"
					@click="onSave"
				>
					{{ i18n.baseText('workflows.shareModal.save') }}
				</N8nButton>
			</template>
			<N8nButton v-else variant="outline" @click="closeDialog">
				{{ i18n.baseText('generic.close') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style module lang="scss">
.body {
	max-height: 450px;
}

.sharing {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.hint {
	margin-block-start: var(--spacing--2xs);
}
</style>
