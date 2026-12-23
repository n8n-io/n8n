import { ref } from 'vue';

/** A stored session to read in the side test pane, with the title its header shows. */
export interface AgentRunSidePaneRun {
	threadId: string;
	title: string;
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
