<script setup lang="ts">
import { RouterView, useRoute } from 'vue-router';

import AppShell from '@/components/AppShell.vue';
import ConfirmHost from '@/components/ConfirmHost.vue';
import ToastHost from '@/components/ToastHost.vue';

const route = useRoute();
</script>

<template>
	<div :class="$style.app">
		<RouterView v-if="route.meta.public || route.meta.focused" />
		<AppShell v-else>
			<RouterView />
		</AppShell>
		<ToastHost />
		<ConfirmHost />
	</div>
</template>

<style module>
.app {
	height: 100%;
}
</style>
