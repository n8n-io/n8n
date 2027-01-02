import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';
import { assistantRuntimeSchema, publicApiFields } from '../schemas';
import { setupItemProperties, setupTelemetryProperties } from '../setup-properties';

// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
const unpublishedWorkflowsReminderVariant = z
	.enum(['control', 'variant'])
	.describe('Variant of the 160_unpublished_workflows_reminder feature flag');
const unpublishedWorkflowsReminderTreatmentVariant = z
	.enum(['variant'])
	.describe('Treatment variant of the 160_unpublished_workflows_reminder feature flag');
const unpublishedWorkflowsReminderStatus = z
	.enum(['ready', 'needsTest', 'manualOnly', 'failed'])
	.describe(
		"From the last test run (the last full run, else the last run of single steps): 'ready' = real trigger and a full run of the current version passed without pinned data; 'needsTest' = real trigger and a run passed, but it needs one more full test; 'manualOnly' = manual trigger only and the run passed; 'failed' = the run failed",
	);
const unpublishedWorkflowsReminderSurface = z
	.enum(['workflows_list', 'assistant_home', 'assistant_thread', 'canvas', 'other'])
	.describe('The page where the user landed when the reminder was evaluated');
const unpublishedWorkflowsReminderTreatmentProperties = {
	variant: unpublishedWorkflowsReminderTreatmentVariant,
	// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
	'$feature/160_unpublished_workflows_reminder': unpublishedWorkflowsReminderTreatmentVariant,
};
// EOF Experiment cleanup

// Experiment cleanup (P-GROX-1969 trigger picker schedule first)
const triggerPickerScheduleFirstVariant = z
	.enum(['control', 'variant'])
	.describe('Variant of the 167_trigger_picker_schedule_first feature flag');
// EOF Experiment cleanup

// Experiment cleanup (169_clarify_publishing)
const clarifyPublishingVariant = z
	.enum(['control', 'variant-a', 'variant-b'])
	.describe('Variant of the 169_clarify_publishing feature flag');
const clarifyPublishingVariantA = z
	.enum(['variant-a'])
	.describe('The variant of the 169_clarify_publishing feature flag that shows the button');
// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
const manualWorkflowRunsOnItsOwnVariant = z
	.enum(['control', 'variant'])
	.describe('Variant of the 173_manual_workflow_runs_on_its_own feature flag');
const manualWorkflowRunsOnItsOwnTreatmentVariant = z
	.enum(['variant'])
	.describe('Treatment variant of the 173_manual_workflow_runs_on_its_own feature flag');
const manualWorkflowRunsOnItsOwnSurface = z
	.enum(['success_toast', 'assistant'])
	.describe(
		"'success_toast' = the toast after a manual workflow ran successfully on the canvas; 'assistant' = the offer in the Assistant after a workflow that it built ran successfully",
	);
const manualWorkflowRunsOnItsOwnThreadId = z
	.string()
	.describe(
		'The Assistant thread, to join the Assistant events of the thread (for example "User sent builder message")',
	);
const manualWorkflowRunsOnItsOwnTreatmentProperties = {
	variant: manualWorkflowRunsOnItsOwnTreatmentVariant,
	// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
	'$feature/173_manual_workflow_runs_on_its_own': manualWorkflowRunsOnItsOwnTreatmentVariant,
};
// EOF Experiment cleanup

