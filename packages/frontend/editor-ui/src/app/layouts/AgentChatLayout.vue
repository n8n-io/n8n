<script lang="ts" setup>
import { onBeforeUnmount, onMounted } from 'vue';
import BaseLayout from './BaseLayout.vue';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';

/** Full-screen layout of the standalone agent chat page (variant C): no app shell, still behind login. */
const pushConnectionStore = usePushConnectionStore();

// The chat streams over the push connection (background jobs), as in the Assistant layout.
onMounted(() => {
	pushConnectionStore.pushConnect();
});

onBeforeUnmount(() => {
	pushConnectionStore.pushDisconnect();
});
</script>

<template>
	<BaseLayout data-test-id="agent-chat-layout">
		<RouterView />
	</BaseLayout>
</template>
