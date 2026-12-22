<script setup lang="ts">
import BannerStack from '@/features/shared/banners/components/BannerStack.vue';
import { useBannersStore } from '@/features/shared/banners/banners.store';
import { computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { VIEWS } from '@n8n/frontend-constants/views';
// Experiment cleanup (151_force_first_workflow)
import { FORCE_FIRST_WORKFLOW_ROUTE_NAME } from '@/experiments/forceFirstWorkflow/constants';
// EOF Experiment cleanup

const route = useRoute();
const bannersStore = useBannersStore();

const isDemoMode = computed(() => route.name === VIEWS.DEMO || route.name === VIEWS.DEMO_DIFF);

// Experiment cleanup (151_force_first_workflow)
// The first workflow flow fills the page, so a banner above it would push it off the screen.
const isFirstWorkflowFlow = computed(() => route.name === FORCE_FIRST_WORKFLOW_ROUTE_NAME);
// Floating menus keep a distance from the top by the height of the banner. With no banner, it is 0.
watch(
	isFirstWorkflowFlow,
	(isOpen) => {
		if (isOpen) bannersStore.updateBannersHeight(0);
	},
	{ immediate: true },
);
// EOF Experiment cleanup
</script>

<template>
	<div id="banners" :class="$style.banners">
		<BannerStack v-if="!isDemoMode && !isFirstWorkflowFlow" />
	</div>
</template>

<style lang="scss" module>
.banners {
	z-index: var(--top-banners--z);
}
</style>
