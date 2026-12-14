<script setup lang="ts">
import { KNOWLEDGE_FILE_CONTENT_MAX_BYTES, type KnowledgeFileContentDto } from '@n8n/api-types';
import {
	N8nAlertDialog,
	N8nButton,
	N8nCallout,
	N8nDialogDescription,
	N8nIcon,
	N8nLoading2,
	N8nText,
	N8nVisuallyHidden,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { formatMbOrGb } from '@n8n/utils/number/bytes';
import { computed, ref, watch } from 'vue';

import AgentModal from '@/features/agents/components/modals/AgentModal.vue';
import { useAgentTelemetry } from '@/features/agents/composables/useAgentTelemetry';
import {
	formatKnowledgeFileSize,
	getKnowledgeFileKind,
	type KnowledgeFileSummary,
} from '@/features/agents/utils/knowledgeFile';

const props = withDefaults(
	defineProps<{
		open: boolean;
		file: KnowledgeFileSummary | null;
		/** Each open and each retry calls it. */
		loadContent: (file: KnowledgeFileSummary) => Promise<KnowledgeFileContentDto>;
		source: 'agent' | 'collection' | 'mcp_server';
		canDelete?: boolean;
		deleting?: boolean;
	}>(),
	{
		canDelete: false,
		deleting: false,
	},
);

const emit = defineEmits<{
	'update:open': [value: boolean];
	/** The user confirmed the delete in the viewer. */
	delete: [];
}>();

const i18n = useI18n();
const agentTelemetry = useAgentTelemetry();

const content = ref<KnowledgeFileContentDto | null>(null);
const deleteConfirmOpen = ref(false);
const loading = ref(false);
const loadFailed = ref(false);
// A newer load, or a close, makes the result of an older load stale.
let loadId = 0;
let openTracked = false;

const fileName = computed(() => props.file?.fileName ?? '');
const fileSize = computed(() =>
	props.file ? formatKnowledgeFileSize(props.file.fileSizeBytes, i18n) : '',
);
const fileKind = computed(() => (props.file ? getKnowledgeFileKind(props.file) : 'other'));
// A cut text that starts with blank lines still has text after the cut.
const isEmpty = computed(
	() => content.value !== null && !content.value.truncated && content.value.content.trim() === '',
);
/** Agents search a file in the sandbox. A custom MCP server sends the stored text to AI clients. */
const VIEWER_TEXT_KEYS = {
	agent: {
		pdfNote: 'agents.builder.files.viewer.pdfNote',
		truncated: 'agents.builder.files.viewer.truncated',
		empty: 'agents.builder.files.viewer.empty',
	},
	collection: {
		pdfNote: 'agents.builder.files.viewer.pdfNote',
		truncated: 'agents.builder.files.viewer.truncated',
		empty: 'agents.builder.files.viewer.empty',
	},
	mcp_server: {
		pdfNote: 'mcpServers.files.viewer.pdfNote',
		truncated: 'mcpServers.files.viewer.truncated',
		empty: 'mcpServers.files.viewer.empty',
	},
} as const;
const viewerText = computed(() => VIEWER_TEXT_KEYS[props.source]);
const DELETE_DESCRIPTION_KEYS = {
	agent: 'agents.builder.files.deleteModal.description',
	collection: 'settings.context.collections.files.deleteModal.description',
	mcp_server: 'mcpServers.files.deleteModal.description',
} as const;
const deleteConfirmDescription = computed(() =>
	i18n.baseText(DELETE_DESCRIPTION_KEYS[props.source], { interpolate: { name: fileName.value } }),
);

function confirmDelete() {
	deleteConfirmOpen.value = false;
	emit('delete');
}

async function load() {
	const file = props.file;
	if (!file) return;

	const id = ++loadId;
	loading.value = true;
	loadFailed.value = false;
	content.value = null;
	try {
		const loaded = await props.loadContent(file);
		if (id !== loadId) return;
		content.value = loaded;
		if (!openTracked) {
			openTracked = true;
			agentTelemetry.trackOpenedKnowledgeFile({
				source: props.source,
				fileType: fileKind.value,
				truncated: loaded.truncated,
			});
		}
	} catch {
		if (id === loadId) loadFailed.value = true;
	} finally {
		if (id === loadId) loading.value = false;
	}
}

watch(
	() => [props.open, props.file?.id] as const,
	([open, fileId]) => {
		deleteConfirmOpen.value = false;
		if (!open || !fileId) {
			loadId++;
			return;
		}
		openTracked = false;
		void load();
	},
	{ immediate: true },
);
</script>

<template>
	<AgentModal
		:open="props.open"
		:title="fileName"
		:show-cancel="false"
		:busy="props.deleting"
		body-tone="subtle"
		title-suffix-align="baseline"
		body-max-height="calc(var(--spacing--5xl) * 2)"
		data-testid="agent-knowledge-file-modal"
		@update:open="emit('update:open', $event)"
	>
		<template #titleSuffix>
			<N8nText step="xs" color="text-light" data-testid="agent-knowledge-file-size">
				{{ fileSize }}
			</N8nText>
		</template>

		<template v-if="content && (fileKind === 'pdf' || content.truncated)" #headerNotice>
			<!-- A note, not the callout's default alert: the text is not an error. -->
			<N8nCallout
				v-if="fileKind === 'pdf'"
				theme="info"
				role="note"
				data-testid="agent-knowledge-file-pdf-note"
			>
				{{ i18n.baseText(viewerText.pdfNote) }}
			</N8nCallout>
			<N8nCallout
				v-if="content.truncated"
				theme="info"
				role="note"
				data-testid="agent-knowledge-file-truncated-note"
			>
				{{
					i18n.baseText(viewerText.truncated, {
						interpolate: { size: formatMbOrGb(KNOWLEDGE_FILE_CONTENT_MAX_BYTES) },
					})
				}}
			</N8nCallout>
		</template>

		<div v-if="loading" role="status" :class="$style.state">
			<N8nVisuallyHidden>
				{{
					i18n.baseText('agents.builder.files.viewer.loading', {
						interpolate: { name: fileName },
					})
				}}
			</N8nVisuallyHidden>
			<N8nLoading2 :rows="6" :class="$style.skeleton" />
		</div>
		<div v-else-if="loadFailed" :class="$style.state">
			<N8nText role="alert" step="sm">
				{{
					i18n.baseText('agents.builder.files.viewer.loadError', {
						interpolate: { name: fileName },
					})
				}}
			</N8nText>
			<N8nButton variant="outline" data-testid="agent-knowledge-file-retry" @click="load">
				{{ i18n.baseText('generic.retry') }}
			</N8nButton>
		</div>
		<div v-else-if="content" :class="$style.content">
			<N8nText v-if="isEmpty" step="sm">
				{{ i18n.baseText(viewerText.empty) }}
			</N8nText>
			<pre v-else :class="$style.text" data-testid="agent-knowledge-file-content">{{
				content.content
			}}</pre>
		</div>
		<N8nAlertDialog
			v-model:open="deleteConfirmOpen"
			:title="
				i18n.baseText('agents.builder.files.deleteModal.title', {
					interpolate: { name: fileName },
				})
			"
			:action-label="i18n.baseText('agents.builder.files.viewer.deleteConfirm.button')"
			:cancel-label="i18n.baseText('generic.cancel')"
			size="medium"
			stacked
			data-testid="agent-knowledge-file-delete-confirm"
			@action="confirmDelete"
		>
			<div :class="$style.deleteConfirm">
				<N8nIcon icon="triangle-alert" color="warning" size="xlarge" :class="$style.warningIcon" />
				<N8nDialogDescription>{{ deleteConfirmDescription }}</N8nDialogDescription>
			</div>
		</N8nAlertDialog>

		<template v-if="props.canDelete" #footerLeft>
			<N8nButton
				variant="ghost"
				:class="$style.deleteButton"
				:loading="props.deleting"
				data-testid="agent-knowledge-file-delete"
				@click="deleteConfirmOpen = true"
			>
				<template #icon><N8nIcon icon="trash-2" :size="16" /></template>
				{{ i18n.baseText('agents.builder.files.delete') }}
			</N8nButton>
		</template>
	</AgentModal>
</template>

<style module lang="scss">
.state,
.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.state {
	align-items: flex-start;
}

.skeleton {
	width: 100%;
}

.text {
	margin: 0;
	color: var(--text-color);
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--xs);
	line-height: var(--line-height--xl);
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}

.deleteButton {
	--button--color: var(--text-color--danger);
}

.deleteConfirm {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.warningIcon {
	flex-shrink: 0;
}
</style>
