<script setup lang="ts">
import { N8nButton, N8nTooltip } from '@n8n/design-system';
import { computed, onBeforeUnmount, onMounted, ref, useId, useTemplateRef } from 'vue';

const MAX_HEIGHT = 240;

const props = withDefaults(
	defineProps<{
		code: string;
		variant?: 'ghost' | 'contained';
		defaultCollapsed?: boolean;
	}>(),
	{ variant: 'contained', defaultCollapsed: false },
);

const contentId = useId();
const content = useTemplateRef<HTMLElement>('content');
const expanded = ref(!props.defaultCollapsed);
const collapsible = ref(false);
const copied = ref(false);
const copyFailed = ref(false);
const toggleLabel = computed(() => (expanded.value ? 'Collapse code' : 'Expand code'));
const copyLabel = computed(() =>
	copyFailed.value
		? 'Copy failed. Try again.'
		: copied.value
			? 'Copied to clipboard'
			: 'Copy code to clipboard',
);
let observer: ResizeObserver | undefined;
let feedbackTimer: ReturnType<typeof setTimeout> | undefined;

function measureContent() {
	const pre = content.value?.querySelector('pre');
	collapsible.value = Boolean(pre && pre.getBoundingClientRect().height > MAX_HEIGHT);
}

function toggleExpanded() {
	expanded.value = !expanded.value;
}

async function copyCode() {
	clearTimeout(feedbackTimer);
	try {
		await navigator.clipboard.writeText(props.code);
		copied.value = true;
		copyFailed.value = false;
	} catch {
		copied.value = false;
		copyFailed.value = true;
	}
	feedbackTimer = setTimeout(() => {
		copied.value = false;
		copyFailed.value = false;
	}, 2000);
}

onMounted(() => {
	const pre = content.value?.querySelector('pre');
	if (!pre) return;
	observer = new ResizeObserver(measureContent);
	observer.observe(pre);
});

onBeforeUnmount(() => {
	observer?.disconnect();
	clearTimeout(feedbackTimer);
});
</script>

<template>
	<div
		:class="[
			'not-prose',
			'code-block',
			$style.codeBlock,
			{ [$style.contained]: variant === 'contained' },
		]"
		:data-collapsible="collapsible ? '' : undefined"
		:data-expanded="expanded ? '' : undefined"
	>
		<div :id="contentId" ref="content" :class="$style.codeBlockContent"><slot /></div>
		<div :class="$style.codeBlockCopy">
			<N8nTooltip :content="copied ? 'Copied!' : 'Copy code'">
				<N8nButton
					variant="ghost"
					size="small"
					:icon="copied ? 'check' : 'copy'"
					icon-only
					:aria-label="copyLabel"
					@click="copyCode"
				/>
			</N8nTooltip>
		</div>
		<div v-if="collapsible" :class="$style.codeBlockToggle">
			<N8nTooltip :content="expanded ? 'Hide code' : 'View code'">
				<N8nButton
					variant="solid"
					size="small"
					:icon="expanded ? 'arrow-up' : 'arrow-down'"
					icon-only
					:aria-label="toggleLabel"
					:aria-controls="contentId"
					:aria-expanded="expanded"
					@click="toggleExpanded"
				/>
			</N8nTooltip>
		</div>
	</div>
</template>

<style module lang="scss">
/** Darker palette steps keep syntax readable on the light surface. */
.codeBlock {
	--code-comment: var(--color--neutral-600);
	--code-keyword: var(--color--pink-800);
	--code-string: var(--color--mint-800);
	--code-constant: var(--color--orange-800);
	--code-function: var(--color--purple-700);
	--code-property: var(--color--blue-700);

	display: block;
	position: relative;
}

/** Lighter palette steps keep the same syntax roles on the dark surface. */
:global(html[data-theme='dark']) .codeBlock {
	--code-comment: var(--color--neutral-400);
	--code-keyword: var(--color--pink-400);
	--code-string: var(--color--mint-300);
	--code-constant: var(--color--orange-300);
	--code-function: var(--color--purple-300);
	--code-property: var(--color--blue-300);
}
.codeBlock[data-collapsible]:not([data-expanded]) .codeBlockContent {
	max-height: 8rem;
	overflow: hidden;
	mask-image: linear-gradient(to bottom, black calc(100% - var(--spacing--4xl)), transparent);
}
.codeBlockToggle {
	position: absolute;
	inset-block-end: 0;
	inset-inline: 0;
	z-index: 1;
	display: flex;
	justify-content: center;
	padding: var(--spacing--xs);
	pointer-events: none;
}
.codeBlockToggle :global(button) {
	pointer-events: auto;
}
.codeBlockCopy {
	position: absolute;
	inset-block-start: var(--spacing--xs);
	inset-inline-end: var(--spacing--xs);
	opacity: 0;
	pointer-events: none;
}
.codeBlock:hover .codeBlockCopy,
.codeBlock:focus-within .codeBlockCopy {
	opacity: 1;
	pointer-events: auto;
}
@media (hover: none) {
	.codeBlockCopy {
		opacity: 1;
		pointer-events: auto;
	}
}
.codeBlock :global(pre.astro-code),
.codeBlock :global(pre.astro-code code) {
	white-space: pre;
	tab-size: 2;
}
.codeBlock :global(pre.astro-code) {
	overflow-x: auto;
	font-size: var(--font-size--sm);
	margin: 0;
	padding: var(--spacing--sm);
	padding-inline-end: calc(var(--spacing--xs) * 2 + var(--height--sm));
	background-color: transparent !important;
}
.contained {
	background-color: var(--background--surface);
	border: 1px solid var(--border-color);
	background-clip: padding-box;
	box-shadow: var(--shadow--xs);
	border-radius: var(--radius);
}
</style>
