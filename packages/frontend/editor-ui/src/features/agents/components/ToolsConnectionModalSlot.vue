<script setup lang="ts">
import { provide } from 'vue';

import ToolsConnectionModal from '@/features/shared/toolsConnection/ToolsConnectionModal.vue';
import { TOOL_ICON_AVATAR_RENDERER_KEY } from '@/features/shared/toolsConnection/types';

import AgentPersonalisationIcon from './AgentPersonalisationIcon.vue';

provide(TOOL_ICON_AVATAR_RENDERER_KEY, AgentPersonalisationIcon);
</script>

<template>
	<ToolsConnectionModal>
		<template v-if="$slots['row-footer']" #row-footer="slotProps">
			<slot name="row-footer" v-bind="slotProps" />
		</template>
	</ToolsConnectionModal>
</template>
