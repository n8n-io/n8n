<script setup lang="ts">
import type { ExecutionLimitPeriodUnit } from '@n8n/api-types';
import { N8nIcon, N8nSettingsRow, N8nText, type IconName } from '@n8n/design-system';
import { computed, useId } from 'vue';
import { RouterLink, type RouteLocationRaw } from 'vue-router';

import LimitPolicyIcon from './LimitPolicyIcon.vue';
import LimitSummary from './LimitSummary.vue';

const props = withDefaults(
	defineProps<{
		title: string;
		description?: string;
		icon: IconName;
		iconBackground?: string;
		periodUnit: ExecutionLimitPeriodUnit;
		maxExecutions: number | null;
		clickable?: boolean;
		to?: RouteLocationRaw;
	}>(),
	{
		description: undefined,
		iconBackground: 'var(--background--subtle)',
		clickable: true,
		to: undefined,
	},
);

const emit = defineEmits<{ select: [] }>();

const slots = defineSlots<{
	badge?: () => unknown;
	details?: () => unknown;
}>();

const descriptionId = useId();
const detailsId = useId();
const summaryId = useId();

const describedBy = computed(() =>
	[props.description && descriptionId, slots.details && detailsId, summaryId]
		.filter(Boolean)
		.join(' '),
);
</script>

<template>
	<N8nSettingsRow
		:class="{ [$style.linked]: to }"
		:clickable="clickable && !to"
		:hoverable="Boolean(to)"
		:title="title"
		:aria-describedby="to ? undefined : describedBy"
		data-test-id="limit-policy-card"
		@click="emit('select')"
	>
		<template #visual>
			<LimitPolicyIcon :icon="icon" :background="iconBackground" />
		</template>
		<template #info>
			<div :class="$style.info">
				<div :class="$style.titleLine">
					<N8nText
						bold
						size="medium"
						color="text-dark"
						:class="$style.line"
						data-test-id="limit-policy-card-title"
					>
						<RouterLink v-if="to" :to="to" :class="$style.link" :aria-describedby="describedBy">
							{{ title }}
						</RouterLink>
						<template v-else>{{ title }}</template>
					</N8nText>
					<span v-if="slots.badge" :class="$style.badge" data-test-id="limit-policy-card-badge">
						<slot name="badge" />
					</span>
				</div>
				<div v-if="description || slots.details" :class="$style.meta">
					<N8nText
						v-if="description"
						:id="descriptionId"
						size="small"
						color="text-light"
						:class="$style.line"
						:title="description"
						data-test-id="limit-policy-card-description"
					>
						{{ description }}
					</N8nText>
					<N8nText
						v-if="slots.details"
						:id="detailsId"
						tag="div"
						size="small"
						color="text-light"
						:class="$style.details"
						data-test-id="limit-policy-card-details"
					>
						<slot name="details" />
					</N8nText>
				</div>
			</div>
		</template>
		<template #action>
			<span :class="$style.action">
				<LimitSummary :id="summaryId" :period-unit="periodUnit" :max-executions="maxExecutions" />
				<N8nIcon
					v-if="clickable || to"
					icon="chevron-right"
					size="small"
					color="text-light"
					:class="$style.chevron"
				/>
			</span>
		</template>
	</N8nSettingsRow>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/utils';

.linked:has(.link:focus-visible) {
	@include focus.focus-ring;
	outline-offset: calc(-1 * var(--focus--border-width));
}

.link {
	color: inherit;
	text-decoration: none;
	outline: none;

	&::after {
		content: '';
		position: absolute;
		inset: 0;
		z-index: 2;
	}
}

.info {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.titleLine {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
}

.line {
	display: block;
	min-width: 0;
	@include utils.utils-ellipsis;
}

.badge {
	flex: 0 0 auto;
}

.meta {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.details {
	display: flex;
	flex-direction: column;
	min-width: 0;

	> * {
		@include utils.utils-ellipsis;
	}
}

.action {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.chevron {
	flex: 0 0 auto;
}
</style>
