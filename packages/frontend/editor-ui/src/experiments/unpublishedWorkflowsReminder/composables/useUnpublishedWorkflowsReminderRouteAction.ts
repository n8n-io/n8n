// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { nextTick, watch } from 'vue';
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

	/**
	 * From another workflow, the canvas stays mounted and the route changes before the new
	 * workflow loads. Publish saves first, so an early publish would save the workflow that is
	 * still loading.
	 */
	function publishWhenLoaded(targetWorkflowId: unknown) {
		// The header reads the new workflow on the next tick.
		const publish = async () => {
			await nextTick();
			nodeViewEventBus.emit('publishWorkflow');
		};
		if (isWorkflowLoaded(targetWorkflowId)) {
			void publish();
			return;
		}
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
				void publish();
			},
		);
	}

	/** Runs the action when the route has it, and drops it so a reload does not repeat it. */
	function handleRouteAction() {
		if (route.query.action !== UNPUBLISHED_WORKFLOWS_REMINDER_ROUTE_ACTION) return;
		publishWhenLoaded(route.params.workflowId);
		const { action: _action, ...query } = route.query;
		void router.replace({ query });
	}

	return { handleRouteAction };
}
// EOF Experiment cleanup
