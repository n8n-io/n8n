// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { useEventListener } from '@vueuse/core';
import { watch } from 'vue';
import { useRoute, type RouteLocationNormalizedLoaded } from 'vue-router';

import { VIEWS } from '@n8n/frontend-constants/views';
import { useUIStore } from '@/app/stores/ui.store';
import { INSTANCE_AI_THREAD_VIEW, INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';

import type { UnpublishedWorkflowsReminderSurface } from '@/experiments/unpublishedWorkflowsReminder/constants';
import { useUnpublishedWorkflowsReminderStore } from '@/experiments/unpublishedWorkflowsReminder/stores/unpublishedWorkflowsReminder.store';

/** The page where the user landed, for telemetry. */
export function getUnpublishedWorkflowsReminderSurface(
	route: RouteLocationNormalizedLoaded,
): UnpublishedWorkflowsReminderSurface {
	switch (route.name) {
		case VIEWS.WORKFLOWS:
		case VIEWS.PROJECTS_WORKFLOWS:
			return 'workflows_list';
		case INSTANCE_AI_VIEW:
			return 'assistant_home';
		case INSTANCE_AI_THREAD_VIEW:
			return 'assistant_thread';
		case VIEWS.WORKFLOW:
		case VIEWS.NEW_WORKFLOW:
			return 'canvas';
		default:
			return 'other';
	}
}

/** Pages that need a signed-in user. The demo page embeds the canvas without one. */
function isSignedInPage(route: RouteLocationNormalizedLoaded): boolean {
	const middleware = route.meta?.middleware;
	return (
		route.name !== VIEWS.DEMO && Array.isArray(middleware) && middleware.includes('authenticated')
	);
}

/**
 * Opens the unpublished workflows reminder at the start of a later session, on any signed-in page.
 * Mounted once in the app shell. Tracks clicks and key presses only for users in the
 * experiment who did not see the reminder. If another modal blocks it, it tries again later.
 */
export function useUnpublishedWorkflowsReminderAutoOpen() {
	const route = useRoute();
	const uiStore = useUIStore();
	const store = useUnpublishedWorkflowsReminderStore();

	// A tab that opens in the background is not activity. Its first click is.
	watch(
		() => store.isTracking,
		(isTracking) => {
			if (isTracking && document.visibilityState === 'visible') store.noteActivity();
		},
		{ immediate: true },
	);
	useEventListener(
		() => (store.isTracking ? document : null),
		['pointerdown', 'keydown'],
		() => store.noteActivity(),
		{ capture: true, passive: true },
	);

	// The workflow cards on the workflows list show the current status of the shown workflows.
	// After a reload the list opens before the flags and the Cloud plan load, so the readiness
	// also triggers the load.
	watch(
		() => [route.name, store.canLoadCardStatuses] as const,
		([, canLoad]) => {
			if (canLoad && getUnpublishedWorkflowsReminderSurface(route) === 'workflows_list') {
				void store.refreshCardStatuses();
			}
		},
		{ immediate: true },
	);

	watch(
		() => [store.canEvaluate, route.name, uiStore.isAnyModalOpen] as const,
		([canEvaluate]) => {
			if (!canEvaluate || !isSignedInPage(route)) return;
			void store.evaluate(getUnpublishedWorkflowsReminderSurface(route), () =>
				isSignedInPage(route),
			);
		},
		{ immediate: true },
	);
}
// EOF Experiment cleanup
