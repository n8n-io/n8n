<script lang="ts" setup>
import BaseLayout from './BaseLayout.vue';
import LayoutRouterView from '@/app/components/app/LayoutRouterView.vue';
import ChatHubSidebar from '@/features/ai/chatHub/components/ChatHubSidebar.vue';
</script>

<template>
	<BaseLayout>
		<template #sidebar>
			<ChatHubSidebar />
		</template>
		<LayoutRouterView />
	</BaseLayout>
</template>
