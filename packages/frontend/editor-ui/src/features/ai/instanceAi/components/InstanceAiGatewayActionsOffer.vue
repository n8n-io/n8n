<script setup lang="ts">
/**
 * Offer of Gateway credits actions after a build whose test run worked. A chip
 * moves the action into the prompt input; the user sends to add it. Suggests
 * rather than imposes: the dismiss action sits next to the chips.
 */
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import type { GatewayActionChip } from '../gatewayActionsOffer';

defineProps<{ chips: GatewayActionChip[] }>();

defineEmits<{
	add: [chip: GatewayActionChip];
	dismiss: [];
}>();

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();
</script>

<template>
	<div :class="$style.root" data-test-id="instance-ai-gateway-actions-offer">
		<div :class="$style.head">
			<span :class="$style.iconWrap">
				<N8nIcon icon="sparkles" size="medium" />
			</span>
			<N8nText bold color="text-dark">
				{{ i18n.baseText('instanceAi.gatewayActions.title') }}
			</N8nText>
		</div>
		<N8nText step="xs" color="text-base">
			{{
				chips.length > 0
					? i18n.baseText('instanceAi.gatewayActions.description')
					: i18n.baseText('instanceAi.gatewayActions.allChosen')
			}}
		</N8nText>
		<div :class="$style.options">
			<!-- Raw button: the shared suggestion pill with a node icon, which N8nButton cannot render. -->
			<button
				v-for="chip in chips"
				:key="chip.slug"
				type="button"
				:class="$style.chip"
				data-test-id="instance-ai-gateway-action-chip"
				@click="$emit('add', chip)"
			>
				<!-- Decorative: the title names the chip, so the icon stays out of its name. -->
				<span aria-hidden="true" :class="$style.icon">
					<NodeIcon :node-type="nodeTypesStore.getNodeType(chip.nodeTypeName)" :size="12" />
				</span>
				<span>{{ chip.title }}</span>
				<N8nIcon icon="plus" :size="12" :class="$style.plus" />
			</button>
			<N8nButton
				variant="outline"
				size="small"
				data-test-id="instance-ai-gateway-actions-dismiss"
				@click="$emit('dismiss')"
			>
				{{ i18n.baseText('instanceAi.gatewayActions.dismiss') }}
			</N8nButton>
		</div>
	</div>
</template>

<style module lang="scss">
@use '../../shared/styles/prompt-suggestion-buttons' as promptSuggestions;

/* Same flat card as the test-agent offer, so the offers match in the thread. */
.root {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--xs);
	padding: var(--spacing--sm);
	margin: var(--spacing--2xs) 0;
	background-color: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius--lg);
}

.head {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.iconWrap {
	display: flex;
	padding: var(--spacing--3xs);
	background-color: var(--background--subtle);
	border-radius: var(--radius--2xs);
}

.options {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
}

/* The suggestion pill of the empty state, so a chip reads as "add this". */
.chip {
	@include promptSuggestions.prompt-suggestion-button;
}

.icon {
	display: inline-flex;
}

.plus {
	@include promptSuggestions.prompt-suggestion-icon;

	.chip:hover &,
	.chip:focus-visible & {
		opacity: 1;
	}
}
</style>
