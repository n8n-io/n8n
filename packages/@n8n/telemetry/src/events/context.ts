import {
	RECOMMENDED_SKILLS_VARIANTS,
	SKILLS_DISCOVER_ENABLED_VARIANT,
	SKILL_LINK_REVIEW_REASONS,
	SKILL_SCAN_RULES,
	SKILL_SOURCE_REASONS,
	skillScopeSchema,
	skillNavigationSourceSchema,
	skillAddEntryPointSchema,
} from '@n8n/api-types';
import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';
import { assistantRuntimeSchema, assistantSurfaceSchema } from '../schemas';

/** The scope decides who edits a preference and who receives it. */
const scopeType = z
	.enum(['user', 'project', 'instance'])
	.describe('Who the preference applies to: only its author, one project, or the whole instance');

/** Length only. The text is free-form user writing. */
const textLength = z
	.number()
	.describe('Character count of the preference text. The text itself is never reported');

/** Keep settings UI activity separate from assistant activity. */
const surfaceType = z
	.enum(['ui', 'aia', 'mcp'])
	.describe('Surface the event came from, with the same values as the `source` column');

/**
 * The acting user. `Telemetry.track` composes the PostHog distinct id from this property, and
 * `PostHogClient.track` drops an event whose distinct id is the bare instance id, so a backend
 * event that omits it reaches RudderStack and never reaches PostHog.
 */
const userId = z.string().describe('The acting user, on every surface including MCP');

/**
 * The same property on an event the editor also fires. posthog-js already knows the user there,
 * so the editor sends no `user_id` and only the backend emit sites set it.
 */
const optionalUserId = z
	.string()
	.optional()
	.describe(
		'The acting user. Absent on the events the editor fires, which identify the user already',
	);

/** Where a skill lives. */
const skillScope = z
	.enum(skillScopeSchema.options)
	.describe('Where the skill lives: one project, or the whole instance');

const skillId = z.string().describe('The skill. Its name and text are never reported');

const workflowMentionCount = z
	.number()
	.optional()
	.describe(
		'Workflows that the skill mentions as `n8n://workflow/` links, in SKILL.md and in its reference files. Each workflow counts once',
	);

const recommendedSkillsVariant = z
	.literal(RECOMMENDED_SKILLS_VARIANTS.variant)
	.describe('Assigned treatment for recommended skills.');

const skillAttribution = {
	variant: z
		.literal('variant')
		.optional()
		.describe('Assigned variant. Read it with the `$feature/*` property, which names its flag.'),
	'$feature/143_recommended_skills': recommendedSkillsVariant.optional(),
	'$feature/178_skills_discover': z.literal(SKILLS_DISCOVER_ENABLED_VARIANT).optional(),
	navigation_source: z
		.enum(skillNavigationSourceSchema.options)
		.optional()
		.describe(
			'The entry point that opened Skills, the Agent picker or the skill picker of a custom MCP server. Direct links have no known origin.',
		),
	flow_id: z
		.uuid()
		.optional()
		.describe(
			'One Skills page visit, or one session of the Agent picker or the skill picker of a custom MCP server. Joins browsing, add starts and committed results.',
		),
	add_entry_point: z
		.enum(skillAddEntryPointSchema.options)
		.optional()
		.describe('The surface where the user started this add flow.'),
	catalog_skill_id: z
		.string()
		.optional()
		.describe('The curated catalog ID, never a user-entered URL or skill name.'),
	recommended_skill_id: z.enum(['humanizer', 'cold-email', 'research']).optional(),
};

const skillProjectId = z
	.string()
	.optional()
	.describe('The project of a project skill. Absent for an instance skill');

/**
 * The surface that wrote the skill: the values of `skill.source` without `import`, as a
 * package import reports no skill telemetry.
 */
const skillSource = z
	.enum(['ui', 'agent', 'mcp', 'assistant', 'github', 'api'])
	.describe(
		'`ui` is the Skills settings page. `agent` is the agent builder: a person in its skill modal, or n8n Assistant when it builds the agent. `mcp` is an MCP client. `assistant` is n8n Assistant outside the agent builder. `github` is Skill Sync from a GitHub source. `api` is the public API',
	);

/** Whether a person or an assistant wrote the text. */
const skillMethod = z
	.enum(['manual', 'upload', 'ai', 'sync', 'api'])
	.describe(
		'`manual` is text typed in the skill modal. `upload` is a SKILL.md file or folder parsed in the browser. `ai` is text that n8n Assistant or an MCP client wrote. `sync` is a skill that Skill Sync imported from a source. `api` is text sent through the public API, whose author is unknown. Count only `manual` and `upload` for the skills people write by hand',
	);

/** The type of a Skill Sync source. */
const skillSourceProvider = z.enum(['github']).describe('The type of the source, such as GitHub');

