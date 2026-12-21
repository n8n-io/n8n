<script setup lang="ts">
import { KNOWLEDGE_COLLECTION_NAME_MAX_LENGTH } from '@n8n/api-types';
import type {
	KnowledgeCollectionDto,
	KnowledgeCollectionFileDto,
	KnowledgeStorageLimitMeta,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nDropdownMenu,
	N8nIconButton,
	N8nInlineTextEdit,
	N8nSettingsLayout,
	N8nText,
} from '@n8n/design-system';
import type { DropdownMenuItemProps } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { formatStorageSize } from '@n8n/utils/number/bytes';
import { ResponseError } from '@n8n/rest-api-client';
import { computed, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useRouter } from 'vue-router';

import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { MODAL_CONFIRM } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import AgentChipButton from '@/features/agents/components/AgentChipButton.vue';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import AgentFilesPanel from '@/features/agents/components/AgentFilesPanel.vue';
import AgentPanel from '@/features/agents/components/AgentPanel.vue';
import { useAgentTelemetry } from '@/features/agents/composables/useAgentTelemetry';
import { useAgentConfirmationModal } from '@/features/agents/composables/useAgentConfirmationModal';
import type { KnowledgeFileSummary } from '@/features/agents/utils/knowledgeFile';
import ProjectCardBadge from '@/features/collaboration/projects/components/ProjectCardBadge.vue';
import { ResourceType } from '@/features/collaboration/projects/projects.utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useCollectionsStore } from '@/features/shared/knowledge/collections.store';
import CollectionDescriptionPanel from '@/features/settings/context/components/CollectionDescriptionPanel.vue';
import CollectionStorageNotice from '@/features/settings/context/components/CollectionStorageNotice.vue';
import DeleteCollectionDialog from '@/features/settings/context/components/DeleteCollectionDialog.vue';
import MoveCollectionDialog from '@/features/settings/context/components/MoveCollectionDialog.vue';
import { useCollectionPermissions } from '@/features/shared/knowledge/useCollectionPermissions';
import { useIsKnowledgeSandboxConfigured } from '@/features/shared/knowledge/useIsKnowledgeSandboxConfigured';
import {
	findDuplicateKnowledgeFiles,
	uploadRejectionReports,
	type KnowledgeDuplicateFile,
} from '@/features/shared/knowledge/knowledgeUploadChecks';
import { useKnowledgeUploadChecks } from '@/features/shared/knowledge/useKnowledgeUploadChecks';
import {
	parseKnowledgeStorageLimitMeta,
	useKnowledgeStorageLimitError,
} from '@/features/shared/knowledge/useKnowledgeStorageLimitError';
import type { KnowledgeCollectionResource } from '@/features/shared/knowledge/types';
import { useCollectionStorage } from '@/features/settings/context/composables/useCollectionStorage';

type CollectionAction = 'rename' | 'move' | 'delete';

const props = defineProps<{
	projectId: string;
	collectionId: string;
}>();

const i18n = useI18n();
const router = useRouter();
const toast = useToast();
const collectionsStore = useCollectionsStore();
const projectsStore = useProjectsStore();
const { checkUpload, limits } = useKnowledgeUploadChecks();
const { showStorageLimit } = useKnowledgeStorageLimitError();
const agentTelemetry = useAgentTelemetry();
const documentTitle = useDocumentTitle();
const { canChange } = useCollectionPermissions();
const { openAgentConfirmationModal } = useAgentConfirmationModal();
const sandboxConfigured = useIsKnowledgeSandboxConfigured();

// Every write replaces the whole list, so the files need no deep tracking.
const files = shallowRef<KnowledgeCollectionFileDto[]>([]);
const deletingFileId = ref<string | null>(null);
const collection = ref<KnowledgeCollectionDto | null>(null);
const uploading = ref(false);
const limitBytes = computed(() => limits.value.maxTotalSizeBytes);
const storage = useCollectionStorage({ files, limitBytes });
const { agents, collectionBytes, agentChipStorageProps } = storage;
// Agents search collection files in the sandbox, so an upload without one would never be searched.
const uploadDisabledReason = computed(() =>
	sandboxConfigured.value
		? storage.noRoomReason.value
		: i18n.baseText('settings.context.collections.needsSandbox'),
);

