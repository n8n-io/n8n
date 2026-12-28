import { ref } from 'vue';

import type { ImproveExampleTile } from '@/features/agents/components/improve/AgentImproveModelPage.vue';

/**
 * A test to read in the side test pane, with the title its header shows: a stored session, or a
 * design demo card that has no session.
 */
export interface AgentRunSidePaneRun {
	threadId?: string;
	title: string;
	/** Design demo only: the card to show in place of a stored session. */
	demoTile?: ImproveExampleTile;
}

// One pane per builder: module state, so the page that opens a run and the view that hosts the
// pane do not need a prop chain between them.
const openRun = ref<AgentRunSidePaneRun | null>(null);

/**
 * Opens a stored session in the side test pane, in place of the test chat. The page under it
 * stays where it was.
 */
export function useAgentRunSidePane() {
	return {
		openRun,
		open(run: AgentRunSidePaneRun) {
			openRun.value = run;
		},
		close() {
			openRun.value = null;
		},
	};
}
