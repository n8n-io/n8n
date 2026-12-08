<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue';
import {
	N8nActionDropdown,
	N8nButton,
	N8nIcon,
	N8nTableBase,
	N8nEmptyState,
	N8nBadge,
} from '@n8n/design-system';
import type { ActionDropdownItem, IconName } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { ElSkeletonItem } from 'element-plus';
import { ALLOWED_AGENT_FILE_EXTENSIONS, type AgentFileDto } from '@n8n/api-types';

import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { useAgentTelemetry } from '../composables/useAgentTelemetry';
import { getAgentFileContent } from '@/features/agents/composables/useKnowledgeApi';
import {
	formatKnowledgeFileSize,
	getKnowledgeFileKind,
	type KnowledgeFileKind,
	type KnowledgeFileSummary,
} from '@/features/agents/utils/knowledgeFile';
import AgentKnowledgeFileModal from './AgentKnowledgeFileModal.vue';

const props = withDefaults(
	defineProps<{
		projectId: string;
		agentId: string;
		files: AgentFileDto[];
		disabled?: boolean;
		loading?: boolean;
		uploading?: boolean;
		deletingFileId?: string | null;
	}>(),
	{
		disabled: false,
		loading: false,
		uploading: false,
		deletingFileId: null,
	},
);

const emit = defineEmits<{
	'upload-files': [files: File[]];
	'delete-file': [file: AgentFileDto];
}>();

type FileAction = 'delete';

const i18n = useI18n();
const rootStore = useRootStore();
const agentTelemetry = useAgentTelemetry();
const fileInput = useTemplateRef<HTMLInputElement>('fileInput');
const viewedFile = ref<AgentFileDto | null>(null);
const viewerOpen = ref(false);
const isMutating = computed(() => props.uploading || props.deletingFileId !== null);
const isUploadDisabled = computed(() => props.disabled || props.loading || isMutating.value);
const uploadButtonLabel = computed(() =>
	i18n.baseText('agents.builder.files.addFile' as BaseTextKey),
);

const acceptAttr = ALLOWED_AGENT_FILE_EXTENSIONS.join(',');

const emptyStateHeader = computed(() => i18n.baseText('agents.builder.files.empty' as BaseTextKey));
const emptyStateDescription = computed(() =>
	i18n.baseText('agents.builder.files.emptyDescription' as BaseTextKey),
);

const FILE_ICONS: Record<KnowledgeFileKind, IconName> = {
	csv: 'file-code',
	pdf: 'file',
	markdown: 'scroll-text',
	txt: 'file-text',
	other: 'file',
};

const FILE_TYPE_KEYS: Record<KnowledgeFileKind, BaseTextKey> = {
	csv: 'agents.builder.files.type.csv',
	pdf: 'agents.builder.files.type.pdf',
	markdown: 'agents.builder.files.type.markdown',
	txt: 'agents.builder.files.type.txt',
	other: 'agents.builder.files.type.file',
};

function getFileIcon(file: AgentFileDto) {
	return FILE_ICONS[getKnowledgeFileKind(file)];
}

function getFileType(file: AgentFileDto) {
	return i18n.baseText(FILE_TYPE_KEYS[getKnowledgeFileKind(file)]);
}

function formatFileSize(bytes: number) {
	return formatKnowledgeFileSize(bytes, i18n);
}

function formatDate(fullDate: string) {
	const { date, time } = convertToDisplayDate(fullDate);
	return `${date} ${time}`;
}

function rowActions(): Array<ActionDropdownItem<FileAction>> {
	return [
		{
			id: 'delete',
			label: i18n.baseText('agents.builder.files.delete'),
			icon: 'trash-2',
			disabled: props.disabled || props.loading || isMutating.value,
		},
	];
}

function onAction(actionId: FileAction, file: AgentFileDto) {
	if (actionId !== 'delete') return;
	emit('delete-file', file);
}

function openFile(file: AgentFileDto) {
	viewedFile.value = file;
	viewerOpen.value = true;
}

async function loadFileContent(file: KnowledgeFileSummary) {
	return await getAgentFileContent(
		rootStore.restApiContext,
		props.projectId,
		props.agentId,
		file.id,
	);
}

function onViewerDelete() {
	if (viewedFile.value) emit('delete-file', viewedFile.value);
}

// The parent deletes after its confirmation, so the viewer closes when the file leaves the list.
watch(
	() => props.files,
	(files) => {
		const viewed = viewedFile.value;
		if (viewed && !files.some((file) => file.id === viewed.id)) viewerOpen.value = false;
	},
);

function openFilePicker() {
	if (isUploadDisabled.value) return;
	agentTelemetry.trackClickedKnowledgeUpload({ agentId: props.agentId });
	fileInput.value?.click();
}

function onFilesSelected(event: Event) {
	const input = event.target;
	if (!(input instanceof HTMLInputElement)) return;
	const selectedFiles = Array.from(input.files ?? []);
	input.value = '';
	if (selectedFiles.length === 0) return;

	emit('upload-files', selectedFiles);
}
</script>

