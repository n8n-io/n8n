import {
	INSTANCE_AI_AGENT_FEEDBACK_CATEGORIES,
	INSTANCE_AI_AGENT_FEEDBACK_SEVERITIES,
	INSTANCE_AI_PREFILL_TYPES,
	assistantUsageTierSchema,
	instanceAiApprovalModeSchema,
	instanceAiAutoApprovalDeciderSchema,
	instanceAiConfirmationSeveritySchema,
	instanceContextAbsenceReasonSchema,
	instanceContextSurfaceSchema,
	INSTANCE_AI_PREFILL_TYPE_FALLBACK,
	INSTANCE_AI_THREAD_SOURCES,
	INSTANCE_AI_THREAD_SOURCE_FALLBACK,
} from '@n8n/api-types';
import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';
import { assistantRuntimeSchema as assistantRuntime, assistantSurfaceSchema } from '../schemas';
import { setupItemProperties, setupTelemetryProperties } from '../setup-properties';

/**
 * How each n8n Assistant setup component is configured. Source (who set it) and
 * type/provider (what it is) are separate properties on purpose: an env-var
 * Daytona sandbox reports sandbox_source 'env' and sandbox_type 'daytona',
 * so neither dimension shadows the other.
 */
const setupSnapshotProps = {
	model_source: z
		.enum(['ui', 'env', 'none'])
		.describe('Whether the model is configured via a UI credential, env vars, or not at all'),
	model_provider: z
		.string()
		.nullable()
		.describe("Model provider, e.g. 'anthropic'. Null when not configured or not derivable"),
	model_name: z
		.string()
		.nullable()
		.describe(
			'Selected model name. Null when not configured; on the page-view event also null when the name is env-managed, which the emitting frontend cannot resolve — "AI Assistant setup completed" carries the resolved name',
		),
	sandbox_source: z.enum(['ui', 'env', 'none']),
	sandbox_type: z.enum(['n8n-sandbox', 'daytona']).nullable(),
	web_search_source: z
		.enum(['ui', 'env', 'disabled', 'none', 'native'])
		.describe(
			"'native' uses the model provider. 'disabled' means the admin turned web search off, which counts as decided",
		),
	web_search_provider: z.enum(['brave', 'searxng', 'native']).nullable(),
};

/** Shared by the events that fire when the user leaves with an active run. */
const isAwaitingUser = z
	.boolean()
	.describe('The run is paused until the user answers a confirmation or question');

/** The current turn of the thread when the event fires. Shared by the away events. */
const currentTurnProps = {
	turn_number: z
		.number()
		.int()
		.nonnegative()
		.describe('The current turn: the user messages in the thread so far. The first message is 1'),
	turn_has_artifact: z
		.boolean()
		.describe(
			'The agent built, changed or opened an artifact in the current turn so far. A resource that the user attached to the message does not count',
		),
};

export { ASSISTANT_RUNTIMES, type AssistantRuntime } from '../schemas';

const freeNudgeVariant = z.enum(['control', 'variant-1', 'variant-2']);
const freeNudgeTreatmentVariant = z.enum(['variant-1', 'variant-2']);
const workflowPreviewsAboveAssistantVariant = z.enum(['control', 'variant']);
const draftWorkflowPreviewVariant = z.enum(['control', 'variant']);
const draftWorkflowPreviewProps = {
	thread_id: z.string(),
	run_id: z.string(),
	variant: draftWorkflowPreviewVariant.describe(
		'Variant of the 137_instance_ai_draft_workflow_preview feature flag the user saw',
	),
	// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
	'$feature/137_instance_ai_draft_workflow_preview': draftWorkflowPreviewVariant,
	// Optional so the events of the current runtime stay as they are.
	runtime: assistantRuntime.optional(),
};
const taxonomyInspirationVariant = z.enum(['control', 'variant']);
const forceFirstWorkflowVariant = z.enum(['control', 'variant']);
const forceFirstWorkflowStep = z.enum([
	'summary',
	'schedule',
	'email',
	'connect',
	'test',
	'publish',
]);
const assistantMentionKind = z.enum(['workflow', 'node', 'group', 'agent', 'gateway_action']);
const assistantMentionTriggerSource = z.enum(['typed', 'button']);
/** Cap on the query text the empty-search event carries; the emitter cuts to it after redaction. */
export const ASSISTANT_MENTION_QUERY_TEXT_MAX_LENGTH = 100;
// The composer has no thread on the empty view until the first send, so every
// mention event carries an explicit null there rather than omitting the column.
const assistantMentionThreadId = z
	.string()
	.nullable()
	.describe('Thread the composer belongs to. Null before the first message creates one');
const mentionCount = z.number().int().nonnegative();
// One object rather than one column per kind: the picker will grow to agents,
// data tables and more, and each new kind adds a key here, never a column on the
// event. Keys match the `kind` values of the mention events.
const assistantMentionCounts = z
	.object({
		total: mentionCount.describe('Sum of all kinds. Stable predicate for "has mentions"'),
		workflow: mentionCount,
		node: mentionCount,
		group: mentionCount,
		agent: mentionCount,
		gateway_action: mentionCount,
	})
	.describe('Picker mentions attached to the message, by kind');
// Shared by the send and response events so context cuts use the same columns.
const mentionContextProperties = {
	mention_counts: assistantMentionCounts,
	attachment_count: z
		.number()
		.int()
		.nonnegative()
		.describe(
			'All outbound attachments: files, workflows, agents, nodes, and selected app preview elements, including ones the host adds',
		),
	selected_element_count: z
		.number()
		.int()
		.nonnegative()
		.describe('Selected app preview elements included in the outbound attachments'),
};
// Experiment cleanup: remove with openWorkflowInAssistant.
const openWorkflowInAssistantVariant = z.enum(['control', 'variant']);

const approvalModeProperty = z
	.enum(instanceAiApprovalModeSchema.options)
	.optional()
	.describe('The approval mode of the run: auto or manual. Absent when the mode is not known');

// Both taxonomies are owned by `@n8n/api-types`, beside the request schemas that
// enforce them; the fallbacks are read-path only, so no caller can declare them.
const threadActionSource = z.enum([
	...INSTANCE_AI_THREAD_SOURCES,
	INSTANCE_AI_THREAD_SOURCE_FALLBACK,
]);
const prefillType = z.enum([...INSTANCE_AI_PREFILL_TYPES, INSTANCE_AI_PREFILL_TYPE_FALLBACK]);

// Experiment cleanup (162_onboarding_builds_prompt)
const onboardingPromptVariant = z.literal('variant');
const onboardingPromptProperties = {
	variant: onboardingPromptVariant,
	// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
	'$feature/162_onboarding_builds_prompt': onboardingPromptVariant,
	onboarding_action: z
		.enum(['build', 'edit'])
		.describe(
			'The action the editor received from Cloud. A build can fall back to manual submission.',
		),
};
// EOF Experiment cleanup

