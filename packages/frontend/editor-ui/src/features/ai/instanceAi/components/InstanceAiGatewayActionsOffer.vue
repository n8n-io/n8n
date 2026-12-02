<script setup lang="ts">
/**
 * Offer of Gateway credits actions that fit a build, under the reply that built
 * it. A chip moves the action into the prompt input; the user sends to add it.
 * It reads as the end of the reply, and the next message takes it away, so it
 * needs no dismiss button.
 */
import { N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { useNodeTypesLoad } from '@/app/composables/useNodeTypesLoad';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import type { GatewayActionChip } from '@/features/ai/instanceAi/gatewayActionsOffer';

withDefaults(
	defineProps<{
		chips: GatewayActionChip[];
		/** What the actions would be added to, named in the offer line. */
		targetType?: 'workflow' | 'agent';
	}>(),
	{ targetType: 'workflow' },
);

defineEmits<{
	add: [chip: GatewayActionChip];
}>();

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();
// The chip icons read the node types, which startup does not wait for.
useNodeTypesLoad();
</script>

<template>
	<div :class="$style.root" data-test-id="instance-ai-gateway-actions-offer">
		<N8nText tag="p">
			{{
				chips.length > 0
					? i18n.baseText(
							targetType === 'agent'
								? 'instanceAi.gatewayActions.promptAgent'
								: 'instanceAi.gatewayActions.prompt',
						)
					: i18n.baseText('instanceAi.gatewayActions.allChosen')
			}}
		</N8nText>
		<div v-if="chips.length > 0" :class="$style.options">
			<N8nTooltip
				v-for="chip in chips"
				:key="chip.slug"
				as-child
				placement="top"
				:content="chip.description"
				:disabled="!chip.description"
			>
				<!-- Raw button: the shared suggestion pill with a node icon, which N8nButton cannot render. -->
				<button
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
			</N8nTooltip>
		</div>
	</div>
</template>

<style module lang="scss">
@use '@/features/ai/shared/styles/prompt-suggestion-buttons' as promptSuggestions;

/* No card: the offer continues the reply text above it. */
.root {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	margin: var(--spacing--2xs) 0;
}

.options {
	display: flex;
	flex-wrap: wrap;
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
