<script setup lang="ts">
import { N8nCodeBlock, N8nHtmlPreview, N8nIconButton, N8nSpinner } from '@n8n/design-system';
import { useClipboard } from '@n8n/composables/useClipboard';
import { useI18n } from '@n8n/i18n';
import { saveAs } from 'file-saver';
import { computed, ref, useTemplateRef } from 'vue';
import VueJsonPretty from 'vue-json-pretty';
import AgentChatUiNode from './AgentChatUiNode.vue';
import { isRichLanguage, parseAgentRichBlock } from '../utils/agentRichBlock';

const props = defineProps<{
	code: string;
	language: string;
	/** The fence has no closing line yet, so the reply is still streaming it. */
	streaming?: boolean;
}>();

const i18n = useI18n();
const block = computed(() => parseAgentRichBlock(props.language, props.code));
const clipboard = useClipboard();
const copied = ref(false);

async function copyJson() {
	if (block.value.kind !== 'json') return;
	await clipboard.copy(JSON.stringify(block.value.data, null, 2));
	copied.value = true;
	setTimeout(() => (copied.value = false), 2000);
}

function saveJson() {
	if (block.value.kind !== 'json') return;
	const text = JSON.stringify(block.value.data, null, 2);
	saveAs(new Blob([text], { type: 'application/json' }), 'data.json');
}

const htmlPage = useTemplateRef<HTMLElement>('htmlPage');

function saveHtml() {
	// Save the sanitized page that the frame shows, wrapped so it opens on its own.
	const body = htmlPage.value?.querySelector('iframe')?.getAttribute('srcdoc') ?? '';
	const page = `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Agent reply</title>\n</head>\n<body>\n${body}\n</body>\n</html>\n`;
	saveAs(new Blob([page], { type: 'text/html' }), 'index.html');
}

// Neutral base style. The model's own CSS comes after it and wins.
const BASE_STYLE =
	'<style>body{margin:0;padding:12px;font:14px/1.5 system-ui,sans-serif;color:#1f2328;background:#fff}</style>';
const html = computed(() => (block.value.kind === 'html' ? BASE_STYLE + block.value.html : ''));
</script>

<template>
	<div
		v-if="streaming && isRichLanguage(language)"
		:class="$style.drawing"
		data-test-id="agent-chat-drawing"
	>
		<N8nSpinner size="small" />
		<span>{{ i18n.baseText('agents.chat.richBlock.drawing') }}</span>
	</div>
	<div v-else-if="block.kind === 'json'" :class="$style.treeWrap">
		<div :class="$style.tree" data-test-id="agent-chat-json-tree">
			<VueJsonPretty :data="block.data" :deep="2" :show-length="true" show-icon />
		</div>
		<div :class="$style.actions">
			<N8nIconButton
				:icon="copied ? 'check' : 'copy'"
				variant="ghost"
				size="small"
				:aria-label="i18n.baseText(copied ? 'generic.copiedToClipboard' : 'generic.copy')"
				data-test-id="agent-chat-json-copy"
				@click="copyJson"
			/>
			<N8nIconButton
				icon="download"
				variant="ghost"
				size="small"
				:aria-label="i18n.baseText('generic.save')"
				data-test-id="agent-chat-json-save"
				@click="saveJson"
			/>
		</div>
	</div>
	<div
		v-else-if="block.kind === 'html'"
		ref="htmlPage"
		:class="$style.page"
		data-test-id="agent-chat-html-preview"
	>
		<N8nHtmlPreview :html="html" auto-height />
		<div :class="$style.actions">
			<N8nIconButton
				icon="download"
				variant="ghost"
				size="small"
				:aria-label="i18n.baseText('generic.save')"
				data-test-id="agent-chat-html-save"
				@click="saveHtml"
			/>
		</div>
	</div>
	<div v-else-if="block.kind === 'ui'" :class="$style.ui" data-test-id="agent-chat-ui">
		<AgentChatUiNode :node="block.node" />
	</div>
	<N8nCodeBlock v-else :code="code" :language="language || 'auto'" />
