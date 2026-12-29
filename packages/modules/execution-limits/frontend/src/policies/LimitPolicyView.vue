<script setup lang="ts">
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nCallout,
	N8nEmptyState,
	N8nLink,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nTabs,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import type { LimitDraft } from '../components/LimitFields.vue';
import LimitPolicyForm from '../components/LimitPolicyForm.vue';
import { useExecutionLimitsAccess } from '../composables/useExecutionLimitsAccess';
import { EXECUTION_LIMITS_VIEW } from '../execution-limits.constants';
import { useLimitPolicyStore } from './limit-policy.store';

type PolicyTab = 'limits' | 'assignments';

const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const toast = useToast();
const telemetry = useTelemetry();
const store = useLimitPolicyStore();
const settingsStore = useSettingsStore();
const documentTitle = useDocumentTitle({ releaseChannel: settingsStore.settings.releaseChannel });
const { canUpdateExecutionLimits } = useExecutionLimitsAccess();

const policyId = computed(() => String(route.params.policyId));
const isNotFound = ref(false);
const errors = ref<Partial<Record<keyof LimitDraft, string>>>({});

const limit = computed<LimitDraft | null>(() =>
	store.currentPolicy
		? {
				periodUnit: store.currentPolicy.periodUnit,
				maxExecutions: store.currentPolicy.maxExecutions,
			}
		: null,
);

const activeTab = computed<PolicyTab>({
	get: () => (route.query.tab === 'assignments' ? 'assignments' : 'limits'),
	set: (value) => {
		void router.replace({
			query: { ...route.query, tab: value === 'limits' ? undefined : value },
		});
	},
});

const tabs = computed(() => [
	{ value: 'limits' as const, label: i18n.baseText('executionLimits.policy.tabs.limits') },
]);

const isUnassigned = computed(
	() => store.currentPolicy?.projectCount === 0 && store.currentPolicy.scopes.length === 0,
);

function hasResponseStatus(error: unknown, ...statuses: number[]) {
	return error instanceof ResponseError && statuses.includes(error.httpStatusCode ?? 0);
}

async function saveLimits({ periodUnit, maxExecutions }: LimitDraft) {
	errors.value = {};
	try {
		await store.updatePolicy(policyId.value, { periodUnit, maxExecutions });
	} catch (error) {
		if (hasResponseStatus(error, 400)) {
			errors.value = { maxExecutions: i18n.baseText('executionLimits.policy.aboveInstanceLimit') };
			telemetry.track(TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAW_EXECUTION_LIMIT_POLICY_ERROR, {
				error: 'above_instance_limit',
				action: 'updated',
			});
			return;
		}
		toast.showError(error, i18n.baseText('executionLimits.policy.save.error'));
		return;
	}
	toast.showMessage({
		type: 'success',
		title: i18n.baseText('executionLimits.policy.save.success'),
	});
}

watch(
	policyId,
	async (id) => {
		isNotFound.value = false;
		errors.value = {};
		try {
			await store.fetchPolicy(id);
		} catch (error) {
			if (id !== policyId.value) return;
			if (hasResponseStatus(error, 400, 404)) {
				isNotFound.value = true;
				return;
			}
			toast.showError(error, i18n.baseText('executionLimits.policy.loadError'));
			return;
		}
		if (id === policyId.value && store.currentPolicy) documentTitle.set(store.currentPolicy.name);
	},
	{ immediate: true },
);
</script>

<template>
	<N8nSettingsLayout
		show-back
		:back-label="i18n.baseText('executionLimits.page.title')"
		@back="router.push({ name: EXECUTION_LIMITS_VIEW })"
	>
		<N8nEmptyState
			v-if="isNotFound"
			:icon="{ type: 'icon', value: 'folder' }"
			:heading="i18n.baseText('executionLimits.policy.notFound.heading')"
			:button-text="i18n.baseText('executionLimits.policy.notFound.link')"
			@click:button="router.push({ name: EXECUTION_LIMITS_VIEW })"
		/>
		<div v-else-if="store.currentPolicy" :class="$style.page">
			<N8nSettingsPageHeader
				:title="store.currentPolicy.name"
				:description="store.currentPolicy.description ?? undefined"
				:show-docs-link="false"
			/>
			<N8nTabs v-model="activeTab" :options="tabs" />
			<template v-if="activeTab === 'limits'">
				<N8nCallout v-if="isUnassigned" theme="warning" data-test-id="limit-policy-unassigned">
					{{ i18n.baseText('executionLimits.policy.unassigned') }}
					<template #trailingContent>
						<N8nLink size="small" @click="activeTab = 'assignments'">
							{{ i18n.baseText('executionLimits.policy.unassigned.assign') }}
						</N8nLink>
					</template>
				</N8nCallout>
				<LimitPolicyForm
					v-if="limit"
					:value="limit"
					:submit="saveLimits"
					:errors="errors"
					:disabled="!canUpdateExecutionLimits"
				/>
			</template>
		</div>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.page {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
}
</style>
