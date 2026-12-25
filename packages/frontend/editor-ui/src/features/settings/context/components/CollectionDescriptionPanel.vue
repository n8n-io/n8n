<script setup lang="ts">
import { KNOWLEDGE_COLLECTION_DESCRIPTION_MAX_LENGTH } from '@n8n/api-types';
import { N8nInput, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { ref, useTemplateRef, watch } from 'vue';

import AgentPanel from '@/features/agents/components/AgentPanel.vue';

/**
 * The description of a collection, in a text box that is always open. The text box saves when the
 * user leaves it, and Cmd or Ctrl+Enter leaves it. Esc drops the changes. A user who cannot change
 * the collection reads the description as text. The component emits `update:modelValue` once for
 * each saved edit, and never for an empty or unchanged text.
 */
const props = defineProps<{
	modelValue: string;
	canEdit: boolean;
	disabled?: boolean;
}>();

const emit = defineEmits<{
	'update:modelValue': [value: string];
}>();

const i18n = useI18n();
const input = useTemplateRef('input');
const draft = ref(props.modelValue);

watch(
	() => props.modelValue,
	(value) => {
		draft.value = value;
	},
);

function onBlur() {
	const trimmed = draft.value.trim();
	if (!trimmed || trimmed === props.modelValue) {
		draft.value = props.modelValue;
		return;
	}

	draft.value = trimmed;
	emit('update:modelValue', trimmed);
}

// Some browsers send this key code, without `isComposing`, while an IME keyboard composes a word.
const IME_COMPOSITION_KEYCODE = 229;

function onKeydown(event: KeyboardEvent) {
	// Make sure the Esc or Enter that confirms or drops a word of an IME keyboard does not cancel
	// or save. For the IME composing event, there is no `event.code` yet, so we keep the
	// deprecated keyCode check for now.
	const isImeComposing = event.isComposing || event.keyCode === IME_COMPOSITION_KEYCODE;
	if (isImeComposing) {
		return;
	}

	if (event.key === 'Escape') {
		event.stopPropagation();
		draft.value = props.modelValue;
		input.value?.blur();
		return;
	}

	if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
		event.preventDefault();
		input.value?.blur();
	}
}

// Put the saved text back, for example after a failed save.
function cancel() {
	draft.value = props.modelValue;
}

defineExpose({ cancel });
</script>

<template>
	<AgentPanel
		v-if="canEdit || modelValue"
		:header="i18n.baseText('settings.context.collections.modal.description.label')"
		:description="i18n.baseText('settings.context.collections.modal.description.hint')"
	>
		<template v-if="canEdit">
			<N8nInput
				ref="input"
				v-model="draft"
				type="textarea"
				:autosize="{ minRows: 3, maxRows: 10 }"
				:maxlength="KNOWLEDGE_COLLECTION_DESCRIPTION_MAX_LENGTH"
				:disabled="disabled"
				:placeholder="
					i18n.baseText('settings.context.collections.collection.descriptionPlaceholder')
				"
				:aria-label="i18n.baseText('settings.context.collections.modal.description.label')"
				data-test-id="collection-description-input"
				@blur="onBlur"
				@keydown="onKeydown"
			/>
			<N8nText
				step="2xs"
				color="text-light"
				:class="$style.counter"
				data-test-id="collection-description-counter"
			>
				{{ draft.length }} / {{ KNOWLEDGE_COLLECTION_DESCRIPTION_MAX_LENGTH }}
			</N8nText>
		</template>
		<N8nText
			v-else
			color="text-dark"
			:class="$style.readonly"
			data-test-id="collection-description-text"
		>
			{{ modelValue }}
		</N8nText>
	</AgentPanel>
</template>

<style lang="scss" module>
// Keep every digit at one width, so the counter does not move while the user types.
.counter {
	display: block;
	margin-top: var(--spacing--4xs);
	text-align: end;
	font-variant-numeric: tabular-nums;
}

// Keep the line breaks and the spaces of the saved text.
.readonly {
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
</style>
