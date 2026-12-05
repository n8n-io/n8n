<script setup lang="ts">
import { N8nIcon } from '@n8n/design-system';

defineProps<{
	stepNumber: number;
	isCompleted: boolean;
	isActive?: boolean;
}>();
</script>

<template>
	<div
		:class="[
			$style.stepIndicator,
			isCompleted && $style.completed,
			isActive && $style.active,
			!isActive && !isCompleted && $style.inactive,
		]"
	>
		<template v-if="isCompleted">
			<N8nIcon icon="check" size="xsmall" />
		</template>
		<template v-else>
			{{ stepNumber }}
		</template>
	</div>
</template>

<style module lang="scss">
.stepIndicator {
	display: flex;
	align-items: center;
	justify-content: center;
	min-width: 28px;
	height: 28px;
	border-radius: 50%;
	border: 1px solid var(--text-color--subtler);
	color: var(--text-color--subtler);
	font-weight: var(--font-weight--medium);
	font-size: var(--font-size--2xs);
	flex-shrink: 0;
	transition: all 0.2s ease;

	&.active {
		border-color: var(--color--primary);
		color: var(--text-color);
	}

	&.completed {
		background-color: var(--color--success--accent);
		border-color: var(--color--success--accent);
		color: var(--color--neutral-white);
	}

	&.inactive {
		color: var(--text-color--subtler);
		border-color: var(--text-color--subtle);
		opacity: 0.7;
	}
}
</style>
