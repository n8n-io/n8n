<script setup lang="ts">
import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';
import { N8nIcon, N8nSettingsRow, N8nText, type IconName } from '@n8n/design-system';

import LimitPolicyIcon from './LimitPolicyIcon.vue';
import LimitSummary from './LimitSummary.vue';

defineProps<{
	title: string;
	description?: string;
	icon: IconName;
	periodUnit: ExecutionLimitPeriodUnit;
	maxExecutions: number | null;
}>();

const emit = defineEmits<{ select: [] }>();

const slots = defineSlots<{
	badge?: () => unknown;
	details?: () => unknown;
}>();
</script>

<template>
	<N8nSettingsRow clickable :title="title" data-test-id="limit-policy-card" @click="emit('select')">
		<template #visual>
			<LimitPolicyIcon :icon="icon" />
		</template>
		<template #info>
			<div :class="$style.titleLine">
				<N8nText
					bold
					size="medium"
					color="text-dark"
					:class="$style.title"
					data-test-id="limit-policy-card-title"
				>
					{{ title }}
				</N8nText>
				<span v-if="slots.badge" :class="$style.badge">
					<slot name="badge" />
				</span>
			</div>
			<N8nText
				v-if="description"
				step="sm"
				color="text-light"
				:class="$style.description"
				data-test-id="limit-policy-card-description"
			>
				{{ description }}
			</N8nText>
			<div v-if="slots.details" data-test-id="limit-policy-card-details">
				<slot name="details" />
			</div>
		</template>
		<template #action>
			<span :class="$style.action">
				<LimitSummary :period-unit="periodUnit" :max-executions="maxExecutions" />
				<N8nIcon :class="$style.chevron" icon="chevron-right" size="small" />
			</span>
		</template>
	</N8nSettingsRow>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/utils';

.titleLine {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
}

.title {
	display: block;
	flex: 0 1 auto;
	min-width: 0;
	@include utils.utils-ellipsis;
}

.badge {
	flex: 0 0 auto;
}

.description {
	display: block;
	min-width: 0;
	@include utils.utils-ellipsis;
}

.action {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.chevron {
	flex: 0 0 auto;
	color: var(--icon-color);
}
</style>
