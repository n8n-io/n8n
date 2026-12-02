<script setup lang="ts">
import type { ChatArtifact } from '@n8n/api-types';
import { N8nIconButton, N8nSelect2, N8nTooltip } from '@n8n/design-system';
import type { SelectValue } from '@n8n/design-system/v2/components/Select/Select.types';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import ChatHubMarkdownChunk from './ChatHubMarkdownChunk.vue';

const i18n = useI18n();

const props = defineProps<{
	artifacts: ChatArtifact[];
	selectedIndex: number;
}>();

const emit = defineEmits<{
	close: [];
	selectArtifact: [title: number];
	download: [];
}>();

const selectedArtifact = computed(() => props.artifacts[props.selectedIndex] ?? props.artifacts[0]);
const downloadTooltip = computed(() =>
	i18n.baseText('chatHub.artifact.download', {
		interpolate: { fileType: selectedArtifact.value?.type.toUpperCase() ?? '' },
	}),
);

const options = computed(() =>
	props.artifacts.map((artifact, index) => ({
		value: index,
		label: artifact.title,
	})),
);

function onSelectArtifact(value: SelectValue | undefined) {
	if (typeof value === 'number') {
		emit('selectArtifact', value);
	}
}

const isHtml = computed(() => selectedArtifact.value?.type === 'html');
const isMarkdown = computed(() => selectedArtifact.value?.type === 'md');
const markdownContent = computed(() => ({
	type: 'text' as const,
	content: isMarkdown.value
		? selectedArtifact.value?.content
		: `\`\`\`${selectedArtifact.value?.type}\n${selectedArtifact.value?.content}\n\`\`\``,
}));
</script>

<template>
	<div :class="$style.container">
		<div :class="$style.viewer">
			<div :class="$style.header">
				<N8nSelect2
					:key="selectedArtifact?.title ?? '' /* workaround to keep title up-to-date */"
					:model-value="selectedIndex"
					size="medium"
					variant="ghost"
					:items="options"
					:class="$style.title"
					@update:model-value="onSelectArtifact"
				/>
				<div :class="$style.headerActions">
					<N8nTooltip :content="downloadTooltip" placement="bottom">
						<N8nIconButton
							variant="ghost"
							text
							icon="arrow-circle-down"
							:aria-label="downloadTooltip"
							@click="emit('download')"
						/>
					</N8nTooltip>
					<N8nIconButton variant="ghost" text icon="x" @click="emit('close')" />
				</div>
			</div>

			<div :class="$style.content">
				<iframe
					v-if="isHtml"
					:srcdoc="selectedArtifact?.content"
					:class="$style.iframe"
					sandbox=""
					:title="selectedArtifact?.title"
				/>

				<ChatHubMarkdownChunk
					v-else-if="markdownContent"
					ref="markdownChunk"
					:class="isMarkdown ? $style.markdown : ''"
					:single-pre="!isMarkdown"
					:source="markdownContent"
					footnote-style="normal"
				/>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
.container {
	height: 100%;
	width: 100%;
	display: flex;
	flex-direction: column;
	background-color: light-dark(var(--color--neutral-50), var(--color--neutral-950));
	border-left: var(--border-width) var(--border-style) var(--border-color);
	min-width: 0;
}

.viewer {
	display: flex;
	flex-direction: column;
	height: 100%;
	overflow: hidden;
}

.header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--4xs);
	padding-left: var(--spacing--4xs);
	padding-right: var(--spacing--xs);
	height: 56px;
	flex-grow: 0;
	flex-shrink: 0;
	border-bottom: var(--border);
	min-width: 0;
}

.markdown {
	padding-inline: var(--spacing--sm);
}

.title {
	flex-shrink: 1;
	color: var(--text-color--subtle);
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.headerActions {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	flex-shrink: 0;
}

.type {
	text-transform: uppercase;
	letter-spacing: 0.05em;
}

.content {
	flex: 1;
	overflow-x: hidden;
	// ChatHubMarkdownChunk uses `inherit` — set the values previously hardcoded
	// in the chunk so the artifact viewer preserves existing appearance.
	color: var(--text-color);
	font-size: var(--font-size--md);
	line-height: var(--line-height--xl);
}

.iframe {
	width: 100%;
	height: 100%;
	border: none;
	background-color: light-dark(var(--color--neutral-125), var(--color--neutral-700));
}
</style>
