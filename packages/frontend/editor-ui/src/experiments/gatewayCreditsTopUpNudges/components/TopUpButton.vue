<script setup lang="ts">
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const { size = 'small' } = defineProps<{ size?: 'small' | 'medium' }>();

const i18n = useI18n();
</script>

<template>
	<!-- A button that looks like a link: it starts the top-up flow and opens no page. -->
	<button type="button" :class="$style.topUp">
		<N8nText :size="size">{{ i18n.baseText('aiGateway.topUpNudge.topUp') }}</N8nText>
	</button>
</template>

<style lang="scss" module>
.topUp {
	padding: 0;
	border: none;
	background: none;
	color: var(--color--text);
	text-decoration: underline;
	cursor: pointer;

	&:hover {
		color: var(--color--primary);
	}
}
</style>
