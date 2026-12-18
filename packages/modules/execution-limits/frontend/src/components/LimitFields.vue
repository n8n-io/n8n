<script setup lang="ts">
import { NumberParser } from '@internationalized/number';
import {
	EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING,
	EXECUTION_LIMIT_NOMINAL_DAYS_PER_PERIOD,
	EXECUTION_LIMIT_PERIOD_UNITS,
	type ExecutionLimitPeriodUnit,
	type ExecutionLimitPolicyDto,
} from '@n8n/api-types';
import {
	N8nIconButton,
	N8nInfoTip,
	N8nInputNumber,
	N8nSegmentControl,
	N8nSettingsRow,
	N8nText,
	N8nTooltip,
	N8nVisuallyHidden,
} from '@n8n/design-system';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import clamp from 'lodash/clamp';
import { computed, ref, useId, useTemplateRef, watch } from 'vue';

export type LimitDraft = Pick<ExecutionLimitPolicyDto, 'periodUnit' | 'maxExecutions'>;

const model = defineModel<LimitDraft>({ required: true });
const hasPendingEdit = defineModel<boolean>('pendingEdit', { default: false });
const adjustedFrom = defineModel<number>('adjustedFrom');

const { errors, disabled } = defineProps<{
	errors?: Partial<Record<keyof LimitDraft, string>>;
	disabled?: boolean;
}>();

const i18n = useI18n();

const periodLabelKeys: Record<ExecutionLimitPeriodUnit, BaseTextKey> = {
	day: 'executionLimits.limitFields.period.day',
	week: 'executionLimits.limitFields.period.week',
	month: 'executionLimits.limitFields.period.month',
};

const hardLimitSuffixKeys: Record<ExecutionLimitPeriodUnit, BaseTextKey> = {
	day: 'executionLimits.limitFields.hardLimit.suffix.day',
	week: 'executionLimits.limitFields.hardLimit.suffix.week',
	month: 'executionLimits.limitFields.hardLimit.suffix.month',
};

const periodOptions = computed(() =>
	EXECUTION_LIMIT_PERIOD_UNITS.map((periodUnit) => ({
		label: i18n.baseText(periodLabelKeys[periodUnit]),
		value: periodUnit,
	})),
);

const periodErrorId = useId();
const hardLimitLabelId = useId();
const hardLimitFeedbackId = useId();

const numberOptions = { maximumFractionDigits: 20, useGrouping: true };
const parser = computed(() => new NumberParser(i18n.locale, numberOptions));
const formatter = computed(() => new Intl.NumberFormat(i18n.locale, numberOptions));
const decimalSeparator = computed(
	() => formatter.value.formatToParts(1.1).find((part) => part.type === 'decimal')?.value ?? '.',
);

const adjustment = computed(() => {
	const entered = adjustedFrom.value;
	if (entered === undefined) return undefined;
	if (entered < 1) {
		return i18n.baseText('executionLimits.limitFields.hardLimit.minimum');
	}
	if (entered > EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING) {
		return i18n.baseText('executionLimits.limitFields.hardLimit.maximum');
	}
	if (entered === model.value.maxExecutions) {
		return i18n.baseText('executionLimits.limitFields.hardLimit.wholeNumbers');
	}
	return i18n.baseText('executionLimits.limitFields.hardLimit.rounded');
});
const hardLimitError = computed(() => errors?.maxExecutions);
const feedback = computed(() => hardLimitError.value || adjustment.value);

function convertMaxExecutions(
	maxExecutions: number | null,
	from: ExecutionLimitPeriodUnit,
	to: ExecutionLimitPeriodUnit,
) {
	if (maxExecutions === null) return null;
	const converted = Math.round(
		(maxExecutions * EXECUTION_LIMIT_NOMINAL_DAYS_PER_PERIOD[to]) /
			EXECUTION_LIMIT_NOMINAL_DAYS_PER_PERIOD[from],
	);
	return clamp(converted, 1, EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING);
}

