import { usePostHog } from '@/app/stores/posthog.store';
// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
import { watch } from 'vue';
import { useMcpTrialStore } from '@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store';
// EOF Experiment cleanup
import { useUIStore } from '@/app/stores/ui.store';
import { SIDEBAR_EXPANDED_EXPERIMENT } from '@/app/constants/experiments';
import { LOCAL_STORAGE_SIDEBAR_WIDTH } from '@/app/constants';

export function useSidebarExpandedExperiment() {
	const posthogStore = usePostHog();
	const uiStore = useUIStore();

	const applyExperiment = () => {
		if (uiStore.sidebarMenuCollapsed === null) {
			// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
			// Keep the first frame expanded while the initial trial check is in flight.
			const trial = useMcpTrialStore();
			if (trial.startExpanded) {
				// Apply the normal default if the owner is later excluded.
				watch(() => trial.startExpanded, applyExperiment, { once: true });
				return;
			}
			// EOF Experiment cleanup
			const isVariant =
				posthogStore.getVariant(SIDEBAR_EXPANDED_EXPERIMENT.name) ===
				SIDEBAR_EXPANDED_EXPERIMENT.variant;
			uiStore.sidebarMenuCollapsed = !isVariant;

			if (isVariant) {
				localStorage.setItem(LOCAL_STORAGE_SIDEBAR_WIDTH, '200');
			}
		}
	};

	return { applyExperiment };
}
