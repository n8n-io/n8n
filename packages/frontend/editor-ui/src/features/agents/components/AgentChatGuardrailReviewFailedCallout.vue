<script setup lang="ts">
import { N8nCallout } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import type { GuardrailRouteFailureReason } from '@n8n/api-types';
import { computed } from 'vue';

const props = defineProps<{
	reason: GuardrailRouteFailureReason;
}>();

const i18n = useI18n();

const label = computed(() =>
	i18n.baseText('agents.chat.guardrailReviewFailed.label', {
		interpolate: {
			reason: i18n.baseText(
				`agents.chat.guardrailReviewFailed.reason.${props.reason}` as BaseTextKey,
			),
		},
	}),
);
</script>

<template>
	<N8nCallout
		theme="warning"
		icon="triangle-alert"
		data-testid="agent-chat-guardrail-review-failed"
		:data-reason="reason"
	>
		{{ label }}
	</N8nCallout>
</template>
