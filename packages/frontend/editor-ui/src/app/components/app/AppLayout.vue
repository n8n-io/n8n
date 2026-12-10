<script lang="ts" setup>
import { computed, onBeforeUnmount, type Component } from 'vue';
import { useRoute, useRouter, type RouteMeta } from 'vue-router';

type LayoutName = NonNullable<RouteMeta['layout']>;

const layoutLoaders: Record<LayoutName, () => Promise<{ default: Component }>> = {
	default: async () => await import('@/app/layouts/DefaultLayout.vue'),
	settings: async () => await import('@/app/layouts/SettingsLayout.vue'),
	workflow: async () => await import('@/app/layouts/WorkflowLayout.vue'),
	auth: async () => await import('@/app/layouts/AuthLayout.vue'),
	demo: async () => await import('@/app/layouts/DemoLayout.vue'),
	chat: async () => await import('@/app/layouts/ChatLayout.vue'),
	instanceAi: async () => await import('@/app/layouts/InstanceAiLayout.vue'),
};

const route = useRoute();
const router = useRouter();

const emit = defineEmits<{
	mounted: [element: Element];
}>();

// Not reactive, because the layout must change only together with the route.
const loadedLayouts: Partial<Record<LayoutName, Component>> = {};

function getLayoutName(meta: RouteMeta): LayoutName {
	return meta.layout && Object.hasOwn(layoutLoaders, meta.layout) ? meta.layout : 'default';
}

// Load the layout before the route changes. If the layout loads after the
// route change, the previous layout stays mounted during the load and also
// renders the new route view. Then the view mounts two times.
const removeGuard = router.beforeResolve(async (to) => {
	const name = getLayoutName(to.meta);
	loadedLayouts[name] ??= (await layoutLoaders[name]()).default;
});
onBeforeUnmount(removeGuard);

// No layout is loaded before the first navigation, so nothing renders until then.
const layout = computed(() => loadedLayouts[getLayoutName(route.meta)]);

function onMounted(element: Element) {
	emit('mounted', element);
}
</script>

<template>
	<component :is="layout" v-if="layout" @mounted="onMounted" />
</template>
