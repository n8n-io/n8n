<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIconButton,
	N8nInput,
	N8nInputLabel,
	N8nSelect2,
	N8nSettingsRow,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { MAX_REDACTION_RULE_VALUE_LENGTH, MAX_REDACTION_RULES } from '@n8n/api-types';
import type { WorkflowSettings } from 'n8n-workflow';
import WorkflowSettingsRowTitle from '@/features/workflows/components/WorkflowSettings/WorkflowSettingsRowTitle.vue';
import type { WorkflowSettingsRowLayout } from '@/features/workflows/components/WorkflowSettings/useWorkflowSettingsLayout';

type RedactionRule = WorkflowSettings.RedactionRule;

type Props = {
	modelValue?: RedactionRule[];
	isReadOnly: boolean;
	layout?: WorkflowSettingsRowLayout;
	saveRules?: (rules: RedactionRule[]) => Promise<void> | void;
};

type Emits = {
	'update:modelValue': [rules: RedactionRule[]];
	'validity-change': [hasErrors: boolean];
};

const props = withDefaults(defineProps<Props>(), { layout: 'horizontal' });
const emit = defineEmits<Emits>();

const i18n = useI18n();
const showModal = ref(false);
const isSaving = ref(false);
const draft = ref<RedactionRule[]>([]);

const rules = computed(() => props.modelValue ?? []);

const cloneRules = (rulesToClone: RedactionRule[] = []) =>
	rulesToClone.map((rule) => ({ ...rule }));

const getSavedRules = (rulesToSave: RedactionRule[]) =>
	rulesToSave.map((rule) => ({ ...rule, value: rule.value.trim() })).filter((rule) => rule.value);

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

