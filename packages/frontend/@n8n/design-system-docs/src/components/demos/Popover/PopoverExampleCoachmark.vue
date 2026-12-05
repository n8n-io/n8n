<script setup lang="ts">
import { ref } from 'vue';
import { N8nButton, N8nIconButton, N8nPopover } from '@n8n/design-system';

const visible = ref(true);

/** Hides the hint for this page view. Persist dismissal to hide it across visits. */
function dismiss() {
	visible.value = false;
}

/** Shows the hint again for this demo. */
function showAgain() {
	visible.value = true;
}
</script>

<template>
	<div :class="$style.frame">
		<N8nButton
			v-if="!visible"
			variant="ghost"
			size="small"
			label="Show hint again"
			@click="showAgain"
		/>
		<N8nPopover
			:open="visible"
			show-arrow
			:enable-scrolling="false"
			:suppress-auto-focus="true"
			side="left"
			align="center"
			:side-offset="8"
		>
			<template #trigger>
				<N8nIconButton variant="outline" icon="plus" aria-label="Open nodes panel" />
			</template>
			<template #content>
				<div :class="$style.coachmark">
					<span :class="$style.title">Open nodes faster</span>
					<p :class="$style.body">Press Tab to open the nodes panel from anywhere on the canvas.</p>
					<N8nButton size="small" label="Got it" @click="dismiss" />
				</div>
			</template>
		</N8nPopover>
	</div>
</template>

<style module>
.frame {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: var(--spacing--sm);
	width: 100%;
	min-height: 140px;
}

.coachmark {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	width: 250px;
	padding: var(--spacing--xs);
}

.title {
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
}

.body {
	margin: 0;
	font-size: var(--font-size--sm);
	line-height: var(--line-height--xl);
}
</style>
