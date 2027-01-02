<script setup lang="ts">
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nActionDropdown,
	N8nAlertDialog,
	N8nCallout,
	N8nEmptyState,
	N8nIconButton,
	N8nLink,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nTabs,
	type ActionDropdownItem,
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
import { EXECUTION_LIMITS_POLICY_VIEW, EXECUTION_LIMITS_VIEW } from '../execution-limits.constants';
import LimitPolicyNameDialog from './LimitPolicyNameDialog.vue';
import { useLimitPolicyStore } from './limit-policy.store';

type PolicyTab = 'limits' | 'assignments';
type PolicyMenuAction = 'edit' | 'duplicate' | 'delete';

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

const isEditOpen = ref(false);
const isDuplicateOpen = ref(false);
const isDeleteOpen = ref(false);
const isDeleting = ref(false);

const menuItems = computed<Array<ActionDropdownItem<PolicyMenuAction>>>(() => [
	{ id: 'edit', label: i18n.baseText('executionLimits.policy.menu.edit'), icon: 'pencil' },
	{ id: 'duplicate', label: i18n.baseText('executionLimits.policy.menu.duplicate'), icon: 'copy' },
	{
		id: 'delete',
		label: i18n.baseText('executionLimits.policy.menu.delete'),
		icon: 'trash-2',
		variant: 'destructive',
		divided: true,
		disabled: !isUnassigned.value,
		tooltip: isUnassigned.value
			? undefined
			: i18n.baseText('executionLimits.policy.menu.deleteInUse'),
	},
]);

const openDialog: Record<PolicyMenuAction, typeof isEditOpen> = {
	edit: isEditOpen,
	duplicate: isDuplicateOpen,
	delete: isDeleteOpen,
};

function onMenuSelect(action: PolicyMenuAction) {
	openDialog[action].value = true;
}

async function renamePolicy(name: string) {
	await store.updatePolicy(policyId.value, { name });
}

async function duplicatePolicy(name: string) {
	const copy = await store.duplicatePolicy(policyId.value, { name });
	await router.push({ name: EXECUTION_LIMITS_POLICY_VIEW, params: { policyId: copy.id } });
}

async function deletePolicy() {
	isDeleting.value = true;
	try {
		await store.deletePolicy(policyId.value);
		isDeleteOpen.value = false;
		await router.push({ name: EXECUTION_LIMITS_VIEW });
	} catch (error) {
		toast.showError(error, i18n.baseText('executionLimits.policy.delete.error'));
	} finally {
		isDeleting.value = false;
	}
}

async function saveLimits({ periodUnit, maxExecutions }: LimitDraft) {
	errors.value = {};
	try {
		await store.updatePolicy(policyId.value, { periodUnit, maxExecutions });
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('executionLimits.policy.save.success'),
		});
	} catch (error) {
		if (error instanceof ResponseError && error.httpStatusCode === 400) {
			errors.value = { maxExecutions: i18n.baseText('executionLimits.policy.aboveInstanceLimit') };
			telemetry.track(TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAW_EXECUTION_LIMIT_POLICY_ERROR, {
				error: 'above_instance_limit',
				action: 'updated',
			});
			return;
		}
		toast.showError(error, i18n.baseText('executionLimits.policy.save.error'));
	}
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
			if (error instanceof ResponseError && [400, 404].includes(error.httpStatusCode ?? 0)) {
				isNotFound.value = true;
				return;
			}
			toast.showError(error, i18n.baseText('executionLimits.policy.loadError'));
		}
	},
	{ immediate: true },
);

watch(
	() => store.currentPolicy?.name,
	(name) => {
		if (name) documentTitle.set(name);
	},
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
			>
				<template v-if="canUpdateExecutionLimits" #actions>
					<N8nActionDropdown
						:items="menuItems"
						icon-size="medium"
						placement="bottom-end"
						@select="onMenuSelect"
					>
						<template #activator>
							<N8nIconButton
								variant="outline"
								icon="ellipsis"
								icon-size="medium"
								:aria-label="i18n.baseText('executionLimits.policy.menu')"
							/>
						</template>
					</N8nActionDropdown>
				</template>
			</N8nSettingsPageHeader>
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
					:value="store.currentPolicy"
					:submit="saveLimits"
					:errors="errors"
					:disabled="!canUpdateExecutionLimits"
				/>
			</template>
			<LimitPolicyNameDialog
				v-model:open="isEditOpen"
				:title="i18n.baseText('executionLimits.policyName.edit.title')"
				:submit-label="i18n.baseText('generic.save')"
				:initial-name="store.currentPolicy.name"
				action="updated"
				:error-title="i18n.baseText('executionLimits.policy.edit.error')"
				:submit="renamePolicy"
			/>
			<LimitPolicyNameDialog
				v-model:open="isDuplicateOpen"
				:title="i18n.baseText('executionLimits.policyName.create.title')"
				:description="i18n.baseText('executionLimits.policyName.create.description')"
				:submit-label="i18n.baseText('executionLimits.policies.create')"
				:initial-name="
					i18n.baseText('executionLimits.policyName.copy', {
						interpolate: { name: store.currentPolicy.name },
					})
				"
				action="duplicated"
				:error-title="i18n.baseText('executionLimits.policy.duplicate.error')"
				:submit="duplicatePolicy"
			/>
			<N8nAlertDialog
				v-model:open="isDeleteOpen"
				:title="
					i18n.baseText('executionLimits.policy.delete.title', {
						interpolate: { name: store.currentPolicy.name },
					})
				"
				:description="i18n.baseText('executionLimits.policy.delete.description')"
				:action-label="i18n.baseText('executionLimits.policy.menu.delete')"
				:cancel-label="i18n.baseText('generic.cancel')"
				action-variant="destructive"
				:loading="isDeleting"
				data-test-id="limit-policy-delete-confirm"
				@action="deletePolicy"
			/>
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
