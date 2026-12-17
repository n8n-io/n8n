<script setup lang="ts">
import type { PutInstanceExecutionLimitDto } from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nAlertDialog,
	N8nButton,
	N8nPreviewBadge,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
} from '@n8n/design-system';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import LimitPolicyForm from '../components/LimitPolicyForm.vue';
import { useExecutionLimitsAccess } from '../composables/useExecutionLimitsAccess';
import { EXECUTION_LIMITS_VIEW } from '../execution-limits.constants';
import InstancePolicyBadge from './InstancePolicyBadge.vue';
import { useInstanceLimitStore } from './instance-limit.store';

const i18n = useI18n();
const router = useRouter();
const toast = useToast();
const store = useInstanceLimitStore();
const settingsStore = useSettingsStore();
const documentTitle = useDocumentTitle({ releaseChannel: settingsStore.settings.releaseChannel });
const { canUpdateExecutionLimits } = useExecutionLimitsAccess();

const formKey = ref(0);
const isRemoveOpen = ref(false);
const isRemoving = ref(false);

const hasSavedLimit = computed(() => typeof store.instanceLimit?.maxExecutions === 'number');

function savedMessageKey(previous: number | null, next: number | null): BaseTextKey {
	if (previous === next) return 'executionLimits.instancePolicy.save.saved';
	if (next === null) return 'executionLimits.instancePolicy.save.limitRemoved';
	return previous === null
		? 'executionLimits.instancePolicy.save.limitSet'
		: 'executionLimits.instancePolicy.save.limitUpdated';
}

async function persistInstanceLimit(
	limit: PutInstanceExecutionLimitDto,
	successKey: BaseTextKey,
): Promise<boolean> {
	try {
		await store.updateInstanceLimit(limit);
	} catch (error) {
		toast.showError(error, i18n.baseText('executionLimits.instancePolicy.save.error'));
		return false;
	}
	toast.showMessage({ type: 'success', title: i18n.baseText(successKey) });
	return true;
}

async function saveInstanceLimit({ periodUnit, maxExecutions }: PutInstanceExecutionLimitDto) {
	const previous = store.instanceLimit?.maxExecutions ?? null;
	await persistInstanceLimit(
		{ periodUnit, maxExecutions },
		savedMessageKey(previous, maxExecutions),
	);
}

async function removeInstanceLimits() {
	if (!store.instanceLimit) return;
	isRemoving.value = true;
	const isRemoved = await persistInstanceLimit(
		{ periodUnit: store.instanceLimit.periodUnit, maxExecutions: null },
		'executionLimits.instancePolicy.remove.success',
	);
	if (isRemoved) formKey.value++;
	isRemoving.value = false;
	isRemoveOpen.value = false;
}

onMounted(async () => {
	documentTitle.set(i18n.baseText('executionLimits.instancePolicy.title'));
	try {
		await store.fetchInstanceLimit();
	} catch (error) {
		toast.showError(error, i18n.baseText('executionLimits.instancePolicy.loadError'));
	}
});
</script>

<template>
	<N8nSettingsLayout
		show-back
		:back-label="i18n.baseText('executionLimits.page.title')"
		:class="$style.layout"
		@back="router.push({ name: EXECUTION_LIMITS_VIEW })"
	>
		<div :class="$style.headerRow">
			<N8nSettingsPageHeader
				:title="i18n.baseText('executionLimits.instancePolicy.title')"
				:description="i18n.baseText('executionLimits.instancePolicy.description')"
				:show-docs-link="false"
				:class="$style.header"
			>
				<template #titleTrailing>
					<InstancePolicyBadge />
					<N8nPreviewBadge size="xsmall" data-test-id="instance-policy-preview-badge" />
				</template>
			</N8nSettingsPageHeader>
			<N8nButton
				v-if="hasSavedLimit && canUpdateExecutionLimits"
				variant="outline"
				size="medium"
				icon="trash-2"
				:label="i18n.baseText('executionLimits.instancePolicy.remove')"
				data-test-id="instance-policy-remove"
				@click="isRemoveOpen = true"
			/>
		</div>
		<LimitPolicyForm
			v-if="store.instanceLimit"
			:key="formKey"
			:value="store.instanceLimit"
			:submit="saveInstanceLimit"
			:disabled="!canUpdateExecutionLimits"
		/>
		<N8nAlertDialog
			:open="isRemoveOpen"
			:title="i18n.baseText('executionLimits.instancePolicy.remove.title')"
			:description="i18n.baseText('executionLimits.instancePolicy.remove.description')"
			:action-label="i18n.baseText('executionLimits.instancePolicy.remove')"
			:cancel-label="i18n.baseText('generic.cancel')"
			action-variant="destructive"
			:loading="isRemoving"
			data-test-id="instance-policy-remove-confirm"
			@action="removeInstanceLimits"
			@update:open="isRemoveOpen = $event"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.headerRow {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--sm);
	width: 100%;
}

.header {
	flex: 1 1 auto;
	min-width: 0;
}

.layout .headerRow + * {
	margin-block-start: var(--spacing--2xl);
}
</style>
