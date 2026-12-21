<script setup lang="ts">
import { N8nCallout, N8nIconButton } from '@n8n/design-system';
import { nextTick, ref, useTemplateRef } from 'vue';

const visible = ref(true);

const dismissButton = useTemplateRef<InstanceType<typeof N8nIconButton>>('dismiss-button');
const resetButton = useTemplateRef<InstanceType<typeof N8nIconButton>>('reset-button');

/** Move focus to the button that replaces the activated button. */
async function setVisible(show: boolean) {
	visible.value = show;
	await nextTick();
	const button = (show ? dismissButton : resetButton).value?.$el;
	if (button instanceof HTMLElement) button.focus();
}
</script>

<template>
	<N8nCallout v-if="visible" theme="info" :class="$style.callout">
		Publish makes the migrated version live. It is a separate step.
		<template #trailingContent>
			<N8nIconButton
				ref="dismiss-button"
				icon="x"
				variant="ghost"
				size="xsmall"
				icon-size="medium"
				aria-label="Dismiss"
				:class="$style.dismiss"
				@click="setVisible(false)"
			/>
		</template>
	</N8nCallout>
	<N8nIconButton
		v-else
		ref="reset-button"
		icon="refresh-cw"
		variant="outline"
		aria-label="Show callout again"
		@click="setVisible(true)"
	/>
</template>

<style module lang="scss">
.callout {
	width: 100%;
	max-width: 420px;
}

/** Matches the dismiss icon to the info callout icon. */
.callout .dismiss {
	--button--color: var(--callout--icon-color--info);
}
</style>