// The name edit gets the saved name, so a refused name stays in its text and the user can send it again.
const nameEdit = useTemplateRef<InstanceType<typeof N8nInlineTextEdit>>('nameEdit');
const descriptionPanel =
	useTemplateRef<InstanceType<typeof CollectionDescriptionPanel>>('descriptionPanel');
// Each edit waits only for its own save, so the user can move from one to the other.
const renaming = ref(false);
const savingDescription = ref(false);
/** True while a save of the name or the description runs. The menu waits for it. */
const saving = computed(() => renaming.value || savingDescription.value);
const renameError = ref('');
const deletingCollection = ref<KnowledgeCollectionDto | null>(null);
const movingCollection = ref<KnowledgeCollectionDto | null>(null);

const canEdit = computed(() => collection.value !== null && canChange(collection.value));

const collectionActions = computed<Array<DropdownMenuItemProps<CollectionAction>>>(() => [
	{
		id: 'rename',
		label: i18n.baseText('generic.rename'),
		icon: { type: 'icon', value: 'pencil' },
		// The focus moves to the name edit. Back on the trigger, it would end the edit.
		suppressCloseAutoFocus: true,
	},
	{
		id: 'move',
		label: i18n.baseText('settings.context.collections.actions.move'),
		icon: { type: 'icon', value: 'arrow-right-from-line' },
	},
	{
		id: 'delete',
		label: i18n.baseText('settings.context.collections.actions.delete'),
		icon: { type: 'icon', value: 'trash-2' },
		destructive: true,
		divided: true,
	},
]);

const badgeResource = computed<KnowledgeCollectionResource | null>(() => {
	const current = collection.value;
	if (!current) {
		return null;
	}

	const project = projectsStore.myProjects.find(({ id }) => id === current.homeProject.id);
	return {
		...current,
		resourceType: 'knowledgeCollection',
		homeProject: { ...current.homeProject, icon: project?.icon ?? null },
	};
});

const collectionsRoute = { name: VIEWS.SETTINGS_CONTEXT_COLLECTIONS };

async function goBack() {
	await router.push(collectionsRoute);
}

function projectNameOf(projectId: string) {
	if (projectsStore.personalProject?.id === projectId) {
		return i18n.baseText('projects.menu.personal');
	}
	return projectsStore.myProjects.find((project) => project.id === projectId)?.name;
}

let disposed = false;
onBeforeUnmount(() => {
	disposed = true;
});

// The route can change to a different collection, or the page can close, while a request runs.
const isCurrent = (projectId: string, collectionId: string) =>
	!disposed && projectId === props.projectId && collectionId === props.collectionId;

watch(
	() => [props.projectId, props.collectionId],
	async ([projectId, collectionId]) => {
		collection.value = null;
		storage.clearRefused();
		// A save of the previous collection must not lock the edits of this one.
		renaming.value = false;
		savingDescription.value = false;
		deletingCollection.value = null;
		movingCollection.value = null;
		try {
			const [loadedCollection, fileList, agentList] = await Promise.all([
				collectionsStore.getCollection(projectId, collectionId),
				collectionsStore.listCollectionFiles(projectId, collectionId),
				collectionsStore.listCollectionAgents(projectId, collectionId),
			]);
			if (!isCurrent(projectId, collectionId)) {
				return;
			}
			files.value = fileList.data;
			agents.value = agentList;
			collection.value = loadedCollection;
		} catch (error) {
			toast.showError(error, i18n.baseText('settings.context.collections.error.loadOne'));
		}
	},
	{ immediate: true },
);

// Make sure the tab and the rename error follow the saved name, and only the name:
// a description save must not discard a refused name that the user can still fix.
watch(
	() => collection.value?.name,
	(name) => {
		renameError.value = '';
		if (name) {
			documentTitle.set(name);
		}
	},
);

async function onRename(name: string) {
	if (!collection.value) {
		return;
	}

	const { projectId, collectionId } = props;
	renaming.value = true;

	try {
		const updated = await collectionsStore.updateCollection(projectId, collectionId, { name });
		if (!isCurrent(projectId, collectionId)) {
			return;
		}

		// Take only the name, so a description save that ends first keeps its text.
		const latest = collection.value ?? updated;
		collection.value = { ...latest, name: updated.name };
	} catch (error) {
		const isNameTaken = error instanceof ResponseError && error.httpStatusCode === 409;
		// A page that changed or closed has no title to show the failure under, so it gets a toast.
		if (!isCurrent(projectId, collectionId)) {
			const errorKey = isNameTaken
				? 'settings.context.collections.rename.taken'
				: 'settings.context.collections.error.update';

			toast.showError(error, i18n.baseText(errorKey));
			return;
		}

		// The title keeps the typed name, so the user can fix it.
		if (isNameTaken) {
			renameError.value = i18n.baseText('settings.context.collections.rename.taken');
			return;
		}

		toast.showError(error, i18n.baseText('settings.context.collections.error.update'));
		nameEdit.value?.forceCancel();
		renameError.value = '';
	} finally {
		if (isCurrent(projectId, collectionId)) {
			renaming.value = false;
		}
	}
}

