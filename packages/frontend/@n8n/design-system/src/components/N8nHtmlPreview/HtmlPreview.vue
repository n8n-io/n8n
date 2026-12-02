<script lang="ts" setup>
import sanitizeHtml, { defaults, type IOptions as SanitizeOptions } from 'sanitize-html';
import { useResizeObserver } from '@vueuse/core';
import { computed, useTemplateRef } from 'vue';

interface HtmlPreviewProps {
	/** Untrusted HTML to show. The component sanitizes it before it renders it. */
	html: string;
	/**
	 * Size the frame to its content, so the page around it scrolls and the frame does not.
	 * This sets sandbox="allow-same-origin" to let the parent read the height.
	 * The frame still has no allow-scripts, so no script in it can run.
	 */
	autoHeight?: boolean;
}

const sanitizeOptions: SanitizeOptions = {
	allowVulnerableTags: false,
	enforceHtmlBoundary: false,
	disallowedTagsMode: 'discard',
	allowedTags: [...defaults.allowedTags, 'style', 'img', 'title'],
	allowedAttributes: {
		...defaults.allowedAttributes,
		'*': ['class', 'style'],
	},
	transformTags: {
		head: '',
	},
};

defineOptions({ name: 'N8nHtmlPreview' });
const props = defineProps<HtmlPreviewProps>();

const sanitizedHtml = computed(() => sanitizeHtml(props.html, sanitizeOptions));

const frame = useTemplateRef<HTMLIFrameElement>('frame');

function fitHeight() {
	const el = frame.value;
	const root = props.autoHeight ? el?.contentDocument?.documentElement : undefined;
	if (!el || !root) return;
	// A zero-height frame makes scrollHeight report the content height, not the frame height.
	el.style.height = '0px';
	el.style.height = `${root.scrollHeight}px`;
}

// A width change reflows the text, so the height changes too.
useResizeObserver(frame, () => {
	if (props.autoHeight) fitHeight();
});
</script>

<template>
	<!-- Render in an isolated, script-disabled context so previewed HTML cannot
	     execute JS or reach the parent origin even if sanitization is bypassed. -->
	<!-- Callers and end-to-end tests select the iframe by the `__html-display` class -->
	<iframe
		ref="frame"
		class="__html-display"
		:srcdoc="sanitizedHtml"
		:sandbox="autoHeight ? 'allow-same-origin' : ''"
		referrerpolicy="no-referrer"
		@load="fitHeight"
	/>
</template>

<style lang="scss">
.__html-display {
	width: 100%;
	height: 100%;
}
</style>
