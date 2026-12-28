<script setup lang="ts">
import { useClipboard } from '@n8n/composables/useClipboard';
import { N8nButton, N8nInput, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const { value, label } = defineProps<{
	value: string;
	label: string;
}>();

const emit = defineEmits<{
	copy: [value: string];
}>();

const { copy, copied } = useClipboard();
const i18n = useI18n();

async function onCopy() {
	await copy(value);
	emit('copy', value);
}
</script>

<template>
	<div :class="$style.field">
		<N8nTooltip as-child :content="value">
			<div :class="$style.inputWrapper">
				<N8nInput :model-value="value" type="text" readonly :aria-label="label" />
			</div>
		</N8nTooltip>
		<div :class="$style.copyButtonWrapper">
			<N8nTooltip
				:content="copied ? i18n.baseText('generic.copied') : i18n.baseText('generic.copy')"
				placement="bottom"
			>
				<N8nButton
					variant="outline"
					icon-only
					:icon="copied ? 'check' : 'copy'"
					:aria-label="copied ? i18n.baseText('generic.copied') : i18n.baseText('generic.copy')"
					data-test-id="mcp-server-copy-field-button"
					@click="onCopy"
				/>
			</N8nTooltip>
		</div>
	</div>
</template>

<style module lang="scss">
.field {
	display: flex;
	align-items: stretch;
	border: var(--border);
	border-radius: var(--radius);
	overflow: hidden;

	button {
		height: auto;
		border-radius: 0;
	}

	:global(.n8n-input) {
		flex: 1;
		align-items: center;

		input {
			font-size: var(--font-size--2xs);
			border: none;
			color: var(--color--text);
			min-height: var(--spacing--md);
			height: var(--spacing--md);
		}
	}
}

.inputWrapper {
	flex: 1;
	min-width: 0;
	display: flex;
	align-items: center;

	:global(.n8n-input__wrapper) {
		--input--border--shadow: 0 0 0 0 transparent;
		--input--border--shadow--hover: 0 0 0 0 transparent;
		--input--border--shadow--focus: 0 0 0 0 transparent;

		&:focus-within {
			outline: none;
		}
	}
}

.copyButtonWrapper {
	display: flex;
	align-items: stretch;
	border-left: var(--border);

	> span {
		display: flex;
	}
}
</style>
