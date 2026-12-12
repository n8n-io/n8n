<script setup lang="ts">
import {
	ALLOWED_AGENT_FILE_EXTENSIONS,
	type KnowledgeFileContentDto,
	type McpServerFileDto,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIcon,
	N8nLoading2,
	N8nMarkdown,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { formatMbOrGb } from '@n8n/utils/number/bytes';
import { computed, onMounted, ref, watch } from 'vue';

import {
	deleteMcpServerFile,
	getMcpServerFileContent,
	listMcpServerFiles,
	uploadMcpServerFiles,
} from '../mcp-servers.api';
import McpServerChipRow from './McpServerChipRow.vue';
import McpServerFileChip from './McpServerFileChip.vue';
import McpServerPanel from './McpServerPanel.vue';

/**
 * The files that the server serves to AI clients, as MCP resources and through the
 * `list_resources` and `read_resource` tools. The knowledge module stores them.
 */
const props = defineProps<{
	projectId: string;
	serverId: string;
	canUpdate: boolean;
}>();

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const settingsStore = useSettingsStore();

const files = ref<McpServerFileDto[]>([]);
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
const selected = ref<McpServerFileDto | null>(null);
const content = ref<KnowledgeFileContentDto | null>(null);
const contentLoading = ref(false);
const contentError = ref(false);
const deleting = ref(false);

const limits = computed(() => settingsStore.moduleSettings.knowledge?.limits);
const isMarkdown = computed(() => /\.(md|markdown)$/i.test(selected.value?.fileName ?? ''));

/** Counts the changes of the list, so a list response that is older than a change is ignored. */
let listVersion = 0;

async function load() {
	const version = ++listVersion;
	try {
		const listed = await listMcpServerFiles(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
		);
		if (version === listVersion) files.value = listed;
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.files.loadError'));
	}
}

onMounted(load);
watch(() => props.serverId, load);

/** Checks the limits that the editor knows before the request, as the agent builder does. */
function uploadProblem(picked: File[]): string | null {
	const max = limits.value;
	if (!max) return null;
	if (picked.length > max.maxFilesPerUpload) {
		return i18n.baseText('mcpServers.files.upload.tooMany', {
			interpolate: { count: String(max.maxFilesPerUpload) },
		});
	}
	const tooLarge = picked.find((file) => file.size > max.maxFileSizeBytes);
	if (tooLarge) {
		return i18n.baseText('mcpServers.files.upload.tooLarge', {
			interpolate: { name: tooLarge.name, size: formatMbOrGb(max.maxFileSizeBytes) },
		});
	}
	const total = [
		...files.value.map((file) => file.fileSizeBytes),
		...picked.map((file) => file.size),
	];
	if (total.reduce((sum, size) => sum + size, 0) > max.maxTotalSizeBytes) {
		return i18n.baseText('mcpServers.files.upload.totalTooLarge', {
			interpolate: { size: formatMbOrGb(max.maxTotalSizeBytes) },
		});
	}
	return null;
}

async function onFilesPicked(event: Event) {
	const input = event.target as HTMLInputElement;
	const picked = Array.from(input.files ?? []);
	// The same file can be picked again after a failed upload.
	input.value = '';
	if (picked.length === 0) return;

	const problem = uploadProblem(picked);
	if (problem) {
		toast.showMessage({
			type: 'error',
			title: i18n.baseText('mcpServers.files.upload.error'),
			message: problem,
		});
		return;
	}

	uploading.value = true;
	try {
		const added = await uploadMcpServerFiles(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			picked,
		);
		listVersion++;
		files.value = [...files.value, ...added];
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.files.upload.error'));
	} finally {
		uploading.value = false;
	}
}

async function openFile(file: McpServerFileDto) {
	selected.value = file;
	content.value = null;
	contentError.value = false;
	contentLoading.value = true;
	try {
		const result = await getMcpServerFileContent(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			file.id,
		);
		// A slow answer for a file that the builder already closed must not show.
		if (selected.value?.id === file.id) content.value = result;
	} catch {
		if (selected.value?.id === file.id) contentError.value = true;
	} finally {
		if (selected.value?.id === file.id) contentLoading.value = false;
	}
}

function onOpenChange(open: boolean) {
	if (!open && !deleting.value) selected.value = null;
}

async function deleteSelected() {
	const file = selected.value;
	if (!file) return;
	deleting.value = true;
	try {
		await deleteMcpServerFile(rootStore.restApiContext, props.projectId, props.serverId, file.id);
		listVersion++;
		files.value = files.value.filter(({ id }) => id !== file.id);
		selected.value = null;
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.files.delete.error'));
	} finally {
		deleting.value = false;
	}
}
</script>

<template>
	<McpServerPanel
		:header="i18n.baseText('mcpServers.files.title')"
		:description="i18n.baseText('mcpServers.files.hint')"
		data-test-id="mcp-server-files-panel"
	>
		<McpServerChipRow
			v-if="files.length > 0 || canUpdate"
			:label="i18n.baseText('mcpServers.files.rowLabel')"
			:show-label="false"
			:item-count="files.length"
			:add-label="i18n.baseText('mcpServers.files.upload')"
			:disabled="uploading"
			add-button-test-id="mcp-server-upload-file"
			add-button-attr="mcp-server-upload-file"
			:hide-add="!canUpdate"
			data-test-id="mcp-server-row-files"
			@add="fileInput?.click()"
		>
			<McpServerFileChip
				v-for="file in files"
				:key="file.id"
				:file-name="file.fileName"
				@click="openFile(file)"
			/>
		</McpServerChipRow>
		<N8nText v-else size="small" color="text-light" data-test-id="mcp-server-empty-files">
			{{ i18n.baseText('mcpServers.files.empty') }}
		</N8nText>
		<input
			v-if="canUpdate"
			ref="fileInput"
			type="file"
			multiple
			hidden
			:accept="ALLOWED_AGENT_FILE_EXTENSIONS.join(',')"
			data-test-id="mcp-server-files-input"
			@change="onFilesPicked"
		/>

		<N8nDialog
			:open="selected !== null"
			size="xlarge"
			:aria-description="i18n.baseText('mcpServers.files.dialog.ariaDescription')"
			data-test-id="mcp-server-file-dialog"
			@update:open="onOpenChange"
		>
			<template v-if="selected">
				<N8nDialogHeader>
					<div :class="$style.header">
						<N8nIcon icon="file-text" :size="18" :class="$style.icon" />
						<N8nDialogTitle>{{ selected.fileName }}</N8nDialogTitle>
					</div>
				</N8nDialogHeader>
				<N8nDialogBody :class="$style.body">
					<N8nLoading2 v-if="contentLoading" :rows="4" />
					<div v-else-if="contentError" :class="$style.error">
						<N8nText color="text-light">
							{{ i18n.baseText('mcpServers.files.dialog.loadError') }}
						</N8nText>
						<N8nButton
							variant="outline"
							size="small"
							:label="i18n.baseText('generic.retry')"
							data-test-id="mcp-server-file-dialog-retry"
							@click="openFile(selected)"
						/>
					</div>
					<template v-else-if="content">
						<div :class="$style.content" data-test-id="mcp-server-file-dialog-content">
							<N8nMarkdown v-if="isMarkdown" :content="content.content" />
							<pre v-else :class="$style.text">{{ content.content }}</pre>
						</div>
						<N8nText v-if="content.truncated" size="small" color="text-light">
							{{ i18n.baseText('mcpServers.files.dialog.truncated') }}
						</N8nText>
					</template>
				</N8nDialogBody>
				<N8nDialogFooter>
					<div :class="$style.footer">
						<div>
							<N8nButton
								v-if="canUpdate"
								variant="ghost"
								icon="trash-2"
								:label="i18n.baseText('mcpServers.files.delete')"
								:loading="deleting"
								data-test-id="mcp-server-file-dialog-delete"
								data-attr="mcp-server-file-dialog-delete"
								@click="deleteSelected"
							/>
						</div>
						<N8nButton
							variant="outline"
							:label="i18n.baseText('generic.close')"
							:disabled="deleting"
							data-test-id="mcp-server-file-dialog-close"
							@click="selected = null"
						/>
					</div>
				</N8nDialogFooter>
			</template>
		</N8nDialog>
	</McpServerPanel>
</template>

<style lang="scss" module>
.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.icon {
	color: var(--text-color--subtle);
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

// The text scrolls inside the box, as in the skill dialog.
.content {
	max-height: var(--spacing--5xl);
	min-height: var(--spacing--3xl);
	overflow-y: auto;
	resize: vertical;
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--subtle);

	&[style*='height'] {
		max-height: none;
	}
}

.text {
	margin: 0;
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--2xs);
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

.error {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
}

.footer {
	display: flex;
	align-items: center;
	justify-content: space-between;
	width: 100%;
}
</style>
