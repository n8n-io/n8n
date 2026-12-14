<script lang="ts" setup>
import { computed } from 'vue';
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const props = defineProps<{
	/** The name of each step. */
	steps: string[];
	/** The step the user is on. A value past the last step marks every step as done. */
	current: number;
}>();

const i18n = useI18n();

const currentLabel = computed(() => props.steps[Math.min(props.current, props.steps.length - 1)]);
</script>

<template>
	<nav
		:class="$style.nav"
		:aria-label="
			i18n.baseText('experiments.forceFirstWorkflow.steps.progress', {
				interpolate: {
					current: String(Math.min(current, steps.length - 1) + 1),
					total: String(steps.length),
					label: currentLabel,
				},
			})
		"
		data-test-id="first-workflow-steps"
	>
		<ol :class="$style.dots">
			<li
				v-for="(label, index) in steps"
				:key="label"
				:class="[$style.dot, index < current && $style.done, index === current && $style.current]"
				:aria-current="index === current ? 'step' : undefined"
				:title="label"
			/>
		</ol>
		<N8nText size="small" color="text-light">{{ currentLabel }}</N8nText>
	</nav>
</template>

<style lang="scss" module>
.nav {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.dots {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.dot {
	inline-size: var(--spacing--3xs);
	block-size: var(--spacing--3xs);
	background: var(--border-color--stronger);
	border-radius: var(--radius--4xs);
}

.done {
	background: var(--background--brand);
}

// The current step is longer, so it stands out from the ones that are done.
.current {
	inline-size: var(--spacing--xs);
	background: var(--background--brand);
}

@media (prefers-reduced-motion: no-preference) {
	.dot {
		transition:
			inline-size var(--duration--snappy) var(--easing--ease-out),
			background-color var(--duration--snappy) var(--easing--ease-out);
	}
}
</style>
