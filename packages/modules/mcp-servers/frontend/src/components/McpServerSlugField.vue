<script setup lang="ts">
import { MCP_SERVER_SLUG_MAX_LENGTH } from '@n8n/api-types';
import { N8nInput, N8nInputLabel, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useId, useTemplateRef } from 'vue';

import { useMcpServerUrl } from '../composables/useMcpServerUrl';

defineProps<{
	slug: string;
	finalSlug: string;
	slugError: string | null;
	slugCheckFailed: boolean;
	hintText: string;
	checkFailedText: string;
	inputId: string;
	testIdPrefix: string;
	disabled?: boolean;
}>();

const emit = defineEmits<{
	'update:slug': [value: string];
	submit: [];
}>();

const i18n = useI18n();
const { serverUrl } = useMcpServerUrl();
const helperId = useId();
const slugInput = useTemplateRef<{ focus: () => void }>('slugInput');

defineExpose({
	focus: () => slugInput.value?.focus(),
});
</script>

<template>
	<div :class="$style.root">
		<N8nInputLabel
			:label="i18n.baseText('mcpServers.create.url')"
			:bold="false"
			size="small"
			:input-name="inputId"
		>
			<N8nInput
				:id="inputId"
				ref="slugInput"
				:model-value="slug"
				:placeholder="i18n.baseText('mcpServers.create.url.placeholder')"
				:maxlength="MCP_SERVER_SLUG_MAX_LENGTH"
				:disabled="disabled"
				:aria-invalid="slugError ? 'true' : undefined"
				:aria-describedby="helperId"
				:data-test-id="`${testIdPrefix}-slug`"
				@update:model-value="emit('update:slug', $event)"
				@keydown.enter="emit('submit')"
			/>
		</N8nInputLabel>
		<code :class="$style.url" :data-test-id="`${testIdPrefix}-url`">
			{{ serverUrl(finalSlug || i18n.baseText('mcpServers.create.url.placeholder')) }}
		</code>
		<N8nText
			v-if="slugError"
			:id="helperId"
			size="small"
			color="danger"
			:class="$style.helper"
			:data-test-id="`${testIdPrefix}-slug-error`"
		>
			{{ slugError }}
		</N8nText>
		<N8nText
			v-else-if="slugCheckFailed"
			:id="helperId"
			size="small"
			color="text-light"
			:class="$style.helper"
			:data-test-id="`${testIdPrefix}-slug-unchecked`"
		>
			{{ checkFailedText }}
		</N8nText>
		<N8nText v-else :id="helperId" size="small" color="text-light" :class="$style.helper">
			{{ hintText }}
		</N8nText>
	</div>
</template>

<style lang="scss" module>
.root {
	display: flex;
	flex-direction: column;
}

.url {
	margin-top: var(--spacing--4xs);
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtle);
	word-break: break-all;
}

.helper {
	margin-top: var(--spacing--4xs);
	word-break: break-all;
}
</style>
