// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import type {
	InstanceAiUnpublishedWorkflowsReminderHandoffContext,
	UnpublishedWorkflowsReminderWorkflowStatus,
} from '@n8n/api-types';
import { ProjectRepository, type User } from '@n8n/db';
import { Container } from '@n8n/di';

import {
	UNPUBLISHED_WORKFLOWS_REMINDER_CONTEXT_CLOSE_TAG,
	UNPUBLISHED_WORKFLOWS_REMINDER_CONTEXT_OPEN_TAG,
	sanitisePromptText,
} from '../internal-messages';
import {
	UnpublishedWorkflowsReminderService,
	type ClassifiedWorkflow,
} from './unpublished-workflows-reminder.service';

/** How close the workflow is to running on its own. */
const STATUS_TEXT: Record<UnpublishedWorkflowsReminderWorkflowStatus, string> = {
	ready:
		'Ready to publish: it has a real trigger and its last full test of this version passed without pinned data. It only needs to be published.',
	needsTest:
		'Needs one full test: its last test passed, but only single steps ran, the workflow changed after the test, it used pinned data, or a node is not set up yet (for example a missing credential).',
	manualOnly:
		'Runs only on Execute: it starts with a manual trigger, and its last full test of this version passed without pinned data.',
	failed: 'Last test failed: its last test ended with an error.',
};

const MANUAL_TRIGGER_FIRST_STEP: Partial<
	Record<UnpublishedWorkflowsReminderWorkflowStatus, string>
> = {
	failed: 'fix it and test it',
	needsTest: 'test it',
};

/**
 * The publish-helper instructions. They live only in this hand-off block, and not in the
 * skill catalog, so the Assistant of users outside the experiment does not change.
 */
const PUBLISH_HELPER_INSTRUCTIONS = `# Publish helper

The user has a workflow that they already tested, and they want it to run on its own. Work on that one workflow only. Edit it in place. Do not build a new workflow.

## Process

1. Load \`workflow-builder\` for the edit mechanics, and in the same turn read the workflow with \`get_workflow_as_code\`. Say in one sentence what the workflow does today.
2. Do what its status needs:
   - **Last test failed**: read the last execution and find the cause. Tell the user in one sentence what was wrong. Fix it. If the fix needs something only the user has (a credential, an account, a value), ask for it first.
   - **Runs only on Execute** (manual trigger): ask how it should start before you change anything. Use \`ask_user\` with 2 or 3 options. Put the option that fits the workflow best first, and say in a few words why it fits. Always offer a schedule, and an app event when the workflow suggests one (for example, "When a new email arrives" for a workflow that handles leads or invoices). Then **replace** the manual trigger with the trigger the user picked. Do not keep the manual trigger next to it: the Execute button still tests a workflow without one.
   - **Needs one full test**: change nothing yet. If a node still needs setup (credentials or parameters), run \`setup_workflow\` through \`call_tool\` and follow what it returns. Test only after setup is done: a test with a node that is not set up does not show that the workflow works. If the workflow has pinned data, say in one sentence that a live run does not use it, and ask before you remove it, so that the test uses real data. Go to step 3.
   - **Ready to publish**: change nothing. Check it, then go to step 4.
3. Test the whole workflow once. If the new trigger needs a credential, set it up with the user first. If the test fails, find the cause, fix it, and test again.
4. When the test passes, load the \`publishing\` reference and run \`publish_workflow\` through \`call_tool\`. Opening the conversation from the unpublished workflows reminder counts as the user asking to publish, so you do not need to ask again. The user sees the usual publish approval card and approves the publish there. Never publish any other way.
5. After the publish, say in one sentence when it runs next (for example, "It runs every day at 8:00" or "It runs when a new email arrives"). If the user does not approve, say that nothing runs until they publish.

## Keep it short

- Ask at most one question at a time.
- Do not rename the workflow or change other nodes unless the user asks.`;

/** The briefing for the workflow, with the status that the server found. */
export function buildUnpublishedWorkflowsReminderContextBlock(
	workflow: Pick<ClassifiedWorkflow, 'id' | 'status' | 'startsWithManualTrigger'>,
): string {
	const firstStep = MANUAL_TRIGGER_FIRST_STEP[workflow.status];
	const manualTriggerNote =
		workflow.startsWithManualTrigger && firstStep
			? ` It also starts with a manual trigger: ${firstStep} first, then ask how it should start, as for **Runs only on Execute**.`
			: '';
	return [
		UNPUBLISHED_WORKFLOWS_REMINDER_CONTEXT_OPEN_TAG,
		`The user opened this conversation from the unpublished workflows reminder to finish the workflow with id \`${sanitisePromptText(workflow.id)}\` and get it running on its own.`,
		`Status now: ${STATUS_TEXT[workflow.status]}${manualTriggerNote}`,
		'Opening this from the unpublished workflows reminder counts as the user asking to publish this workflow.',
		'Follow the publish-helper instructions below for this thread.',
		'',
		'<publish-helper-skill>',
		PUBLISH_HELPER_INSTRUCTIONS,
		'</publish-helper-skill>',
		UNPUBLISHED_WORKFLOWS_REMINDER_CONTEXT_CLOSE_TAG,
	].join('\n');
}

/**
 * The briefing for a hand-off, built from the server's own view of the workflow, not from
 * the browser. `undefined` when the workflow is not an eligible workflow of the user's
 * personal project, for example after a publish. Then the plain hand-off block applies.
 */
export async function resolveUnpublishedWorkflowsReminderHandoff(
	context: InstanceAiUnpublishedWorkflowsReminderHandoffContext,
	user: User,
): Promise<string | undefined> {
	const project = await Container.get(ProjectRepository).getPersonalProjectForUser(user.id);
	if (!project) return undefined;
	const workflow = await Container.get(UnpublishedWorkflowsReminderService).findWorkflow(
		project.id,
		context.workflowId,
	);
	return workflow ? buildUnpublishedWorkflowsReminderContextBlock(workflow) : undefined;
}
// EOF Experiment cleanup
