<script lang="ts" setup>
import BaseLayout from './BaseLayout.vue';
import { VIEWS } from '@n8n/frontend-constants/views';
import { isRouteLocationRaw } from '@/app/utils/typeGuards';
import { onMounted, ref } from 'vue';
import type { HistoryState } from 'vue-router';
import { useRouter } from 'vue-router';
import SettingsSidebar from '@/app/components/SettingsSidebar.vue';

const router = useRouter();

const previousRoute = ref<HistoryState[string] | undefined>();

function onReturn() {
	const resolvedSettingsRoute = router.resolve({ name: VIEWS.SETTINGS });
	const resolvedPreviousRoute = isRouteLocationRaw(previousRoute.value)
		? router.resolve(previousRoute.value)
		: null;
	const backRoute =
		!resolvedPreviousRoute || resolvedPreviousRoute.path.startsWith(resolvedSettingsRoute.path)
			? { name: VIEWS.HOMEPAGE }
			: resolvedPreviousRoute;

	void router.push(backRoute);
}

onMounted(() => {
	previousRoute.value = router.options.history.state.back;
});
</script>

<template>
	<BaseLayout>
		<template #sidebar>
			<SettingsSidebar @return="onReturn" />
		</template>

		<div :class="$style.contentContainer" data-settings-scroll-container>
			<div :class="$style.content">
				<RouterView />
			</div>
		</div>
	</BaseLayout>
</template>

<style lang="scss" module>
.contentContainer {
	height: 100%;
	width: 100%;
	display: flex;
	overflow: hidden;
	justify-content: center;
	padding-top: 70.5px;
	overflow: auto;
	background-color: light-dark(var(--color--neutral-50), var(--color--neutral-950));
	position: relative;
}

.content {
	height: 100%;
	width: 100%;
	max-width: 1600px;
	padding: 0 var(--spacing--2xl);
}
</style>
