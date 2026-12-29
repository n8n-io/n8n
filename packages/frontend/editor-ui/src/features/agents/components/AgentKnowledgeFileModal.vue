<script setup lang="ts">
import { KNOWLEDGE_FILE_CONTENT_MAX_BYTES, type KnowledgeFileContentDto } from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nLoading2,
	N8nText,
	N8nVisuallyHidden,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { formatMbOrGb } from '@n8n/utils/number/bytes';
import { computed, ref, watch } from 'vue';
import { I18nT } from 'vue-i18n';

import TimeAgo from '@/app/components/TimeAgo.vue';
import AgentModal from '@/features/agents/components/modals/AgentModal.vue';
import { useAgentTelemetry } from '@/features/agents/composables/useAgentTelemetry';
import {
	formatKnowledgeFileSize,
	getKnowledgeFileKind,
	getKnowledgeFileTypeLabel,
	type KnowledgeFileListItem,
	type KnowledgeFileSummary,
} from '@/features/agents/utils/knowledgeFile';

const props = withDefaults(
	defineProps<{
		open: boolean;
		file: KnowledgeFileListItem | null;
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
	/** The host asks for the confirmation. */
	delete: [];
}>();

const i18n = useI18n();
const agentTelemetry = useAgentTelemetry();

const content = ref<KnowledgeFileContentDto | null>(null);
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
const fileType = computed(() => (props.file ? getKnowledgeFileTypeLabel(props.file, i18n) : ''));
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
// A cut text that starts with blank lines still has text after the cut.
const isEmpty = computed(
	() => content.value !== null && !content.value.truncated && content.value.content.trim() === '',
);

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
		body-max-height="calc(var(--spacing--5xl) * 2)"
		data-testid="agent-knowledge-file-modal"
		@update:open="emit('update:open', $event)"
	>
		<template v-if="props.file" #headerNotice>
			<N8nText
				tag="p"
				step="xs"
				color="text-light"
				:class="$style.meta"
				data-testid="agent-knowledge-file-meta"
			>
				<span>{{ fileType }}</span>
				<span aria-hidden="true">·</span>
				<span data-testid="agent-knowledge-file-size">{{ fileSize }}</span>
				<span aria-hidden="true">·</span>
				<I18nT
					keypath="agents.builder.files.viewer.createdAt"
					tag="span"
					scope="global"
					data-testid="agent-knowledge-file-created-at"
				>
					<template #time><TimeAgo :date="props.file.createdAt" /></template>
				</I18nT>
			</N8nText>
			<template v-if="content">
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

		<template v-if="props.canDelete" #footerLeft>
			<N8nButton
				variant="ghost"
				:class="$style.deleteButton"
				:loading="props.deleting"
				data-testid="agent-knowledge-file-delete"
				@click="emit('delete')"
			>
				<template #icon><N8nIcon icon="trash-2" :size="16" /></template>
				{{ i18n.baseText('agents.builder.files.delete') }}
			</N8nButton>
		</template>
	</AgentModal>
</template>

<style module lang="scss">
.meta {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--4xs);
	margin: 0;
}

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
</style>
