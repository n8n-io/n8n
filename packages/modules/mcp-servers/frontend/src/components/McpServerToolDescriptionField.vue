<script setup lang="ts">
import { MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH } from '@n8n/api-types';
import { N8nInput, N8nInputLabel, N8nSpinner, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import McpServerToolGenerateButton from './McpServerToolGenerateButton.vue';

// Shared tool description textarea with hint or empty warning, spinner, and AI Generate action.
const props = withDefaults(
	defineProps<{
		disabled?: boolean;
		generating?: boolean;
		canGenerate?: boolean;
		/** Show a warning instead of the hint when the description is empty. */
		warnWhenEmpty?: boolean;
		label?: string;
		hideHint?: boolean;
		testIdPrefix: string;
	}>(),
	{
		label: undefined,
		hideHint: false,
		disabled: false,
		generating: false,
		canGenerate: false,
		warnWhenEmpty: false,
	},
);

const description = defineModel<string>({ required: true });

const emit = defineEmits<{
	generate: [];
}>();

const i18n = useI18n();
const showMissingWarning = computed(
	() => props.warnWhenEmpty && description.value.trim().length === 0,
);
</script>

<template>
	<div :class="$style.field">
		<N8nInputLabel
			:label="label ?? i18n.baseText('mcpServers.tools.row.description')"
			:bold="false"
			size="small"
		>
			<N8nInput
				v-model="description"
				type="textarea"
				:rows="3"
				:disabled="generating || disabled"
				:maxlength="MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH"
				:class="$style.resizable"
				:data-test-id="`${testIdPrefix}-description-input`"
			>
				<template v-if="generating" #suffix>
					<N8nSpinner
						size="small"
						:class="$style.textareaSpinner"
						:data-test-id="`${testIdPrefix}-generating-description`"
					/>
				</template>
			</N8nInput>
		</N8nInputLabel>
		<div :class="$style.fieldFooter">
			<N8nText v-if="showMissingWarning" tag="p" size="small" color="warning">
				{{ i18n.baseText('mcpServers.tools.row.missingDescription') }}
			</N8nText>
			<N8nText v-else-if="!hideHint" tag="p" size="small" color="text-light">
				{{ i18n.baseText('mcpServers.tools.row.descriptionHint') }}
			</N8nText>
			<McpServerToolGenerateButton
				v-if="canGenerate"
				:class="$style.generate"
				:disabled="generating || disabled"
				:test-id="`${testIdPrefix}-generate-description`"
				@click="emit('generate')"
			/>
		</div>
	</div>
</template>

<style lang="scss" module>
.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.fieldFooter {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

.generate {
	margin-inline-start: auto;
}

.textareaSpinner {
	margin-block-start: var(--spacing--xs);
	margin-inline-end: var(--spacing--xs);
}

.resizable :global(textarea) {
	resize: vertical;
}
</style>