async function onDescriptionSave(description: string) {
	if (!collection.value) {
		return;
	}

	const { projectId, collectionId } = props;
	savingDescription.value = true;

	try {
		const updated = await collectionsStore.updateCollection(projectId, collectionId, {
			description,
		});

		if (!isCurrent(projectId, collectionId)) {
			return;
		}

		// Take only the description, so a rename that ends first keeps its name.
		const latest = collection.value ?? updated;
		collection.value = { ...latest, description: updated.description };
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.context.collections.error.update'));
		// A page that changed or closed has no description text to put back.
		if (isCurrent(projectId, collectionId)) {
			descriptionPanel.value?.cancel();
		}
	} finally {
		if (isCurrent(projectId, collectionId)) {
			savingDescription.value = false;
		}
	}
}

function onAction(action: CollectionAction) {
	const current = collection.value;
	if (!current) {
		return;
	}

	if (action === 'rename') {
		nameEdit.value?.forceFocus();
	} else if (action === 'move') {
		movingCollection.value = current;
	} else {
		deletingCollection.value = current;
	}
}

function closeDeleteDialog() {
	deletingCollection.value = null;
}

// Replace, so Back does not open the deleted collection.
async function onDeleted(deleted: KnowledgeCollectionDto) {
	closeDeleteDialog();
	if (!isCurrent(deleted.homeProject.id, deleted.id)) {
		return;
	}

	await router.replace(collectionsRoute);
}

function closeMoveDialog() {
	movingCollection.value = null;
}

// The URL holds the project, so the page opens again under the new project. Replace, so
// Back does not open the old URL, which answers not found now.
async function onMoved(moved: KnowledgeCollectionDto) {
	closeMoveDialog();
	if (moved.id !== props.collectionId) {
		return;
	}

	await router.replace({
		name: VIEWS.KNOWLEDGE_COLLECTION,
		params: { collectionProjectId: moved.homeProject.id, collectionId: moved.id },
	});
}

/**
 * Uploads, replaces and deletes change what the agents use, so the chips read it again. After a
 * refusal the totals of the page can be old, so they are read again too, and the refused agents
 * keep their warning.
 */
async function refreshAgents(
	projectId: string,
	collectionId: string,
	{ keepRefused = false }: { keepRefused?: boolean } = {},
) {
	try {
		const agentList = await collectionsStore.listCollectionAgents(projectId, collectionId);
		if (isCurrent(projectId, collectionId)) {
			agents.value = agentList;
			if (!keepRefused) storage.clearRefused();
		}
	} catch {
		// The chips keep the last state. The server checks the next upload again.
	}
}

/** Marks the refused agents and shows the message, only on the page the refusal is for. */
function showRefusal(projectId: string, collectionId: string, meta: KnowledgeStorageLimitMeta) {
	// The message does not name the collection, so on another page it would read as its own.
	if (!isCurrent(projectId, collectionId)) return;
	if (meta.scope === 'agents') storage.markRefused(meta.agents);
	showStorageLimit(meta);
}

