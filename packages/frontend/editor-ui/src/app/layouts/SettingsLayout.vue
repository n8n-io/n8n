<script lang="ts" setup>
import BaseLayout from './BaseLayout.vue';
import LayoutRouterView from '@/app/components/app/LayoutRouterView.vue';
import AppSidebar from '@/app/components/app/AppSidebar.vue';
import SettingsSidebar from '@/app/components/SettingsSidebar.vue';
import { VIEWS } from '@n8n/frontend-constants/views';
import { isRouteLocationRaw } from '@/app/utils/typeGuards';
import { onMounted, ref } from 'vue';
import type { HistoryState } from 'vue-router';
import { useRouter } from 'vue-router';

const router = useRouter();

const previousRoute = ref<HistoryState[string] | undefined>();

// The back link returns to the page before settings, or to the Overview.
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
	<BaseLayout inset>
		<template #sidebar>
			<AppSidebar />
		</template>

		<!-- The settings pages list as a part of the page, not in the navigation panel. -->
		<div :class="$style.page">
			<SettingsSidebar @return="onReturn" />
			<div :class="$style.contentContainer" data-settings-scroll-container>
				<div :class="$style.content">
					<LayoutRouterView />
				</div>
			</div>
		</div>
	</BaseLayout>
</template>

<style lang="scss" module>
.page {
	display: flex;
	height: 100%;
	width: 100%;
}

.contentContainer {
	flex: 1;
	min-width: 0;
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
