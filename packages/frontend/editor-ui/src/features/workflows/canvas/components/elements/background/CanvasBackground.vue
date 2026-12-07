<script setup lang="ts">
import { GRID_SIZE } from '@/app/utils/nodeViewUtils';
import CanvasBackgroundStripedPattern from './CanvasBackgroundStripedPattern.vue';
import { Background } from '@xyflow/vue';
import type { Viewport } from '@xyflow/vue';
import { computed } from 'vue';

const props = defineProps<{
	striped: boolean;
	viewport: Viewport;
}>();

// Vue Flow 1 moved the pattern 1 px more than Vue Flow 2. Vue Flow 2 scales the offset with the zoom.
const patternOffset = computed(() => 1 / props.viewport.zoom);
</script>
<template>
	<Background
		data-test-id="canvas-background"
		color="var(--canvas--dot--color)"
		:gap="GRID_SIZE"
		:offset="patternOffset"
	>
		<template v-if="striped" #pattern-container="patternProps">
			<CanvasBackgroundStripedPattern
				:id="patternProps.id"
				data-test-id="canvas-background-striped-pattern"
				:x="viewport.x"
				:y="viewport.y"
				:zoom="viewport.zoom"
			/>
		</template>
	</Background>
</template>