/** Whether n8n reads a source with a credential. */
const skillSourceAccess = z
	.enum(['public', 'credential'])
	.describe(
		'Whether n8n reads the source with a credential. `public` reads it without one, also after its credential is deleted. `credential` does not mean the source is private',
	);

/** Where a source puts its skills. */
const skillSourceScopeType = z
	.enum(['global', 'team', 'personal'])
	.describe('The scope of the source: Global, a team project, or a personal project');

const skillSourceStatus = z
	.enum(['success', 'failure'])
	.describe('Whether the action succeeded. A failure carries a reason code');

const skillSourceHealth = z.enum([
	'connected',
	'credential_issue',
	'source_unavailable',
	'delayed',
]);

const skillSourceReason = z
	.enum([...SKILL_SOURCE_REASONS, 'unexpected'])
	.optional()
	.describe(
		'Reason code of a failure, such as `not_found`, `duplicate_source` or `name_taken`. `unexpected` is a failure with no known reason. A success carries only `too_many_skills` or `too_deep`, when the source had skills that n8n did not list. Absent on other successes',
	);

/** Where a synced skill comes from. Both are absent for a skill that Skill Sync did not import. */
const skillOrigin = {
	source_provider: skillSourceProvider
		.optional()
		.describe('The type of the source of a synced skill, such as GitHub'),
	source_access: skillSourceAccess
		.optional()
		.describe('Whether n8n reads the source of a synced skill with a credential'),
};

const preferenceExampleId = z
	.enum(['workflows', 'agents', 'credentials', 'answers'])
	.optional()
	.describe(
		'The example card on the empty preferences page that filled the text (experiment 127). Absent when the text box opened empty',
	);

const emptyPreferencesNoteVariant = z
	.enum(['control', 'variant'])
	.describe(
		'Variant of the 147_assistant_empty_preferences_note feature flag. Only the treatment adds the note',
	);

const recommendedSkillsEntryPoint = z
	.enum(['empty_state', 'create_menu', 'agent_skill_modal', 'mcp_server_skill_modal'])
	.describe(
		'`empty_state` is the Skills page with no skills. `create_menu` is the entry in the "Create skills" menu, which shows the cards in a dialog. `agent_skill_modal` is the "Recommended" tab of the skill picker of an agent. `mcp_server_skill_modal` is the same tab in the skill picker of a custom MCP server',
	);

