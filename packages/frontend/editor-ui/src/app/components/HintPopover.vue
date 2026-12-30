<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue';
import { vOnClickOutside } from '@vueuse/components';
import { unrefElement } from '@vueuse/core';
import { Slot } from 'reka-ui';
import { N8nButton, N8nPopover, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useStorage } from '@n8n/composables/useStorage';

/** A one-time hint anchored to its slot. */
const props = withDefaults(
	defineProps<{
		/** localStorage key that remembers the dismissal. */
		storageKey: string;
		/** The caller's condition for the hint; it still never shows again once dismissed. */
		active: boolean;
		dismissOnClickOutside?: boolean;
		title: string;
		body: string;
		testId: string;
		side?: 'top' | 'right' | 'bottom' | 'left';
		align?: 'start' | 'center' | 'end';
		sideOffset?: number;
	}>(),
	{ side: 'bottom', align: 'start', sideOffset: undefined },
);

const emit = defineEmits<{ viewed: []; dismissed: [] }>();

const i18n = useI18n();
const dismissed = useStorage(props.storageKey);

const open = computed(() => props.active && dismissed.value !== 'true');
const target = useTemplateRef('target');

// Emit one view for each mount. The chip hint closes and opens again with the channel modal.
let viewEmitted = false;
watch(
	open,
	(isOpen) => {
		if (!isOpen || viewEmitted) return;
		viewEmitted = true;
		emit('viewed');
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

// Do not use the popover's update:open event. Page autofocus can also close the popover.
function onClickOutside() {
	if (props.dismissOnClickOutside) dismiss();
}

function dismiss() {
	if (!open.value) return;
	dismissed.value = 'true';
	emit('dismissed');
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
			<div v-on-click-outside="onClickOutside" :class="$style.hint" :data-test-id="props.testId">
				<N8nText bold size="medium" color="text-dark">{{ props.title }}</N8nText>
				<N8nText size="small" color="text-base">{{ props.body }}</N8nText>
				<N8nButton
					size="small"
					variant="outline"
					:label="i18n.baseText('generic.gotIt')"
					:data-test-id="`${props.testId}-got-it`"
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
