<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue';
import {
	N8nButton,
	N8nIconButton,
	N8nInput,
	N8nSelect2,
	N8nSettingsRow,
	N8nSwitch,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { WorkflowSettings } from 'n8n-workflow';
import WorkflowSettingsRowTitle from '@/features/workflows/components/WorkflowSettings/WorkflowSettingsRowTitle.vue';
import type { WorkflowSettingsRowLayout } from '@/features/workflows/components/WorkflowSettings/useWorkflowSettingsLayout';

type RedactionRule = WorkflowSettings.RedactionRule;

// The limits of the API. See `redactionRuleSchema` in `@n8n/api-types`.
const MAX_RULES = 50;
const MAX_VALUE_LENGTH = 200;

withDefaults(defineProps<{ disabled: boolean; layout?: WorkflowSettingsRowLayout }>(), {
	layout: 'horizontal',
});
const emit = defineEmits<{ 'validity-change': [hasErrors: boolean] }>();

const rules = defineModel<RedactionRule[]>({ default: () => [] });
const manual = defineModel<boolean>('manual', { default: false });

const i18n = useI18n();

const kindItems = computed(() => [
	{ value: 'fieldName', label: i18n.baseText('workflowSettings.redactionRules.kind.fieldName') },
	{ value: 'pattern', label: i18n.baseText('workflowSettings.redactionRules.kind.pattern') },
]);

// The same check as the API: the pattern compiles and does not match empty text.
function isInvalidPattern({ kind, value }: RedactionRule): boolean {
	if (kind !== 'pattern' || !value.trim()) return false;
	try {
		return new RegExp(value.trim()).test('');
	} catch {
		return true;
	}
}

const ruleErrors = computed(() => rules.value.map(isInvalidPattern));

watch(
	() => ruleErrors.value.some(Boolean),
	(hasErrors) => emit('validity-change', hasErrors),
	{ immediate: true },
);

onBeforeUnmount(() => emit('validity-change', false));

function updateRule(index: number, change: Partial<RedactionRule>) {
	rules.value = rules.value.map((rule, ruleIndex) =>
		ruleIndex === index ? { ...rule, ...change } : rule,
	);
}

function addRule() {
	rules.value = [...rules.value, { kind: 'fieldName', value: '' }];
}

function deleteRule(index: number) {
	rules.value = rules.value.filter((_, ruleIndex) => ruleIndex !== index);
}
</script>

<template>
	<!-- The rows are direct children of the parent row group, so the group draws their dividers. -->
	<N8nSettingsRow
		:layout="layout"
		action-fill
		:class="$style.row"
		data-test-id="workflow-settings-redaction-rules"
	>
		<template #info>
			<WorkflowSettingsRowTitle
				:title="i18n.baseText('workflowSettings.redactionRules')"
				:tooltip="i18n.baseText('workflowSettings.redactionRules.tooltip')"
				:disabled="disabled"
			/>
		</template>
		<template #action>
			<div :class="$style.rules">
				<template v-for="(rule, index) in rules" :key="index">
					<div :class="$style.rule" data-test-id="workflow-settings-redaction-rule">
						<N8nSelect2
							size="medium"
							:class="$style.kind"
							:model-value="rule.kind"
							:items="kindItems"
							:disabled="disabled"
							:aria-label="i18n.baseText('workflowSettings.redactionRules.kind.ariaLabel')"
							@update:model-value="updateRule(index, { kind: $event as RedactionRule['kind'] })"
						/>
						<N8nInput
							:model-value="rule.value"
							size="medium"
							:maxlength="MAX_VALUE_LENGTH"
							:disabled="disabled"
							:placeholder="
								i18n.baseText(`workflowSettings.redactionRules.value.placeholder.${rule.kind}`)
							"
							:aria-label="i18n.baseText('workflowSettings.redactionRules.value.ariaLabel')"
							@update:model-value="updateRule(index, { value: String($event) })"
						/>
						<N8nIconButton
							icon="trash-2"
							variant="ghost"
							size="small"
							:disabled="disabled"
							:title="i18n.baseText('workflowSettings.redactionRules.delete')"
							:aria-label="i18n.baseText('workflowSettings.redactionRules.delete')"
							@click="deleteRule(index)"
						/>
					</div>
					<N8nText
						v-if="ruleErrors[index]"
						size="small"
						color="danger"
						tag="p"
						:class="$style.error"
					>
						{{ i18n.baseText('workflowSettings.redactionRules.error.invalidPattern') }}
					</N8nText>
				</template>
				<div>
					<N8nButton
						icon="plus"
						variant="outline"
						size="small"
						native-type="button"
						:disabled="disabled || rules.length >= MAX_RULES"
						data-test-id="workflow-settings-redaction-rules-add"
						@click="addRule"
					>
						{{ i18n.baseText('workflowSettings.redactionRules.add') }}
					</N8nButton>
				</div>
			</div>
		</template>
	</N8nSettingsRow>
	<N8nSettingsRow :layout="layout" action-fill :class="$style.row">
		<template #info>
			<WorkflowSettingsRowTitle
				:title="i18n.baseText('workflowSettings.redactionRules.manual')"
				:tooltip="i18n.baseText('workflowSettings.redactionRules.manual.tooltip')"
				:disabled="disabled"
			/>
		</template>
		<template #action>
			<div :class="$style.control">
				<N8nSwitch
					v-model="manual"
					size="large"
					:disabled="disabled"
					:aria-label="i18n.baseText('workflowSettings.redactionRules.manual')"
					data-test-id="workflow-settings-redaction-rules-manual"
				/>
			</div>
		</template>
	</N8nSettingsRow>
</template>

<style module lang="scss">
@use './settingsRow' as *;

.row {
	@include settings-row;
}

.control {
	@include settings-control;
}

.rules {
	@include settings-control;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding-block: var(--spacing--xs);
}

.rule {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.kind {
	flex: 0 0 40%;
}

.error {
	margin: 0;
}
</style>
