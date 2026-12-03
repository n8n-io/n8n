<script setup lang="ts">
import { N8nCodeBlock, N8nHtmlPreview, N8nIcon } from '@n8n/design-system';
import { useClipboard } from '@n8n/composables/useClipboard';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { saveAs } from 'file-saver';
import { computed, inject, ref, useTemplateRef, watch } from 'vue';
import VueJsonPretty from 'vue-json-pretty';
import { AGENT_CHAT_SHARE_KEY } from './agentChatInjectionKeys';
import AgentChatRichBlockActions from './AgentChatRichBlockActions.vue';
import AgentChatUiNode from './AgentChatUiNode.vue';
import { isRichLanguage, parseAgentRichBlock } from '../utils/agentRichBlock';

const props = defineProps<{
	code: string;
	language: string;
	/** The fence has no closing line yet, so the reply is still streaming it. */
	streaming?: boolean;
}>();

const i18n = useI18n();
const toast = useToast();
const clipboard = useClipboard();
const shareBlock = inject(AGENT_CHAT_SHARE_KEY, undefined);
const block = computed(() => parseAgentRichBlock(props.language, props.code));

const htmlPage = useTemplateRef<HTMLElement>('htmlPage');

// Neutral base style. The model's own CSS comes after it and wins.
const BASE_STYLE =
	'<style>body{margin:0;padding:12px;font:14px/1.5 system-ui,sans-serif;color:#1f2328;background:#fff}</style>';
const html = computed(() => (block.value.kind === 'html' ? BASE_STYLE + block.value.html : ''));

/** The text that copy, save, and share use. For a page, it is the sanitized page that the frame shows. */
function currentText(): string | undefined {
	if (block.value.kind === 'json') return JSON.stringify(block.value.data, null, 2);
	if (block.value.kind !== 'html') return undefined;
	const body = htmlPage.value?.querySelector('iframe')?.getAttribute('srcdoc') ?? '';
	return `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Agent reply</title>\n</head>\n<body>\n${body}\n</body>\n</html>\n`;
}

const copied = ref(false);

async function copy() {
	const text = currentText();
	if (text === undefined) return;
	await clipboard.copy(text);
	copied.value = true;
	setTimeout(() => (copied.value = false), 2000);
}

function save() {
	const text = currentText();
	if (text === undefined) return;
	const isJson = block.value.kind === 'json';
	saveAs(
		new Blob([text], { type: isJson ? 'application/json' : 'text/html' }),
		isJson ? 'data.json' : 'index.html',
	);
}

const sharing = ref(false);
const sharedUrl = ref<string>();
watch(
	() => props.code,
	() => (sharedUrl.value = undefined),
);

async function share() {
	const text = currentText();
	const kind = block.value.kind;
	if (!shareBlock || text === undefined || sharing.value) return;
	if (kind !== 'json' && kind !== 'html') return;
	sharing.value = true;
	try {
		// The pause lets the spinner show for a moment even when the server is fast.
		const [url] = await Promise.all([
			shareBlock({ kind, content: text }),
			new Promise((resolve) => setTimeout(resolve, 1000)),
		]);
		sharedUrl.value = url;
		await clipboard.copy(url);
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('agents.chat.richBlock.shareCopied'),
		});
	} catch (error) {
		toast.showError(error, i18n.baseText('agents.chat.richBlock.shareError'));
	} finally {
		sharing.value = false;
	}
}
</script>

<template>
	<div
		v-if="streaming && isRichLanguage(language)"
		:class="$style.generating"
		role="status"
		data-test-id="agent-chat-generating"
	>
		<div :class="$style.generatingLabel">
			<i :class="$style.ring" />
			<span>{{ i18n.baseText('agents.chat.richBlock.generating') }}<i :class="$style.dots" /></span>
		</div>
		<span :class="$style.bar" />
		<span :class="[$style.bar, $style.barMedium]" />
		<span :class="[$style.bar, $style.barShort]" />
	</div>
	<div v-else-if="block.kind === 'json' || block.kind === 'html'" :class="$style.frame">
		<div :class="$style.box">
			<div v-if="block.kind === 'json'" :class="$style.tree" data-test-id="agent-chat-json-tree">
				<VueJsonPretty :data="block.data" :deep="2" :show-length="true" show-icon />
			</div>
			<div v-else ref="htmlPage" :class="$style.page" data-test-id="agent-chat-html-preview">
				<N8nHtmlPreview :html="html" auto-height />
			</div>
			<AgentChatRichBlockActions
				:can-copy="block.kind === 'json'"
				:copied="copied"
				:sharing="sharing"
				:can-share="shareBlock !== undefined"
				@copy="copy"
				@save="save"
				@share="share"
			/>
		</div>
		<div v-if="sharedUrl" :class="$style.shared" data-test-id="agent-chat-share-link">
			<N8nIcon icon="link" size="small" />
			<span>{{ i18n.baseText('agents.chat.richBlock.publicLink') }}</span>
			<a :href="sharedUrl" target="_blank" rel="noopener noreferrer">{{ sharedUrl }}</a>
		</div>
	</div>
	<div v-else-if="block.kind === 'ui'" :class="$style.ui" data-test-id="agent-chat-ui">
		<AgentChatUiNode :node="block.node" />
	</div>
	<N8nCodeBlock v-else :code="code" :language="language || 'auto'" />
