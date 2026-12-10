<script setup lang="ts">
import type { SecurityRuleSeverity } from '@n8n/api-types';
import { N8nBadge } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import {
	SEVERITY_BADGE_VARIANTS,
	SEVERITY_LABEL_KEYS,
} from '@/features/settings/securityCenter/securityCenterLabels';

defineOptions({ name: 'SeverityTag' });

defineProps<{
	severity: SecurityRuleSeverity;
}>();

const i18n = useI18n();
</script>

<template>
	<N8nBadge :variant="SEVERITY_BADGE_VARIANTS[severity]" data-test-id="security-rule-severity-tag">
		{{ i18n.baseText(SEVERITY_LABEL_KEYS[severity]) }}
	</N8nBadge>
</template>
