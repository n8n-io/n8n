<script lang="ts" setup>
import { defineAsyncComponent, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useStandaloneAgentChat } from '@/features/agents/composables/useStandaloneAgentChat';

const DefaultLayout = defineAsyncComponent(
	async () => await import('@/app/layouts/DefaultLayout.vue'),
);
const SettingsLayout = defineAsyncComponent(
	async () => await import('@/app/layouts/SettingsLayout.vue'),
);
const WorkflowLayout = defineAsyncComponent(
	async () => await import('@/app/layouts/WorkflowLayout.vue'),
);
const AuthLayout = defineAsyncComponent(async () => await import('@/app/layouts/AuthLayout.vue'));
const DemoLayout = defineAsyncComponent(async () => await import('@/app/layouts/DemoLayout.vue'));
const ChatLayout = defineAsyncComponent(async () => await import('@/app/layouts/ChatLayout.vue'));
const InstanceAiLayout = defineAsyncComponent(
	async () => await import('@/app/layouts/InstanceAiLayout.vue'),
);
const AgentChatLayout = defineAsyncComponent(
	async () => await import('@/app/layouts/AgentChatLayout.vue'),
);

const route = useRoute();
const router = useRouter();
const { isStandaloneAgentChatRoute } = useStandaloneAgentChat();

const emit = defineEmits<{
	mounted: [element: Element];
}>();

const initialized = ref<boolean>(false);

const removeListener = router.afterEach(() => {
	initialized.value = true;
	removeListener();
});

function onMounted(element: Element) {
	emit('mounted', element);
}
</script>

<template>
	<div v-if="!initialized" />
	<Suspense v-else>
		<!-- The agent chat page is a layout of its own (n8n Chat variant C), chosen by route and
		variant rather than by `meta.layout`, so A and control keep the layout the route declares. -->
		<AgentChatLayout v-if="isStandaloneAgentChatRoute(route.name)" @mounted="onMounted" />
		<SettingsLayout v-else-if="route.meta.layout === 'settings'" @mounted="onMounted" />
		<WorkflowLayout v-else-if="route.meta.layout === 'workflow'" @mounted="onMounted" />
		<AuthLayout v-else-if="route.meta.layout === 'auth'" @mounted="onMounted" />
		<DemoLayout v-else-if="route.meta.layout === 'demo'" @mounted="onMounted" />
		<ChatLayout v-else-if="route.meta.layout === 'chat'" @mounted="onMounted" />
		<InstanceAiLayout v-else-if="route.meta.layout === 'instanceAi'" @mounted="onMounted" />
		<DefaultLayout v-else @mounted="onMounted" />
	</Suspense>
</template>
