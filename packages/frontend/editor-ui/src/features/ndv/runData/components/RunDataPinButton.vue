<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import type { usePinnedData } from '@/app/composables/usePinnedData';
import { N8nIconButton, N8nLink, N8nText, N8nTooltip } from '@n8n/design-system';
const locale = useI18n();

type Props = {
	tooltipContentsVisibility: {
		binaryDataTooltipContent: boolean;
		pinDataDiscoveryTooltipContent: boolean;
	};
	dataPinningDocsUrl: string;
	pinnedData: ReturnType<typeof usePinnedData>;
	disabled: boolean;
};

const props = defineProps<Props>();

const emit = defineEmits<{
	togglePinData: [];
}>();

const visible = computed(() =>
	props.tooltipContentsVisibility.pinDataDiscoveryTooltipContent ? true : undefined,
);
const icon = computed<'pin' | 'pin-off'>(() =>
	props.pinnedData.hasData.value ? 'pin-off' : 'pin',
);
</script>

<template>
	<N8nTooltip
		:as-child="!props.disabled || props.tooltipContentsVisibility.binaryDataTooltipContent"
		placement="bottom-end"
		:visible="visible"
	>
		<template #content>
			<div v-if="props.tooltipContentsVisibility.binaryDataTooltipContent">
				{{ locale.baseText('ndv.pinData.pin.binary') }}
			</div>
			<div v-else-if="props.tooltipContentsVisibility.pinDataDiscoveryTooltipContent">
				{{ locale.baseText('node.discovery.pinData.ndv') }}
			</div>
			<div v-else>
				<div v-if="pinnedData.hasData.value">
					<strong>{{ locale.baseText('ndv.pinData.unpin.title') }}</strong>
				</div>
				<div v-else>
					<strong>{{ locale.baseText('ndv.pinData.pin.title') }}</strong>
					<N8nText size="small" tag="p">
						{{ locale.baseText('ndv.pinData.pin.description') }}

						<N8nLink :to="props.dataPinningDocsUrl" size="small">
							{{ locale.baseText('ndv.pinData.pin.link') }}
						</N8nLink>
					</N8nText>
				</div>
			</div>
		</template>
		<N8nIconButton
			variant="outline"
			size="small"
			icon-only
			:class="$style.pinDataButton"
			:active="props.pinnedData.hasData.value"
			:icon="icon"
			:aria-label="
				locale.baseText(
					pinnedData.hasData.value ? 'ndv.pinData.unpin.title' : 'ndv.pinData.pin.title',
				)
			"
			:disabled="props.disabled"
			:focusable-when-disabled="props.tooltipContentsVisibility.binaryDataTooltipContent"
			data-test-id="ndv-pin-data"
			@click="emit('togglePinData')"
		/>
	</N8nTooltip>
</template>

<style lang="scss" module>
/**
	* PinOff is a Lucide icon, not a branded icon. Optically match the stroke width by bumping it up.
	* TODO: Replace Lucide PinOff with branded version.
*/

.pinDataButton svg path {
	stroke-width: 2.35px;
}
</style>
