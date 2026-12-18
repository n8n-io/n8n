<script setup lang="ts">
import {
	EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING,
	EXECUTION_LIMIT_NOMINAL_DAYS_PER_PERIOD,
	EXECUTION_LIMIT_PERIOD_UNITS,
	type ExecutionLimitPeriodUnit,
	type ExecutionLimitPolicyDto,
	executionLimitMaxExecutionsSchema,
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

const adjustment = computed(() => {
	const entered = adjustedFrom.value;
	const limit = model.value.maxExecutions;
	if (entered === undefined || limit === null) return;
	const formatter = new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 20 });
	const interpolate = { entered: formatter.format(entered), limit: formatter.format(limit) };
	if (entered < 1) {
		return i18n.baseText('executionLimits.limitFields.hardLimit.minimum', { interpolate });
	}
	if (entered > EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING) {
		return i18n.baseText('executionLimits.limitFields.hardLimit.maximum', { interpolate });
	}
	return i18n.baseText('executionLimits.limitFields.hardLimit.rounded', { interpolate });
});

function convertMaxExecutions(
	maxExecutions: number | null,
	from: ExecutionLimitPeriodUnit,
	to: ExecutionLimitPeriodUnit,
) {
	const validLimit = executionLimitMaxExecutionsSchema.safeParse(maxExecutions);
	if (!validLimit.success) return maxExecutions;
	const converted = Math.round(
		(validLimit.data * EXECUTION_LIMIT_NOMINAL_DAYS_PER_PERIOD[to]) /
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

function setMaxExecutions(value: number | undefined) {
	// The number input commits on Enter and again on blur. Keep the first adjustment visible.
	if (!hasPendingEdit.value && value === (model.value.maxExecutions ?? undefined)) return;
	hasPendingEdit.value = false;
	if (value === undefined || !Number.isFinite(value)) {
		// An incomplete number (for example "-") must not remove the limit.
		model.value = { ...model.value, maxExecutions: isHardLimitTextEmpty ? null : Number.NaN };
		return;
	}
	const maxExecutions = clamp(Math.floor(value), 1, EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING);
	adjustedFrom.value = value === maxExecutions ? undefined : value;
	model.value = { ...model.value, maxExecutions };
}

function onHardLimitInput(event: Event) {
	adjustedFrom.value = undefined;
	hasPendingEdit.value = true;
	if (event.target instanceof HTMLInputElement) {
		isHardLimitTextEmpty = event.target.value.trim() === '';
	}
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
				<div :class="$style.hardLimit">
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
						:placeholder="
							errors?.maxExecutions ? undefined : i18n.baseText('executionLimits.noLimit')
						"
						:disabled="disabled"
						:aria-labelledby="hardLimitLabelId"
						:aria-invalid="errors?.maxExecutions ? true : undefined"
						:aria-describedby="
							errors?.maxExecutions || adjustment ? hardLimitFeedbackId : undefined
						"
						@update:model-value="setMaxExecutions"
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
				</div>
			</div>
		</template>
	</N8nSettingsRow>
	<div :id="hardLimitFeedbackId" role="status">
		<N8nInfoTip
			v-if="errors?.maxExecutions || adjustment"
			:class="$style.feedback"
			:theme="errors?.maxExecutions ? 'danger' : 'info'"
			:bold="false"
		>
			{{ errors?.maxExecutions || adjustment }}
		</N8nInfoTip>
	</div>
</template>

<style lang="scss" module>
.control {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.hardLimit {
	width: 15rem;
}

.feedback {
	justify-content: flex-end;
	padding-inline: var(--spacing--sm);
	padding-block-end: var(--spacing--xs);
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