export const WORKFLOW_TELEMETRY = defineTelemetryEvents({
	USER_GROUPED_NODES: {
		name: 'User grouped nodes',
		// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
		description:
			'The user created a node group on the workflow canvas. Empty groups report no node ids because their internal anchor is excluded.',
		properties: z.object({
			workflow_id: z.string(),
			group_id: z.string(),
			node_ids: z.array(z.string()),
			node_count: z.number(),
			group_title: z.string(),
			source: z.enum([
				'group-toolbar',
				'group-header',
				'keyboard-shortcut',
				'context-menu',
				'update-blocked-toast',
				'sub-workflow-extraction',
				// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
				'node-creator',
			]),
			push_ref: z.string(),
			// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
			is_empty: z.boolean().optional(),
			// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
			node_creator_open_source: z
				.enum([
					'context_menu',
					'no_trigger_execution_tooltip',
					'plus_endpoint',
					'add_input_endpoint',
					'trigger_placeholder_button',
					'node_shortcut',
					'replace_node_action',
					'node_connection_action',
					'node_connection_drop',
					'notice_error_message',
					'add_node_button',
					'add_evaluation_node_button',
					'templates_callout',
					'instance_ai',
				])
				.optional(),
		}),
	},
	USER_OPENED_WORKFLOW_EXECUTIONS_MENU: {
		name: 'User opened workflow executions menu',
		description: 'The user opened the executions menu in the workflow header.',
		properties: z.object({
			workflow_id: z.string(),
			execution_count: z
				.number()
				.describe('Number of executions loaded in the menu when the user opened it'),
		}),
	},
	// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
	USER_FILLED_EMPTY_GROUP: {
		name: 'User filled empty group',
		description:
			'The user added the first real node or node batch to a group that contained only its internal empty-group anchor.',
		properties: z.object({
			workflow_id: z.string(),
			group_id: z.string(),
			push_ref: z.string(),
			node_count_after: z.number(),
			connection_count_before_fill: z.number(),
		}),
	},
	// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
	USER_DELETED_LAST_NODE_FROM_GROUP: {
		name: 'User deleted last node from group',
		description:
			'The user deleted the last real node from a group and the editor replaced it with an internal empty-group anchor.',
		properties: z.object({
			workflow_id: z.string(),
			group_id: z.string(),
			push_ref: z.string(),
		}),
	},
	// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
	USER_DELETED_GROUP: {
		name: 'User deleted group',
		description:
			'The user deleted the final member of a group, which removed the group from the workflow.',
		properties: z.object({
			workflow_id: z.string(),
			group_id: z.string(),
			push_ref: z.string(),
			was_empty: z.boolean(),
		}),
	},
	// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
	USER_CONNECTED_EMPTY_GROUP: {
		name: 'User connected empty group',
		description:
			'The user added a connection whose source or target was a group that still contained only its internal empty-group anchor.',
		properties: z.object({
			workflow_id: z.string(),
			group_id: z.string(),
			push_ref: z.string(),
			was_first_connection: z.boolean(),
		}),
	},
	USER_ACTIVATED_WORKFLOW: {
		name: 'User activated workflow',
		// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
		description:
			'A workflow version became active. The empty-group count is calculated from that published version, not from the current draft. The engine properties are sent only when the engine v2 module is active.',
		properties: z.object({
			user_id: z.string(),
			workflow_id: z.string(),
			...publicApiFields.shape,
			source: z.enum(['ui', 'api', 'n8n-mcp', 'n8n-ai', 'import', 'review-approval', 'cli']),
			private_credentials_count: z.number(),
			private_credential_types: z.array(z.string()),
			// Experiment cleanup: remove with emptyCanvasGroups (121_empty_canvas_groups).
			empty_group_count: z.number().optional(),
			engine_type: z.enum(['v1', 'v2']).optional().describe('The engine of the published version'),
			previous_engine_type: z
				.enum(['v1', 'v2'])
				.optional()
				.describe('The engine of the version that was live before. Absent on a first publish'),
			engine_v2_incompatibilities: z
				.array(
					z.object({
						code: z.string(),
						kind: z.enum(['temporary', 'permanent', 'invalid']),
						severity: z.enum(['blocking', 'warning']),
					}),
				)
				.optional()
				.describe(
					'Sent only when the engine changes from v2 to v1. The engine v2 compatibility findings for the published version, one entry for each finding. Empty when the check finds nothing',
				),
		}),
	},
	USER_REQUESTED_WORKFLOW_TEST: {
		name: 'User requested workflow test',
		description:
			'The user started a manual workflow test from the AI Assistant setup panel. This event does not report execution success.',
		properties: z.object({
			...setupTelemetryProperties,
			source: z.literal('instance_ai_setup_panel'),
			workflow_id: z.string(),
			thread_id: z.string().optional(),
			test_request_id: z.string().optional(),
		}),
	},
	SETUP_TEST_FINISHED: {
		name: 'AI Assistant setup test finished',
		description:
			'The setup panel observed a terminal test result or a failed run request. A failed request does not prove that execution did not start. Leaving setup before the result can omit this event.',
		properties: z.object({
			...setupTelemetryProperties,
			source: z.literal('instance_ai_setup_panel'),
			workflow_id: z.string(),
			thread_id: z.string(),
			test_request_id: z.string(),
			execution_id: z.string().optional(),
			status: z.enum(['success', 'error', 'crashed', 'canceled', 'request_failed']),
		}),
	},
	SETUP_SAVED: {
		name: 'AI Assistant workflow setup saved',
		description:
			'A setup surface observed saved requirements after applying changes. Completion covers the observed setup requirements, not credential validity or edits made while setup is closed.',
		properties: z.object({
			...setupTelemetryProperties,
			instance_id: z.string(),
			workflow_id: z.string(),
			thread_id: z.string(),
			source: z.enum(['instance_ai_setup_wizard', 'instance_ai_setup_panel']),
			request_id: z.string().optional(),
			items: z.array(z.object({ ...setupItemProperties, completed: z.boolean() })),
			setup_complete: z.boolean(),
			// Optional: the setup panel sends this event outside an Assistant thread runtime.
			runtime: assistantRuntimeSchema.optional(),
		}),
	},
	MULTIPLE_NODES_SELECTED: {
		name: 'User selected multiple nodes',
		description:
			'The user has two or more nodes selected on the workflow canvas. Fires once the selection settles (debounced), covering all selection paths — rubber-band drag, shift-click, and select-all — so intermediate states during a drag are not reported. Groups are excluded from the count.',
		properties: z.object({
			workflow_id: z.string(),
			node_count: z.number().describe('Number of nodes selected once the selection settled'),
			push_ref: z.string().describe('Editor session ref, to join with other canvas events'),
		}),
	},
	INSTANCE_IMPORTED_WORKFLOW: {
		name: 'Instance imported workflow',
		description:
			'A source control pull or a CLI import wrote one workflow. Fires once for each imported workflow, and not for workflows that a policy blocked. These imports do not fire `User saved workflow`.',
		properties: z.object({
			user_id: z.string(),
			workflow_id: z.string(),
			source: z.enum(['source-control', 'cli']),
			time_saved_mode: z
				.enum(['fixed', 'dynamic'])
				.describe('How time saved is counted. Workflows without a mode count as fixed'),
			time_saved_per_execution: z
				.number()
				.optional()
				.describe('Fixed minutes saved for each execution. Absent when not set'),
			time_saved_node_count: z.number().describe('Enabled Track Time Saved nodes'),
			time_saved_node_modes: z
				.object({ once: z.number(), per_item: z.number() })
				.describe('Enabled Track Time Saved nodes, by calculation mode'),
		}),
	},
	NODE_IDS_HEALED: {
		name: 'Workflow node ids healed',
		description:
			'A published version about to be activated carried duplicate or missing node ids, so a corrected system-authored version was published in its place. `superseded` means the corrected version lost against a concurrent publish or unpublish and was discarded.',
		properties: z.object({
			workflow_id: z.string(),
			filled_count: z.number().describe('Nodes that had no id and received a fresh one'),
			reassigned_count: z
				.number()
				.describe('Nodes that shared their id with another node and received a fresh one'),
			dropped_count: z
				.number()
				.describe('Exact same-name duplicates removed in favor of their last occurrence'),
			superseded: z
				.boolean()
				.describe('Whether the corrected version lost the publish race and was discarded'),
		}),
	},
	// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
	UNPUBLISHED_WORKFLOWS_REMINDER_EXPOSED: {
		name: 'Unpublished workflows reminder exposed',
		description:
			'Fires once per user, in every variant including control, when the unpublished workflows reminder is evaluated in a later session than the signup session (the first activity after 30 idle minutes, or a new browser) and finds at least one unpublished workflow with a finished test run by the user or the Assistant. `statuses` holds the rows that the modal shows, or would show in control, so the arms compare by status.',
		properties: z.object({
			variant: unpublishedWorkflowsReminderVariant,
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/160_unpublished_workflows_reminder': unpublishedWorkflowsReminderVariant,
			surface: unpublishedWorkflowsReminderSurface,
			eligible_count: z
				.number()
				.describe(
					'Eligible workflows: never published, at least 2 nodes, a real trigger, and a finished test run by the user or the Assistant. The server returns only the 5 most recently tested, so the count is capped at 5',
				),
			statuses: z
				.array(unpublishedWorkflowsReminderStatus)
				.describe(
					'Status of each row that the modal shows (treatment) or would show (control), in row order: ready, needsTest, manualOnly, then failed last. At most 3',
				),
			trigger: z
				.enum(['idle_return', 'new_browser', 'test_mode'])
				.describe(
					"What started the later session: 'idle_return' = first click or key press, or app load, after 30 idle minutes in this browser; 'new_browser' = a browser without stored activity, at least 30 minutes after signup and with no workflow saved in the last 30 minutes; 'test_mode' = local test override",
				),
			idle_minutes: z
				.number()
				.nullable()
				.describe('Minutes since the last activity in this browser. Null for a new browser'),
			user_activated: z
				.boolean()
				.describe(
					'The user had a successful production run of a workflow before exposure (user setting `userActivated`). Lets the analysis keep only users who were not activated at exposure',
				),
		}),
	},
	USER_VIEWED_UNPUBLISHED_WORKFLOWS_REMINDER_MODAL: {
		name: 'User viewed unpublished workflows reminder',
		description:
			'The unpublished workflows reminder opened with up to 3 unpublished workflows. It opens at most once every 3 days in a later session, while the trial runs. The first opening follows the exposure.',
		properties: z.object({
			...unpublishedWorkflowsReminderTreatmentProperties,
			surface: unpublishedWorkflowsReminderSurface,
			workflow_count: z.number(),
			statuses: z
				.array(unpublishedWorkflowsReminderStatus)
				.describe('Status of each row, in row order'),
		}),
	},
	USER_CLOSED_UNPUBLISHED_WORKFLOWS_REMINDER_MODAL: {
		name: 'User closed unpublished workflows reminder',
		description:
			'The user closed the unpublished workflows reminder without picking a workflow (close button, Escape, or a click outside).',
		properties: z.object({
			...unpublishedWorkflowsReminderTreatmentProperties,
			workflow_count: z.number(),
		}),
	},
	USER_CLICKED_UNPUBLISHED_WORKFLOWS_REMINDER_WORKFLOW: {
		name: 'User clicked workflow in unpublished workflows reminder',
		description:
			'The user clicked a workflow in the unpublished workflows reminder, in the modal or on the workflow card in the workflows list.',
		properties: z.object({
			...unpublishedWorkflowsReminderTreatmentProperties,
			workflow_id: z.string(),
			status: unpublishedWorkflowsReminderStatus,
			source: z
				.enum(['modal', 'workflows_list'])
				.describe("'modal' = a modal row; 'workflows_list' = the button on the workflow card"),
			position: z.number().describe('1-based position of the workflow in the modal'),
			destination: z
				.enum(['assistant', 'editor', 'publish'])
				.describe(
					"'publish' = the canvas with the publish modal (ready workflows); 'editor' when n8n Assistant is not available on the instance",
				),
			resumed: z
				.boolean()
				.describe('true when it reopened the Assistant thread that an earlier click started'),
		}),
	},
	// EOF Experiment cleanup
	// Experiment cleanup (P-GROX-1969 trigger picker schedule first)
	TRIGGER_PICKER_SCHEDULE_FIRST_EXPOSED: {
		name: 'Trigger picker schedule first exposed',
		description:
			'Fires in every variant, including control, when the user opens the trigger list of the node creator. In the variant, the list shows On a schedule first, On app event second and Trigger manually third. Fires once per page load.',
		properties: z.object({
			variant: triggerPickerScheduleFirstVariant,
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/167_trigger_picker_schedule_first': triggerPickerScheduleFirstVariant,
		}),
	},
	// EOF Experiment cleanup
	// Experiment cleanup (169_clarify_publishing)
	CLARIFY_PUBLISHING_EXPOSED: {
		name: 'Clarify publishing exposed',
		description:
			'A user in the clarify publishing experiment met the exposure criteria: the workflow in the editor can be published now, was never published, and had a successful full manual run by the user in this page load. Fires at most once in a page load, for every arm at the same moment: `control`, `variant-a` and `variant-b`. Use it as the exposure of the experiment. Only `variant-a` shows a change at that moment (the highlighted Publish button, the message next to it and the Publish workflow button on the success toast). `variant-b` shows Turn on, Turn off and On on every surface, whatever the state of the workflow, so its exposure does not depend on what the user sees.',
		properties: z.object({
			criteria: z.enum(['first_publish']).describe("The exposure criteria. Always 'first_publish'"),
			workflow_id: z.string().describe('The workflow that met the criteria'),
			variant: clarifyPublishingVariant,
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/169_clarify_publishing': clarifyPublishingVariant,
		}),
	},
	USER_CLICKED_SUCCESS_TOAST_PUBLISH_WORKFLOW: {
		name: 'User clicked publish workflow CTA on success toast',
		description:
			'The user clicked the Publish workflow button on the success toast of a manual run. Only `variant-a` of the clarify publishing experiment shows the button. The click starts the publish flow of the editor header. It does not mean that the workflow was published.',
		properties: z.object({
			workflow_id: z.string(),
			variant: clarifyPublishingVariantA,
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/169_clarify_publishing': clarifyPublishingVariantA,
		}),
	},
	// EOF Experiment cleanup
	USER_CHANGED_NODE_VERSION: {
		name: 'User changed node version',
		description:
			'The user confirmed a version change in the node version picker and the editor applied it to the node. Fires once per applied change, before the follow-up save. Does not fire for undo or redo.',
		properties: z.object({
			workflow_id: z.string(),
			push_ref: z.string().describe('Editor session ref, to join with other canvas events'),
			node_id: z.string().describe('Id of the node whose version changed'),
			node_type: z
				.string()
				.describe('Full node type name as stored, including community node names'),
			from_version: z.number().describe('Node type version before the change'),
			to_version: z.number().describe('Node type version after the change'),
			set_aside_count: z
				.number()
				.describe('Non-blank parameter values that did not carry over to the new version'),
			changed_default_count: z
				.number()
				.describe('Parameters whose default differs in the new version'),
			removed_connection_count: z
				.number()
				.describe('Connections removed because the new version has no matching port'),
			credential_dropped: z
				.boolean()
				.describe(
					"Whether a credential on the node is unused by the new version with the node's current authentication, at apply time",
				),
		}),
	},
	USER_UNDID_NODE_VERSION_CHANGE: {
		name: 'User undid node version change',
		description:
			'The user clicked Undo in the version change banner and the node went back to its previous version. Does not fire for Ctrl+Z (which reports `User hit undo`) or when the revert is skipped. The banner Undo also reports `User hit undo`. Fires once per banner Undo, including after a redo, so it is not bounded by `User changed node version`.',
		properties: z.object({
			workflow_id: z.string(),
			push_ref: z.string().describe('Editor session ref, to join with other canvas events'),
			node_id: z.string().describe('Id of the node whose version changed'),
			node_type: z
				.string()
				.describe('Full node type name as stored, including community node names'),
			from_version: z
				.number()
				.describe('Version the node went back to; same orientation as the change being undone'),
			to_version: z.number().describe('Version the node was on before the undo'),
		}),
	},
	// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
	MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPOSED: {
		name: 'Manual workflow runs on its own exposed',
		description:
			'Fires in every variant, including control, when a surface of the manual workflow runs on its own experiment shows, or would show in control: an unpublished workflow with only a manual trigger runs successfully on the canvas, or the Assistant built a workflow with only a manual trigger and the user ran it successfully. Fires once per surface and workflow in a page load.',
		properties: z.object({
			variant: manualWorkflowRunsOnItsOwnVariant,
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/173_manual_workflow_runs_on_its_own': manualWorkflowRunsOnItsOwnVariant,
			surface: manualWorkflowRunsOnItsOwnSurface,
			workflow_id: z.string(),
			user_activated: z
				.boolean()
				.describe(
					'The user had a successful production run of a workflow before exposure (user setting `userActivated`, as the editor knows it). Lets the analysis keep only users who were not activated at exposure',
				),
			thread_id: manualWorkflowRunsOnItsOwnThreadId
				.optional()
				.describe(
					"Only for surface 'assistant'. " + manualWorkflowRunsOnItsOwnThreadId.description,
				),
		}),
	},
	USER_CLICKED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN: {
		name: 'User clicked make workflow run on its own',
		description:
			'The user asked to make a workflow with only a manual trigger run on its own: the toast button or the Assistant offer.',
		properties: z.object({
			...manualWorkflowRunsOnItsOwnTreatmentProperties,
			surface: manualWorkflowRunsOnItsOwnSurface,
			workflow_id: z.string(),
			destination: z
				.enum(['assistant', 'editor'])
				.describe("'editor' when n8n Assistant is not available on the instance"),
			thread_id: manualWorkflowRunsOnItsOwnThreadId
				.optional()
				.describe(
					"Only for surface 'assistant'. " + manualWorkflowRunsOnItsOwnThreadId.description,
				),
		}),
	},
	USER_DISMISSED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN: {
		name: 'User dismissed make workflow run on its own',
		description:
			'The user chose Keep it manual on the Assistant offer to make a workflow with only a manual trigger run on its own. The success toast has no close button, so it sends no dismissal.',
		properties: z.object({
			...manualWorkflowRunsOnItsOwnTreatmentProperties,
			surface: z.literal('assistant'),
			workflow_id: z.string(),
			thread_id: manualWorkflowRunsOnItsOwnThreadId,
		}),
	},
	MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_PUBLISH_OFFER_SHOWN: {
		name: 'Manual workflow runs on its own publish offer shown',
		description:
			'The Publish card showed in the Assistant thread of the manual workflow runs on its own experiment: the Assistant replaced the manual trigger and the workflow is not published yet. Treatment only. Fires once per workflow in a page load.',
		properties: z.object({
			...manualWorkflowRunsOnItsOwnTreatmentProperties,
			surface: manualWorkflowRunsOnItsOwnSurface.describe(
				'Where the user started the hand-off to the Assistant',
			),
			workflow_id: z.string(),
			thread_id: manualWorkflowRunsOnItsOwnThreadId,
		}),
	},
	USER_CLICKED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_PUBLISH: {
		name: 'User clicked publish on make workflow run on its own',
		description:
			'The user clicked Publish on the Publish card in the Assistant thread of the manual workflow runs on its own experiment. Treatment only.',
		properties: z.object({
			...manualWorkflowRunsOnItsOwnTreatmentProperties,
			surface: manualWorkflowRunsOnItsOwnSurface.describe(
				'Where the user started the hand-off to the Assistant',
			),
			workflow_id: z.string(),
			thread_id: manualWorkflowRunsOnItsOwnThreadId,
			published: z
				.boolean()
				.describe('Whether the publish succeeded. A failed publish shows the usual error'),
		}),
	},
	// EOF Experiment cleanup
});
