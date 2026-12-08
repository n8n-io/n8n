<script lang="ts" setup>
import { onMounted } from 'vue';
import BaseLayout from './BaseLayout.vue';
import LayoutRouterView from '@/app/components/app/LayoutRouterView.vue';
import AppSidebar from '@/app/components/app/AppSidebar.vue';
import { useAiGateway } from '@/app/composables/useAiGateway';

// The Gateway credits link in the settings list shows the wallet balance.
const { fetchWallet, isEnabled } = useAiGateway();

onMounted(() => {
	if (isEnabled.value) void fetchWallet();
});
</script>

<template>
	<BaseLayout inset>
		<template #sidebar>
			<AppSidebar />
		</template>

		<!-- The navigation panel lists the settings pages. -->
		<div :class="$style.contentContainer" data-settings-scroll-container>
			<div :class="$style.content">
				<LayoutRouterView />
			</div>
		</div>
	</BaseLayout>
</template>

<style lang="scss" module>
.contentContainer {
	width: 100%;
	height: 100%;
	display: flex;
	justify-content: center;
	padding-top: 70.5px;
	overflow: auto;
	position: relative;
}

.content {
	height: 100%;
	width: 100%;
	max-width: 1600px;
	padding: 0 var(--spacing--2xl);
}
</style>
