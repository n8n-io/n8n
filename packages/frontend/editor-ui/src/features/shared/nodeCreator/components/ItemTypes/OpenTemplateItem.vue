<script setup lang="ts">
import type { OpenTemplateItemProps } from '@/Interface';

import { N8nNodeIcon } from '@n8n/design-system';
import { N8nNodeCreatorNode } from '@n8n/design-system/legacy';
import NodeIcon from '@/app/components/NodeIcon.vue';
export interface Props {
	openTemplate: OpenTemplateItemProps;
}

defineProps<Props>();
</script>

<template>
	<N8nNodeCreatorNode
		:class="{ [$style.creatorOpenTemplate]: true, [$style.compact]: openTemplate.compact }"
		:title="openTemplate.title"
		:description="openTemplate.description"
		:tag="openTemplate.tag"
		:show-action-arrow="true"
		:is-trigger="false"
	>
		<template v-if="openTemplate.icon" #icon>
			<N8nNodeIcon type="icon" :name="openTemplate.icon" :circle="false" :show-tooltip="false" />
		</template>

		<template v-if="openTemplate.nodes" #extraDetails>
			<NodeIcon
				v-for="node in openTemplate.nodes"
				:key="node.name"
				:node-type="node"
				:size="16"
				:show-tooltip="true"
			/>
		</template>
	</N8nNodeCreatorNode>
</template>

<style lang="scss" module>
.creatorOpenTemplate {
	--action--arrow--color: var(--text-color--subtler);
	margin-left: var(--spacing--sm);
	margin-right: var(--spacing--xs);
	padding-bottom: var(--spacing--xs);
	margin-bottom: var(--spacing--xs);
}
.compact {
	margin-left: 0;
	padding-right: 0;
}
</style>
