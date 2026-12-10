<script lang="ts" setup>
import { SESSION_TIMELINE_FIX_ERRORS_KEY } from '@/features/agents/components/agentChatInjectionKeys';
import { N8nButton } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { inject } from 'vue';

const i18n = useI18n();
const fixErrors = inject(SESSION_TIMELINE_FIX_ERRORS_KEY, undefined);
</script>

<template>
	<N8nButton
		v-if="fixErrors?.isAvailable.value"
		variant="outline"
		size="small"
		icon="sparkles"
		:label="i18n.baseText('agents.builder.preview.fixWithAssistant')"
		@click="fixErrors?.fixErrors()"
	/>
</template>