let conversionSource: LimitDraft | undefined;
let isConverting = false;

watch(model, () => {
	if (!isConverting) conversionSource = undefined;
	isConverting = false;
});

function setPeriodUnit(periodUnit: ExecutionLimitPeriodUnit) {
	adjustedFrom.value = undefined;
	conversionSource ??= model.value;
	isConverting = true;
	model.value = {
		periodUnit,
		maxExecutions: convertMaxExecutions(
			conversionSource.maxExecutions,
			conversionSource.periodUnit,
			periodUnit,
		),
	};
}

const hardLimitInput = useTemplateRef('hardLimitInput');
const isHardLimitFocused = ref(false);
const hasLimit = computed(() => model.value.maxExecutions !== null);
let isHardLimitTextEmpty = true;
let pendingAdjustment: { value: number; limit: number } | undefined;
let fractionContinuation: { typed: string; displayed: string } | undefined;

function normalizeHardLimit(value: number) {
	return clamp(Math.floor(value), 1, EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING);
}

function normalizeHardLimitInput(event: Event) {
	const input = event.target;
	if (!(input instanceof HTMLInputElement)) return;
	const inputEvent = event instanceof InputEvent ? event : undefined;
	isHardLimitTextEmpty = input.value.trim() === '';

	const suffix = inputEvent?.inputType === 'insertText' && inputEvent.data;
	const typed =
		fractionContinuation &&
		suffix &&
		input.value === fractionContinuation.displayed + suffix &&
		input.selectionStart === input.value.length
			? fractionContinuation.typed + suffix
			: input.value;
	fractionContinuation = undefined;
	pendingAdjustment = undefined;

	if (inputEvent?.isComposing) return;
	const value = parser.value.parse(typed);
	if (!Number.isFinite(value)) return;
	const [whole, fraction] = typed.split(decimalSeparator.value);
	const hasFraction = /\p{Nd}/u.test(fraction ?? '');
	const limit = normalizeHardLimit(hasFraction && value >= 1 ? parser.value.parse(whole) : value);
	const isAdjusted = value !== limit || hasFraction;
	if (!isAdjusted && !/^\s*0\p{Nd}/u.test(typed)) return;

	const displayed = formatter.value.format(limit);
	input.value = displayed;
	if (!isAdjusted) return;
	pendingAdjustment = { value, limit };
	if (hasFraction) fractionContinuation = { typed, displayed };
}

function onHardLimitInput() {
	if (pendingAdjustment) {
		hasPendingEdit.value = false;
		adjustedFrom.value = pendingAdjustment.value;
		model.value = { ...model.value, maxExecutions: pendingAdjustment.limit };
		pendingAdjustment = undefined;
		return;
	}
	adjustedFrom.value = undefined;
	hasPendingEdit.value = true;
}

function onHardLimitCommit(value: number | undefined) {
	fractionContinuation = undefined;
	if (!hasPendingEdit.value && value === (model.value.maxExecutions ?? undefined)) return;
	hasPendingEdit.value = false;
	if (value === undefined || !Number.isFinite(value)) {
		model.value = { ...model.value, maxExecutions: isHardLimitTextEmpty ? null : Number.NaN };
		return;
	}
	const maxExecutions = normalizeHardLimit(value);
	adjustedFrom.value = value === maxExecutions ? undefined : value;
	model.value = { ...model.value, maxExecutions };
}

function onHardLimitBlur() {
	isHardLimitFocused.value = false;
	hasPendingEdit.value = false;
}

function removeHardLimit() {
	hardLimitInput.value?.blur();
	adjustedFrom.value = undefined;
	model.value = { ...model.value, maxExecutions: null };
	hardLimitInput.value?.focus();
}

function commit() {
	if (!hasPendingEdit.value) return;
	hardLimitInput.value?.blur();
	hardLimitInput.value?.focus();
}

function focus() {
	hardLimitInput.value?.focus();
}

defineExpose({ commit, focus });
</script>