const instanceContextTurnSchema = z.object({
	hub_skill_snapshot_sequence: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.describe(
			'Cumulative Hub skill snapshot number. Select the highest number per run_id; do not sum snapshots.',
		),
	hub_skill_attempt_count: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.describe(
			'Distinct main Hub skill load tool calls, including failed and pending calls. Measures Assistant selection intent.',
		),
	hub_skill_load_count: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.describe(
			'Successful main Hub skill loads. Does not prove that the model followed the instructions.',
		),
	hub_skill_failure_count: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.describe('Failed main Hub skill attempts.'),
	hub_skill_reference_attempt_count: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.describe('Distinct Hub reference read tool calls, including failed and pending calls.'),
	hub_skill_reference_read_count: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.describe('Successful Hub reference reads. Not main skill loads.'),
	hub_skill_reference_failure_count: z
		.number()
		.int()
		.nonnegative()
		.optional()
		.describe('Failed Hub reference reads.'),
	hub_skill_attempted_ids: z
		.array(z.string())
		.optional()
		.describe(
			'Distinct canonical Hub IDs requested in main load calls in this run. Unknown IDs are omitted. Built-ins are excluded.',
		),
	hub_skill_loaded_ids: z
		.array(z.string())
		.optional()
		.describe(
			'Distinct canonical Hub IDs successfully loaded in this run. Unknown IDs are omitted. Built-ins are excluded.',
		),
	hub_skill_failures: z
		.array(
			z.object({
				operation: z.enum(['main', 'reference']),
				reason: z.enum([
					'temporarily_unavailable',
					'unavailable',
					'invalid_reference',
					'tool_error',
				]),
				count: z.number().int().nonnegative(),
			}),
		)
		.optional()
		.describe(
			'Cumulative failed tool calls by operation and bounded reason. Contains no error text.',
		),
	surface: assistantSurfaceSchema,
	runtime: assistantRuntime,
	user_id: z.string(),
	thread_id: z.string().optional(),
	run_id: z.string().describe('Turn ID shared by all segments'),
	segment: z
		.enum(['whole', 'suspended', 'resumed'])
		.describe(
			'Whole turn, pause for input, or final resumed segment. A turn can pause more than once.',
		),
	instance_context_enabled: z.boolean().describe('Instance activity gate result'),
	node_usage_enabled: z.boolean().describe('Per-user node usage gate result'),
	context_depth: z
		.number()
		.int()
		.describe(
			'Deepest attempted read: 0 none, 1 activity list, 2 activity expand or node usage, 3 workflow inspection',
		),
	context_surfaces: z
		.array(z.enum(instanceContextSurfaceSchema.options))
		.describe('Distinct context surfaces called in this segment'),
	asked_clarifying_question: z
		.boolean()
		.describe('This segment asked for missing information. Combine segments with OR.'),
	tool_calls: z.number().int().describe('Total tool calls in this segment'),
	usage_tier: z
		.enum(assistantUsageTierSchema.options)
		.describe(
			'How much this segment used the Assistant, from tools that returned a result and were not denied. strict: built, changed or ran something. broad: only read the instance, debugged, or searched the docs or the web. none: only questions, node lookups or internal steps. Take the highest tier per run_id. The broad metric counts broad and strict.',
		),
	tools_used: z
		.array(z.string())
		.describe(
			'The tools that usage_tier counts, each once and sorted. skills and eval-config add the action, for example skills:list. MCP tools and other tools that are not built in show as other, the Browser Use tools as browser, and the agent sandbox tools as workspace.',
		),
	turn_prompt_tokens: z
		.number()
		.int()
		.optional()
		.describe('Measured prompt tokens for this segment'),
	turn_completion_tokens: z
		.number()
		.int()
		.optional()
		.describe('Measured completion tokens for this segment'),
	turn_total_tokens: z.number().int().optional().describe('Measured total tokens for this segment'),
	turn_cost_usd: z.number().optional().describe('Estimated segment cost from model prices'),
	status: z
		.enum(['completed', 'cancelled', 'errored', 'suspended'])
		.describe('How this segment ended'),
});

// Experiment cleanup (158_build_manually_by_default)
const buildManuallyVariant = z.enum(['control', 'canvas', 'canvas-composer']);
const buildManuallyComposerVariant = z.literal('canvas-composer');
const buildManuallyComposerProps = {
	variant: buildManuallyComposerVariant,
	'$feature/158_build_manually_by_default': buildManuallyComposerVariant,
};
// EOF Experiment cleanup

