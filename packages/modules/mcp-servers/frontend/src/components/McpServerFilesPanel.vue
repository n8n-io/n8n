<script setup lang="ts">
import { ALLOWED_AGENT_FILE_EXTENSIONS, type McpServerFileDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nText } from '@n8n/design-system';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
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
 * `list_resources` and `read_resource` tools. The knowledge module stores them. A file opens in
 * the file viewer of agent files and collection files.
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

const limits = computed(() => settingsStore.moduleSettings.knowledge?.limits);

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
	await capabilityRegistry.use(capabilities.knowledgeFileViewer).open({
		source: 'mcp_server',
		file,
		loadContent: async () =>
			await getMcpServerFileContent(
				rootStore.restApiContext,
				props.projectId,
				props.serverId,
				file.id,
			),
		...(props.canUpdate && { onDelete: async () => await deleteFile(file) }),
	});
}

/** The viewer asks for the confirmation. Resolves false and shows the error when the delete fails. */
async function deleteFile(file: McpServerFileDto): Promise<boolean> {
	try {
		await deleteMcpServerFile(rootStore.restApiContext, props.projectId, props.serverId, file.id);
		listVersion++;
		files.value = files.value.filter(({ id }) => id !== file.id);
		return true;
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.files.delete.error'));
		return false;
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
	</McpServerPanel>
</template>