<template>
	<N8nSettingsRow
		:title="i18n.baseText('executionLimits.limitFields.period.title')"
		:description="i18n.baseText('executionLimits.limitFields.period.description')"
		:action-max-width="false"
		:disabled="disabled"
	>
		<template #action>
			<div :class="$style.control">
				<N8nSegmentControl
					:model-value="model.periodUnit"
					:options="periodOptions"
					:disabled="disabled"
					:aria-label="i18n.baseText('executionLimits.limitFields.period.title')"
					:aria-invalid="errors?.periodUnit ? true : undefined"
					:aria-describedby="errors?.periodUnit ? periodErrorId : undefined"
					@update:model-value="setPeriodUnit"
				/>
				<N8nText v-if="errors?.periodUnit" :id="periodErrorId" size="small" color="danger">
					{{ errors.periodUnit }}
				</N8nText>
			</div>
		</template>
	</N8nSettingsRow>
	<N8nSettingsRow
		:title="i18n.baseText('executionLimits.limitFields.hardLimit.title')"
		:description="i18n.baseText('executionLimits.limitFields.hardLimit.description')"
		:action-max-width="false"
		:max-description-lines="3"
		:disabled="disabled"
	>
		<template #action>
			<div :class="$style.control">
				<div :class="$style.hardLimit" @input.capture="normalizeHardLimitInput">
					<N8nVisuallyHidden :id="hardLimitLabelId">
						{{ i18n.baseText('executionLimits.limitFields.hardLimit.title') }}
					</N8nVisuallyHidden>
					<N8nInputNumber
						ref="hardLimitInput"
						:model-value="Number.isNaN(model.maxExecutions) ? null : model.maxExecutions"
						:controls="false"
						:locale="i18n.locale"
						use-grouping
						align="end"
						:placeholder="hardLimitError ? undefined : i18n.baseText('executionLimits.noLimit')"
						:disabled="disabled"
						:aria-labelledby="hardLimitLabelId"
						:aria-invalid="hardLimitError ? true : undefined"
						:aria-describedby="feedback ? hardLimitFeedbackId : undefined"
						@update:model-value="onHardLimitCommit"
						@focus="isHardLimitFocused = true"
						@blur="onHardLimitBlur"
						@input="onHardLimitInput"
					>
						<template v-if="isHardLimitFocused || hasLimit" #suffix>
							<span :class="$style.unit">
								{{ i18n.baseText(hardLimitSuffixKeys[model.periodUnit]) }}
							</span>
							<N8nTooltip
								v-if="!disabled && (hasLimit || hasPendingEdit)"
								:content="i18n.baseText('executionLimits.limitFields.hardLimit.remove')"
								placement="top"
							>
								<N8nIconButton
									icon="x"
									variant="ghost"
									size="xsmall"
									icon-size="small"
									:class="$style.removeButton"
									:aria-label="i18n.baseText('executionLimits.limitFields.hardLimit.remove')"
									@mousedown.prevent
									@click="removeHardLimit"
								/>
							</N8nTooltip>
						</template>
					</N8nInputNumber>
					<div :id="hardLimitFeedbackId">
						<N8nInfoTip
							v-if="feedback"
							:class="$style.feedback"
							:theme="hardLimitError ? 'danger' : 'info'"
							:bold="false"
						>
							{{ feedback }}
						</N8nInfoTip>
					</div>
				</div>
			</div>
		</template>
	</N8nSettingsRow>
</template>

<style lang="scss" module>
.control {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.hardLimit {
	width: 15rem;

	&:has(.feedback) {
		padding-block: var(--spacing--sm) var(--spacing--xs);
	}
}

.feedback {
	margin-block-start: var(--spacing--3xs);
	color: var(--text-color--subtle);
	overflow-wrap: anywhere;
}

.unit {
	white-space: nowrap;
	color: var(--text-color--subtler);
}

.removeButton {
	margin-inline-start: var(--spacing--3xs);
}
</style>