async function onFilesSelected(selectedFiles: File[]) {
	const { newFiles, duplicates } = findDuplicateKnowledgeFiles(selectedFiles, files.value);
	// Only a file uploaded on its own can replace a file. In a larger selection, duplicates are skipped.
	const replacedFile = selectedFiles.length === 1 ? duplicates[0]?.existingFile : undefined;
	if (!replacedFile && duplicates.length > 0) {
		reportSkippedDuplicates(duplicates);
	}

	// The server sees one file for each request, so only this check limits the count of the selection.
	const check = checkUpload(replacedFile ? selectedFiles : newFiles, 'collection', {
		existingSizeBytes: collectionBytes.value,
		replacedSizeBytes: replacedFile?.fileSizeBytes,
	});
	const { accepted, rejection } = check;
	for (const { reason, fileCount } of uploadRejectionReports(check)) {
		agentTelemetry.trackFailedKnowledgeCollectionUpload({
			collectionId: props.collectionId,
			reason,
			fileCount,
		});
	}
	if (rejection || accepted.length === 0) {
		return;
	}

	const { projectId, collectionId } = props;
	// A replace with a file of the same size or smaller makes room, so only growth is checked.
	const growthBytes = check.acceptedBytes - (replacedFile?.fileSizeBytes ?? 0);
	const overAgents = growthBytes > 0 ? storage.agentsOverWith(growthBytes) : [];
	if (overAgents.length > 0) {
		showRefusal(projectId, collectionId, {
			limit: 'storage',
			scope: 'agents',
			limitBytes: limitBytes.value,
			agents: overAgents,
		});
		agentTelemetry.trackFailedKnowledgeCollectionUpload({
			collectionId,
			reason: 'agent_total_limit',
			fileCount: accepted.length,
		});
		return;
	}

	if (replacedFile) {
		await replaceFile(accepted[0], replacedFile);
		return;
	}

	uploading.value = true;
	// One request for each file: the server rejects the whole batch when one file fails.
	let refused = false;
	for (const file of accepted) {
		// A refusal for storage holds for the next files too.
		refused = (await uploadFile(projectId, collectionId, file)) === 'refused';
		if (refused) break;
	}
	uploading.value = false;
	// Files before a refusal may have uploaded, so the totals are read again in both cases.
	await refreshAgents(projectId, collectionId, { keepRefused: refused });
}

async function uploadFile(
	projectId: string,
	collectionId: string,
	file: File,
): Promise<'uploaded' | 'failed' | 'refused'> {
	try {
		const uploaded = await collectionsStore.uploadCollectionFiles(projectId, collectionId, [file]);
		if (isCurrent(projectId, collectionId)) {
			files.value = [...files.value, ...uploaded];
		}
		return 'uploaded';
	} catch (error) {
		const meta = parseKnowledgeStorageLimitMeta(error);
		if (meta) {
			// The server knows the agents at this moment, so its list replaces the one from the load.
			showRefusal(projectId, collectionId, meta);
			return 'refused';
		}
		toast.showError(
			error,
			i18n.baseText('settings.context.collections.files.uploadError', {
				interpolate: { name: file.name },
			}),
		);
		return 'failed';
	}
}

// The message names the files of the collection: `b.txt` is skipped because of `b.pdf`.
function reportSkippedDuplicates(
	duplicates: Array<KnowledgeDuplicateFile<KnowledgeCollectionFileDto>>,
) {
	const existingNames = [...new Set(duplicates.map(({ existingFile }) => existingFile.fileName))];
	toast.showError(
		new Error(
			i18n.baseText('settings.context.collections.files.duplicates.message', {
				adjustToNumber: existingNames.length,
				interpolate: { names: existingNames.map((name) => `"${name}"`).join(', ') },
			}),
		),
		i18n.baseText('settings.context.collections.files.duplicates.title', {
			adjustToNumber: duplicates.length,
			interpolate: { count: String(duplicates.length) },
		}),
	);
	agentTelemetry.trackFailedKnowledgeCollectionUpload({
		collectionId: props.collectionId,
		reason: 'duplicate_name',
		fileCount: duplicates.length,
	});
}

// The confirmation stays open when the route changes, so replace in the collection that the user saw.
async function replaceFile(
	file: File,
	replacedFile: KnowledgeCollectionFileDto,
	{ projectId, collectionId }: { projectId: string; collectionId: string } = props,
) {
	const confirmation = await openAgentConfirmationModal({
		title: i18n.baseText('settings.context.collections.files.replaceModal.title', {
			interpolate: { name: replacedFile.fileName },
		}),
		description: i18n.baseText('settings.context.collections.files.replaceModal.description', {
			interpolate: { name: replacedFile.fileName },
		}),
		confirmButtonText: i18n.baseText(
			'settings.context.collections.files.replaceModal.button.replace',
		),
		cancelButtonText: i18n.baseText('generic.cancel'),
	});
	if (confirmation !== MODAL_CONFIRM) {
		return;
	}

	uploading.value = true;
	try {
		const replaced = await collectionsStore.replaceCollectionFile(
			projectId,
			collectionId,
			replacedFile.id,
			file,
		);
		if (isCurrent(projectId, collectionId)) {
			files.value = [...files.value.filter(({ id }) => id !== replacedFile.id), replaced];
		}
		await refreshAgents(projectId, collectionId);
	} catch (error) {
		const meta = parseKnowledgeStorageLimitMeta(error);
		if (meta) {
			showRefusal(projectId, collectionId, meta);
			await refreshAgents(projectId, collectionId, { keepRefused: true });
		} else if (error instanceof ResponseError && error.httpStatusCode === 404) {
			await retryAfterMissingFile({ projectId, collectionId }, file);
		} else {
			toast.showError(
				error,
				i18n.baseText('settings.context.collections.files.replaceError', {
					interpolate: { name: file.name },
				}),
			);
		}
	} finally {
		uploading.value = false;
	}
}

