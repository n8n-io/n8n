// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { tryOnScopeDispose } from '@vueuse/core';
import { nextTick, watch, type WatchStopHandle } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { nodeViewEventBus } from '@/app/event-bus';
import { UNPUBLISHED_WORKFLOWS_REMINDER_ROUTE_ACTION } from '@/experiments/unpublishedWorkflowsReminder/constants';

/**
 * The canvas route action of the reminder: open the publish modal, the same as a click on
 * Publish in the header. `isWorkflowLoaded` tells when the canvas holds that workflow.
 */
export function useUnpublishedWorkflowsReminderRouteAction(
	isWorkflowLoaded: (workflowId: unknown) => boolean,
) {
	const route = useRoute();
	const router = useRouter();

	let stopWaitingForLoad: WatchStopHandle | undefined;
	tryOnScopeDispose(() => stopWaitingForLoad?.());

	/** Drops the action so a reload does not repeat it, then opens the modal. */
	function publish() {
		const { action: _action, ...query } = route.query;
		void router.replace({ query });
		// The header reads the new workflow on the next tick.
		void nextTick(() => nodeViewEventBus.emit('publishWorkflow'));
	}

	/** Keeps the action in the route until publish runs, so the next canvas can run it if this one unmounts. */
	function handleRouteAction() {
		if (route.query.action !== UNPUBLISHED_WORKFLOWS_REMINDER_ROUTE_ACTION) return;
		stopWaitingForLoad?.();
		const targetWorkflowId = route.params.workflowId;
		if (isWorkflowLoaded(targetWorkflowId)) {
			publish();
			return;
		}
		// Publish saves first, so wait until the workflow is loaded.
		const stop = watch(
			() => [isWorkflowLoaded(targetWorkflowId), route.params.workflowId] as const,
			([loaded, routeWorkflowId]) => {
				// The user opened another workflow before this one loaded.
				if (routeWorkflowId !== targetWorkflowId) {
					stop();
					return;
				}
				if (!loaded) return;
				stop();
				publish();
			},
		);
		stopWaitingForLoad = stop;
	}

	return { handleRouteAction };
}
// EOF Experiment cleanup
