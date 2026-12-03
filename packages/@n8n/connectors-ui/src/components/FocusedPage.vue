<script setup lang="ts">
import { N8nIcon, N8nText } from '@n8n/design-system';

import { t } from '@/i18n';
</script>

<template>
	<div :class="$style.page">
		<div :class="$style.card">
			<div :class="$style.brand">
				<N8nIcon icon="plug" size="xlarge" color="primary" />
				<N8nText bold size="large">{{ t('app.name') }}</N8nText>
			</div>
			<slot />
		</div>
	</div>
</template>

<style module>
.page {
	display: flex;
	align-items: center;
	justify-content: center;
	min-height: 100%;
	padding: var(--spacing--lg);
}

.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	width: 100%;
	max-width: 560px;
	padding: var(--spacing--xl);
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);
	box-shadow: var(--shadow--sm);
}

.brand {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>
