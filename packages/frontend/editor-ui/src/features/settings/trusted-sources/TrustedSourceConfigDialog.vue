<script lang="ts" setup>
import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import { N8nButton, N8nDialog, N8nDialogBody, N8nDialogFooter, N8nText } from '@n8n/design-system';

import type { TrustedSource } from './trusted-sources.types';

const props = defineProps<{ source: TrustedSource }>();
const emit = defineEmits<{ close: [] }>();

const i18n = useI18n();

// The API blanks every secret, so the document is safe to show as it is.
const configJson = computed(() => JSON.stringify(props.source.config, null, 2));
</script>

<template>
	<N8nDialog
		open
		size="large"
		:header="i18n.baseText('settings.trustedSources.config.title')"
		data-test-id="trusted-source-config-dialog"
		@update:open="!$event && emit('close')"
	>
		<N8nDialogBody>
			<div :class="$style.body">
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('settings.trustedSources.config.description') }}
				</N8nText>
				<pre :class="$style.code" data-test-id="trusted-source-config-json">{{ configJson }}</pre>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="outline"
				data-test-id="trusted-source-config-close"
				@click="emit('close')"
			>
				{{ i18n.baseText('generic.close') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.code {
	margin: 0;
	padding: var(--spacing--sm);
	max-height: 60vh;
	overflow: auto;
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--color--background--light-2);
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--2xs);
	white-space: pre;
}
</style>
