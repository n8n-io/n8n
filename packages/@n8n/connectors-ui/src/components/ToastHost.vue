<script setup lang="ts">
import { N8nCallout, N8nIconButton, N8nText } from '@n8n/design-system';

import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';

const { toasts, dismiss } = useToast();
</script>

<template>
	<div :class="$style.host" aria-live="polite">
		<N8nCallout
			v-for="toast in toasts"
			:key="toast.id"
			:theme="toast.theme"
			:class="$style.toast"
			data-test-id="toast"
		>
			<div :class="$style.body">
				<N8nText bold size="small">{{ toast.title }}</N8nText>
				<N8nText v-if="toast.message" size="small">{{ toast.message }}</N8nText>
			</div>
			<template #trailingContent>
				<N8nIconButton
					icon="x"
					variant="ghost"
					size="small"
					:aria-label="t('generic.dismiss')"
					@click="dismiss(toast.id)"
				/>
			</template>
		</N8nCallout>
	</div>
</template>

<style module>
.host {
	position: fixed;
	right: var(--spacing--lg);
	bottom: var(--spacing--lg);
	z-index: 3000;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	width: 380px;
	max-width: calc(100vw - 2 * var(--spacing--lg));
}

.toast {
	box-shadow: var(--shadow--md);
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	word-break: break-word;
}
</style>
