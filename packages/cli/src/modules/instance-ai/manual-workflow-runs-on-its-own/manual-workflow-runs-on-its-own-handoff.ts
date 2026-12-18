// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import type { InstanceAiManualWorkflowRunsOnItsOwnHandoffContext } from '@n8n/api-types';
import { ProjectRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';

import {
	MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_CONTEXT_CLOSE_TAG,
	MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_CONTEXT_OPEN_TAG,
	sanitisePromptText,
} from '../internal-messages';
import { UnpublishedWorkflowsReminderService } from '../unpublished-workflows-reminder/unpublished-workflows-reminder.service';

/**
 * The instructions. They live only in this hand-off block, and not in the skill catalog,
 * so the Assistant of users outside the experiment does not change. The experiment tests
 * whether people make a workflow run on its own once they know it can. Publishing stays the
 * user's click, so the Assistant makes the workflow ready and does not publish it.
 */
const RUNS_ON_ITS_OWN_INSTRUCTIONS = `# Make it run on its own

The user has a workflow that works, but it runs only when they click Execute. They want it to run on its own. Work on that one workflow only. Edit it in place. Do not build a new workflow.

## Process

1. Load \`workflow-builder\` for the edit mechanics, and in the same turn read the workflow with \`get_workflow_as_code\`. Say in one sentence what the workflow does.
2. Let the user choose how it starts. Do not choose for them: do not pick a frequency, a day or a time the user did not select, and do not present one option as the default or the recommended one.
   - First \`ask_user\` question (\`single\`): how often it should run. Options: "Every hour", "Every day", "Every week", "Every month". Add one app event option only when the workflow clearly reacts to one (for example, "When a new email arrives" for a workflow that handles incoming emails). The built-in free-text row lets the user describe another schedule.
   - Then, in a new \`ask_user\` question (\`single\`), ask only for what the answer leaves open: the day for "Every week" or "Every month", then the time. Offer a few times or days as options (for example "8:00", "9:00", "12:00", "17:00"), in the order of the day, without a default.
   - If the user writes their own answer, use exactly what they wrote. If it leaves something open or is unclear, ask once more about that part only. Use the time zone of the workflow, and say it when you confirm.
3. **Replace** the manual trigger with the trigger the user picked. Do not keep the manual trigger next to it: the Execute button still tests a workflow without one.
4. Test the whole workflow once. If the new trigger needs a credential, set it up with the user first. If the test fails, find the cause, fix it, and test again.
5. When the test passes, say in one sentence when it will run, with the schedule the user chose (for example, "It will run every Monday at 9:00, Berlin time"). Then say that it starts running when they publish it with the **Publish** button below. Do not say more about publishing: the card with the button explains it.

## Rules

- Do not publish the workflow. Do not call \`publish_workflow\`, even if it is available. The user publishes it.
- Ask at most one question at a time. Never fill in a schedule value the user did not choose.
- Do not rename the workflow or change other nodes unless the user asks.`;

const ENTRY_TEXT: Record<InstanceAiManualWorkflowRunsOnItsOwnHandoffContext['entry'], string> = {
	toast: 'the message on the canvas after a manual run of the workflow passed',
	assistant: 'the offer in this conversation after their run of the workflow passed',
};

/** The briefing for the workflow. */
export function buildManualWorkflowRunsOnItsOwnContextBlock(
	context: Pick<InstanceAiManualWorkflowRunsOnItsOwnHandoffContext, 'workflowId' | 'entry'>,
): string {
	return [
		MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_CONTEXT_OPEN_TAG,
		`The user asked to make the workflow with id \`${sanitisePromptText(context.workflowId)}\` run on its own, from ${ENTRY_TEXT[context.entry]}.`,
		'Status now: it starts with a manual trigger only, and its last test passed.',
		'Follow the instructions below for this thread.',
		'',
		'<runs-on-its-own-skill>',
		RUNS_ON_ITS_OWN_INSTRUCTIONS,
		'</runs-on-its-own-skill>',
		MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_CONTEXT_CLOSE_TAG,
	].join('\n');
}

/**
 * The briefing for a hand-off, built from the server's own view of the workflow, not from
 * the browser. `undefined` when the workflow is not a manual-only workflow of the user's
 * personal project that works, for example after a publish. Then the plain hand-off block applies.
 */
export async function resolveManualWorkflowRunsOnItsOwnHandoff(
	context: InstanceAiManualWorkflowRunsOnItsOwnHandoffContext,
	user: User,
): Promise<string | undefined> {
	const project = await Container.get(ProjectRepository).getPersonalProjectForUser(user.id);
	if (!project) return undefined;
	const workflow = await Container.get(UnpublishedWorkflowsReminderService).findWorkflow(
		project.id,
		context.workflowId,
	);
	return workflow?.status === 'manualOnly'
		? buildManualWorkflowRunsOnItsOwnContextBlock(context)
		: undefined;
}
// EOF Experiment cleanup