export const INSTANCE_AI_TELEMETRY = defineTelemetryEvents({
	SETUP_PANEL_STATE_OBSERVED: {
		name: 'AI Assistant setup panel state observed',
		description:
			'The setup panel observed a new requirement snapshot. Also fires when no setup is needed, including workflows whose credentials were already connected.',
		properties: z.object({
			...setupTelemetryProperties,
			workflow_id: z.string(),
			thread_id: z.string(),
			credential_count: z.number(),
			pending_credential_count: z.number(),
			pending_parameter_count: z.number(),
			already_connected_count: z.number(),
		}),
	},
	SETUP_PANEL_ITEM_SHOWN: {
		name: 'AI Assistant setup panel item shown',
		description:
			'A setup checklist row became visible. Reopening the same row within the mounted panel does not emit another event.',
		properties: z.object({
			...setupTelemetryProperties,
			workflow_id: z.string(),
			thread_id: z.string(),
			kind: z.enum(['credential', 'parameters', 'details']),
			credential_type: z.string().optional(),
			parameter_count: z.number(),
			items: z.array(z.object(setupItemProperties)).optional(),
		}),
	},
	SETUP_PANEL_DISMISSED: {
		name: 'AI Assistant setup panel dismissed',
		description:
			'A visible setup panel closed. The reason separates navigation and removed requirements from a finished execution or an explicit dismissal.',
		properties: z.object({
			...setupTelemetryProperties,
			workflow_id: z.string(),
			thread_id: z.string(),
			reason: z.enum([
				'navigation',
				'items_removed',
				'execution_succeeded',
				'execution_finished',
				'user_dismissed',
			]),
		}),
	},
	USER_CLICKED_AI_CREDIT_BALANCE: {
		name: 'User clicked AI credit balance',
		description:
			'The user clicked the n8n Assistant credit balance button to open or close the balance dropdown.',
		properties: z.object({}),
	},
	FREE_NUDGE_EXPOSED: {
		name: 'Instance AI free nudge exposed',
		description:
			'An eligible user reached the Instance AI empty state for the free-use nudge experiment, including the control variant.',
		properties: z.object({
			variant: freeNudgeVariant,
			'$feature/105_instance_ai_free_nudge': freeNudgeVariant,
		}),
	},
	// Experiment cleanup (137_instance_ai_draft_workflow_preview)
	DRAFT_WORKFLOW_PREVIEW_EXPOSED: {
		name: 'AI Assistant draft workflow preview exposed',
		description:
			'A user assigned to the draft workflow preview experiment (137), including the control variant, sent a message that made the n8n Assistant start work on a workflow. Fires once per run, when the first workflow builder or the first workflow draft of the run appears. This is the denominator for the canvas render and abandon events.',
		properties: z.object({
			...draftWorkflowPreviewProps,
			is_new_workflow: z
				.boolean()
				.describe('True when the run builds a workflow that was not saved before'),
		}),
	},
	WORKFLOW_CANVAS_FIRST_RENDERED: {
		name: 'AI Assistant workflow canvas first rendered',
		description:
			'The n8n Assistant preview first showed a workflow canvas during a run of the draft workflow preview experiment (137). Fires at most once per run for each canvas kind: once for the staging canvas of a new workflow, once for the first unsaved draft, once for the first saved workflow. A staging render before exposure is sent at exposure, with the time of the render.',
		properties: z.object({
			...draftWorkflowPreviewProps,
			canvas_kind: z
				.enum(['staging', 'draft', 'saved'])
				.describe(
					'staging: the canvas of a new workflow with the node types the agent read, before the first compile. draft: the unsaved workflow compiled from the agent source. saved: the workflow after the build saved it',
				),
			ms_since_message: z
				.number()
				.int()
				.describe('Milliseconds from the user message that started the run to the render'),
			is_new_workflow: z.boolean(),
		}),
	},
	RUN_ABANDONED: {
		name: 'AI Assistant run abandoned',
		description:
			'The user stopped or left an n8n Assistant run while the agent was responding, in a run that fired "AI Assistant draft workflow preview exposed". Fires at most once per run. A tab close is sent on page hide and can be lost.',
		properties: z.object({
			...draftWorkflowPreviewProps,
			reason: z
				.enum(['stopped', 'left'])
				.describe(
					'stopped: the user pressed stop. left: the user left the thread or closed the page',
				),
			ms_since_message: z
				.number()
				.int()
				.describe('Milliseconds from the user message that started the run to the abandon'),
			canvas_state: z
				.enum(['none', 'staging', 'draft', 'saved'])
				.describe('The most complete canvas the user saw in this run before abandoning it'),
		}),
	},
	// EOF Experiment cleanup
	// Experiment cleanup (124_workflow_previews_above_assistant)
	WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_EXPOSED: {
		name: 'AI Assistant workflow previews above assistant exposed',
		description:
			'A user assigned to the workflow previews experiment (124) reached the n8n Assistant empty state, the view that hosts the previews above the chat input, including the control variant. Fires once per visit to that view. Does not fire on a thread, nor for the proactive starter, split empty-state, or n8n Chat agent picker layouts, which replace this view.',
		properties: z.object({
			variant: workflowPreviewsAboveAssistantVariant.describe(
				'Variant of the 124_workflow_previews_above_assistant feature flag the user saw',
			),
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/124_workflow_previews_above_assistant': workflowPreviewsAboveAssistantVariant,
		}),
	},
	// EOF Experiment cleanup
	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	INSPIRATION_FROM_TAXONOMY_EXPOSED: {
		name: 'AI Assistant inspiration from taxonomy exposed',
		description:
			'A sales-and-marketing respondent assigned to 142_aia_inspiration_from_taxonomy_v3 reached the n8n Assistant empty state, the view that shows the prompt suggestions, including the control variant. Fires once per visit. Does not fire on a thread, nor for the proactive starter, split empty-state, or workflow-preview layouts, which replace this suggestion list. Does not fire while the n8n Chat agent picker shows agents. Fires when the picker loads no agents and gives the suggestion list back. Not fired for any other experiment.',
		properties: z.object({
			variant: taxonomyInspirationVariant.describe(
				'Variant of the 142_aia_inspiration_from_taxonomy_v3 feature flag the user saw: control or variant',
			),
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/142_aia_inspiration_from_taxonomy_v3': taxonomyInspirationVariant,
		}),
	},
	// EOF Experiment cleanup
	// Experiment cleanup (151_force_first_workflow)
	FORCE_FIRST_WORKFLOW_EXPOSED: {
		name: 'Force first workflow exposed',
		description:
			'An eligible new cloud user was assigned to 151_force_first_workflow, including the control variant. Fires once per user when the post-signup landing decides between the guided first-workflow flow and the existing onboarding.',
		properties: z.object({
			variant: forceFirstWorkflowVariant.describe('Variant of the feature flag the user saw'),
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/151_force_first_workflow': forceFirstWorkflowVariant,
		}),
	},
	FORCE_FIRST_WORKFLOW_STEP_COMPLETED: {
		name: 'Force first workflow step completed',
		description:
			'The user finished a step of the guided first-workflow flow. The connect step reports whether the mailbox got connected, and the test step whether the test run succeeded.',
		properties: z.object({
			variant: forceFirstWorkflowVariant,
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/151_force_first_workflow': forceFirstWorkflowVariant,
			step: forceFirstWorkflowStep,
			succeeded: z
				.boolean()
				.optional()
				.describe(
					'Only on the connect and test steps: whether the mailbox got connected, or the test run succeeded',
				),
		}),
	},
	FORCE_FIRST_WORKFLOW_SKIPPED: {
		name: 'Force first workflow skipped',
		description:
			'The user left the guided first-workflow flow with the Skip button before publishing.',
		properties: z.object({
			variant: forceFirstWorkflowVariant,
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/151_force_first_workflow': forceFirstWorkflowVariant,
			step: forceFirstWorkflowStep.describe('The step the user was on when they skipped'),
		}),
	},
	FORCE_FIRST_WORKFLOW_PUBLISHED: {
		name: 'Force first workflow published',
		description: 'The user published the workflow that the guided first-workflow flow built.',
		properties: z.object({
			variant: forceFirstWorkflowVariant,
			// eslint-disable-next-line @typescript-eslint/naming-convention -- PostHog feature property
			'$feature/151_force_first_workflow': forceFirstWorkflowVariant,
			workflow_id: z.string(),
		}),
	},
	// EOF Experiment cleanup
	FREE_NUDGE_DISMISSED: {
		name: 'Instance AI free nudge dismissed',
		description: 'The user dismissed a visible Instance AI free-use nudge.',
		properties: z.object({
			variant: freeNudgeTreatmentVariant,
			'$feature/105_instance_ai_free_nudge': freeNudgeTreatmentVariant,
		}),
	},
	// Experiment cleanup: remove with openWorkflowInAssistant.
	OPEN_BY_DEFAULT_NOTIFICATION_SHOWN: {
		name: 'Open in assistant notification shown',
		description:
			'The open-by-default experiment notification rendered after a workflow list card auto-opened in the n8n Assistant.',
		properties: z.object({
			workflow_id: z.string().nullable(),
			variant: openWorkflowInAssistantVariant,
			'$feature/108_open_workflow_in_assistant': openWorkflowInAssistantVariant,
		}),
	},
	OPEN_BY_DEFAULT_NOTIFICATION_ACTION: {
		name: 'Open in assistant notification actioned',
		description: 'The user acted on the open-by-default experiment notification.',
		properties: z.object({
			method: z.enum(['got_it', 'never_show_again', 'close', 'settings_link']),
			variant: openWorkflowInAssistantVariant,
			'$feature/108_open_workflow_in_assistant': openWorkflowInAssistantVariant,
		}),
	},
	APPROVAL_MODE_CHANGED: {
		name: 'User changed AI Assistant approval mode',
		description:
			'The user picked an approval mode in the n8n Assistant chat. Manual shows an approval card for each action set to Ask first. Auto lets a judge model run the action or show the card.',
		properties: z.object({
			mode: z.enum(instanceAiApprovalModeSchema.options),
			previous_mode: z.enum(instanceAiApprovalModeSchema.options),
			thread_id: z.string().optional(),
		}),
	},
	ASSISTANT_SENT_FEEDBACK: {
		name: 'AI Assistant sent feedback',
		description:
			'The n8n Assistant called send_feedback because it was not sure how to do something, a tool or n8n behaved wrong, or n8n could not do what the user needed. Not sent when the instance does not share data.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string().optional(),
			run_id: z.string().optional(),
			category: z.enum(INSTANCE_AI_AGENT_FEEDBACK_CATEGORIES),
			severity: z
				.enum(INSTANCE_AI_AGENT_FEEDBACK_SEVERITIES)
				.describe(
					'blocked: the task could not finish. workaround: the agent continued another way',
				),
			summary: z
				.string()
				.describe('Written by the agent. Secrets and personal data are removed before sending'),
			tool_name: z.string().optional().describe('The tool that the feedback is about'),
		}),
	},
	BUILDER_ASKED_FOR_INPUT: {
		name: 'Builder asked for input',
		description:
			'The n8n Assistant showed a card that waits for the user: an approval, questions, a setup or credential request, or an MCP connection. Fires once per card. input_thread_id joins it with User finished providing input.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			input_thread_id: z.string().describe('Joins the card with the answer events of the card'),
			type: z
				.string()
				.describe(
					"approval, setup, credential-setup, mcp-connect, or the card's input type for other cards",
				),
			num_steps: z.number().int().describe('Questions, setup or credential requests on the card'),
			contains_templated_cred: z.boolean(),
			tool_call_id: z
				.string()
				.optional()
				.describe(
					'The tool call that waits for the card. Joins it with AI Assistant decided approval in auto mode',
				),
			tool_name: z.string().optional(),
			severity: z.enum(instanceAiConfirmationSeveritySchema.options).optional(),
			approval_mode: approvalModeProperty,
			runtime: assistantRuntime,
		}),
	},
	APPROVAL_DECIDED_IN_AUTO_MODE: {
		name: 'AI Assistant decided approval in auto mode',
		description:
			'Auto mode reviewed an action set to Ask first before its approval card showed. Fires once per reviewed action, with whether the action ran without a card or the card showed.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			run_id: z.string(),
			tool_call_id: z
				.string()
				.optional()
				.describe('Joins the decision with Builder asked for input when the card showed'),
			tool_name: z.string(),
			is_mcp_tool: z.boolean(),
			severity: z.enum(instanceAiConfirmationSeveritySchema.options),
			route: z
				.enum(['always-ask', 'low-risk', 'judge'])
				.describe(
					'always-ask and low-risk are fixed rules. judge is every other action: the judge model decides, except for an MCP call that is too long to check, which a rule sends to the card (decided_by rule)',
				),
			decision: z.enum(['approve', 'ask']).describe('approve ran the action without a card'),
			decided_by: z.enum(instanceAiAutoApprovalDeciderSchema.options),
			judge_failed: z.boolean().describe('The judge model failed or timed out, so the card showed'),
			judge_failure_reason: z
				.enum(['timeout', 'stopped', 'invalid_output', 'http_error', 'network_error', 'unknown'])
				.optional()
				.describe(
					'Why the judge failed. timeout: the review deadline ended the call. stopped: the run stopped during the review. invalid_output: the model answered without a valid verdict. http_error: the provider answered with an error status (see judge_http_status). network_error: the provider did not answer. Absent when the judge did not fail',
				),
			judge_http_status: z
				.number()
				.optional()
				.describe('The HTTP status of the provider answer when judge_failure_reason is http_error'),
			judge_duration_ms: z.number().optional().describe('The judge model call alone'),
			review_duration_ms: z
				.number()
				.optional()
				.describe(
					'The whole review of an action that went to the judge: judge model setup, thread read and judge call',
				),
			judge_model: z.string().optional(),
		}),
	},
	USER_STOPPED_RUN: {
		name: 'User stopped AI Assistant run',
		description:
			'The user stopped the n8n Assistant while it was working, for example with the stop button. On the instance-ai runtime, fires once per stop request, also when no run is active. On the agents runtime, fires only when a turn was running or waiting for the user.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			runtime: assistantRuntime,
		}),
	},
	BROWSER_TASK_STARTED: {
		name: 'AI Assistant browser task started',
		description:
			'The n8n Assistant started a cloud browser task as a background job. Agents runtime only. Fires once for each task.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			task_id: z.string().describe('The id of the background job that runs the task'),
		}),
	},
	BROWSER_TASK_ENDED: {
		name: 'AI Assistant browser task ended',
		description:
			'A cloud browser task of the n8n Assistant ended: it completed, failed, timed out or was cancelled. Agents runtime only. Fires once for each task, when its background job ends.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			task_id: z.string().describe('The id of the background job that runs the task'),
			outcome: z
				.enum(['succeeded', 'partial', 'blocked', 'denied', 'failed', 'cancelled', 'unreported'])
				.describe(
					"How the task ended. 'partial' means the task did some of the work, but not all of it. 'unreported' means the browser agent did not name an outcome in its report",
				),
			duration_ms: z
				.number()
				.nullable()
				.describe('From the start of the task to its end. Null when the end time is not known'),
		}),
	},
	BROWSER_SESSION_STARTED: {
		name: 'AI Assistant browser session started',
		description:
			'A cloud browser task of the n8n Assistant opened a browser session. Agents runtime only. A task can open more than one session, or none.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			task_id: z.string().describe('The id of the background job that runs the task'),
			session_id: z.string().describe('Identifies the browser session across all its events'),
			opened_with_saved_login: z.boolean(),
		}),
	},
	BROWSER_SESSION_ENDED: {
		name: 'AI Assistant browser session ended',
		description:
			'A browser session of an n8n Assistant cloud browser task ended. Agents runtime only. Does not fire for a session that is open when n8n stops without a shutdown.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			task_id: z.string().describe('The id of the background job that runs the task'),
			session_id: z.string().describe('Identifies the browser session across all its events'),
			opened_with_saved_login: z.boolean(),
			duration_ms: z.number(),
			end_reason: z
				.enum([
					'replaced',
					'task_ended',
					'shutdown',
					'idle_timeout',
					'user_control_timeout',
					'connection_lost',
				])
				.describe(
					"'replaced': the task opened a new session. 'task_ended': the run of the task ended",
				),
		}),
	},
	USER_INITIATED_BROWSER_TAKEOVER: {
		name: 'User initiated browser takeover',
		description:
			'The user took control of the cloud browser of an n8n Assistant task before the Assistant asked them to. Agents runtime only.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			task_id: z.string().describe('The id of the background job that runs the task'),
			session_id: z.string().describe('Identifies the browser session across all its events'),
		}),
	},
	ASSISTANT_INITIATED_BROWSER_TAKEOVER: {
		name: 'Assistant initiated browser takeover',
		description:
			'The n8n Assistant asked the user to take control of the cloud browser of a task, for example to sign in. Agents runtime only. Does not fire when the user already has control.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			task_id: z.string().describe('The id of the background job that runs the task'),
			session_id: z.string().describe('Identifies the browser session across all its events'),
			is_login_request: z.boolean().describe('The Assistant asked the user to sign in'),
		}),
	},
	USER_RETURNED_BROWSER_CONTROL: {
		name: 'User returned browser control',
		description:
			'The user gave control of the cloud browser of an n8n Assistant task back to the Assistant. Agents runtime only. Does not fire when the session ends while the user has control.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			task_id: z.string().describe('The id of the background job that runs the task'),
			session_id: z.string().describe('Identifies the browser session across all its events'),
			initiated_by: z
				.enum(['user', 'assistant'])
				.describe('Who asked first for the user to have control'),
		}),
	},
	BROWSER_SAVED_LOGIN_UPDATED: {
		name: 'AI Assistant browser saved login updated',
		description:
			'What happened to a cloud browser login of the n8n Assistant. Fires when the user gives control back with or without saving the login they made, when the session ends, and when the user deletes a saved login in their settings. Agents runtime only, except for deletes in the settings.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string().optional().describe('Absent for a delete in the settings'),
			task_id: z
				.string()
				.optional()
				.describe(
					'The id of the background job that runs the task. Absent for a delete in the settings',
				),
			session_id: z
				.string()
				.optional()
				.describe(
					'Identifies the browser session across all its events. Absent for a delete in the settings',
				),
			result: z
				.enum(['saved', 'save_declined', 'save_failed', 'removed', 'deleted'])
				.describe(
					"'saved': the user chose to save the login, and it was saved when the session ended. 'save_declined': the user could save the login, and gave control back without saving it. 'save_failed': the user chose to save it, and it was not saved. 'removed': n8n deleted the saved login that the session used, because it could hold the data of other sites. 'deleted': the user deleted it in their settings",
				),
			reason: z
				.enum([
					'not_allowed_by_setting',
					'provider_error',
					'session_disconnected',
					'other_sites_not_cleared',
				])
				.optional()
				.describe(
					"Why the save failed, or why the login was removed. 'not_allowed_by_setting': when the session ended, the saved login setting did not allow the site, or saved logins were off. 'provider_error': the provider did not save it. 'session_disconnected': the connection dropped after the session loaded another site, so n8n could not clear it. 'other_sites_not_cleared': n8n could not clear the other sites that the session loaded. Only for 'save_failed' and 'removed'",
				),
		}),
	},
	CLOUD_BROWSER_CONFIGURATION_CHANGED: {
		name: 'AI Assistant cloud browser configuration changed',
		description:
			'Whether the n8n Assistant can use the cloud browser on this instance, and the rules for saved logins. Fires one time for each instance with the source initial, and then when one of the properties changes. Does not fire while the n8n Assistant is off. The last event of an instance gives its current configuration.',
		properties: z.object({
			source: z
				.enum(['initial', 'admin', 'system'])
				.describe(
					"'initial': the first report of the instance. 'admin': an admin saved the Assistant settings. 'system': something else changed it, for example the rollout or an environment variable",
				),
			cloud_browser_state: z
				.enum(['available', 'disabled_by_admin', 'not_rolled_out', 'unsupported'])
				.describe(
					"'not_rolled_out': the rollout flag is off for the instance. 'unsupported': the instance has no AI gateway browser use, or more than one process runs agent executions",
				),
			saved_logins_mode: z
				.enum(['off', 'all', 'only', 'except'])
				.describe(
					"The sites where users can save a login. 'only': only the listed sites. 'except': all sites but the listed ones",
				),
			saved_login_site_count: z
				.number()
				.describe("The number of listed sites for 'only' and 'except'"),
		}),
	},
	DEFAULT_EDITOR_PREFERENCE_CHANGED: {
		name: 'Default editor preference changed',
		description: 'The user saved the default-editor preference on the n8n Assistant settings page.',
		properties: z.object({
			value: z.enum(['assistant', 'manual']),
			variant: openWorkflowInAssistantVariant,
			'$feature/108_open_workflow_in_assistant': openWorkflowInAssistantVariant,
		}),
	},
	MANUAL_EDITOR_OPENED: {
		name: 'Manual editor opened from assistant',
		description: 'The user clicked the Manual Editor button on a workflow artifact tab.',
		properties: z.object({
			workflow_id: z.string(),
			thread_id: z.string().optional(),
			variant: openWorkflowInAssistantVariant,
			'$feature/108_open_workflow_in_assistant': openWorkflowInAssistantVariant,
		}),
	},
	USER_CLICKED_AI_ASSISTANT_INPUT_PLUS_BUTTON: {
		name: 'User clicked AI Assistant input plus button',
		description: 'The user clicked the plus button in the n8n Assistant input.',
		properties: z.object({}),
	},
	USER_VIEWED_FIX_WITH_ASSISTANT_NUDGE: {
		name: 'User viewed fix with Assistant nudge',
		description:
			'The Fix with Assistant button was shown inside a workflow error toast. Fires once for each toast that receives the button.',
		properties: z.object({
			variant: z
				.enum(['control', 'variant'])
				.optional()
				.meta({ deprecated: true })
				.describe('Deprecated: the experiment arm. No longer emitted.'),
			'$feature/119_surface_assistant_on_workflow_error': z
				.enum(['control', 'variant'])
				.optional()
				.meta({ deprecated: true })
				.describe('Deprecated: PostHog experiment exposure. No longer emitted.'),
		}),
	},
	USER_CLICKED_ERROR_TOAST_FIX_WITH_ASSISTANT: {
		name: 'User clicked fix with Assistant CTA on error toast',
		description:
			'The user clicked the Fix with Assistant button on a workflow error toast. The click opens n8n Assistant on the failed workflow.',
		properties: z.object({
			assistant_enabled: z
				.boolean()
				.optional()
				.meta({ deprecated: true })
				.describe(
					'Deprecated: whether n8n Assistant was enabled at click time. No longer emitted. The nudge only renders when Assistant is ready.',
				),
			variant: z
				.enum(['control', 'variant'])
				.optional()
				.meta({ deprecated: true })
				.describe('Deprecated: the experiment arm. No longer emitted.'),
			'$feature/119_surface_assistant_on_workflow_error': z
				.enum(['control', 'variant'])
				.optional()
				.meta({ deprecated: true })
				.describe('Deprecated: PostHog experiment exposure. No longer emitted.'),
		}),
	},
	USER_CLICKED_REVIEW_WITH_ASSISTANT: {
		name: 'User clicked review with Assistant',
		description:
			'The user clicked Review with Assistant. Fires on the click, before the editor saves the workflow and opens n8n Assistant with a review request. "Instance AI opened from editor" reports that the Assistant opened.',
		properties: z.object({
			source: z.enum(['workflow_menu']).describe('Surface where the user clicked'),
			workflow_id: z.string(),
		}),
	},
	USER_CLICKED_FIX_WITH_ASSISTANT: {
		name: 'User clicked fix with Assistant',
		description:
			'The user clicked Fix with Assistant on a failed execution. Fires on the click, before n8n Assistant opens, so it also counts clicks that open no conversation. The error toast sends User clicked fix with Assistant CTA on error toast instead.',
		properties: z.object({
			source: z
				.enum(['executions_list', 'execution_preview'])
				.describe('The surface where the user clicked'),
			workflow_id: z.string(),
			execution_id: z.string(),
		}),
	},
	USER_VIEWED_ASSISTANT_POST_PUBLISH_NEXT_STEPS: {
		name: 'User viewed Assistant next steps after publish',
		description:
			'The "What do you want to do next?" card replaced the composer after n8n Assistant published a workflow. Fires each time the card shows, also after a reload.',
		properties: z.object({
			thread_id: z.string(),
			workflow_id: z.string().describe('The published workflow'),
			runtime: assistantRuntime,
		}),
	},
	USER_SELECTED_ASSISTANT_POST_PUBLISH_NEXT_STEP: {
		name: 'User selected Assistant next step after publish',
		description:
			'The user selected an option on the "What do you want to do next?" card after n8n Assistant published a workflow. Fires on the click, before the option runs.',
		properties: z.object({
			thread_id: z.string(),
			workflow_id: z.string().describe('The published workflow'),
			runtime: assistantRuntime,
			option: z
				.enum(['self_healing', 'error_notifications', 'continue_chatting'])
				.describe(
					"'self_healing' opens a new self-healing configuration. 'error_notifications' asks n8n Assistant for an error workflow. 'continue_chatting' gives the composer back",
				),
		}),
	},
	TOOLS_LIST_OPENED: {
		name: 'Instance AI tools list opened',
		description: 'The user opened the n8n Assistant tools connection modal.',
		properties: z.object({
			source: z.enum(['input_menu', 'mcp_connect_card']),
		}),
	},
	MCP_SETTINGS_OPENED: {
		name: 'Instance AI mcp settings opened',
		description: 'The user opened settings for an MCP connection in the n8n Assistant.',
		properties: z.object({
			server_slug: z.string(),
			source: z.enum(['input_menu', 'mcp_connect_card']),
		}),
	},
	MCP_FIRST_CREDENTIAL_CONNECTION_STARTED: {
		name: 'Instance AI mcp first credential connection start',
		description: 'The user started connecting the first credential for an MCP server.',
		properties: z.object({ server_slug: z.string() }),
	},
	MCP_CREDENTIAL_DROPDOWN_OPENED: {
		name: 'Instance AI mcp credential dropdown opened',
		description: 'The user opened the credential dropdown for an MCP server.',
		properties: z.object({ server_slug: z.string() }),
	},
	MCP_EXISTING_CREDENTIAL_SELECTED: {
		name: 'Instance AI mcp existing credential selected',
		description: 'The user selected an existing credential for an MCP server.',
		properties: z.object({ server_slug: z.string() }),
	},
	MCP_NEW_CREDENTIAL_CONNECTION_STARTED: {
		name: 'Instance AI mcp new credential connection start',
		description: 'The user started connecting a new credential for an MCP server.',
		properties: z.object({ server_slug: z.string() }),
	},
	MCP_TOOL_PERMISSIONS_UPDATED: {
		name: 'User updated Instance AI MCP tool permissions',
		description:
			'The user saved changed read, write, or tool-specific permissions for an MCP server.',
		properties: z.object({
			server_slug: z.string(),
			read_permission: z.enum(['always_allow', 'require_approval', 'blocked']),
			write_permission: z.enum(['always_allow', 'require_approval', 'blocked']),
			tool_override_count: z.number().int().nonnegative(),
		}),
	},
	BROWSER_USE_MODAL_OPENED: {
		name: 'Instance AI Connect Browser Use modal opened',
		description: 'The user opened the Browser Use connection interface.',
		properties: z.object({
			browser_supported: z.boolean(),
			source: z.enum(['input_menu', 'credential_setup', 'tools_modal']),
		}),
	},
	BROWSER_USE_INSTALL_EXTENSION_CLICKED: {
		name: 'Instance AI Install Chrome Browser Extension button clicked',
		description: 'The user clicked the button to install the Browser Use Chrome extension.',
		properties: z.object({}),
	},
	BROWSER_USE_OPEN_EXTENSION_CLICKED: {
		name: 'Instance AI Open Browser Use Extension button clicked',
		description: 'The user clicked the button to open the Browser Use extension.',
		properties: z.object({}),
	},
	BROWSER_USE_DIRECT_CONNECT_REQUESTED: {
		name: 'Instance AI Browser Use direct connect requested',
		description:
			'The n8n Assistant requested a direct connection through the Browser Use extension.',
		properties: z.object({}),
	},
	USER_RECEIVED_AI_ASSISTANT_RESPONSE: {
		name: 'User received AI Assistant response',
		description:
			'The initial foreground AI Assistant reply was rendered after a user submitted a chat message. Starts before attachment processing and first-thread creation, then fires once when the initial run completes or pauses for user input. Automated follow-up runs do not create another sample. Repeats the mention, attachment, and selected element counts of the message that started the run, so outcome cuts by context need no join back to "User sent builder message".',
		properties: z.object({
			instance_id: z.string(),
			thread_id: z.string(),
			run_id: z.string().describe('Run ID returned for the user-submitted message'),
			...mentionContextProperties,
			latency_ms: z
				.number()
				.int()
				.nonnegative()
				.describe('Milliseconds from submit intent until the initial foreground reply is rendered'),
			is_first_user_message: z
				.boolean()
				.describe("Whether this was the thread's first user message"),
			response_kind: z
				.enum(['completed', 'awaiting_input'])
				.describe('Whether the response completed the run or rendered an input request'),
			action_source: threadActionSource,
			tab_visible: z
				.boolean()
				.describe('Whether the document was visible when the response rendered'),
			// Optional so the events of the current runtime stay as they are.
			runtime: assistantRuntime.optional(),
		}),
	},
	BUILDER_SPECCED_TEMPLATED_CRED: {
		name: 'Builder specced templated cred',
		description:
			'The Instance AI workflow builder composed a Simplified Custom Auth recipe (credentialHints) and suspended to show its setup card. Captures the recipe fields so template and link quality are observable in production — one event per recipe in the suspension. Contains no secrets by construction: recipes are agent-authored before any user input.',
		properties: z.object({
			thread_id: z.string(),
			input_thread_id: z
				.string()
				.describe("Joins with 'Builder asked for input' / 'User finished providing input'"),
			template: z
				.record(z.string(), z.unknown())
				.describe('Auth request parts with {{placeholder}} markers, never real values'),
			placeholders: z
				.array(z.record(z.string(), z.unknown()))
				.describe('Placeholder defs (name, title, info, type, optional)'),
			test_url: z.string().optional(),
			docs_url: z
				.string()
				.optional()
				.describe('Provider key page the credential help thread directs the user to'),
			service_host: z
				.string()
				.optional()
				.describe('API host the recipe targets (server-derived) — groups events by service'),
			accepted_status_codes: z
				.array(z.number())
				.optional()
				.describe('No longer model-suppliable; expected absent — presence flags a regression'),
		}),
	},
	USER_VIEWED_AI_ASSISTANT_SETUP_PAGE: {
		name: 'User viewed AI Assistant setup page',
		description:
			'The user landed on a self-hosted n8n Assistant setup surface: the onboarding takeover on /assistant, or the settings page on /settings/assistant. Carries the configuration snapshot at view time, so joined with "AI Assistant setup completed" it measures setup drop-off. Not emitted on cloud or proxy deployments, where setup is managed.',
		properties: z.object({
			page: z
				.enum(['onboarding', 'settings'])
				.describe('Which setup surface: the first-run onboarding wizard or the settings page'),
			...setupSnapshotProps,
		}),
	},
	USER_CONFIGURED_AI_ASSISTANT_MODEL: {
		name: 'User configured AI Assistant model',
		description:
			'An admin saved an n8n Assistant model connection (PUT /assistant/settings), covering the first connect, later changes, and same-provider key rotations: first connects are rows where previous_provider is absent. The event marks a saved configuration, not a verified one — the setup wizard verifies before saving, but a direct API save can skip verification. Env-var model config never emits this; it is visible on "Instance started" and on the snapshot events instead.',
		properties: z.object({
			provider: z
				.string()
				.describe("Model provider derived from the credential type, e.g. 'anthropic'"),
			model: z.string(),
			previous_provider: z
				.string()
				.optional()
				.describe(
					'Absent when nothing was configured before — an absent value marks a first connect',
				),
			previous_model: z.string().optional(),
		}),
	},
	USER_CONFIGURED_AI_ASSISTANT_SANDBOX: {
		name: 'User configured AI Assistant sandbox',
		description:
			'An admin saved an n8n Assistant sandbox connection (PUT /assistant/settings), covering the first connect, later changes, and same-provider key rotations: first connects are rows where previous_sandbox_type is absent. Env-var sandbox config never emits this.',
		properties: z.object({
			sandbox_type: z.enum(['n8n-sandbox', 'daytona']),
			previous_sandbox_type: z
				.enum(['n8n-sandbox', 'daytona'])
				.optional()
				.describe(
					'Absent when nothing was configured before — an absent value marks a first connect',
				),
		}),
	},
	USER_CONFIGURED_AI_ASSISTANT_WEB_SEARCH: {
		name: 'User configured AI Assistant web search',
		description:
			'An admin saved an n8n Assistant web search connection (PUT /assistant/settings), covering the first connect, later changes, and same-provider key rotations: first connects are rows where previous_provider is absent. Explicitly disabling web search does not emit this; that decision is visible as web_search_source "disabled" on the snapshot events.',
		properties: z.object({
			provider: z.enum(['brave', 'searxng', 'native']),
			previous_provider: z
				.enum(['brave', 'searxng', 'native'])
				.optional()
				.describe(
					'Absent when nothing was configured before — an absent value marks a first connect',
				),
		}),
	},
	AI_ASSISTANT_CONNECTION_FAILED: {
		name: 'AI Assistant connection failed',
		description:
			'A setup verification call (POST /assistant/settings/verify/*) failed for a model, sandbox, or web search connection. One event covers all three components; the component property tells them apart. Fires once per failed verify attempt, including retries.',
		properties: z.object({
			component: z.enum(['model', 'sandbox', 'web_search']),
			provider: z
				.string()
				.nullable()
				.describe(
					'Provider being verified, when known — model provider, sandbox type, or search provider',
				),
			failure: z
				.enum([
					'unauthorized',
					'forbidden',
					'quota_exceeded',
					'rate_limited',
					'timeout',
					'unreachable',
					'invalid_response',
					'provider_error',
				])
				.describe('Classified failure, same taxonomy the verify response returns to the UI'),
			error_message: z
				.string()
				.describe(
					'Sanitized provider error: URL queries stripped, length capped, never key values',
				),
		}),
	},
	AI_ASSISTANT_SETUP_COMPLETED: {
		name: 'AI Assistant setup completed',
		description:
			'A self-hosted instance reached a complete n8n Assistant setup for the first time: model configured, sandbox configured, and web search decided (configured or explicitly disabled) — the same predicate that unlocks the assistant UI. Fires at most once per instance, guarded by a persisted settings key, regardless of how the last piece was set: emitted from the settings save path, with a boot-time check so an env-var finish is also counted. No "User" prefix because the last piece can land via env vars with no acting user.',
		properties: z.object({ ...setupSnapshotProps }),
	},
	USER_ADDED_NODES_TO_CHAT: {
		name: 'User added nodes to chat',
		description:
			'The user attached one or more canvas nodes as context to the Instance AI chat. Fires once per add action, after the attachment is built — so node_count reflects the nodes actually attached (unresolved ids dropped, capped at the per-set maximum), not the raw selection.',
		properties: z.object({
			source: z
				.enum(['node_toolbar', 'selection_toolbar', 'context_menu', 'group_title_bar', 'keyboard'])
				.describe('Which affordance triggered the add'),
			node_count: z.number().describe('Number of nodes actually attached in this add action'),
		}),
	},
	USER_SENT_CHAT_MESSAGE_WITH_NODES: {
		name: 'User sent chat message with nodes',
		description:
			'The user sent an Instance AI chat message that carried node context. Fires only when the submitted message includes at least one node attachment; node_count is the total nodes across every attached set in the message.',
		properties: z.object({
			node_count: z.number().describe('Total nodes attached across the sent message'),
			runtime: assistantRuntime,
		}),
	},
	USER_OPENED_AI_ASSISTANT_MENTION_PICKER: {
		name: 'User opened AI Assistant mention picker',
		description:
			'The user opened the n8n Assistant mention picker by typing an at sign or selecting the composer button. Every open ends in exactly one "User selected AI Assistant mention" or one "User dismissed AI Assistant mention picker", so the two together give the pick rate per open.',
		properties: z.object({
			thread_id: assistantMentionThreadId,
			source: assistantMentionTriggerSource,
		}),
	},
	USER_DISMISSED_AI_ASSISTANT_MENTION_PICKER: {
		name: 'User dismissed AI Assistant mention picker',
		description:
			'The n8n Assistant mention picker closed without a selection. The list properties describe what was on screen at that moment: a search with result_count 0 is a resource the user could not find, a non-zero ambiguous_result_count is a list the user could not tell apart. Carries interaction metadata but no query text or resource names; the query text of an empty search is on "User searched AI Assistant mentions without results".',
		properties: z.object({
			thread_id: assistantMentionThreadId,
			source: assistantMentionTriggerSource,
			reason: z
				.enum(['closed_menu', 'deleted_trigger', 'moved_caret', 'unavailable'])
				.describe(
					"How the picker closed. 'closed_menu' is Escape, a click outside or focus loss; 'deleted_trigger' is the typed at sign removed; 'moved_caret' is the caret leaving the mention; 'unavailable' is mentions turning off while open, e.g. a send starting",
				),
			mode: z.enum(['browse', 'search']).describe('Whether a filter query was present at close'),
			query_length: z.number().int().nonnegative(),
			result_count: z
				.number()
				.int()
				.nonnegative()
				.describe(
					'Rows the user could pick at the top level when the picker closed. Headers, loading and error rows excluded; sub-menu children not counted',
				),
			ambiguous_result_count: z
				.number()
				.int()
				.nonnegative()
				.describe('Rows whose visible label matched at least one other row in the list'),
			submenu_open_count: z
				.number()
				.int()
				.nonnegative()
				.describe('How many times the user opened a workflow or group sub-menu during this open'),
		}),
	},
	USER_SEARCHED_AI_ASSISTANT_MENTIONS_WITHOUT_RESULTS: {
		name: 'User searched AI Assistant mentions without results',
		description:
			'The n8n Assistant mention picker showed its empty state for a search query the user let settle for about a second, or closed the picker on. Fires once per distinct settled query within one picker open, so typing straight through a prefix chain like "S", "Sl", "Slack" reports "Slack" once. The one mention event that carries the query text, to learn what users try to mention and cannot.',
		properties: z.object({
			thread_id: assistantMentionThreadId,
			source: assistantMentionTriggerSource,
			query: z
				.string()
				.describe(
					'The search text as typed, trimmed, with secrets and PII redacted and cut to 100 characters',
				),
			query_length: z.number().int().nonnegative().describe('Length of the full, uncut query'),
			matched_node_type: z
				.string()
				.nullable()
				.describe(
					'Node type whose display name equals the query, e.g. n8n-nodes-base.slack for "slack"; null otherwise. A match means the user was likely reaching for a service or node type rather than a node they had named',
				),
			artifact_count: z
				.number()
				.int()
				.nonnegative()
				.describe(
					'Workflow tabs open in the thread at the time. Nodes and groups are only searchable inside these, so 0 means no node search could have matched',
				),
		}),
	},
	USER_SELECTED_AI_ASSISTANT_MENTION: {
		name: 'User selected AI Assistant mention',
		description:
			'The user selected a workflow, node, canvas group, agent, or Gateway credits action from the n8n Assistant mention picker. A pick of a mention that is already staged also counts, so every open ends in this event or in "User dismissed AI Assistant mention picker". The event contains interaction metadata but no resource names or IDs.',
		properties: z.object({
			thread_id: assistantMentionThreadId,
			kind: assistantMentionKind,
			mode: z.enum(['browse', 'search']),
			source: z.enum(['artifacts', 'workflows', 'agents', 'gateway_actions']),
			result_position: z
				.number()
				.int()
				.positive()
				.describe(
					'One-based position in the list the user picked from: search results, the browse list (open workflow tabs first, then recent workflows, then agents), or a submenu, such as the Gateway credits actions',
				),
			query_length: z.number().int().nonnegative(),
			already_artifact: z.boolean(),
			artifact_origin: z
				.enum(['built', 'fetched', 'attached', 'mentioned'])
				.nullable()
				.describe(
					"How the mentioned workflow first became a tab in the thread, or null when already_artifact is false. 'built' is the assistant creating or editing it, 'fetched' is the assistant reading it in a lookup that opens a tab (even if it edits it later), 'attached' is a message or the editor hand-off attaching it, 'mentioned' is a mention in an earlier sent message of this session (a mention opens its tab once its message is sent). Known for the current session only: after a reload an earlier mention reads as 'attached', because both reach the thread as a workflow attachment. A node or group pick with 'mentioned' is the two-step journey",
				),
		}),
	},
	USER_REMOVED_AI_ASSISTANT_MENTION: {
		name: 'User removed AI Assistant mention',
		description:
			'The user removed workflow, node, canvas group, agent, or Gateway credits action context that they added through the n8n Assistant mention picker.',
		properties: z.object({
			thread_id: assistantMentionThreadId,
			kind: assistantMentionKind,
		}),
	},
	// Experiment cleanup (162_onboarding_builds_prompt)
	USER_LOADED_ONBOARDING_PROMPT_IN_ASSISTANT: {
		name: 'User loaded onboarding prompt in Assistant',
		description: 'The editor filled the Assistant composer with the Cloud onboarding prompt.',
		properties: z.object(onboardingPromptProperties),
	},
	ASSISTANT_ACCEPTED_ONBOARDING_PROMPT: {
		name: 'Assistant accepted onboarding prompt',
		description:
			'The Assistant accepted the first message from a composer that Cloud onboarding filled.',
		properties: z.object({
			...onboardingPromptProperties,
			submission_mode: z
				.enum(['auto', 'manual'])
				.describe('How the editor submitted this message.'),
			prompt_change: z
				.enum(['unchanged', 'edited', 'replaced'])
				.describe(
					'Compares the submitted text with the Cloud prompt. Replaced means the user cleared or replaced the whole prompt and submitted different text.',
				),
		}),
	},
	// EOF Experiment cleanup
	USER_SENT_BUILDER_MESSAGE: {
		name: 'User sent builder message',
		description:
			'The user sent a message to the n8n Assistant. Fires once per message on the optimistic send, before the request is admitted, so a refused send still counts as an attempt. Carries who wrote the text: a pre-fill is an opener n8n composed (a failed execution, a credential modal, a template card, a suggestion chip) that the user accepted or edited, so pre-fill share must be read from prefill_type rather than matched against the message body.',
		properties: z.object({
			...setupTelemetryProperties,
			workflow_id: z.string().optional(),
			pending_credential_count: z.number().optional(),
			pending_parameter_count: z.number().optional(),
			thread_id: z.string(),
			instance_id: z.string(),
			is_first_message: z
				.boolean()
				.describe('Whether this is the first user message in the thread'),
			action_source: threadActionSource.describe(
				"The thread's entry point, read back from thread metadata. 'unknown' covers threads created before source was required.",
			),
			prefill_type: prefillType
				.nullable()
				.describe(
					"Which pre-fill surface composed the text. Null when the user typed it. 'unknown' is a read-path fallback for a pre-fill a previous deploy stashed in the browser, so a non-trivial share of it is a bug, not a category.",
				),
			prefill_id: z
				.string()
				.nullable()
				.describe(
					'Catalog entry id for pre-fill types that have sub-items, e.g. a suggestion id. Null otherwise.',
				),
			prompt_modified: z
				.boolean()
				.nullable()
				.describe(
					'Whether the user edited the pre-filled text before sending. Always false for pre-fills that send without being shown. Null when the user typed the message.',
				),
			approval_mode: approvalModeProperty,
			...mentionContextProperties,
			// Optional so the events of the current runtime stay as they are.
			runtime: assistantRuntime.optional(),
		}),
	},
	BUILDER_LISTED_WORKFLOWS: {
		name: 'Builder listed workflows',
		description:
			'Instance AI called list_workflows. Emitted on every list call, in both arms of the folder-exploration rollout, so folder-scoped calls have a denominator. Carries no folder names.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string().optional(),
			folder_exploration_enabled: z
				.boolean()
				.describe('Whether the run had the folder-exploration flag on'),
			folder_scope: z
				.enum(['none', 'path', 'id'])
				.describe('How the caller addressed a folder, if at all'),
			recursive: z.boolean().optional().describe('Only when a folder was addressed'),
			folder_resolution: z
				.enum(['resolved', 'not_found', 'ambiguous', 'unsupported', 'scope_too_wide'])
				.optional()
				.describe('Only when a folder was addressed'),
			candidate_count: z
				.number()
				.int()
				.optional()
				.describe('Folders offered back on an unresolved request'),
			scope: z.enum(['project', 'instance']),
			has_query: z.boolean().describe('Whether a name filter was also passed'),
			result_count: z.number().int().describe('Rows returned on this page'),
			total: z.number().int().describe('Rows matching every filter, ignoring limit'),
		}),
	},
	BUILDER_EXECUTED_WORKFLOW: {
		name: 'Builder executed workflow',
		description:
			'The n8n Assistant ran a workflow or a single node. Fires once per run when the run ends, fails to start, or is refused. Fires only in a conversation thread. run_kind tells the runs that a user or the agent asked for from the verification runs of the builder.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			workflow_id: z.string(),
			executed_by: z.literal('ai'),
			pinned_node_count: z.number().int().describe('Nodes whose output came from pin data'),
			exec_type: z
				.string()
				.describe(
					"The execution mode of the run, for example 'manual', 'trigger' or 'webhook'. 'step' for a single-node run",
				),
			run_kind: z
				.enum(['execution', 'verification', 'step'])
				.describe(
					"Why the run happened. 'execution': the user or the agent asked to run the workflow. 'verification': the builder tested its own work. 'step': a single-node run",
				),
			input_mode: z
				.enum(['chain', 'reused-execution', 'mocked'])
				.optional()
				.describe('Where the input of a single-node run came from. Only on step runs'),
			status: z.enum(['running', 'success', 'error', 'waiting', 'unknown']),
			error: z
				.string()
				.optional()
				.meta({ deprecated: true })
				.describe('Deprecated: the error message of the run. No longer emitted.'),
		}),
	},
	USER_STARTED_AI_ASSISTANT_ONBOARDING: {
		name: 'User started AI Assistant onboarding',
		description:
			'An onboarding thread was created: the user arrived from the n8n Cloud signup survey (/assistant?source=onboarding) or opened the onboarding by hand. Fires once per thread, from the backend, when the seeded greeting and question card are stored.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			team: z
				.string()
				.nullable()
				.describe(
					'The signup survey answer to "What team are you on?". Null when the survey did not answer it, so the card asks',
				),
			team_source: z
				.enum(['cloud', 'url'])
				.nullable()
				.describe(
					'Where the team answer came from: the n8n Cloud account, or the `?team=` query of a test run. Null when there is no team',
				),
		}),
	},
	USER_ANSWERED_AI_ASSISTANT_ONBOARDING_CARD: {
		name: 'User answered AI Assistant onboarding card',
		description:
			'The user settled the question card an onboarding thread opens with. Fires once per thread, from the backend, when the answers are stored. Carries the picked apps and the free text as typed.',
		properties: z.object({
			user_id: z.string(),
			thread_id: z.string(),
			team: z
				.string()
				.nullable()
				.describe('From the signup survey or the card. Null when the card step was skipped'),
			team_source: z
				.enum(['cloud', 'url', 'card'])
				.nullable()
				.describe(
					'Where the team came from: the n8n Cloud account, the `?team=` query of a test run, or the card. Null when the card step was skipped',
				),
			apps: z.array(z.string()).describe('Apps picked in the card, by their shown names'),
			custom_text: z
				.string()
				.nullable()
				.describe('Free text typed in the card, which starts the first model turn'),
		}),
	},
	AI_ASSISTANT_ONBOARDING_ENDED: {
		name: 'AI Assistant onboarding ended',
		description:
			'The onboarding flow of a thread ended and the normal chat came back. Fires once per thread, from the browser, on the first build, when the agent calls `leave-onboarding`, or when a run fails.',
		properties: z.object({
			thread_id: z.string(),
			instance_id: z.string(),
			outcome: z
				.enum(['build', 'left', 'run_failed'])
				.describe(
					'build: the agent started the first workflow. left: the agent called `leave-onboarding`. run_failed: the run ended with an error or was interrupted',
				),
			leave_reason: z
				.string()
				.nullable()
				.describe(
					"The reason the agent gave on `leave-onboarding`: 'stop', 'explore' or 'unrelated_request'. Null for the other outcomes, or when the agent gave none",
				),
		}),
	},
	USER_LEFT_AI_ASSISTANT_THREAD_WITH_ACTIVE_RUN: {
		name: 'User left AI Assistant thread with an active run',
		description:
			'The user left an n8n Assistant thread, for another thread or another page in n8n, while a run was active in it. An active run has started and not finished. It includes a run that is paused until the user answers a confirmation or question.',
		properties: z.object({
			thread_id: z.string(),
			is_awaiting_user: isAwaitingUser,
			...currentTurnProps,
		}),
	},
	USER_RETURNED_TO_AI_ASSISTANT_THREAD: {
		name: 'User returned to AI Assistant thread',
		description:
			'The user came back to an n8n Assistant thread that they left with an active run. Match it to "User left AI Assistant thread with an active run" by thread_id.',
		properties: z.object({
			thread_id: z.string(),
			is_awaiting_user: isAwaitingUser.describe(
				'Whether the run is paused until the user answers, when the user returns. Read after the thread has loaded, so it can differ from the value on the leave event',
			),
			...currentTurnProps,
			time_away_ms: z
				.number()
				.int()
				.nonnegative()
				.describe('Milliseconds between leaving the thread and returning to it'),
		}),
	},
	USER_LEFT_N8N_WITH_ACTIVE_AI_ASSISTANT_RUN: {
		name: 'User left n8n with an active AI Assistant run',
		description:
			'The browser tab with n8n became hidden while an n8n Assistant run was active. This happens when the user switches to another browser tab or app, or closes the tab. An active run has started and not finished. It includes a run that is paused until the user answers a confirmation or question. The backend emits this event, because the browser cannot reliably send events while a tab closes.',
		properties: z.object({
			thread_id: z.string(),
			is_awaiting_user: isAwaitingUser,
			...currentTurnProps,
			user_id: z.string(),
		}),
	},
	USER_RETURNED_TO_N8N_WITH_ACTIVE_AI_ASSISTANT_RUN: {
		name: 'User returned to n8n after leaving with an active AI Assistant run',
		description:
			'The browser tab with n8n became visible again after a "User left n8n with an active AI Assistant run" event. The run can have finished while the user was away.',
		properties: z.object({
			thread_id: z.string(),
			is_awaiting_user: isAwaitingUser.describe(
				'Whether the run is paused until the user answers, when the tab becomes visible. It can differ from the value on the leave event',
			),
			...currentTurnProps,
			time_away_ms: z
				.number()
				.int()
				.nonnegative()
				.describe('Milliseconds between the tab becoming hidden and visible'),
		}),
	},
	INSTANCE_CONTEXT_TURN: {
		name: 'Instance AI instance-context turn completed',
		description:
			'One context result per turn segment, including turns without a block. Group by run_id. Count distinct runs, sum segment tokens, and count a question if any segment asked one.',
		properties: z.discriminatedUnion('block_state', [
			instanceContextTurnSchema
				.extend({
					block_state: z.literal('absent'),
					absence_reason: z
						.enum(instanceContextAbsenceReasonSchema.options)
						.describe('Why this turn received no block'),
				})
				.strict(),
			instanceContextTurnSchema
				.extend({
					block_state: z.literal('injected'),
					block_is_update: z.boolean().describe('The block adds to an earlier window'),
					block_inventory_rows: z.number().int(),
					block_event_rows: z.number().int(),
					block_run_rows: z.number().int(),
					block_chars: z.number().int().describe('Exact rendered block length'),
					block_tokens_estimated: z
						.number()
						.int()
						.describe('Block token estimate at four characters per token'),
				})
				.strict(),
		]),
	},
	// Experiment cleanup (158_build_manually_by_default)
	FIRST_EDITOR_LANDING_REACHED: {
		name: 'User reached first editor landing',
		description:
			'A user on the build-manually track of experiment 158 reached their first landing in the editor, on `/` or on the n8n Cloud onboarding link. Fires in all three arms, one time for each user in each browser. The canvas arms open a new workflow there; control keeps the Assistant. Users whose first page is another link, such as a template or a workflow, do not send it until they open one of these two routes.',
		properties: z.object({
			variant: buildManuallyVariant,
			'$feature/158_build_manually_by_default': buildManuallyVariant,
			entry_point: z
				.enum(['root', 'onboarding_link'])
				.describe('The route of the landing: `/`, or `/assistant?source=onboarding`'),
			destination: z
				.enum(['canvas', 'assistant'])
				.describe('Where the landing went: a new workflow, or the Assistant as today'),
		}),
	},
	EMPTY_CANVAS_COMPOSER_SHOWN: {
		name: 'Empty canvas composer shown',
		description:
			'The Assistant composer appeared on an empty canvas for a user in the canvas-composer variant of experiment 158. Fires each time the canvas becomes empty and the composer shows, including after all nodes are removed.',
		properties: z.object(buildManuallyComposerProps),
	},
	EMPTY_CANVAS_COMPOSER_PROMPT_SENT: {
		name: 'User sent prompt from empty canvas composer',
		description:
			'A user in the canvas-composer variant of experiment 158 sent a prompt from the empty canvas composer. n8n then opens the Assistant view and starts a new thread with the prompt.',
		properties: z.object({
			...buildManuallyComposerProps,
			prompt_length: z.number().int().describe('Number of characters in the sent prompt'),
		}),
	},
	EMPTY_CANVAS_COMPOSER_MINIMIZED: {
		name: 'Empty canvas composer minimized',
		description:
			'The empty canvas composer hid and moved into the canvas Assistant button because the canvas got its first node. Fires for users in the canvas-composer variant of experiment 158. The node can come from any source: the user adds it by hand, pastes or imports it, or the Assistant builds it. It also fires when the user opens a workflow with nodes after an empty one.',
		properties: z.object(buildManuallyComposerProps),
	},
	CANVAS_ASSISTANT_BUTTON_TIP_SHOWN: {
		name: 'Canvas Assistant button tip shown',
		description:
			'The tip "Ask the Assistant anytime" appeared next to the canvas Assistant button after the empty canvas composer minimized. Fires for users in the canvas-composer variant of experiment 158, once for each minimize.',
		properties: z.object(buildManuallyComposerProps),
	},
	// EOF Experiment cleanup
});
