<script lang="ts" setup>
import ProjectMoveResourceModalCredentialsList from './ProjectMoveResourceModalCredentialsList.vue';
import ProjectSharing from './ProjectSharing.vue';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { useMoveResourceToProjectToast } from '../composables/useMoveResourceToProjectToast';
import type {
	ICredentialsResponse,
	IUsedCredential,
} from '@/features/credentials/credentials.types';
import type { IWorkflowDb } from '@/Interface';
import { getResourcePermissions } from '@n8n/permissions';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { usePrivateCredentials } from '@/features/resolvers/composables/usePrivateCredentials';
import { useProjectsStore } from '../projects.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { ProjectTypes } from '../projects.types';
import type { ProjectListItem, ProjectSharingData } from '../projects.types';
import {
	useAvailableProjectSearch,
	getTruncatedProjectName,
	MAX_NAME_LENGTH,
	ResourceType,
	splitName,
} from '../projects.utils';
import { useI18n } from '@n8n/i18n';
import type { EventBus } from '@n8n/utils/event-bus';
import { truncate } from '@n8n/utils/string/truncate';
import { computed, onMounted, ref } from 'vue';
import { I18nT } from 'vue-i18n';
import {
	TransferPolicyWarning,
	useTransferPreview,
	type TransferPreviewTarget,
} from '@n8n/frontend-module-type-availability-policies';
import PolicyViolationTypeIcon from '@/app/components/PolicyViolationTypeIcon.vue';
import { usePolicyViolationLabels } from '@/app/composables/usePolicyViolationLabels';

import {
	N8nButton,
	N8nCallout,
	N8nCheckbox,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogDescription,
	N8nDialogTitle,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
	modalName: string;
	data: {
		resource: IWorkflowDb | ICredentialsResponse;
		resourceType: Exclude<
			ResourceType,
			ResourceType.Agent | ResourceType.DataTable | ResourceType.KnowledgeCollection
		>;
		resourceTypeLabel: string;
		eventBus?: EventBus;
	};
}>();

const i18n = useI18n();
const uiStore = useUIStore();
const toast = useToast();
const projectsStore = useProjectsStore();
const searchFn = useAvailableProjectSearch();
const workflowsListStore = useWorkflowsListStore();
const credentialsStore = useCredentialsStore();
const privateCredentials = usePrivateCredentials();
const telemetry = useTelemetry();
const { showMoveToProjectToast } = useMoveResourceToProjectToast();
const { labelOf } = usePolicyViolationLabels();

