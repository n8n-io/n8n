<script setup lang="ts">
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nEmptyState,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import LimitPolicyCard from '../components/LimitPolicyCard.vue';
import { useExecutionLimitsAccess } from '../composables/useExecutionLimitsAccess';
import { EXECUTION_LIMITS_POLICY_VIEW } from '../execution-limits.constants';
import LimitPolicyNameDialog from './LimitPolicyNameDialog.vue';
import { useLimitPolicyStore } from './limit-policy.store';

const i18n = useI18n();
const toast = useToast();
const telemetry = useTelemetry();
const store = useLimitPolicyStore();
const router = useRouter();
const { canUpdateExecutionLimits } = useExecutionLimitsAccess();

const isLoadingMore = ref(false);
const isCreateOpen = ref(false);

onMounted(async () => {
	try {
		await store.fetchPolicies();
	} catch (error) {
		toast.showError(error, i18n.baseText('executionLimits.policies.loadError'));
		return;
	}
	telemetry.track(TELEMETRY_EVENT.EXECUTION_LIMITS.USER_OPENED_EXECUTION_LIMIT_POLICIES_PAGE, {
		policy_count: store.policies?.length ?? 0,
	});
});

async function loadMore() {
	isLoadingMore.value = true;
	try {
		await store.fetchMorePolicies();
	} catch (error) {
		toast.showError(error, i18n.baseText('executionLimits.policies.loadError'));
	} finally {
		isLoadingMore.value = false;
	}
}

async function createPolicy(name: string) {
	const policy = await store.createPolicy({ name, periodUnit: 'month', maxExecutions: null });
	await router.push({ name: EXECUTION_LIMITS_POLICY_VIEW, params: { policyId: policy.id } });
}
</script>

<template>
	<N8nSettingsSection :description="i18n.baseText('executionLimits.policies.description')">
		<template #title>
			<div :class="$style.title">
				<N8nText tag="h2" step="md" color="text-dark">
					{{ i18n.baseText('executionLimits.policies.title') }}
				</N8nText>
				<N8nButton
					v-if="canUpdateExecutionLimits"
					variant="outline"
					size="small"
					:label="i18n.baseText('executionLimits.policies.create')"
					icon="plus"
					data-test-id="limit-policies-create"
					@click="isCreateOpen = true"
				/>
			</div>
		</template>
		<N8nEmptyState
			v-if="store.policies?.length === 0"
			:icon="{ type: 'icon', value: 'folder' }"
			:heading="i18n.baseText('executionLimits.policies.empty.heading')"
			:description="i18n.baseText('executionLimits.policies.empty.description')"
			data-test-id="limit-policies-empty"
		/>
		<N8nSettingsRowGroup v-else-if="store.policies?.length">
			<LimitPolicyCard
				v-for="policy in store.policies"
				:key="policy.id"
				:title="policy.name"
				icon="folder"
				:period-unit="policy.periodUnit"
				:max-executions="policy.maxExecutions"
				:to="{ name: EXECUTION_LIMITS_POLICY_VIEW, params: { policyId: policy.id } }"
			>
				<template #details>
					{{
						i18n.baseText('executionLimits.policies.projectCount', {
							adjustToNumber: policy.projectCount,
							interpolate: { count: policy.projectCount },
						})
					}}
				</template>
			</LimitPolicyCard>
		</N8nSettingsRowGroup>
		<N8nButton
			v-if="store.nextCursor !== null"
			:label="i18n.baseText('executionLimits.policies.loadMore')"
			:loading="isLoadingMore"
			data-test-id="limit-policies-load-more"
			@click="loadMore"
		/>
		<LimitPolicyNameDialog
			v-model:open="isCreateOpen"
			:title="i18n.baseText('executionLimits.policyName.create.title')"
			:description="i18n.baseText('executionLimits.policyName.create.description')"
			:submit-label="i18n.baseText('executionLimits.policies.create')"
			initial-name=""
			action="created"
			:error-title="i18n.baseText('executionLimits.policy.create.error')"
			:submit="createPolicy"
		/>
	</N8nSettingsSection>
</template>

<style lang="scss" module>
.title {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}
</style>
