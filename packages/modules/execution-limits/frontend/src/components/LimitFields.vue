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
const hardLimitErrorId = useId();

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

function setPeriodUnit(periodUnit: ExecutionLimitPeriodUnit) {
	const { maxExecutions, periodUnit: previousPeriodUnit } = model.value;
	model.value = {
		periodUnit,
		maxExecutions: convertMaxExecutions(maxExecutions, previousPeriodUnit, periodUnit),
	};
}

const hardLimitInput = useTemplateRef('hardLimitInput');
const isHardLimitFocused = ref(false);
const hasLimit = computed(() => model.value.maxExecutions !== null);
const isHardLimitTextEmpty = ref(true);

watch(
	() => model.value.maxExecutions,
	(maxExecutions) => {
		if (maxExecutions === null) isHardLimitTextEmpty.value = true;
	},
);

function toMaxExecutions(value: number | undefined) {
	if (value !== undefined) return value;
	return isHardLimitTextEmpty.value ? null : Number.NaN;
}

function setMaxExecutions(value: number | undefined) {
	model.value = { ...model.value, maxExecutions: toMaxExecutions(value) };
}

function onHardLimitInput(event: Event) {
	hasPendingEdit.value = true;
	if (event.target instanceof HTMLInputElement) {
		isHardLimitTextEmpty.value = event.target.value.trim() === '';
	}
}

function onHardLimitBlur() {
	isHardLimitFocused.value = false;
	hasPendingEdit.value = false;
}

function removeHardLimit() {
	isHardLimitTextEmpty.value = true;
	hardLimitInput.value?.blur();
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
						:model-value="model.maxExecutions"
						:controls="false"
						use-grouping
						align="end"
						:placeholder="i18n.baseText('executionLimits.noLimit')"
						:disabled="disabled"
						:aria-labelledby="hardLimitLabelId"
						:aria-invalid="errors?.maxExecutions ? true : undefined"
						:aria-describedby="errors?.maxExecutions ? hardLimitErrorId : undefined"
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
									tabindex="-1"
									:class="$style.removeButton"
									:aria-label="i18n.baseText('executionLimits.limitFields.hardLimit.remove')"
									@mousedown.prevent
									@click="removeHardLimit"
								/>
							</N8nTooltip>
						</template>
					</N8nInputNumber>
				</div>
				<N8nText v-if="errors?.maxExecutions" :id="hardLimitErrorId" size="small" color="danger">
					{{ errors.maxExecutions }}
				</N8nText>
			</div>
		</template>
	</N8nSettingsRow>
</template>

<style lang="scss" module>
.control {
	display: flex;
	flex-direction: column;
	align-items: flex-end;
	gap: var(--spacing--4xs);
}

.hardLimit {
	width: 15rem;
}

.unit {
	white-space: nowrap;
	color: var(--input--placeholder--color);
	opacity: 0.7;
}

.removeButton {
	margin-inline-start: var(--spacing--3xs);
}
</style>
