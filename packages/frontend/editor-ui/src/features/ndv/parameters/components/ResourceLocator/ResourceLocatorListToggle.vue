<script setup lang="ts">
import { N8nButton, N8nIcon, type IconColor, type IconSize } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

defineProps<{
	expanded: boolean;
	disabled?: boolean;
	iconColor?: IconColor;
	iconSize?: IconSize;
}>();

const i18n = useI18n();
</script>

<template>
	<N8nButton
		variant="ghost"
		size="small"
		icon-only
		:disabled="disabled"
		:aria-label="i18n.baseText('resourceLocator.mode.list.showOptions')"
		:aria-expanded="expanded"
		@mousedown.prevent
	>
		<template #icon>
			<N8nIcon
				icon="chevron-down"
				:color="iconColor"
				:size="iconSize"
				:class="[$style.icon, { [$style.reverse]: expanded }]"
			/>
		</template>
	</N8nButton>
</template>

<style lang="scss" module>
.icon {
	transition: transform 0.3s;

	&.reverse {
		transform: rotateZ(180deg);
	}
}
</style>