/**
 * A replace answers not found when the file or the collection changed while the confirmation
 * was open. The list from the server tells which: a file with the name asks again, no file
 * uploads the file as new, and a missing collection shows the error.
 */
async function retryAfterMissingFile(
	target: { projectId: string; collectionId: string },
	file: File,
) {
	let currentFiles: KnowledgeCollectionFileDto[];
	try {
		currentFiles = (
			await collectionsStore.listCollectionFiles(target.projectId, target.collectionId)
		).data;
	} catch (error) {
		toast.showError(
			error,
			i18n.baseText('settings.context.collections.files.replaceError', {
				interpolate: { name: file.name },
			}),
		);
		return;
	}
	if (isCurrent(target.projectId, target.collectionId)) {
		files.value = currentFiles;
	}

	const [duplicate] = findDuplicateKnowledgeFiles([file], currentFiles).duplicates;
	if (duplicate) {
		await replaceFile(file, duplicate.existingFile, target);
	} else {
		const outcome = await uploadFile(target.projectId, target.collectionId, file);
		await refreshAgents(target.projectId, target.collectionId, {
			keepRefused: outcome === 'refused',
		});
	}
}

async function loadFileContent(file: KnowledgeFileSummary) {
	return await collectionsStore.getCollectionFileContent(
		props.projectId,
		props.collectionId,
		file.id,
	);
}

async function deleteFile(file: KnowledgeCollectionFileDto) {
	if (deletingFileId.value !== null) {
		return;
	}

	// The confirmation stays open when the route changes, so delete from the collection that the user saw.
	const { projectId, collectionId } = props;
	const confirmation = await openAgentConfirmationModal({
		title: i18n.baseText('agents.builder.files.deleteModal.title', {
			interpolate: { name: file.fileName },
		}),
		description: i18n.baseText('settings.context.collections.files.deleteModal.description', {
			interpolate: { name: file.fileName },
		}),
		confirmButtonText: i18n.baseText('agents.builder.files.deleteModal.button.delete'),
		cancelButtonText: i18n.baseText('generic.cancel'),
	});
	if (confirmation !== MODAL_CONFIRM) {
		return;
	}

	deletingFileId.value = file.id;
	try {
		await collectionsStore.deleteCollectionFile(projectId, collectionId, file.id);
		if (isCurrent(projectId, collectionId)) {
			files.value = files.value.filter(({ id }) => id !== file.id);
		}
		await refreshAgents(projectId, collectionId);
	} catch (error) {
		toast.showError(error, i18n.baseText('agents.builder.files.deleteError'));
	} finally {
		deletingFileId.value = null;
	}
}
</script>

