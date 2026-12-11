<script setup lang="ts">
import type { PolicyAction } from '@n8n/api-types';
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import TypeAccessSelect from './TypeAccessSelect.vue';
import type { NodeActionGroup } from './nodeActions';
import type { AccessOption } from '../../policy-access/accessOptions';

defineProps<{
	groups: NodeActionGroup[];
	nodeName: string;
	/** The access of the node. Every action shows it, and none can change it. */
	access: PolicyAction | undefined;
	/** The options of the node, so that each action names the access as the node does. */
	options: readonly AccessOption[];
	/** Replaces the description or the empty text, for example when another scope decides the access. */
	notice?: string;
}>();

const i18n = useI18n();
</script>

<template>
	<N8nText v-if="groups.length === 0" tag="p" size="small" color="text-dark">
		{{
			notice ??
			i18n.baseText('typeAvailabilityPolicies.nodeDialog.actions.empty', {
				interpolate: { name: nodeName },
			})
		}}
	</N8nText>
	<div v-else :class="$style.groups">
		<N8nText tag="p" size="small" color="text-dark">
			{{ notice ?? i18n.baseText('typeAvailabilityPolicies.nodeDialog.actions.description') }}
		</N8nText>
		<section
			v-for="(group, index) in groups"
			:key="group.heading ?? index"
			data-test-id="node-actions-group"
		>
			<N8nText v-if="group.heading" tag="p" size="small" color="text-light" bold>
				{{ group.heading }}
			</N8nText>
			<ul :class="$style.list">
				<li v-for="action in group.actions" :key="action.key" :class="$style.item">
					<N8nText tag="p" size="medium" color="text-dark" :class="$style.name">
						{{ action.label }}
					</N8nText>
					<TypeAccessSelect
						:model-value="access"
						:options="options"
						:label="action.label"
						disabled
						data-test-id="node-action-access"
					/>
				</li>
			</ul>
		</section>
	</div>
</template>

<style lang="scss" module>
.groups {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.list {
	list-style: none;
	margin: var(--spacing--2xs) 0 0;
	padding: 0;
	border: var(--border);
	border-radius: var(--radius--lg);
}

.item {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	padding: var(--spacing--xs) var(--spacing--sm);

	& + & {
		border-top: var(--border);
	}
}

.name {
	flex: 1;
	min-width: 0;
}
</style>
