<script setup lang="ts">
import {
	EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING,
	EXECUTION_LIMIT_NOMINAL_DAYS_PER_PERIOD,
	EXECUTION_LIMIT_PERIOD_UNITS,
	type ExecutionLimitPeriodUnit,
	type ExecutionLimitPolicyDto,
} from '@n8n/api-types';
import {
	N8nIcon,
	N8nInput,
	N8nSegmentControl,
	N8nSettingsRow,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { type BaseTextKey, useI18n } from '@n8n/i18n';
import clamp from 'lodash/clamp';
import { computed, ref, useId } from 'vue';

export type LimitDraft = Pick<ExecutionLimitPolicyDto, 'periodUnit' | 'maxExecutions'>;

const model = defineModel<LimitDraft>({ required: true });

defineProps<{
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
const hardLimitErrorId = useId();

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

function setPeriodUnit(periodUnit: ExecutionLimitPeriodUnit) {
	const { maxExecutions, periodUnit: previousPeriodUnit } = model.value;
	model.value = {
		periodUnit,
		maxExecutions: convertMaxExecutions(maxExecutions, previousPeriodUnit, periodUnit),
	};
}

const maxExecutionsMaxLength = String(EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING).length;

function setMaxExecutions(maxExecutions: number | null) {
	model.value = { ...model.value, maxExecutions };
}

function blockNonDigits(event: InputEvent) {
	const text = event.data ?? event.dataTransfer?.getData('text') ?? '';
	if (/\D/.test(text)) event.preventDefault();
}

function onMaxExecutionsInput(value: string | number | null) {
	setMaxExecutions(value === '' || value === null ? null : Number(value));
}

const isHardLimitFocused = ref(false);

function onHardLimitBlur() {
	isHardLimitFocused.value = false;
	const { maxExecutions } = model.value;
	if (maxExecutions === null) return;
	const clamped = clamp(maxExecutions, 1, EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING);
	if (clamped !== maxExecutions) setMaxExecutions(clamped);
}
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
				<N8nInput
					:model-value="model.maxExecutions"
					:maxlength="maxExecutionsMaxLength"
					:placeholder="i18n.baseText('executionLimits.noLimit')"
					:disabled="disabled"
					:class="$style.hardLimit"
					:aria-label="i18n.baseText('executionLimits.limitFields.hardLimit.title')"
					:aria-invalid="errors?.maxExecutions ? true : undefined"
					:aria-describedby="errors?.maxExecutions ? hardLimitErrorId : undefined"
					@beforeinput="blockNonDigits"
					@update:model-value="onMaxExecutionsInput"
					@focus="isHardLimitFocused = true"
					@blur="onHardLimitBlur"
				>
					<template #suffix>
						<span
							v-if="isHardLimitFocused || model.maxExecutions !== null"
							:class="$style.hardLimitUnit"
						>
							{{ i18n.baseText(hardLimitSuffixKeys[model.periodUnit]) }}
						</span>
						<N8nTooltip
							v-if="model.maxExecutions !== null && !disabled"
							:content="i18n.baseText('executionLimits.limitFields.hardLimit.remove')"
							placement="top"
							as-child
						>
							<button
								type="button"
								tabindex="-1"
								:class="$style.removeButton"
								:aria-label="i18n.baseText('executionLimits.limitFields.hardLimit.remove')"
								@mousedown.prevent
								@click="setMaxExecutions(null)"
							>
								<N8nIcon icon="x" size="small" />
							</button>
						</N8nTooltip>
					</template>
				</N8nInput>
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
	gap: var(--spacing--4xs);
}

.hardLimit {
	width: 15rem;

	:global(input) {
		text-align: end;
		font-variant-numeric: tabular-nums;
	}

	:global(input + span) {
		gap: var(--input--padding, var(--spacing--xs));
		opacity: 1;
	}
}

.hardLimitUnit {
	color: var(--color--text--tint-1);
	font-size: var(--font-size--sm);
	white-space: nowrap;
	opacity: 0.7;
}

.removeButton {
	display: flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	padding: 0;
	border: none;
	border-radius: var(--radius--sm);
	background: none;
	color: var(--color--text--tint-1);
	cursor: pointer;
	transition: color 0.2s;

	svg {
		width: var(--spacing--xs);
		height: var(--spacing--xs);
	}

	&:hover {
		color: var(--color--text--shade-1);
	}

	&:focus {
		outline: none;
	}
}
</style>
