<script lang="ts" setup>
/**
 * The live view of the cloud browser of an Assistant background job, in a preview tab. It keeps
 * Browserbase's own bar, which shows the address of the page. The user can only watch.
 */
import { N8nSpinner } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref, watch } from 'vue';

import { embeddedLiveViewUrl } from '@/features/ai/instanceAi/composables/useCloudBrowserLiveViews';

import type { AssistantBrowserLiveView } from './useAssistantBrowserLiveViews';

const props = defineProps<{
	jobId: string;
	view?: AssistantBrowserLiveView;
}>();

const i18n = useI18n();

const liveViewUrl = computed(() =>
	props.view?.status === 'live' ? props.view.liveViewUrl : undefined,
);

const isClosed = computed(() => props.view?.status === 'closed');

// The placeholder stays over the frame until the frame of the current link has loaded.
const loadedLiveViewUrl = ref<string>();
watch(liveViewUrl, (url) => {
	if (url !== loadedLiveViewUrl.value) loadedLiveViewUrl.value = undefined;
});
const showsPlaceholder = computed(
	() => !liveViewUrl.value || loadedLiveViewUrl.value !== liveViewUrl.value,
);
</script>

<template>
	<div :class="$style.container" data-test-id="assistant-browser-live-view">
		<div :class="$style.stage">
			<div :class="$style.window">
				<div
					v-if="showsPlaceholder"
					:class="$style.placeholder"
					data-test-id="assistant-browser-live-view-placeholder"
				>
					<N8nSpinner v-if="!isClosed" type="dots" size="small" aria-hidden="true" />
					{{
						i18n.baseText(
							isClosed ? 'instanceAi.cloudBrowser.disconnected' : 'instanceAi.cloudBrowser.opening',
						)
					}}
				</div>
				<iframe
					v-if="liveViewUrl"
					:key="liveViewUrl"
					:src="embeddedLiveViewUrl(liveViewUrl, { navbar: true })"
					:title="i18n.baseText('instanceAi.cloudBrowser.frameTitle')"
					:class="[$style.frame, $style.viewOnly, 'ph-no-capture']"
					:data-cloud-browser-task-id="props.jobId"
					tabindex="-1"
					sandbox="allow-same-origin allow-scripts allow-forms"
					data-test-id="assistant-browser-live-view-frame"
					@load="loadedLiveViewUrl = liveViewUrl"
				/>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
.container {
	display: flex;
	flex-direction: column;
	height: 100%;
	padding: var(--spacing--sm);
}

.stage {
	flex: 1;
	min-height: 0;
	display: flex;
	justify-content: center;
	align-items: flex-start;
	container-type: size;
}

.window {
	// Browserbase's bar plus the page in the browser window's shape (1280x800, set on the
	// session), as large as fits. Another shape would letterbox the page and shrink it.
	--navbar-height: 32px;
	--browser-aspect: 1.6;
	--window-width: min(100cqw, calc((100cqh - var(--navbar-height)) * var(--browser-aspect)));
	position: relative;
	width: var(--window-width);
	height: calc(var(--window-width) / var(--browser-aspect) + var(--navbar-height));
	border: var(--border);
	border-radius: var(--radius--lg);
	overflow: hidden;
	background: var(--color--background--light-3);
	box-shadow: var(--shadow--xs);
}

.placeholder {
	position: absolute;
	inset: 0;
	z-index: 1;
	display: flex;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--2xs);
	background: var(--color--background--light-2);
	color: var(--color--text--tint-1);
	font-size: var(--font-size--sm);
}

.frame {
	display: block;
	width: 100%;
	height: 100%;
	border: 0;
	background: var(--color--background--light-3);
}

.viewOnly {
	// Browserbase's way to make a live view read-only: block mouse and keyboard input.
	pointer-events: none;
}
</style>
