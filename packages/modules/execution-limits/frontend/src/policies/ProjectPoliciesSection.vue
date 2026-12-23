<script setup lang="ts">
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nSettingsRowGroup, N8nSettingsSection, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { onMounted, ref } from 'vue';

import LimitPolicyCard from '../components/LimitPolicyCard.vue';
import LimitPolicyIcon from '../components/LimitPolicyIcon.vue';
import { useLimitPolicyStore } from './limit-policy.store';

const i18n = useI18n();
const toast = useToast();
const telemetry = useTelemetry();
const store = useLimitPolicyStore();

const isLoadingMore = ref(false);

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
</script>

<template>
	<N8nSettingsSection
		:title="i18n.baseText('executionLimits.policies.title')"
		:description="i18n.baseText('executionLimits.policies.description')"
	>
		<div
			v-if="store.policies?.length === 0"
			:class="$style.empty"
			data-test-id="limit-policies-empty"
		>
			<LimitPolicyIcon
				icon="folder"
				:clickable="false"
				background="var(--background--subtle)"
				:class="$style.emptyIcon"
			/>
			<N8nText bold step="sm" color="text-dark">
				{{ i18n.baseText('executionLimits.policies.empty.heading') }}
			</N8nText>
			<N8nText step="2xs" color="text-light">
				{{ i18n.baseText('executionLimits.policies.empty.description') }}
			</N8nText>
		</div>
		<N8nSettingsRowGroup v-else-if="store.policies?.length">
			<LimitPolicyCard
				v-for="policy in store.policies"
				:key="policy.id"
				:title="policy.name"
				icon="folder"
				:clickable="false"
				:period-unit="policy.periodUnit"
				:max-executions="policy.maxExecutions"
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
	</N8nSettingsSection>
</template>

<style module lang="scss">
.empty {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--4xs);
	padding: var(--spacing--xl) var(--spacing--md);
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);
	text-align: center;
}

.emptyIcon {
	margin-bottom: var(--spacing--2xs);
	border-radius: var(--radius);
}
</style>
