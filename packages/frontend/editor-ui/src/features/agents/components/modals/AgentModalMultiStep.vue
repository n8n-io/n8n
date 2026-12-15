<script setup lang="ts">
import type { SlotAgentModalMultiStepProps } from '@n8n/frontend-module-sdk';
import { computed, nextTick, provide, ref, watch } from 'vue';

import AgentPersonalisationIcon from '@/features/agents/components/AgentPersonalisationIcon.vue';
import { TOOL_ICON_AVATAR_RENDERER_KEY } from '@/features/shared/toolsConnection/types';

import AgentModal from './AgentModal.vue';

// The module SDK type keeps the `agent-modal-multi-step` slot contract in sync with this component.
const props = withDefaults(defineProps<SlotAgentModalMultiStepProps>(), {
	editableTitle: false,
	titlePlaceholder: '',
	titleMaxLength: 128,
	titleError: '',
	showBack: false,
	showFooter: undefined,
	showCancel: true,
	cancelLabel: undefined,
	headerDivider: false,
	headerDividerTone: 'default',
	bodyFlush: false,
	bodyScrollable: undefined,
	fixedSize: false,
	stableHeight: false,
	busy: false,
	size: '2xlarge',
	stacked: false,
	trapFocus: true,
	disableOutsidePointerEvents: true,
});

provide(TOOL_ICON_AVATAR_RENDERER_KEY, AgentPersonalisationIcon);

const emit = defineEmits<{
	'update:open': [value: boolean];
	'update:title': [value: string];
	back: [];
	interactOutside: [event: Event];
}>();

const isPickerStep = computed(() => props.step === 'select' || props.step === 'list');
const stepChanged = ref(false);
watch(
	() => props.step,
	async () => {
		stepChanged.value = false;
		await nextTick();
		stepChanged.value = true;
	},
);
</script>

<template>
	<AgentModal
		:open="open"
		:title="title"
		:editable-title="editableTitle"
		:title-placeholder="titlePlaceholder"
		:title-max-length="titleMaxLength"
		:title-error="titleError"
		:show-back="showBack"
		:show-footer="showFooter"
		:show-cancel="showCancel"
		:cancel-label="cancelLabel"
		:header-divider="headerDivider"
		:header-divider-tone="headerDividerTone"
		:body-scrollable="bodyScrollable ?? !isPickerStep"
		:body-flush="bodyFlush"
		:fixed-size="fixedSize"
		:stable-height="stableHeight"
		:busy="busy"
		:size="size"
		:stacked="stacked"
		:trap-focus="trapFocus"
		:disable-outside-pointer-events="disableOutsidePointerEvents"
		@interact-outside="emit('interactOutside', $event)"
		@update:open="emit('update:open', $event)"
		@update:title="emit('update:title', $event)"
		@back="emit('back')"
	>
		<template v-if="$slots.titlePrefix" #titlePrefix>
			<slot name="titlePrefix" />
		</template>
		<template v-if="$slots.sidePanel" #sidePanel>
			<slot name="sidePanel" />
		</template>
		<template v-if="$slots.titleSuffix" #titleSuffix>
			<slot name="titleSuffix" />
		</template>
		<template #headerActions>
			<slot name="headerActions" />
		</template>

		<div :class="[$style.step, stepChanged && $style.stepChanged]" :data-step="step">
			<slot />
		</div>

		<template v-if="$slots.footerLeft" #footerLeft>
			<slot name="footerLeft" />
		</template>
		<template v-if="$slots.footerBeforeCancel" #footerBeforeCancel>
			<slot name="footerBeforeCancel" />
		</template>
		<template v-if="$slots.footerActions" #footerActions>
			<slot name="footerActions" />
		</template>
		<template v-if="$slots.footer" #footer>
			<slot name="footer" />
		</template>
	</AgentModal>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/motion';

.step {
	min-height: 0;

	&[data-step='select'],
	&[data-step='list'] {
		min-height: min(60dvh, calc(var(--height--5xl) * 5));
	}
}

.stepChanged {
	--animation--fade-in--duration: var(--duration--snappy);
	--animation--fade-in--translate: var(--spacing--2xs);

	@include motion.fade-in;
}
</style>
