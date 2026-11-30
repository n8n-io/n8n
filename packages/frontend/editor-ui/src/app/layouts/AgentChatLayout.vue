<script lang="ts" setup>
import { onBeforeUnmount, onMounted } from 'vue';
import BaseLayout from './BaseLayout.vue';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';

/**
 * Full-screen layout for the standalone agent chat page (n8n Chat variant C): no
 * sidebar, no header, just the page. The route still runs the `authenticated`
 * middleware, so it is only for logged-in users.
 */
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