</template>

<style lang="scss" module>
.frame {
	margin: var(--spacing--xs) 0;
}

.box {
	position: relative;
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
	padding: var(--spacing--xs);
	border: var(--border-width) solid var(--border-color);
	border-radius: var(--radius);
	background: var(--color--background--light-2);
	color: var(--json--color);
	font-size: var(--font-size--xs);

	:global(.vjs-tree) {
		color: var(--json--color);
	}

	// The library paints a light blue row on hover. That hides the text in dark mode.
	:global(.vjs-tree-node:hover),
	:global(.vjs-tree-node.is-highlight),
	:global(.vjs-tree-node.dark:hover),
	:global(.vjs-tree-node.dark.is-highlight) {
		background-color: var(--json--highlight--color);
	}

	// Every row is [indent columns][caret column][key]. The library pads the row and puts the
	// caret over the last indent column, so the caret touches the key and sits low on the line.
	:global(.vjs-tree-node.has-carets) {
		padding-left: 0;
		line-height: 22px;
	}

	:global(.vjs-indent-unit) {
		flex: none;
		width: 16px;
		overflow: hidden;
		font-size: 0;
	}

	:global(.vjs-carets) {
		position: static;
		display: flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 16px;
		height: 22px;
		color: var(--color--text--tint-1);
		cursor: pointer;
	}

	:global(.vjs-carets:hover) {
		color: var(--color--text--shade-1);
	}

	:global(.vjs-carets svg) {
		width: 10px;
		height: 10px;
	}

	// A row without a caret keeps an empty caret column, so its key lines up with the rest.
	:global(.vjs-tree-node:not(:has(.vjs-carets)) .vjs-indent::after) {
		content: '';
		flex: none;
		width: 16px;
	}

	:global(.vjs-tree-brackets) {
		color: var(--tree-bracket);
	}

	:global(.vjs-tree-brackets:hover) {
		color: var(--tree-key);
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

.page {
	overflow: hidden;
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

.shared {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-top: var(--spacing--2xs);
	color: var(--color--text--tint-1);
	font-size: var(--font-size--2xs);

	a {
		min-width: 0;
		overflow: hidden;
		color: var(--color--primary);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
}

.ui {
	margin: var(--spacing--xs) 0;
}

.generating {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin: var(--spacing--xs) 0;
	padding: var(--spacing--sm);
	border: var(--border-width) solid var(--border-color);
	border-radius: var(--radius);
	background: var(--color--background--light-2);
}

.generatingLabel {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	color: var(--color--text--tint-1);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
}

// A ring that spins. It keeps turning with reduced motion, because it shows that work is running.
.ring {
	flex: none;
	width: var(--spacing--sm);
	height: var(--spacing--sm);
	border: 2px solid var(--color--foreground--shade-1);
	border-top-color: var(--color--primary);
	border-radius: 50%;
	animation: spin 0.8s linear infinite;
}

// Three dots that fill in one by one.
.dots::after {
	content: '';
	animation: dots 1.4s steps(1, end) infinite;
}

.bar {
	position: relative;
	display: block;
	width: 100%;
	height: var(--spacing--xs);
	overflow: hidden;
	border-radius: var(--radius);
	background: var(--color--foreground);

	// A light sweep that moves over the bar. It uses the text color, so it shows in light and dark mode.
	&::after {
		content: '';
		position: absolute;
		inset: 0;
		transform: translateX(-100%);
		background: linear-gradient(
			90deg,
			transparent,
			color-mix(in srgb, var(--color--text--shade-1) 14%, transparent),
			transparent
		);
		animation: sweep 1.5s ease-in-out infinite;
	}
}

.barMedium {
	width: 72%;

	&::after {
		animation-delay: 0.2s;
	}
}

.barShort {
	width: 44%;

	&::after {
		animation-delay: 0.4s;
	}
}

@keyframes dots {
	0% {
		content: '';
	}

	25% {
		content: '.';
	}

	50% {
		content: '..';
	}

	75% {
		content: '...';
	}
}

@keyframes spin {
	to {
		transform: rotate(360deg);
	}
}

@keyframes sweep {
	to {
		transform: translateX(100%);
	}
}

@keyframes pulse {
	50% {
		opacity: 0.5;
	}
}

// Reduced motion: no moving sweep, a slow fade instead.
@media (prefers-reduced-motion: reduce) {
	.bar::after {
		animation: none;
		opacity: 0;
	}

	.bar {
		animation: pulse 2s ease-in-out infinite;
	}
}
</style>