export const CONTEXT_TELEMETRY = defineTelemetryEvents({
	USER_VIEWED_PREFERENCES: {
		name: 'User viewed preferences',
		description:
			'A user opened the preferences list in the Context settings area. Fires on every visit, so it is the first step of the create funnel and the only sign that somebody read their saved preferences without changing one.',
		properties: z.object({
			count: z
				.number()
				.describe('Preferences the user can see in total, not the number the page showed'),
			scope_types: z
				.array(scopeType)
				.describe(
					'Distinct scopes on the page the visit loaded. The list pages at 50 rows, so a longer list reports the scopes of the first page only and does not cover `count`',
				),
		}),
	},
	USER_OPENED_PREFERENCE_MODAL: {
		name: 'User opened preference modal',
		description:
			'A user opened the create or edit dialog on the preferences settings page. Pairs with `User created preference` and `User updated preference`: an open with no save that follows is an abandoned edit, which no other event shows.',
		properties: z.object({
			mode: z
				.enum(['new', 'edit'])
				.describe('`new` is the Add button. `edit` is the pencil on an existing row'),
			scope_type: scopeType.optional().describe('Scope of the row being edited. Absent on `new`'),
			example_id: preferenceExampleId,
		}),
	},
	USER_CREATED_PREFERENCE: {
		name: 'User created preference',
		description:
			'A user saved a new preference from the Context settings area. Fires once the save succeeds, so opening the modal and cancelling reports nothing.',
		properties: z.object({
			scope_type: scopeType,
			text_length: textLength,
			project_id: z.string().optional().describe('Present only for a project-scoped preference'),
			example_id: preferenceExampleId,
		}),
	},
	USER_UPDATED_PREFERENCE: {
		name: 'User updated preference',
		description:
			'A user saved an edit to an existing preference. Fires once the save succeeds. Reports the resulting scope, not the prior one; `scope_changed` tells them apart.',
		properties: z.object({
			user_id: optionalUserId,
			scope_type: scopeType,
			text_length: textLength,
			scope_changed: z
				.boolean()
				.describe('Whether this edit moved the preference to a different scope'),
			project_id: z
				.string()
				.optional()
				.describe('Present only when the resulting scope is a project'),
			surface: surfaceType
				.optional()
				.describe(
					'Where the user made the edit: `ui` is the settings page and `aia` the chat card. Absent on a row written before the chat card could edit',
				),
		}),
	},
	USER_DELETED_PREFERENCES: {
		name: 'User deleted preferences',
		description:
			'A user deleted one or more preferences. One event covers a single row action and a bulk delete; `source` tells them apart and `count` carries how many went. Fires after the delete succeeds and the confirmation was accepted.',
		properties: z.object({
			user_id: optionalUserId,
			count: z.number().describe('How many preferences the operation deleted'),
			source: z
				.enum(['row', 'bulk', 'rejected'])
				.describe(
					'`row` is the per-row Delete button and `bulk` the selection toolbar on the settings page. `rejected` is the Undo on the chat card, Decline on the MCP review form, or the MCP undo tool: the user did not accept a preference the assistant saved, a late refusal of one they first let stand',
				),
			scope_types: z.array(scopeType).describe('Distinct scopes the deleted preferences covered'),
			surface: assistantSurfaceSchema
				.optional()
				.describe('Set on a `rejected` delete, to tell the chat card from an MCP client'),
			seconds_since_saved: z
				.number()
				.optional()
				.describe(
					'On a `rejected` delete, how long after the assistant write the user took it back. A short gap means the write itself was wrong, not a later change of mind',
				),
		}),
	},

	// ─── Assistant-written preferences ───

	PREFERENCES_APPLIED_TO_TURN: {
		name: 'Preferences applied to a turn',
		description:
			'An n8n Assistant turn put saved preferences into the conversation. Fires on the first turn of a thread that has preferences, and again on each turn that injects a new or changed preference. A turn that applies none, or whose block an earlier turn still carries, sends nothing. Rows before CONTEXT-363 fired on every turn, also with `count` 0, so filter on `injected_this_turn` and `count` > 0 when you compare across that change.',
		properties: z.object({
			user_id: userId,
			thread_id: z
				.string()
				.optional()
				.describe('The n8n Assistant thread. Joins the event to a build in the same thread'),
			run_id: z.string().optional().describe('The n8n Assistant run of this turn'),
			count: z
				.number()
				.describe('Preferences the request carried. Rows before CONTEXT-363 can report 0'),
			preference_ids: z
				.array(z.string())
				.optional()
				.describe(
					'Ids of the injected preferences, so reuse of one preference is countable. The text is never reported',
				),
			scope_types: z.array(scopeType).describe('Distinct scopes the applied preferences covered'),
			rendered_length: z
				.number()
				.describe(
					'Characters in the rendered block. Reviews the caps: a 95th percentile above 8,000 means the caps need new numbers',
				),
			surface: assistantSurfaceSchema.describe(
				'Always `aia`. An MCP client reads through a tool and never reports a turn, so it fires `Preferences read over MCP` instead',
			),
			injected_this_turn: z
				.boolean()
				.describe(
					'Always true since CONTEXT-363. False on older rows, where the text was unchanged and an earlier block in the same conversation still carried it',
				),
			turn_latency_ms: z
				.number()
				.optional()
				.describe('Wall-clock time of the turn. Paired with `count` to show the cost of the block'),
			turn_token_count: z
				.number()
				.optional()
				.describe('Input tokens of the turn, so the cost with and without the block is comparable'),
			// Optional so the events of the current runtime stay as they are.
			runtime: assistantRuntimeSchema.optional(),
		}),
	},

	PREFERENCES_READ_OVER_MCP: {
		name: 'Preferences read over MCP',
		description:
			'An MCP client called `get_user_preferences`. Kept apart from `Preferences applied to a turn` because an MCP read is not a turn: n8n hands the text over and never learns whether the client applied it, so the latency and token columns of the turn event would stay empty. Fires on a successful read, including one that found nothing.',
		properties: z.object({
			user_id: userId,
			count: z.number().describe('Preferences the read returned. 0 when none are saved'),
			scope_types: z.array(scopeType).describe('Distinct scopes the returned preferences covered'),
			rendered_length: z
				.number()
				.describe(
					'Characters in the rendered block the client received. 0 when nothing is saved. Reviews the caps against the same number the turn event reports',
				),
			project_scoped: z
				.boolean()
				.describe('Whether the call named one project instead of reading every visible project'),
		}),
	},

	ASSISTANT_PREFERENCES_NOTE_EXPOSED: {
		name: 'Assistant preferences note exposed',
		description:
			'An n8n Assistant turn of a user with no saved preferences reached the point where experiment 147 adds a note about preferences. Fires in both arms, at most 3 times for each user and at most once in 24 hours. Only `variant` adds the note, which tells the assistant to mention after the task that the user can save a preference. Use it as the exposure of the experiment.',
		properties: z.object({
			user_id: userId,
			thread_id: z.string().describe('The n8n Assistant thread of the turn'),
			variant: emptyPreferencesNoteVariant,
			'$feature/147_assistant_empty_preferences_note': emptyPreferencesNoteVariant,
		}),
	},

	ASSISTANT_SAVED_PREFERENCE: {
		name: 'Assistant saved preference',
		description:
			'An AI surface created or updated a preference on the user behalf. The assistant writes first and the chat card is the confirmation, so this fires with the write, before the user has said anything. Kept apart from the UI events so an assistant write is never counted as a person writing in settings.',
		properties: z.object({
			user_id: userId,
			surface: assistantSurfaceSchema,
			scope_type: scopeType,
			text_length: textLength,
			replaced_existing: z
				.boolean()
				.describe(
					'Whether the write updated an existing preference instead of adding one. Only `update_user_preference` on MCP sets this true. The chat assistant has no update tool, so an `aia` row is always false',
				),
		}),
	},

	PREFERENCE_CONFIRMATION_SHOWN: {
		name: 'Preference confirmation shown',
		description:
			'The assistant saved a preference and the user was given the way to edit or undo it: the chat card, the MCP review form, or, on an MCP client without elicitation, the tool result that tells the client to relay the saved text and the settings link. Fires with the write, whatever the user does next.',
		properties: z.object({
			user_id: userId,
			surface: assistantSurfaceSchema,
			scope_type: scopeType.describe('Scope the assistant offered'),
			text_length: textLength,
		}),
	},

	USER_SAW_PREFERENCE_CARD: {
		name: 'User saw preference card',
		description:
			'The preference card rendered in the chat thread. `Preference confirmation shown` fires with the write, so it counts confirmations offered, not confirmations seen. The gap between the two is a write whose card never reached the screen, which an MCP client without a review form always produces.',
		properties: z.object({
			scope_type: scopeType.describe('Scope the card names at render time'),
			state: z
				.enum(['saved', 'edited', 'undone'])
				.describe(
					'State the card rendered in, so a re-render after an edit is not read as a new write',
				),
		}),
	},

	PREFERENCE_CONFIRMATION_RESOLVED: {
		name: 'Preference confirmation resolved',
		description:
			'How a preference the assistant saved was settled. `accepted` fires with the write itself: the assistant writes first and silence is agreement, so it is not a user answer. `accepted_after_edit` and `rejected` are the explicit user actions, and either one supersedes the `accepted` already recorded for the same preference: read the last outcome for a preference, not the count of them. A high share of edits and removals means the assistant saves the wrong preferences, and no other number shows that.',
		properties: z.object({
			user_id: userId,
			surface: assistantSurfaceSchema,
			outcome: z
				.enum(['accepted', 'accepted_after_edit', 'rejected'])
				.describe(
					'`accepted` is implicit, fired with the write. `accepted_after_edit` means the user changed the text from the card or the MCP review form. `rejected` means the user took the write back: Undo on the card, Decline on the MCP review form, or the MCP undo tool. The same removal also fires `User deleted preferences` with source `rejected`',
				),
			scope_type: scopeType.describe(
				'Scope the preference was saved with, or the offered scope on a rejection',
			),
			text_length: textLength.describe('Character count of the text the user accepted or rejected'),
		}),
	},

	PREFERENCE_SCOPE_ACCEPTED: {
		name: 'Preference scope accepted',
		description:
			'The scope the user accepted against the scope offered. An accepted write from the assistant reports `user` for both, because the tool writes only `user`. A later move reports the scope the row left as `offered_scope`, so `user` appears there only on the first move off the default. Fires on an accepted assistant write, on every move from the chat card, and on a move from MCP: the review form, or `update_user_preference` with a scope.',
		properties: z.object({
			user_id: userId,
			surface: assistantSurfaceSchema,
			offered_scope: scopeType,
			accepted_scope: scopeType,
			scope_changed: z.boolean().describe('Whether the user moved the write to another scope'),
		}),
	},

	PREFERENCE_WRITE_REJECTED: {
		name: 'Preference write rejected',
		description:
			'A preference write was refused before it reached the database. Separates a rule the code applied from a user saying no, which is `Preference confirmation resolved`.',
		properties: z.object({
			user_id: optionalUserId,
			surface: surfaceType,
			reason: z
				.enum([
					'too_long',
					'scope_full',
					'duplicate',
					'not_permitted',
					'blocked_by_admin',
					'failed',
				])
				.describe(
					'`duplicate` is a write the assistant avoided because the same preference was saved already. `scope_full` is the per-scope cap. `blocked_by_admin` is the assistant permission set to blocked',
				),
			scope_type: scopeType.optional().describe('Absent when the write named no usable scope'),
			text_length: textLength.optional(),
		}),
	},
	// ─── Skills ───

	USER_VIEWED_SKILLS: {
		name: 'User viewed skills',
		description:
			'A user opened the Skills page in the Context settings area. Fires on every visit, so it counts how often the page is used, also when the user changes nothing.',
		properties: z.object({
			...skillAttribution,
			view: z.enum(['installed', 'discover', 'detail']).optional(),
			count: z
				.number()
				.describe('Skills the user can see in total, not the number the first page showed'),
		}),
	},
	USER_VIEWED_SKILL_CATALOG: {
		name: 'User viewed skill catalog',
		description:
			'The Discover skill list became visible. Search, filter changes and source refreshes do not count as another view.',
		properties: z.object({
			...skillAttribution,
			catalog_version: z.string().describe('The review date of the bundled catalog.'),
		}),
	},
	USER_VIEWED_CATALOG_SKILL: {
		name: 'User viewed catalog skill',
		description:
			'A user opened a catalog detail page, including through a direct link. This does not mean its remote files loaded.',
		properties: z.object({
			...skillAttribution,
			catalog_skill_id: z.string(),
			category: z.enum(['build', 'improve', 'agents', 'data', 'writing', 'design']),
			opened_from: z.enum(['browse', 'search', 'direct']),
		}),
	},
	USER_STARTED_ADDING_SKILL: {
		name: 'User started adding skill',
		description:
			'A user started a skill creation or GitHub import flow. Opening the Agent picker or recommended cards alone does not count. A cancelled flow has no committed result.',
		properties: z.object({
			...skillAttribution,
			add_entry_point: z.enum(skillAddEntryPointSchema.options),
		}),
	},
	USER_OPENED_SKILL: {
		name: 'User opened skill',
		description:
			'A user opened one skill from the Skills settings page, in the editor or, without the edit permission, in the viewer. Fires once the skill loads. Kept apart from `User opened agent skill`, which is the agent builder.',
		properties: z.object({
			skill_id: skillId,
			scope: skillScope,
			project_id: skillProjectId,
			read_only: z.boolean().describe('Whether the user may only read the skill'),
		}),
	},
	USER_VIEWED_SKILL_DIAGRAMS: {
		name: 'User viewed skill diagrams',
		description:
			'The read-only skill view finished the Mermaid diagrams of one skill file, on the Skills settings page or in the agent builder. Fires once for each file view that has a Mermaid block, when the last diagram ends, and again when the theme changes. A diagram that does not render shows its source as code with no error, so `failed` and `timed_out` are the only signal that valid diagrams stay as code.',
		properties: z.object({
			file: z
				.enum(['skill', 'reference'])
				.describe('`skill` is SKILL.md. `reference` is a reference file'),
			rendered: z.number().describe('Diagrams that show as an image'),
			invalid: z.number().describe('Blocks that Mermaid rejects. The view shows them as code'),
			failed: z
				.number()
				.describe(
					'Blocks where the render sandbox answered without a diagram, or sent one the view cannot show',
				),
			timed_out: z
				.number()
				.describe(
					'Blocks where the render sandbox did not answer in 10 seconds, for example because a content security policy blocks its scripts',
				),
		}),
	},
	USER_DOWNLOADED_SKILL: {
		name: 'User downloaded skill',
		description:
			'A user downloaded one skill from the row menu on the Skills settings page. Fires once the browser gets the file.',
		properties: z.object({
			skill_id: skillId,
			scope: skillScope,
			project_id: skillProjectId,
			format: z
				.enum(['markdown', 'zip'])
				.describe('`markdown` is a lone SKILL.md. `zip` holds SKILL.md and its reference files'),
		}),
	},
	USER_CREATED_SKILL: {
		name: 'User created skill',
		description:
			'A skill was created from the settings page, the agent builder, n8n Assistant, an MCP client or the public API. Fires once the create commits. A copy that the server makes on its own, such as the data migration or an agent duplicate, reports nothing. `workflow_mention_count` is present only when the workflows in skills flag is on.',
		properties: z.object({
			...skillAttribution,
			user_id: userId,
			skill_id: skillId,
			scope: skillScope,
			project_id: skillProjectId,
			source: skillSource,
			method: skillMethod,
			...skillOrigin,
			workflow_mention_count: workflowMentionCount,
		}),
	},
	USER_UPDATED_SKILL: {
		name: 'User updated skill',
		description:
			'A save stored a new version of a skill. A save with unchanged content stores no version and reports nothing, also when it moves the skill. Reports the scope after the save. The workflow mention properties are present only when the workflows in skills flag is on.',
		properties: z.object({
			user_id: userId,
			skill_id: skillId,
			scope: skillScope,
			project_id: skillProjectId,
			source: skillSource,
			version: z.number().describe('The number of the version this save stored'),
			scope_changed: z.boolean().describe('Whether the same save moved the skill to another scope'),
			workflow_mention_count: workflowMentionCount,
			workflow_mentions_added: z
				.number()
				.optional()
				.describe('Workflows that this version mentions and the previous version did not'),
			workflow_mentions_removed: z
				.number()
				.optional()
				.describe('Workflows that the previous version mentioned and this version does not'),
		}),
	},
	USER_ADDED_SKILL_WORKFLOW_MENTION: {
		name: 'User added skill workflow mention',
		description:
			'A user picked a workflow in the skill editor, which adds a workflow mention to the skill text. Fires when the mention is inserted, before the save, so a mention that the user deletes or does not save still counts. Fires only when the workflows in skills flag is on.',
		properties: z.object({
			source: z
				.enum(['typed', 'button'])
				.describe(
					'`typed` is the picker that an at sign opens. `button` is the + button of the Workflows section',
				),
			scope: skillScope,
			project_id: skillProjectId,
		}),
	},
	USER_VIEWED_RECOMMENDED_SKILLS: {
		name: 'User viewed recommended skills',
		description:
			'The recommended skills of experiment 143 appeared: as cards on the Skills settings page (in the empty state or in the dialog of the "Create skills" menu), or in the skill picker of an agent or a custom MCP server. Fires each time the cards appear, and each time the skill picker opens.',
		properties: z.object({
			entry_point: recommendedSkillsEntryPoint,
			variant: recommendedSkillsVariant,
			'$feature/143_recommended_skills': recommendedSkillsVariant,
		}),
	},
	USER_ADDED_RECOMMENDED_SKILL: {
		name: 'User added recommended skill',
		description:
			'A user saved a skill that a recommended skill card of experiment 143 filled in. Fires once the create succeeds, so a card click that the user cancels reports nothing.',
		properties: z.object({
			recommended_skill_id: z
				.enum(['humanizer', 'cold-email', 'research'])
				.describe('The recommended skill that filled the create form'),
			skill_id: skillId.optional().describe('Not set for the agent skill picker'),
			entry_point: recommendedSkillsEntryPoint,
			variant: recommendedSkillsVariant,
			'$feature/143_recommended_skills': recommendedSkillsVariant,
		}),
	},
	MCP_LISTED_SKILLS: {
		name: 'MCP listed skills',
		description:
			'An MCP client called `skills/list` or `skills/get` of the MCP skills extension. Both return skill entries without their text. Claude Code lists the skills each time it connects, so this counts sessions that receive the skills, not skill use.',
		properties: z.object({
			user_id: userId,
			method: z
				.enum(['skills/list', 'skills/get'])
				.describe('`skills/list` returns one page of skills. `skills/get` returns one skill'),
			count: z.number().describe('Skills the response returned'),
		}),
	},
	MCP_READ_SKILL_FILE: {
		name: 'MCP read skill file',
		description:
			'An MCP client read one file of a skill through `resources/read` of the MCP skills extension. Fires on a successful read only. Claude Code reads each SKILL.md when it connects and keeps it in a cache by digest, so a SKILL.md read means a skill was loaded or changed, not used. A reference read is the nearest sign that a model used the skill.',
		properties: z.object({
			user_id: userId,
			skill_id: skillId,
			scope: skillScope,
			project_id: skillProjectId,
			file: z
				.enum(['skill_md', 'reference'])
				.describe('`skill_md` is the SKILL.md file. `reference` is a file under `references/`'),
			...skillOrigin,
		}),
	},
	USER_CHANGED_SKILL_SOURCE_SCOPE: {
		name: 'User changed skill source scope',
		description:
			'A source scope move committed or failed. Read-only previews do not emit this event.',
		properties: z.object({
			user_id: userId,
			provider: skillSourceProvider,
			from_scope_type: skillSourceScopeType,
			to_scope_type: skillSourceScopeType,
			skill_count: z.number(),
			status: skillSourceStatus,
			reason: z.enum([...SKILL_SOURCE_REASONS, 'agent_in_use', 'unexpected']).optional(),
		}),
	},

	USER_CONNECTED_SKILL_SOURCE: {
		name: 'User connected skill source',
		description:
			'A user connected a source, such as a GitHub repository, to sync skills into one scope. Fires once per connect request, also when it fails, with the reason code. Also fires as a failure when reading the link for the picker fails or finds the source already connected (`duplicate_result: blocked`). The skills it imported are reported by `User imported skills from source`.',
		properties: z.object({
			...skillAttribution,
			user_id: userId,
			surface: z.enum(['assistant', 'mcp']).optional().describe('Absent for the Skills UI'),
			provider: skillSourceProvider,
			access: skillSourceAccess,
			scope_type: skillSourceScopeType,
			duplicate_result: z
				.enum(['none', 'warning', 'blocked'])
				.describe(
					'Whether the same source is in another scope the user can see (`warning`), or in Global or this scope (`blocked`)',
				),
			status: skillSourceStatus,
			reason: skillSourceReason,
		}),
	},
	USER_IMPORTED_SKILLS_FROM_SOURCE: {
		name: 'User imported skills from source',
		description:
			'A user imported skills from a source. Fires once the import commits, also when it imported nothing, with the reason code. Counts and file extensions only, never names, paths or content. Rows before CONTEXT-481 counted every file outside `references/*.md` in `skipped_files` and `skipped_script_files`. Later rows count only a file with a path that n8n cannot store, a file over the size limit of one file, and a file over the limits of one skill, so both numbers fall to almost 0. Do not compare them across that change.',
		properties: z.object({
			...skillAttribution,
			user_id: userId,
			surface: z.enum(['assistant', 'mcp']).optional().describe('Absent for the Skills UI'),
			provider: skillSourceProvider,
			access: skillSourceAccess,
			scope_type: skillSourceScopeType,
			first_or_more: z
				.enum(['first', 'more'])
				.describe('`first` is the import of a new connect. `more` adds skills to a source'),
			selected: z.number().describe('Skills the user picked'),
			imported: z.number().describe('Skills that came in'),
			name_taken: z
				.number()
				.describe('Picked skills that did not come in, as the scope had the name'),
			blocked: z
				.number()
				.describe('Picked skills that did not come in, as the security check blocked them'),
			needs_review: z
				.number()
				.describe(
					'Imported skills that the security check flagged for review, after "I reviewed the warnings"',
				),
			skipped_files: z
				.number()
				.describe(
					'Files of the imported skills that the import left out. See the event description for the change of meaning with CONTEXT-481',
				),
			skipped_file_extensions: z
				.record(z.string(), z.number())
				.describe(
					'The `skipped_files` by lowercase extension, such as `{ ".py": 3, ".png": 2 }`. `none` counts files with no extension. `other` counts extensions outside a fixed list of known file types, and the extensions after the 20 most common',
				),
			skipped_script_files: z
				.number()
				.describe(
					'The `skipped_files` that are scripts or code, such as `.py`, `.sh`, `.js` or `.ts`. The security check flags these for review',
				),
			status: skillSourceStatus,
			reason: skillSourceReason,
		}),
	},
	SKILL_SOURCE_CHECK_FLAGGED_SKILL: {
		name: 'Skill source check flagged skill',
		description:
			'The security check of Skill Sync gave a skill from a source a verdict other than pass. At import it fires when the picker reads the link, once for each flagged skill, so a second read of the same link fires again. A check that finds a new skill in a connected source fires it once for each new content of that skill. Counts rule codes only, never names, files or content. Rows before CONTEXT-481 reported a script as `file_skipped`, because the import left it out. Later rows report a kept script as `script_file`, and at `update` only when the script is new or changed. `binary_file` and `file_over_skill_limit` start with that change.',
		properties: z.object({
			user_id: z
				.string()
				.optional()
				.describe(
					'The user who read the link or clicked Check for updates. Absent for a check that runs in the background',
				),
			provider: skillSourceProvider,
			stage: z
				.enum(['import', 'update'])
				.describe(
					'`import` is the picker of a connect, or a new skill that a check found in a connected source. `update` is a new version from the source',
				),
			verdict: z
				.enum(['needs_review', 'blocked'])
				.describe(
					'`needs_review` imports only after the user ticks "I reviewed the warnings". `blocked` cannot come in',
				),
			rule_codes: z
				.array(z.enum(SKILL_SCAN_RULES))
				.describe('The rules that gave a `needs_review` or `blocked` finding, each one time'),
			link_reason_codes: z
				.array(z.enum(SKILL_LINK_REVIEW_REASONS))
				.optional()
				.describe(
					'Why each `risky_url` finding needs review, each reason one time. Absent when no link needs review',
				),
		}),
	},
	SKILL_SOURCE_UPDATE_FOUND: {
		name: 'Skill source update found',
		description:
			'A check of a Skill Sync source found new content for some of its synced skills. Fires once per check that stores at least one new update, from the check that runs on its own and from Check now. An update that already waited for review, or that a user skipped, does not count again. Counts only, never names or content. Carries no user id, so it reaches BigQuery and not PostHog. With CONTEXT-481 the import keeps the files outside `references/*.md`. A skill that was synced before that change, and that has such files in its source, counts one update at its first check after the upgrade, although the source did not change.',
		properties: z.object({
			provider: skillSourceProvider,
			trigger: z
				.enum(['background', 'manual'])
				.describe(
					'`background` is the check that runs on its own, every hour by default. `manual` is Check now',
				),
			skills_with_updates: z.number().describe('Synced skills with a new update in this check'),
			pass: z.number().describe('New updates that the security check passed'),
			needs_review: z.number().describe('New updates that the security check flagged for review'),
			blocked: z.number().describe('New updates that the security check blocked'),
		}),
	},
	USER_CHECKED_SKILL_SOURCE_NOW: {
		name: 'User checked skill source now',
		description:
			'A user clicked Check for updates on a synced skill, which checks its whole source. Fires once per click, also when the check fails, with the reason code, and when n8n did not check again because the source was checked less than a minute ago.',
		properties: z.object({
			user_id: userId,
			provider: skillSourceProvider,
			updates_found: z
				.number()
				.describe('Skills of the source with an update that waits for review, after the check'),
			new_skills_found: z
				.number()
				.optional()
				.describe('New skills that are not hidden from the count, after the check'),
			throttled: z
				.boolean()
				.describe(
					'True when the source was checked less than a minute ago, so n8n did not check it again',
				),
			status: skillSourceStatus,
			reason: skillSourceReason,
		}),
	},
	USER_REVIEWED_SKILL_UPDATE: {
		name: 'User reviewed skill update',
		description:
			'A user reviewed a pending skill update. Fires for each selected skill after the transaction succeeds or fails.',
		properties: z.object({
			user_id: userId,
			provider: skillSourceProvider,
			kind: z
				.enum(['update', 'new'])
				.describe('An update to a synced skill, or a new skill hidden from the count'),
			action: z.enum(['accept', 'skip']),
			verdict: z.enum(['pass', 'needs_review', 'blocked']),
			bulk: z.boolean().describe('Whether the request selected more than one skill'),
			status: skillSourceStatus,
			reason: skillSourceReason,
		}),
	},
	USER_DELETED_SKILL_SOURCE: {
		name: 'User deleted skill source',
		description:
			'A user removed a source. The user deleted its synced skills, or kept them as normal skills that n8n can edit (`skills_kept`). Fires after the transaction commits or fails. An agent draft or published pin blocks a delete of the skills with reason skills_in_use. A request for a skill list that changed in the meantime fails with reason stale. Contains no skill, source, agent, or project names.',
		properties: z.object({
			user_id: userId,
			provider: skillSourceProvider,
			skills_kept: z
				.boolean()
				.describe(
					'True when the user chose Stop syncing in the dialog, so the skills stay. This choice does not fire `User stopped skill sync`',
				),
			status: skillSourceStatus,
			reason: z.enum(['skills_in_use', 'stale', 'unexpected']).optional(),
		}),
	},
	USER_UPDATED_SKILL_SOURCE_CREDENTIAL: {
		name: 'User updated skill source credential',
		description:
			'A user replaced the credential of a skill source. Fires after validation and the write succeed or fail. Contains no credential names, identifiers, or secrets.',
		properties: z.object({
			user_id: userId,
			provider: skillSourceProvider,
			status: skillSourceStatus,
			reason: skillSourceReason,
		}),
	},
	SKILL_SOURCE_HEALTH_CHANGED: {
		name: 'Skill source health changed',
		description:
			'A source check or credential replacement changed the health of a skill source. Repeated results do not report. Carries no user id, so it reaches BigQuery and not PostHog.',
		properties: z.object({
			provider: skillSourceProvider,
			previous_health: skillSourceHealth,
			health: skillSourceHealth,
		}),
	},
	USER_STOPPED_SKILL_SYNC: {
		name: 'User stopped skill sync',
		description:
			'A user stopped syncing one synced skill. The skill keeps its versions and becomes a normal skill that n8n can edit. Fires once the link is removed.',
		properties: z.object({
			user_id: userId,
			provider: skillSourceProvider,
			had_pending_update: z
				.boolean()
				.describe('Whether an update from the source waited for review. Stop syncing drops it'),
		}),
	},
	USER_DELETED_SKILL: {
		name: 'User deleted skill',
		description:
			'A user deleted a skill from the settings page, n8n Assistant, an MCP client or the public API. Fires once the delete commits, also when the user removes the source with its last skill. Removing a skill from one agent keeps the skill and reports nothing here.',
		properties: z.object({
			user_id: userId,
			skill_id: skillId,
			scope: skillScope,
			project_id: skillProjectId,
			source: skillSource,
		}),
	},
	USER_MOVED_KNOWLEDGE_COLLECTION: {
		name: 'User moved knowledge collection',
		description:
			'A user moved a knowledge collection to another project. Fires once the move commits. The agents outside the destination project lose the collection.',
		properties: z.object({
			user_id: userId,
			collection_id: z.string().describe('The collection. Its name is never reported'),
			source_project_id: z.string().describe('The project that owned the collection before'),
			destination_project_id: z.string().describe('The project that owns the collection now'),
			agents_removed_count: z
				.number()
				.describe(
					'Agents that lost the collection with the move, archived agents included. 0 when no agent used it',
				),
		}),
	},
});
