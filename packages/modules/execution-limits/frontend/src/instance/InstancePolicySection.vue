<script setup lang="ts">
import { useToast } from '@n8n/composables/useToast';
import { N8nSettingsRowGroup, N8nSettingsSection } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { onMounted } from 'vue';
import { useRouter } from 'vue-router';

import LimitPolicyCard from '../components/LimitPolicyCard.vue';
import { EXECUTION_LIMITS_INSTANCE_VIEW } from '../execution-limits.constants';
import InstancePolicyBadge from './InstancePolicyBadge.vue';
import { useInstanceLimitStore } from './instance-limit.store';

const i18n = useI18n();
const router = useRouter();
const toast = useToast();
const store = useInstanceLimitStore();

onMounted(async () => {
	try {
		await store.fetchInstanceLimit();
	} catch (error) {
		toast.showError(error, i18n.baseText('executionLimits.instancePolicy.loadError'));
	}
});
</script>

<template>
	<N8nSettingsSection :title="i18n.baseText('executionLimits.page.global')">
		<N8nSettingsRowGroup>
			<LimitPolicyCard
				v-if="store.instanceLimit"
				:title="i18n.baseText('executionLimits.instancePolicy.title')"
				:description="i18n.baseText('executionLimits.instancePolicy.description')"
				icon="globe"
				icon-background="var(--color--primary--tint-3)"
				:period-unit="store.instanceLimit.periodUnit"
				:max-executions="store.instanceLimit.maxExecutions"
				@select="router.push({ name: EXECUTION_LIMITS_INSTANCE_VIEW })"
			>
				<template #badge>
					<InstancePolicyBadge />
				</template>
			</LimitPolicyCard>
		</N8nSettingsRowGroup>
	</N8nSettingsSection>
</template>
