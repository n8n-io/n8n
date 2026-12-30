<script lang="ts" setup>
import { ref, computed } from 'vue';
import type { Project, ProjectListItem, ProjectSharingData } from '../projects.types';
import ProjectSharing from './ProjectSharing.vue';
import { useAvailableProjectSearch } from '../projects.utils';
import type { ProjectSearchFn } from '../projects.utils';
import { useI18n } from '@n8n/i18n';
import { useIsCollectionsEnabled } from '@/features/shared/knowledge/useCollectionsAvailability';
import type { ResourceCounts } from '../projects.store';

import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputLabel,
	N8nRadioGroup,
	N8nRadioGroupItem,
	N8nText,
} from '@n8n/design-system';

defineOptions({ inheritAttrs: false });
type Props = {
	currentProject: Project | null;
	searchFn?: ProjectSearchFn;
	resourceCounts: ResourceCounts;
};

const props = defineProps<Props>();
const visible = defineModel<boolean>();

const resolvedSearchFn = computed(() => props.searchFn ?? useAvailableProjectSearch());
const filterFn = (project: ProjectListItem) => project.id !== props.currentProject?.id;
const emit = defineEmits<{
	confirmDelete: [value?: string];
}>();

const locale = useI18n();
const isCollectionsEnabled = useIsCollectionsEnabled();

// The message for an empty project joins the resources with "or", not "and".
// So it needs its own texts.
// Name collections also when the switch is off but the project still has some.
const showsCollections = computed(
	() => isCollectionsEnabled.value || (props.resourceCounts.collections ?? 0) > 0,
);
const resources = computed(() =>
	showsCollections.value
		? locale.baseText('generic.ownedResources.withCollections')
		: locale.baseText('generic.ownedResources.withoutCollections'),
);
const emptyMessageResources = computed(() =>
	showsCollections.value
		? locale.baseText('projects.settings.delete.message.empty.resources.withCollections')
		: locale.baseText('projects.settings.delete.message.empty.resources.withoutCollections'),
);

const selectedProject = ref<ProjectSharingData | null>(null);
const operation = ref<'transfer' | 'wipe' | null>(null);
const wipeConfirmText = ref('');
const hasMovableResources = computed(
	() =>
		props.resourceCounts.credentials +
			props.resourceCounts.workflows +
			props.resourceCounts.dataTables +
			(props.resourceCounts.collections ?? 0) >
		0,
);
const isValid = computed(() => {
	const expectedWipeConfirmation = locale.baseText(
		'projects.settings.delete.question.wipe.placeholder',
	);

	return (
		!hasMovableResources.value ||
		(operation.value === 'transfer' && !!selectedProject.value) ||
		(operation.value === 'wipe' && wipeConfirmText.value === expectedWipeConfirmation)
	);
});

const onDelete = () => {
	if (!isValid.value) {
		return;
	}

	if (operation.value === 'wipe') {
		selectedProject.value = null;
	}

	emit('confirmDelete', selectedProject.value?.id);
};

function onOperation(value: string | undefined) {
	if (value === 'transfer' || value === 'wipe') {
		operation.value = value;
	}
}
</script>
<template>
	<N8nDialog
		v-model:open="visible"
		size="xlarge"
		:header="
			locale.baseText('projects.settings.delete.title', {
				interpolate: { projectName: props.currentProject?.name ?? '' },
			})
		"
	>
		<N8nDialogBody>
			<N8nText v-if="!hasMovableResources" color="text-base">{{
				locale.baseText('projects.settings.delete.message.empty', {
					interpolate: { resources: emptyMessageResources },
				})
			}}</N8nText>
			<div v-else-if="hasMovableResources">
				<N8nText color="text-base">{{
					locale.baseText('projects.settings.delete.message', {
						interpolate: { resources },
					})
				}}</N8nText>
				<div class="pt-l">
					<N8nRadioGroup :model-value="operation ?? undefined" @update:model-value="onOperation">
						<N8nRadioGroupItem value="transfer">
							<template #label>
								<N8nText color="text-dark">{{
									locale.baseText('projects.settings.delete.question.transfer.label', {
										interpolate: { resources },
									})
								}}</N8nText>
							</template>
							<template #content>
								<div v-if="operation === 'transfer'" class="pt-2xs">
									<N8nText color="text-dark">{{
										locale.baseText('projects.settings.delete.question.transfer.title')
									}}</N8nText>
									<ProjectSharing
										v-model="selectedProject"
										class="pt-2xs"
										:search-fn="resolvedSearchFn"
										:filter-fn="filterFn"
										:empty-options-text="locale.baseText('projects.sharing.noMatchingProjects')"
									/>
								</div>
							</template>
						</N8nRadioGroupItem>

						<N8nRadioGroupItem value="wipe">
							<template #label>
								<N8nText color="text-dark">{{
									locale.baseText('projects.settings.delete.question.wipe.label', {
										interpolate: { resources },
									})
								}}</N8nText>
							</template>
							<template #content>
								<div v-if="operation === 'wipe'" class="pt-2xs">
									<N8nInputLabel
										:label="locale.baseText('projects.settings.delete.question.wipe.title')"
									>
										<N8nInput
											v-model="wipeConfirmText"
											data-test-id="project-delete-confirm-input"
											:placeholder="
												locale.baseText('projects.settings.delete.question.wipe.placeholder')
											"
										/>
									</N8nInputLabel>
								</div>
							</template>
						</N8nRadioGroupItem>
					</N8nRadioGroup>
				</div>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="destructive"
				type="button"
				:disabled="!isValid"
				data-test-id="project-settings-delete-confirm-button"
				@click.stop.prevent="onDelete"
				>{{ locale.baseText('projects.settings.danger.deleteProject') }}</N8nButton
			>
		</N8nDialogFooter>
	</N8nDialog>
</template>