</template>

<style lang="scss" module>
.treeWrap {
	position: relative;
}

.actions {
	position: absolute;
	top: calc(var(--spacing--xs) + var(--spacing--4xs));
	right: calc(var(--spacing--xs) + var(--spacing--4xs));
	display: flex;
	gap: var(--spacing--4xs);
	border: var(--border-width) solid var(--border-color);
	border-radius: var(--radius);
	background: var(--color--background--light-2);
	box-shadow: var(--shadow--sm, 0 1px 4px rgb(0 0 0 / 20%));
}

.tree {
	--tree-key: #1d5fd1;
	--tree-string: #1a7f4b;
	--tree-number: #b45309;
	--tree-boolean: #c026a3;
	--tree-null: #6b7280;
	--tree-bracket: #4b5563;

	max-height: 24rem;
	overflow: auto;
	margin: var(--spacing--xs) 0;
	padding: var(--spacing--xs);
	border: var(--border-width) solid var(--border-color);
	border-radius: var(--radius);
	background: var(--color--background--light-2);
	color: var(--json--color);
	font-size: var(--font-size--2xs);

	:global(.vjs-tree) {
		color: var(--json--color);
	}

	// The library paints a light blue row on hover. That hides the text in dark mode.
	:global(.vjs-tree-node:hover) {
		background-color: var(--json--highlight--color);
	}

	:global(.vjs-tree-node.is-highlight) {
		background-color: var(--json--highlight--color);
	}

	:global(.vjs-tree-node.dark:hover),
	:global(.vjs-tree-node.dark.is-highlight) {
		background-color: var(--json--highlight--color);
	}

	:global(.vjs-tree__brackets) {
		color: var(--tree-bracket);
		cursor: pointer;
	}

	:global(.vjs-tree__brackets:hover) {
		color: var(--tree-key);
	}

	:global(.vjs-carets) {
		color: var(--color--text--tint-1);
		cursor: pointer;
	}

	:global(.vjs-carets:hover) {
		color: var(--color--text--shade-1);
	}

	:global(.vjs-key) {
		color: var(--tree-key);
		font-weight: var(--font-weight--medium);
	}

	:global(.vjs-value-string) {
		color: var(--tree-string);
	}

	:global(.vjs-value-number) {
		color: var(--tree-number);
	}

	:global(.vjs-value-boolean) {
		color: var(--tree-boolean);
		font-weight: var(--font-weight--medium);
	}

	:global(.vjs-value-null) {
		color: var(--tree-null);
		font-style: italic;
	}

	// Numbers and booleans get a soft chip, so they stand out from strings.
	:global(.vjs-value-number),
	:global(.vjs-value-boolean) {
		padding: 0 var(--spacing--4xs);
		border-radius: var(--radius--sm, 3px);
		background: color-mix(in srgb, currentColor 12%, transparent);
	}
}

:global([data-theme='dark']) .tree,
:global(body:not([data-theme])) .tree {
	--tree-key: #7cb7ff;
	--tree-string: #7ee0a3;
	--tree-number: #ffb86b;
	--tree-boolean: #ff8fb8;
	--tree-null: #8b93a1;
	--tree-bracket: #a6adbb;
}

.drawing {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	margin: var(--spacing--xs) 0;
	padding: var(--spacing--sm);
	border: var(--border-width) dashed var(--border-color);
	border-radius: var(--radius);
	color: var(--color--text--tint-1);
	font-size: var(--font-size--sm);
}

.page {
	position: relative;
	overflow: hidden;
	margin: var(--spacing--xs) 0;
	border: var(--border-width) solid var(--border-color);
	border-radius: var(--radius);
	background: #fff;

	:global(.__html-display) {
		display: block;
		width: 100%;
		min-height: 8rem;
		border: 0;
	}
}

.ui {
	margin: var(--spacing--xs) 0;
}
</style>