<template>
	<N8nSettingsLayout
		:class="$style.layout"
		show-back
		:back-label="i18n.baseText('settings.context.collections.collection.back')"
		data-test-id="collection-view"
		@back="goBack"
	>
		<div v-if="collection" :class="$style.column">
			<div :class="$style.heading">
				<div :class="$style.titleRow">
					<!-- A user who cannot change the collection sees the name as plain text. -->
					<N8nText tag="h1" step="xl" :class="$style.title">
						<!-- A new edit clears the error: the user may put back the saved name, which sends nothing. -->
						<N8nInlineTextEdit
							v-if="canEdit"
							ref="nameEdit"
							:model-value="collection.name"
							:disabled="renaming"
							:max-length="KNOWLEDGE_COLLECTION_NAME_MAX_LENGTH"
							max-width="100%"
							:placeholder="i18n.baseText('settings.context.collections.modal.name.label')"
							:class="$style.titleEdit"
							data-test-id="collection-name-inline-edit"
							@update:model-value="onRename"
							@focusin="renameError = ''"
						/>
						<template v-else>{{ collection.name }}</template>
					</N8nText>
					<ProjectCardBadge
						v-if="badgeResource"
						:resource="badgeResource"
						:resource-type="ResourceType.KnowledgeCollection"
						:resource-type-label="i18n.baseText('settings.context.collections.resourceTypeLabel')"
						:personal-project="projectsStore.personalProject"
						:class="$style.projectBadge"
						data-test-id="collection-project"
					/>
					<!-- A user who cannot change the collection has no menu. -->
					<N8nDropdownMenu
						v-if="canEdit"
						:items="collectionActions"
						:disabled="saving"
						:modal="false"
						placement="bottom-start"
						data-test-id="collection-actions"
						@select="onAction"
					>
						<template #trigger>
							<N8nIconButton
								variant="ghost"
								icon="ellipsis-vertical-12"
								size="small"
								icon-size="small"
								:disabled="saving"
								:aria-label="i18n.baseText('node.moreActions')"
							/>
						</template>
					</N8nDropdownMenu>
				</div>
				<N8nText
					v-if="renameError"
					role="alert"
					tag="p"
					size="small"
					color="danger"
					data-test-id="collection-rename-error"
				>
					{{ renameError }}
				</N8nText>
			</div>

			<!-- A user who cannot change the collection reads the description as text. -->
			<CollectionDescriptionPanel
				ref="descriptionPanel"
				:model-value="collection.description"
				:can-edit="canEdit"
				:disabled="savingDescription"
				data-test-id="collection-description"
				@update:model-value="onDescriptionSave"
			/>

			<AgentPanel
				:header="i18n.baseText('settings.context.collections.contents.title')"
				:description="i18n.baseText('settings.context.collections.contents.description')"
			>
				<template #header-actions>
					<N8nText color="text-light" data-test-id="collection-storage-usage">
						{{ formatStorageSize(collectionBytes) }}
					</N8nText>
				</template>
				<CollectionStorageNotice
					:collection-bytes="collectionBytes"
					:limit-bytes="limitBytes"
					:agents="agents"
				/>
				<AgentFilesPanel
					:files="files"
					:load-file-content="loadFileContent"
					source="collection"
					:read-only="!canEdit"
					:upload-disabled-reason="uploadDisabledReason"
					:uploading="uploading"
					:deleting-file-id="deletingFileId"
					@upload-files="onFilesSelected"
					@delete-file="deleteFile"
				/>
			</AgentPanel>

			<AgentPanel
				:header="i18n.baseText('settings.context.collections.usedBy.title')"
				:description="i18n.baseText('settings.context.collections.usedBy.description')"
			>
				<div v-if="agents.length > 0" :class="$style.pills">
					<AgentChipButton
						v-for="agent in agents"
						:key="agent.id"
						icon="bot"
						:to="{
							name: AGENT_BUILDER_VIEW,
							params: { projectId: agent.projectId, agentId: agent.id },
						}"
						v-bind="agentChipStorageProps(agent.id)"
						data-test-id="collection-agent-pill"
						data-attr="collection-agent-pill"
					>
						{{ agent.name }}
						<N8nText v-if="projectNameOf(agent.projectId)" size="small" color="text-light">
							{{ projectNameOf(agent.projectId) }}
						</N8nText>
					</AgentChipButton>
				</div>
				<N8nText v-else size="small" color="text-light" data-test-id="collection-used-by-empty">
					{{ i18n.baseText('settings.context.collections.usedBy.empty') }}
				</N8nText>
			</AgentPanel>
		</div>

		<DeleteCollectionDialog
			v-if="deletingCollection"
			:collection="deletingCollection"
			:agents="agents"
			@close="closeDeleteDialog"
			@deleted="onDeleted"
		/>
		<MoveCollectionDialog
			v-if="movingCollection"
			:collection="movingCollection"
			@close="closeMoveDialog"
			@moved="onMoved"
		/>
	</N8nSettingsLayout>
</template>

<style module lang="scss">
/* The settings shell insets the page, as on the Collections list. */
.layout {
	padding: 0;
}

.column {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.heading {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	overflow-wrap: anywhere;
}

.titleRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

/* No grow, so the menu sits right after the name. */
.title {
	min-width: 0;
}

.projectBadge {
	flex-shrink: 0;
}

// Keep the line height of the heading around the inline edit.
.titleEdit {
	--n8n-inline-text-edit--line-height: var(--line-height--xl);
}

.pills {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--3xs);
}
</style>
