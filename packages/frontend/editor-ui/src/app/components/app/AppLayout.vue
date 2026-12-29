<script lang="ts" setup>
import { computed, onBeforeUnmount, type Component } from 'vue';
import { useRoute, useRouter, type RouteLocationNormalized, type RouteMeta } from 'vue-router';
import { useStandaloneAgentChat } from '@/features/agents/composables/useStandaloneAgentChat';

// The agent chat page is a layout of its own (n8n Chat variant C), chosen by route and variant
// rather than by `meta.layout`, so A and control keep the layout the route declares.
type LayoutName = NonNullable<RouteMeta['layout']> | 'agentChat';

const layoutLoaders: Record<LayoutName, () => Promise<{ default: Component }>> = {
	default: async () => await import('@/app/layouts/DefaultLayout.vue'),
	settings: async () => await import('@/app/layouts/SettingsLayout.vue'),
	workflow: async () => await import('@/app/layouts/WorkflowLayout.vue'),
	auth: async () => await import('@/app/layouts/AuthLayout.vue'),
	demo: async () => await import('@/app/layouts/DemoLayout.vue'),
	chat: async () => await import('@/app/layouts/ChatLayout.vue'),
	instanceAi: async () => await import('@/app/layouts/InstanceAiLayout.vue'),
	agentChat: async () => await import('@/app/layouts/AgentChatLayout.vue'),
};

const route = useRoute();
const router = useRouter();
const { isStandaloneAgentChatRoute } = useStandaloneAgentChat();

const emit = defineEmits<{
	mounted: [element: Element];
}>();

// Not reactive, because the layout must change only together with the route.
const loadedLayouts: Partial<Record<LayoutName, Component>> = {};

function getLayoutName({ name, meta }: Pick<RouteLocationNormalized, 'name' | 'meta'>): LayoutName {
	if (isStandaloneAgentChatRoute(name)) return 'agentChat';
	return meta.layout && Object.hasOwn(layoutLoaders, meta.layout) ? meta.layout : 'default';
}

// Load the layout before the route changes. If the layout loads after the
// route change, the previous layout stays mounted during the load and also
// renders the new route view. Then the view mounts two times.
const removeGuard = router.beforeResolve(async (to) => {
	const name = getLayoutName(to);
	loadedLayouts[name] ??= (await layoutLoaders[name]()).default;
});
onBeforeUnmount(removeGuard);

// No layout is loaded before the first navigation, so nothing renders until then.
const layout = computed(() => loadedLayouts[getLayoutName(route)]);

function onMounted(element: Element) {
	emit('mounted', element);
}
</script>

<template>
	<component :is="layout" v-if="layout" @mounted="onMounted" />
</template>
