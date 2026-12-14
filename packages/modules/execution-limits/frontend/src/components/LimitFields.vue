<script setup lang="ts">
import {
	EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING,
	EXECUTION_LIMIT_NOMINAL_DAYS_PER_PERIOD,
	EXECUTION_LIMIT_PERIOD_UNITS,
	type ExecutionLimitPeriodUnit,
	type ExecutionLimitPolicyDto,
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
const hardLimitLabelId = useId();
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

const isHardLimitFocused = ref(false);

function setMaxExecutions(value: number | undefined) {
	model.value = { ...model.value, maxExecutions: value ?? null };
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
				<div :class="$style.hardLimit">
					<N8nVisuallyHidden :id="hardLimitLabelId">
						{{ i18n.baseText('executionLimits.limitFields.hardLimit.title') }}
					</N8nVisuallyHidden>
					<N8nInputNumber
						:model-value="model.maxExecutions ?? undefined"
						:min="1"
						:max="EXECUTION_LIMIT_MAX_EXECUTIONS_CEILING"
						:precision="0"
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
						@blur="isHardLimitFocused = false"
					>
						<template v-if="isHardLimitFocused || model.maxExecutions !== null" #suffix>
							<span :class="$style.suffix">
								{{ i18n.baseText(hardLimitSuffixKeys[model.periodUnit]) }}
								<N8nTooltip
									v-if="model.maxExecutions !== null && !disabled"
									:content="i18n.baseText('executionLimits.limitFields.hardLimit.remove')"
									placement="top"
								>
									<N8nIconButton
										icon="x"
										variant="ghost"
										size="mini"
										tabindex="-1"
										:aria-label="i18n.baseText('executionLimits.limitFields.hardLimit.remove')"
										@mousedown.prevent
										@click="setMaxExecutions(undefined)"
									/>
								</N8nTooltip>
							</span>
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
	gap: var(--spacing--4xs);
}

.hardLimit {
	width: 15rem;
}

.suffix {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	white-space: nowrap;
}
</style>