// A field name matches a key exactly, so a path or an expression never matches.
const looksLikePath = ({ kind, value }: RedactionRule) =>
	kind === 'fieldName' && /[.$[{]/.test(value);

const draftErrors = computed(() => draft.value.map(isInvalidPattern));

const hasRuleErrors = computed(() => rules.value.some(isInvalidPattern));
const hasDraftErrors = computed(() => draftErrors.value.some(Boolean));
const areControlsDisabled = computed(() => props.isReadOnly || isSaving.value);
const configuredRulesCount = computed(() => rules.value.length);
const hasConfiguredRules = computed(() => configuredRulesCount.value > 0);
const configuredRulesCountLabel = computed(() =>
	i18n.baseText('workflowSettings.redactionRules.configuredCount', {
		adjustToNumber: configuredRulesCount.value,
		interpolate: { count: configuredRulesCount.value },
	}),
);
const configureButtonAriaLabel = computed(() => {
	const label = `${i18n.baseText('workflowSettings.redactionRules.configure')} ${i18n
		.baseText('workflowSettings.redactionRules.displayName')
		.toLowerCase()}`;

	return hasConfiguredRules.value
		? `${label}, ${configuredRulesCountLabel.value.toLowerCase()}`
		: label;
});

watch(
	hasRuleErrors,
	(hasErrors) => {
		emit('validity-change', hasErrors);
	},
	{ immediate: true },
);

onBeforeUnmount(() => {
	emit('validity-change', false);
});

const updateDraftRule = (index: number, change: Partial<RedactionRule>) => {
	draft.value = draft.value.map((rule, ruleIndex) =>
		ruleIndex === index ? { ...rule, ...change } : rule,
	);
};

const updateDraftKind = (index: number, kind: unknown) => {
	if (kind === 'fieldName' || kind === 'pattern') updateDraftRule(index, { kind });
};

const addRule = () => {
	draft.value = [...draft.value, { kind: 'fieldName', value: '' }];
};

const deleteRule = (index: number) => {
	draft.value = draft.value.filter((_, ruleIndex) => ruleIndex !== index);
};

const openModal = () => {
	draft.value = cloneRules(rules.value);
	showModal.value = true;
};

const cancelModal = () => {
	draft.value = cloneRules(rules.value);
	showModal.value = false;
};

const saveModal = async () => {
	if (hasDraftErrors.value || isSaving.value) return;

	const savedRules = getSavedRules(draft.value);
	isSaving.value = true;
	try {
		await props.saveRules?.(savedRules);
		emit('update:modelValue', savedRules);
	} catch {
		return;
	} finally {
		isSaving.value = false;
	}

	showModal.value = false;
};

const onModalOpenChange = (open: boolean) => {
	if (open) {
		openModal();
		return;
	}

	if (isSaving.value) return;

	cancelModal();
};
</script>

<template>
	<!-- The rows are direct children of the parent row group, so the group draws their dividers. -->
	<N8nSettingsRow
		:layout="layout"
		action-fill
		:show-divider="!hasRuleErrors"
		:class="$style.row"
		data-test-id="workflow-settings-redaction-rules"
	>
		<template #info>
			<WorkflowSettingsRowTitle
				:title="i18n.baseText('workflowSettings.redactionRules.displayName')"
				:tooltip="i18n.baseText('workflowSettings.redactionRules.description')"
				:disabled="isReadOnly"
			/>
		</template>
		<template #action>
			<div :class="$style.summary">
				<N8nButton
					variant="outline"
					size="large"
					native-type="button"
					:class="$style.redactionRulesConfigure"
					:aria-label="configureButtonAriaLabel"
					data-test-id="workflow-settings-redaction-rules-configure"
					@click="openModal"
				>
					{{ i18n.baseText('workflowSettings.redactionRules.configure') }}
				</N8nButton>
				<span
					v-if="hasConfiguredRules"
					:class="$style.redactionRulesCount"
					data-test-id="workflow-settings-redaction-rules-count"
				>
					{{ configuredRulesCountLabel }}
				</span>
			</div>
		</template>
	</N8nSettingsRow>
	<N8nSettingsRow v-if="hasRuleErrors" :layout="layout" action-fill :class="$style.hintRow">
		<template #action>
			<N8nText
				size="small"
				color="danger"
				tag="p"
				:class="$style.error"
				data-test-id="workflow-settings-redaction-rules-error"
			>
				{{ i18n.baseText('workflowSettings.redactionRules.error.invalidPattern') }}
			</N8nText>
		</template>
	</N8nSettingsRow>
	<N8nDialog :open="showModal" size="large" @update:open="onModalOpenChange">
		<N8nDialogHeader>
			<div :class="$style.redactionRulesModalTitle">
				<N8nIconButton
					icon="chevron-left"
					variant="ghost"
					size="medium"
					icon-size="large"
					:disabled="isSaving"
					:aria-label="i18n.baseText('generic.back')"
					@click="cancelModal"
				/>
				<N8nDialogTitle>
					{{ i18n.baseText('workflowSettings.redactionRules.modal.title') }}
				</N8nDialogTitle>
			</div>
			<N8nDialogDescription>
				{{ i18n.baseText('workflowSettings.redactionRules.modal.description') }}
			</N8nDialogDescription>
		</N8nDialogHeader>
		<N8nDialogBody :class="$style.body">
			<div data-test-id="workflow-settings-redaction-rules-modal">
				<template v-for="(rule, index) in draft" :key="index">
					<div :class="$style.redactionRulesRow" data-test-id="workflow-settings-redaction-rule">
						<N8nInputLabel
							:class="$style.redactionRulesKind"
							:label="
								index === 0
									? i18n.baseText('workflowSettings.redactionRules.kind.displayName')
									: undefined
							"
							size="small"
						>
							<N8nSelect2
								size="medium"
								:model-value="rule.kind"
								:items="kindItems"
								:disabled="areControlsDisabled"
								:aria-label="i18n.baseText('workflowSettings.redactionRules.kind.displayName')"
								data-test-id="workflow-settings-redaction-rules-kind"
								@update:model-value="updateDraftKind(index, $event)"
							/>
						</N8nInputLabel>
						<N8nInputLabel
							:class="$style.redactionRulesField"
							:label="
								index === 0
									? i18n.baseText('workflowSettings.redactionRules.value.displayName')
									: undefined
							"
							size="small"
							:input-name="`workflow-redaction-rule-value-${index}`"
						>
							<N8nInput
								:id="`workflow-redaction-rule-value-${index}`"
								:model-value="rule.value"
								size="medium"
								:maxlength="MAX_REDACTION_RULE_VALUE_LENGTH"
								:aria-invalid="draftErrors[index]"
								:disabled="areControlsDisabled"
								:placeholder="
									i18n.baseText(`workflowSettings.redactionRules.value.placeholder.${rule.kind}`)
								"
								:aria-label="i18n.baseText('workflowSettings.redactionRules.value.displayName')"
								data-test-id="workflow-settings-redaction-rules-value"
								@update:model-value="updateDraftRule(index, { value: String($event) })"
							/>
						</N8nInputLabel>
						<N8nIconButton
							icon="trash-2"
							variant="ghost"
							size="small"
							:disabled="areControlsDisabled"
							:title="i18n.baseText('workflowSettings.redactionRules.delete')"
							:aria-label="i18n.baseText('workflowSettings.redactionRules.delete')"
							data-test-id="workflow-settings-redaction-rules-delete"
							@click="deleteRule(index)"
						/>
					</div>
					<N8nText
						v-if="draftErrors[index]"
						size="small"
						color="danger"
						tag="p"
						role="alert"
						:class="$style.redactionRulesHint"
					>
						{{ i18n.baseText('workflowSettings.redactionRules.error.invalidPattern') }}
					</N8nText>
					<N8nText
						v-else-if="looksLikePath(rule)"
						size="small"
						color="warning"
						tag="p"
						:class="$style.redactionRulesHint"
					>
						{{ i18n.baseText('workflowSettings.redactionRules.warning.fieldNameOnly') }}
					</N8nText>
				</template>
				<N8nButton
					icon="plus"
					variant="outline"
					size="small"
					native-type="button"
					:disabled="areControlsDisabled || draft.length >= MAX_REDACTION_RULES"
					:class="$style.redactionRulesAdd"
					data-test-id="workflow-settings-redaction-rules-add"
					@click="addRule"
				>
					{{ i18n.baseText('workflowSettings.redactionRules.placeholder') }}
				</N8nButton>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="outline"
				:disabled="isSaving"
				data-test-id="workflow-settings-redaction-rules-cancel"
				@click="cancelModal"
			>
				{{ i18n.baseText('generic.cancel') }}
			</N8nButton>
			<N8nButton
				:disabled="areControlsDisabled || hasDraftErrors"
				data-test-id="workflow-settings-redaction-rules-save"
				@click="saveModal"
			>
				{{ i18n.baseText('generic.save') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style module lang="scss">
@use './settingsRow' as *;

.body {
	max-height: 400px;
}

.row {
	@include settings-row;
}

.hintRow {
	@include settings-hint-row;
}

.summary {
	@include settings-control;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.error {
	@include settings-control;
	margin: 0;
}

.redactionRulesCount {
	color: inherit;
	font-family: var(--font-family);
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--regular);
}

.redactionRulesConfigure {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.redactionRulesModalTitle {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.redactionRulesRow {
	display: flex;
	align-items: flex-end;
	gap: var(--spacing--2xs);
	margin-bottom: var(--spacing--2xs);
}

// A fixed width, so the select always shows its label.
.redactionRulesKind {
	flex: 0 0 160px;
}

.redactionRulesField {
	flex: 1;
	min-width: 0;
}

.redactionRulesHint {
	margin: 0 0 var(--spacing--2xs);
}

.redactionRulesAdd {
	margin-top: var(--spacing--5xs);
}
</style>