<template>
	<div :class="$style.panel" data-testid="agent-files-panel">
		<N8nEmptyState
			v-if="!props.loading && props.files.length === 0"
			:icon="{ type: 'icon', value: 'file' }"
			:class="$style.emptyState"
			:heading="emptyStateHeader"
			:description="emptyStateDescription"
			:button-text="uploadButtonLabel"
			:button-disabled="isUploadDisabled"
			@click:button="openFilePicker"
		/>
		<div v-else :class="$style.tableContainer">
			<N8nTableBase :max-displayed-rows="10">
				<tbody>
					<tr
						v-for="file in props.files"
						:key="file.id"
						:class="$style.fileRow"
						data-testid="agent-files-list-row"
						@click="openFile(file)"
					>
						<td :class="$style.titleCell">
							<span :class="$style.fileTitle">
								<N8nIcon :icon="getFileIcon(file)" size="medium" :class="$style.fileIcon" />
								<!-- The row opens the file on click. The button gives it a tab stop and Enter. -->
								<button
									type="button"
									:class="$style.fileName"
									:title="file.fileName"
									data-testid="agent-file-name"
									@click.stop="openFile(file)"
								>
									{{ file.fileName }}
								</button>
							</span>
						</td>
						<td :class="$style.originCell" data-testid="agent-file-origin">
							<N8nBadge leading-icon="user" data-testid="agent-file-origin-pill">
								{{ i18n.baseText('agents.builder.files.origin.user') }}
							</N8nBadge>
						</td>
						<td :class="$style.dateCell" data-testid="agent-file-created-at">
							{{ formatDate(file.createdAt) }}
						</td>
						<td :class="$style.typeCell" data-testid="agent-file-type">
							{{ getFileType(file) }}
						</td>
						<td :class="$style.sizeCell" data-testid="agent-file-size">
							{{ formatFileSize(file.fileSizeBytes) }}
						</td>
						<td :class="$style.actionCell" @click.stop>
							<N8nActionDropdown
								:items="rowActions()"
								:disabled="props.disabled || props.loading || isMutating"
								activator-icon="ellipsis"
								data-testid="agent-files-actions"
								@select="onAction($event, file)"
							/>
						</td>
					</tr>

					<template v-if="props.loading && props.files.length === 0">
						<tr v-for="item in 5" :key="item">
							<td v-for="col in 6" :key="col">
								<ElSkeletonItem />
							</td>
						</tr>
					</template>
				</tbody>
			</N8nTableBase>
		</div>
		<div :class="$style.toolbar">
			<input
				ref="fileInput"
				type="file"
				:accept="acceptAttr"
				multiple
				:class="$style.fileInput"
				data-testid="agent-files-upload-input"
				@change="onFilesSelected"
			/>

			<N8nButton
				v-if="!props.loading && props.files.length > 0"
				variant="ghost"
				icon="plus"
				:disabled="isUploadDisabled"
				:aria-label="uploadButtonLabel"
				data-testid="agent-files-upload"
				@click="openFilePicker"
			>
				{{ uploadButtonLabel }}
			</N8nButton>
		</div>
		<AgentKnowledgeFileModal
			v-model:open="viewerOpen"
			:file="viewedFile"
			:load-content="loadFileContent"
			source="agent"
			:can-delete="!props.disabled"
			:deleting="viewedFile !== null && props.deletingFileId === viewedFile.id"
			@delete="onViewerDelete"
		/>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;

.panel {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	width: 100%;
}

.toolbar {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
	padding-inline: var(--spacing--4xs);
	width: 100%;
}

.fileInput {
	display: none;
}

.tableContainer {
	width: 100%;
	overflow-x: auto;
	scrollbar-width: thin;
	scrollbar-color: var(--border-color) transparent;
}

.titleCell {
	width: 42%;
	max-width: 0;
}

.fileTitle {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.fileIcon {
	flex-shrink: 0;
	color: var(--text-color--subtler);
}

.fileName {
	display: block;
	min-width: 0;
	max-width: 100%;
	padding: 0;
	overflow: hidden;
	border: none;
	background: none;
	color: var(--text-color);
	font-family: inherit;
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	text-align: start;
	text-overflow: ellipsis;
	white-space: nowrap;
	cursor: pointer;

	&:focus-visible {
		@include focus.focus-ring;
	}
}

.originCell,
.dateCell,
.typeCell,
.sizeCell {
	width: 1%;
	white-space: nowrap;
}

.originPill {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	padding: var(--spacing--5xs) var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius--xl);
	color: var(--text-color);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--sm);
	white-space: nowrap;
}

.dateCell,
.typeCell,
.sizeCell {
	color: var(--text-color--subtler);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
}

.actionCell {
	width: 1%;
	min-width: var(--spacing--2xl);
	color: var(--text-color--subtler);
	text-align: right;
	white-space: nowrap;
}

.fileRow {
	cursor: pointer;

	td {
		color: var(--text-color--subtler);
	}

	&:hover {
		background-color: var(--background--hover);
	}
}

.lastRow {
	td {
		padding: var(--spacing--lg);
		text-align: center;
	}

	&:hover {
		background-color: var(--background--surface) !important;
	}
}

.emptyMessage {
	color: var(--text-color--subtler);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
}
</style>