const selectedProject = ref<ProjectSharingData | null>(null);
const shareUsedCredentials = ref(false);
const usedCredentials = ref<IUsedCredential[]>([]);
const allCredentials = ref<ICredentialsResponse[]>([]);
const loading = ref(false);
const shareableCredentials = computed(() =>
	allCredentials.value.filter(
		(credential) =>
			getResourcePermissions(credential.scopes).credential.share &&
			usedCredentials.value.find((uc) => uc.id === credential.id),
	),
);
const unShareableCredentials = computed(() =>
	usedCredentials.value.reduce(
		(acc, uc) => {
			const credential = credentialsStore.getCredentialById(uc.id);
			const credentialPermissions = getResourcePermissions(credential?.scopes).credential;
			if (!credentialPermissions.share) {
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
const homeProjectName = computed(
	() => processProjectName(props.data.resource.homeProject?.name ?? '') ?? '',
);

const isResourceInTeamProject = computed(() => isHomeProjectTeam(props.data.resource));
const isResourceWorkflow = computed(() => props.data.resourceType === ResourceType.Workflow);

// What the credential is — the backend rejects the move on `isResolvable` alone,
// so the destination filter must not depend on module/license state.
const isEndUserCredential = computed(
	() =>
		props.data.resourceType === ResourceType.Credential &&
		(props.data.resource as ICredentialsResponse).isResolvable === true,
);
// What we surface about it — gated on the module being enabled.
const isResolvableCredential = computed(
	() => privateCredentials.isEnabled.value && isEndUserCredential.value,
);

const projectFilterFn = (p: ProjectListItem): boolean => {
	// End-user credentials can't move into personal projects
	if (isEndUserCredential.value && p.type === ProjectTypes.Personal) return false;
	return !p.scopes || !!getResourcePermissions(p.scopes)[props.data.resourceType].create;
};
const targetProjectName = computed(() => {
	return getTruncatedProjectName(selectedProject.value?.name);
});
const resourceName = computed(() => truncate(props.data.resource.name, MAX_NAME_LENGTH));

const transferPreviewTarget = computed(
	(): TransferPreviewTarget => ({
		resourceType: isResourceWorkflow.value ? 'workflow' : 'credential',
		id: props.data.resource.id,
	}),
);
const { preview: transferPreview } = useTransferPreview(
	transferPreviewTarget,
	() => selectedProject.value?.id,
);
const isPersonalSpaceRestricted = computed(
	() =>
		props.data.resource.homeProject?.type === ProjectTypes.Personal &&
		props.data.resource.homeProject?.id === projectsStore.personalProject?.id,
);
const isTargetPersonalProject = computed(
	() => selectedProject.value?.id === projectsStore.personalProject?.id,
);

const isHomeProjectTeam = (resource: IWorkflowDb | ICredentialsResponse) =>
	resource.homeProject?.type === ProjectTypes.Team;

const processProjectName = (projectName: string) => {
	const { name, email } = splitName(projectName);
	return name ?? email;
};

const modalOpen = computed(() => uiStore.modalsById[props.modalName]?.open === true);

const closeDialog = () => {
	uiStore.closeModal(props.modalName);
};

function onDialogOpenUpdate(open: boolean) {
	if (!open) void closeDialog();
}

const moveResource = async () => {
	if (!selectedProject.value || loading.value) return;

	loading.value = true;
	try {
		await projectsStore.moveResourceToProject(
			props.data.resourceType,
			props.data.resource.id,
			selectedProject.value.id,
			undefined,
			shareUsedCredentials.value ? shareableCredentials.value.map((c) => c.id) : undefined,
		);
		closeDialog();
		telemetry.track(`User successfully moved ${props.data.resourceType}`, {
			[`${props.data.resourceType}_id`]: props.data.resource.id,
			project_from_type: projectsStore.currentProject?.type ?? projectsStore.personalProject?.type,
		});
		showMoveToProjectToast({
			resourceType: props.data.resourceType,
			resourceTypeLabel: props.data.resourceTypeLabel,
			resourceName: resourceName.value,
			targetProject: selectedProject.value,
			targetProjectName: targetProjectName.value,
			shareUsedCredentials: shareUsedCredentials.value,
			areAllUsedCredentialsShareable:
				shareableCredentials.value.length === usedCredentials.value.length,
		});
		if (props.data.eventBus) {
			props.data.eventBus.emit('resource-moved', {
				resourceId: props.data.resource.id,
				resourceType: props.data.resourceType,
				targetProjectId: selectedProject.value.id,
			});
		}
	} catch (error) {
		toast.showError(
			error,
			i18n.baseText('projects.move.resource.error.title', {
				interpolate: {
					resourceTypeLabel: props.data.resourceTypeLabel,
					resourceName: resourceName.value,
				},
			}),
		);
	} finally {
		loading.value = false;
	}
};

onMounted(async () => {
	telemetry.track(`User clicked to move a ${props.data.resourceType}`, {
		[`${props.data.resourceType}_id`]: props.data.resource.id,
		project_from_type: projectsStore.currentProject?.type ?? projectsStore.personalProject?.type,
	});

	if (isResourceWorkflow.value) {
		const [workflow, credentials] = await Promise.all([
			workflowsListStore.fetchWorkflow(props.data.resource.id),
			credentialsStore.fetchAllCredentials(),
		]);

		usedCredentials.value = workflow?.usedCredentials ?? [];
		allCredentials.value = credentials ?? [];
	}
});
</script>
<template>
	<N8nDialog
		:open="modalOpen"
		size="medium"
		data-test-id="project-move-resource-modal"
		@update:open="onDialogOpenUpdate"
	>
		<N8nDialogHeader>
			<N8nDialogTitle>
				{{
					i18n.baseText('projects.move.resource.modal.title', {
						interpolate: { resourceTypeLabel: props.data.resourceTypeLabel },
					})
				}}
			</N8nDialogTitle>
		</N8nDialogHeader>
		<N8nDialogBody :class="$style.content">
			<N8nDialogDescription>
				<I18nT keypath="projects.move.resource.modal.message" scope="global">
					<template #resourceName>
						<strong>{{ resourceName }}</strong></template
					>
					<template v-if="isResourceInTeamProject" #inTeamProject>
						<I18nT keypath="projects.move.resource.modal.message.team" scope="global">
							<template #resourceHomeProjectName>
								<strong>{{ homeProjectName }}</strong></template
							>
						</I18nT>
					</template>
					<template v-else #inPersonalProject>
						<I18nT keypath="projects.move.resource.modal.message.personal" scope="global">
							<template #resourceHomeProjectName>
								<strong>{{ homeProjectName }}</strong></template
							>
						</I18nT>
					</template>
				</I18nT>
			</N8nDialogDescription>
			<ProjectSharing
				v-model="selectedProject"
				:search-fn="searchFn"
				:home-project="props.data.resource.homeProject"
				:filter-fn="projectFilterFn"
				:placeholder="i18n.baseText('projects.move.resource.modal.selectPlaceholder')"
				:empty-options-text="
					i18n.baseText('projects.move.resource.modal.message.noProjects', {
						interpolate: { resourceTypeLabel: props.data.resourceTypeLabel },
					})
				"
				data-test-id="project-move-resource-modal-select"
			/>
			<TransferPolicyWarning
				v-if="transferPreview && selectedProject"
				:preview="transferPreview"
				:resource-type="transferPreviewTarget.resourceType"
				:project-id="selectedProject.id"
				:project-name="targetProjectName"
				:label-of="labelOf"
			>
				<template #icon="{ violation }">
					<PolicyViolationTypeIcon :violation="violation" />
				</template>
			</TransferPolicyWarning>
			<N8nText>
				<I18nT keypath="projects.move.resource.modal.message.sharingNote" scope="global">
					<template #note>
						<strong>{{
							i18n.baseText('projects.move.resource.modal.message.note')
						}}</strong></template
					>
					<template #resourceTypeLabel> {{ props.data.resourceTypeLabel }}</template>
				</I18nT>
				<span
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
					}}</span
				>
				<N8nCheckbox
					v-if="shareableCredentials.length && !isTargetPersonalProject"
					v-model="shareUsedCredentials"
					:class="$style.textBlock"
					data-test-id="project-move-resource-modal-checkbox-all"
				>
					<template #label>
						<I18nT keypath="projects.move.resource.modal.message.usedCredentials" scope="global">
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
					v-if="unShareableCredentials.length && !isTargetPersonalProject"
					theme="warning"
					:class="$style.textBlock"
				>
					<I18nT
						:keypath="
							isPersonalSpaceRestricted
								? 'projects.move.resource.modal.message.unAccessibleCredentials.personalSpaceNote'
								: 'projects.move.resource.modal.message.unAccessibleCredentials.note'
						"
						scope="global"
					>
						<template #credentials>
							<N8nTooltip placement="top">
								<span :class="$style.tooltipText">{{
									i18n.baseText(
										'projects.move.resource.modal.message.unAccessibleCredentials.count',
										{
											adjustToNumber: unShareableCredentials.length,
											interpolate: { count: unShareableCredentials.length },
										},
									)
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
				</N8nCallout>
			</N8nText>
			<N8nCallout
				v-if="isResolvableCredential"
				theme="warning"
				data-test-id="project-move-resource-modal-resolvable-warning"
			>
				{{ i18n.baseText('projects.move.resource.modal.message.resolvableConnections') }}
			</N8nCallout>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton variant="outline" :disabled="loading" @click="closeDialog">
				{{ i18n.baseText('generic.cancel') }}
			</N8nButton>
			<N8nButton
				variant="solid"
				:loading="loading"
				:disabled="!selectedProject || loading"
				data-test-id="project-move-resource-modal-button"
				@click="moveResource"
			>
				{{
					i18n.baseText('projects.move.resource.modal.button', {
						interpolate: { resourceTypeLabel: props.data.resourceTypeLabel },
					})
				}}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.content {
	gap: var(--spacing--sm);
}

.textBlock {
	margin-top: var(--spacing--sm);
}

.tooltipText {
	text-decoration: underline;
}
</style>
