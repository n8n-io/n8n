<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue';
import { unrefElement } from '@vueuse/core';
import { Slot } from 'reka-ui';
import { N8nButton, N8nPopover, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useStorage } from '@n8n/composables/useStorage';
import { N8N_CHAT_HINT_DISMISSED_STORAGE_KEYS } from '../constants';
import { useAgentTelemetry, type N8nChatHint } from '../composables/useAgentTelemetry';

const props = withDefaults(
	defineProps<{
		hint: N8nChatHint;
		/** The caller's condition for the hint; it still never shows again once dismissed. */
		active: boolean;
		title: string;
		body: string;
		agentId?: string;
		side?: 'top' | 'right' | 'bottom' | 'left';
		align?: 'start' | 'center' | 'end';
		sideOffset?: number;
	}>(),
	{ agentId: undefined, side: 'bottom', align: 'start', sideOffset: undefined },
);

const i18n = useI18n();
const agentTelemetry = useAgentTelemetry();
const dismissed = useStorage(N8N_CHAT_HINT_DISMISSED_STORAGE_KEYS[props.hint]);

const open = computed(() => props.active && dismissed.value !== 'true');
const target = useTemplateRef('target');

// Track one view for each mount. The chip hint closes and opens again with the channel modal.
let viewTracked = false;
watch(
	open,
	(isOpen) => {
		if (!isOpen || viewTracked) return;
		viewTracked = true;
		agentTelemetry.trackViewedN8nChatHint({ hint: props.hint, agentId: props.agentId });
	},
	{ immediate: true },
);

// The hint can open while its target is off screen, so scroll the target into view.
// Watch the target too: a hint that is open at mount has no target until after setup.
watch(
	() => open.value && unrefElement(target),
	(el) => {
		if (el) el.scrollIntoView({ block: 'nearest' });
	},
	{ flush: 'post' },
);

// Only "Got it" dismisses. The popover's `update:open` is not wired: it reports focus
// moving anywhere else as a close, and pages autofocus inputs on load.
function dismiss() {
	if (!open.value) return;
	dismissed.value = 'true';
	agentTelemetry.trackDismissedN8nChatHint({ hint: props.hint, agentId: props.agentId });
}
</script>

<template>
	<N8nPopover
		:open="open"
		:side="props.side"
		:align="props.align"
		:side-offset="props.sideOffset"
		hide-when-detached
		show-arrow
		:enable-scrolling="false"
		suppress-auto-focus
		width="calc(var(--spacing--5xl) + var(--spacing--3xl))"
	>
		<template #trigger>
			<Slot ref="target"><slot /></Slot>
		</template>
		<template #content>
			<div :class="$style.hint" :data-test-id="`n8n-chat-hint-${props.hint}`">
				<N8nText bold size="medium" color="text-dark">{{ props.title }}</N8nText>
				<N8nText size="small" color="text-base">{{ props.body }}</N8nText>
				<N8nButton
					size="small"
					variant="outline"
					:label="i18n.baseText('agents.n8nChatHint.gotIt')"
					:data-test-id="`n8n-chat-hint-${props.hint}-got-it`"
					@click="dismiss"
				/>
			</div>
		</template>
	</N8nPopover>
</template>

<style lang="scss" module>
.hint {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm);

	button {
		margin-top: var(--spacing--3xs);
	}
}
</style>
