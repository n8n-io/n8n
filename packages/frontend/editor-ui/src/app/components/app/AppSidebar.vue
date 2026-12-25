<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, useTemplateRef } from 'vue';
import { appSidebarTarget } from './appSidebarTarget';

// The place of the navigation in a layout. `App.vue` teleports the navigation into it.
const target = useTemplateRef<HTMLElement>('target');

onMounted(() => {
	appSidebarTarget.value = target.value;
});

// During a change of layout, the next layout's slot mounts after this one unmounts. The target
// stays set until then, so the navigation moves to the next slot and is not unmounted.
onBeforeUnmount(() => {
	const element = target.value;
	void nextTick(() => {
		if (appSidebarTarget.value === element) appSidebarTarget.value = null;
	});
});
</script>

<template>
	<div ref="target" :class="$style.target" data-test-id="app-sidebar" />
</template>

<style lang="scss" module>
// The navigation lays out as a direct child of the layout's sidebar.
.target {
	display: contents;
}
</style>
