<script lang="ts" setup>
import type { KnowledgeCollectionDto, KnowledgeCollectionTransferPreviewDto } from '@n8n/api-types';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { I18nT } from 'vue-i18n';
import { useI18n } from '@n8n/i18n';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nText,
} from '@n8n/design-system';
import { ResponseError } from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';

import ProjectSharing from '@/features/collaboration/projects/components/ProjectSharing.vue';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type {
	ProjectListItem,
	ProjectSharingData,
} from '@/features/collaboration/projects/projects.types';
import {
	splitName,
	useAvailableProjectSearch,
} from '@/features/collaboration/projects/projects.utils';
import { useCollectionsStore } from '@/features/shared/knowledge/collections.store';

import CollectionAgentNames from './CollectionAgentNames.vue';

/** Rendered by the page that moves the collection: `close`, then `moved`. */
const props = defineProps<{
	collection: KnowledgeCollectionDto;
}>();

const emit = defineEmits<{
	close: [];
	moved: [collection: KnowledgeCollectionDto];
}>();

const i18n = useI18n();
const { showError, showMessage } = useToast();
const projectsStore = useProjectsStore();
const collectionsStore = useCollectionsStore();
const rbacStore = useRBACStore();
const previewFetch = useLatestFetch();

const destination = ref<ProjectSharingData | null>(null);
const preview = ref<KnowledgeCollectionTransferPreviewDto | null>(null);
const checking = ref(false);
const moving = ref(false);

const destinationProjectId = computed(() => destination.value?.id ?? '');

/** A personal project is named `First Last <email>`; the owner is the name part. */
function projectLabel(project: Pick<ProjectSharingData, 'id' | 'name' | 'type'>): string {
	if (project.type !== 'personal') {
		return project.name ?? project.id;
	}

	const { name, email } = splitName(project.name ?? '');
	return name ?? email ?? project.name ?? project.id;
}

const destinationLabel = computed(() => (destination.value ? projectLabel(destination.value) : ''));
const homeProjectLabel = computed(() => projectLabel(props.collection.homeProject));
const isInTeamProject = computed(() => props.collection.homeProject.type === 'team');

// The list of the user can be stale, and the table and the collection page read it, so
// the dialog loads it again. Only a member searches it, so only a member waits for it.
async function reloadMyProjects() {
	try {
		await projectsStore.getMyProjects();
	} catch {
		// Keep the list that the store holds, so the search still runs.
	}
}

const myProjectsLoaded = reloadMyProjects();
const searchProjects = useAvailableProjectSearch();

async function searchDestinations(query: string) {
	if (!projectsStore.globalProjectPermissions.list) {
		await myProjectsLoaded;
	}

	return await searchProjects(query);
}

/**
 * The server needs `agent:update` in the destination. A project from the search of
 * a user who can list all projects has no scopes, so the global scope decides.
 */
function canMoveTo(project: ProjectListItem): boolean {
	if (project.id === props.collection.homeProject.id) {
		return false;
	}

	return project.scopes
		? project.scopes.includes('agent:update')
		: rbacStore.hasScope('agent:update');
}

const canMove = computed(
	() =>
		preview.value !== null &&
		!preview.value.nameInUse &&
		!checking.value &&
		!moving.value &&
		destinationProjectId.value !== '',
);

async function loadPreview(projectId: string) {
	const isLatest = previewFetch.next();
	preview.value = null;
	if (!projectId) {
		checking.value = false;
		return;
	}

	checking.value = true;
	try {
		const result = await collectionsStore.getMovePreview(
			props.collection.homeProject.id,
			props.collection.id,
			projectId,
		);
		if (isLatest()) {
			preview.value = result;
		}
	} catch (error) {
		if (isLatest()) {
			showError(error, i18n.baseText('settings.context.collections.move.error.preview'));
		}
	} finally {
		if (isLatest()) {
			checking.value = false;
		}
	}
}

watch(destinationProjectId, (projectId) => {
	void loadPreview(projectId);
});

// The page removes the dialog on close, so a preview that ends later has no dialog to report to.
onBeforeUnmount(() => {
	previewFetch.invalidate();
});

function close() {
	// A move that runs must end first, so its result has a dialog to report to.
	if (moving.value) {
		return;
	}

	emit('close');
}

