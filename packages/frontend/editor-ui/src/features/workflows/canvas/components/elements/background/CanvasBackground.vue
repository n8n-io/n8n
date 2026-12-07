<script setup lang="ts">
import { GRID_SIZE } from '@/app/utils/nodeViewUtils';
import CanvasBackgroundStripedPattern from './CanvasBackgroundStripedPattern.vue';
import { Background } from '@xyflow/vue';
import type { Viewport } from '@xyflow/vue';

defineProps<{
	striped: boolean;
	viewport: Viewport;
}>();
</script>
<template>
	<Background data-test-id="canvas-background" color="var(--canvas--dot--color)" :gap="GRID_SIZE">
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
