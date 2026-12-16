<script setup lang="ts">
/**
 * Card under the reply that built a workflow or an Agent. It offers the Gateway
 * credits actions that fit the build, and adds all of them with one click. The
 * Assistant then adds them and tests the build again. The dismiss action is a
 * peer of the CTA, as on the other suggestion cards of the thread.
 */
import { N8nBadge, N8nButton, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { useNodeTypesLoad } from '@/app/composables/useNodeTypesLoad';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import type { GatewayActionChip } from '@/features/ai/instanceAi/gatewayActionsOffer';

withDefaults(
	defineProps<{
		chips: GatewayActionChip[];
		/** What the actions would be added to, named in the title. */
		targetType?: 'workflow' | 'agent';
		/** Shows the link to the full list. Hidden where the host cannot open it. */
		showMoreTools?: boolean;
	}>(),
	{ targetType: 'workflow', showMoreTools: false },
);

defineEmits<{
	addAll: [];
	dismiss: [];
	moreTools: [];
}>();

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();
// The chip icons read the node types, which startup does not wait for.
useNodeTypesLoad();
</script>

<template>
	<div :class="$style.root" data-test-id="instance-ai-gateway-actions-offer">
		<div :class="$style.text">
			<N8nText bold color="text-dark">
				{{
					i18n.baseText(
						targetType === 'agent'
							? 'instanceAi.gatewayActions.titleAgent'
							: 'instanceAi.gatewayActions.titleWorkflow',
					)
				}}
			</N8nText>
			<N8nText step="xs" color="text-base">
				{{ i18n.baseText('instanceAi.gatewayActions.subtitle') }}
			</N8nText>
		</div>
		<ul :class="$style.chips">
			<li v-for="chip in chips" :key="chip.slug">
				<N8nTooltip placement="top" :content="chip.description" :disabled="!chip.description">
					<N8nBadge variant="outline" size="small" data-test-id="instance-ai-gateway-action-chip">
						<template #leading>
							<!-- Decorative: the title names the tool, so the logo stays out of its name. -->
							<span aria-hidden="true" :class="$style.icon">
								<NodeIcon :node-type="nodeTypesStore.getNodeType(chip.nodeTypeName)" :size="12" />
							</span>
						</template>
						{{ chip.title }}
					</N8nBadge>
				</N8nTooltip>
			</li>
			<li v-if="showMoreTools">
				<N8nButton
					variant="ghost"
					size="small"
					data-test-id="instance-ai-gateway-actions-more"
					data-attr="instance-ai-gateway-actions-more"
					@click="$emit('moreTools')"
				>
					{{ i18n.baseText('instanceAi.gatewayActions.moreTools') }}
				</N8nButton>
			</li>
		</ul>
		<div :class="$style.options">
			<N8nButton
				variant="solid"
				size="small"
				data-test-id="instance-ai-gateway-actions-add-all"
				data-attr="instance-ai-gateway-actions-add-all"
				@click="$emit('addAll')"
			>
				{{
					i18n.baseText('instanceAi.gatewayActions.addAll', {
						adjustToNumber: chips.length,
						interpolate: { count: String(chips.length) },
					})
				}}
			</N8nButton>
			<N8nButton
				variant="outline"
				size="small"
				data-test-id="instance-ai-gateway-actions-dismiss"
				data-attr="instance-ai-gateway-actions-dismiss"
				@click="$emit('dismiss')"
			>
				{{ i18n.baseText('instanceAi.gatewayActions.dismiss') }}
			</N8nButton>
		</div>
	</div>
</template>

<style module lang="scss">
/* The card of the test agent suggestion, with the Assistant gradient as its
   border: the experiment wants the offer to stand out from the reply. */
.root {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm);
	margin: var(--spacing--2xs) 0;
	border: var(--border-width) solid transparent;
	border-radius: var(--radius--lg);
	background:
		linear-gradient(var(--background--surface), var(--background--surface)) padding-box,
		var(--assistant--color--highlight-gradient) border-box;
}

.text {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.chips {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.icon {
	display: inline-flex;
	margin-inline-end: var(--spacing--4xs);
}

.options {
	display: flex;
	align-self: stretch;
	justify-content: flex-end;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
}
</style>
