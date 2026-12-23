<script setup lang="ts">
import type { ViewItemProps } from '@/Interface';
import { NODE_ICON_SIZES } from '@/app/utils/nodeIcon';

import { N8nNodeIcon } from '@n8n/design-system';
import { N8nNodeCreatorNode } from '@n8n/design-system/legacy';
export interface Props {
	view: ViewItemProps;
	showActionArrow?: boolean;
}

withDefaults(defineProps<Props>(), {
	showActionArrow: true,
});
</script>

<template>
	<N8nNodeCreatorNode
		:class="$style.view"
		:title="view.title"
		:tag="view.tag"
		:is-trigger="false"
		:description="view.description"
		:show-action-arrow="showActionArrow"
	>
		<template #icon>
			<N8nNodeIcon
				type="icon"
				:name="view.icon"
				:circle="false"
				:show-tooltip="false"
				:size="NODE_ICON_SIZES.nodeList.new"
			/>
		</template>
	</N8nNodeCreatorNode>
</template>

<style lang="scss" module>
.view {
	--action--arrow--color: var(--color--text--tint-1);
	--node--icon--color: var(--node-creator--icon--color);
	margin-left: var(--spacing--sm);
	margin-right: var(--spacing--xs);
}
</style>