function onOpenChange(open: boolean) {
	if (!open) {
		close();
	}
}

async function move() {
	if (!canMove.value || !preview.value) {
		return;
	}

	const collection = props.collection;
	const label = destinationLabel.value;

	moving.value = true;
	try {
		const moved = await collectionsStore.moveCollection(
			collection.homeProject.id,
			collection.id,
			destinationProjectId.value,
		);
		showMessage({
			title: i18n.baseText('settings.context.collections.move.success', {
				interpolate: { name: collection.name, project: label },
			}),
			type: 'success',
		});
		emit('moved', moved);
	} catch (error) {
		// The destination got a collection with the name after the preview.
		if (error instanceof ResponseError && error.httpStatusCode === 409) {
			preview.value = { ...preview.value, nameInUse: true };
			return;
		}

		showError(error, i18n.baseText('settings.context.collections.move.error'));
	} finally {
		moving.value = false;
	}
}
</script>

<template>
	<N8nDialog open size="medium" data-test-id="collection-move-dialog" @update:open="onOpenChange">
		<N8nDialogHeader>
			<N8nDialogTitle>
				{{ i18n.baseText('settings.context.collections.move.title') }}
			</N8nDialogTitle>
		</N8nDialogHeader>
		<N8nDialogBody :class="$style.body">
			<N8nDialogDescription data-test-id="collection-move-current">
				<I18nT keypath="projects.move.resource.modal.message" scope="global">
					<template #resourceName>
						<strong>{{ collection.name }}</strong>
					</template>
					<template v-if="isInTeamProject" #inTeamProject>
						<I18nT keypath="projects.move.resource.modal.message.team" scope="global">
							<template #resourceHomeProjectName>
								<strong>{{ homeProjectLabel }}</strong>
							</template>
						</I18nT>
					</template>
					<template v-else #inPersonalProject>
						<I18nT keypath="projects.move.resource.modal.message.personal" scope="global">
							<template #resourceHomeProjectName>
								<strong>{{ homeProjectLabel }}</strong>
							</template>
						</I18nT>
					</template>
				</I18nT>
			</N8nDialogDescription>

			<div :class="$style.field">
				<ProjectSharing
					v-model="destination"
					:search-fn="searchDestinations"
					:filter-fn="canMoveTo"
					:readonly="moving"
					:placeholder="i18n.baseText('settings.context.collections.move.destination.placeholder')"
					:empty-options-text="i18n.baseText('settings.context.collections.move.destination.none')"
					data-test-id="collection-move-destination"
				/>
				<N8nText
					v-if="preview?.nameInUse"
					role="alert"
					tag="p"
					size="small"
					color="danger"
					data-test-id="collection-move-name-in-use"
				>
					{{
						i18n.baseText('settings.context.collections.move.nameInUse', {
							interpolate: { name: collection.name, project: destinationLabel },
						})
					}}
				</N8nText>
			</div>

			<N8nText v-if="checking" role="status" size="small" color="text-light">
				{{ i18n.baseText('settings.context.collections.move.checking') }}
			</N8nText>

			<N8nCallout
				v-if="preview && preview.agents.length > 0"
				theme="warning"
				:class="$style.agentsWarning"
				data-test-id="collection-move-agents-warning"
			>
				<CollectionAgentNames
					:agents="preview.agents"
					named-key="settings.context.collections.move.agentsNamed"
					tooltip-key="settings.context.collections.move.agentsTooltip"
					:interpolate="{ project: destinationLabel }"
					test-id-prefix="collection-move-agents"
				/>
			</N8nCallout>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="outline"
				:disabled="moving"
				:label="i18n.baseText('settings.context.collections.move.cancel')"
				data-test-id="collection-move-cancel"
				@click="close"
			/>
			<N8nButton
				:disabled="!canMove"
				:loading="moving"
				:label="i18n.baseText('settings.context.collections.move.confirm')"
				data-test-id="collection-move-confirm"
				data-attr="collection-move-confirm"
				@click="move"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	gap: var(--spacing--sm);
}

.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

// Agent names are free text, so a long name without spaces must not widen the dialog.
.agentsWarning {
	overflow-wrap: anywhere;
}
</style>
