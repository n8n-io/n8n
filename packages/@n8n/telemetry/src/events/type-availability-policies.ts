import { WORKFLOW_EXECUTION_BLOCK_CAUSES } from '@n8n/api-types';
import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

/**
 * Absent for a write that no user made — an environment bootstrap writes the policy with no
 * actor, and `user_id` is what builds the RudderStack user, so a placeholder would create one.
 */
const userId = z.string().optional();

const source = z
	.enum(['user', 'environment'])
	.describe("'environment' is a bootstrap write from configuration, with no acting user");

const scope = z
	.enum(['instance', 'project'])
	.describe('Which scope the policy was written at; project policies compose under instance');

/**
 * Exported so callers that build these events from a domain event (which keeps `kind` as a
 * plain string, so a later kind needs no change there) can narrow it against the same set this
 * schema validates against, instead of redeclaring the list and risking drift.
 */
export const POLICY_KINDS = ['node-types', 'credential-types'] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];

const kind = z
	.enum(POLICY_KINDS)
	.describe(
		'Which type family the policy governs. Credential type policies report through these same events instead of a second set, so this is what tells the two apart.',
	);

const projectId = z.string().optional().describe('Absent at instance scope');

const actingAs = z
	.enum(['instance_admin', 'project_admin'])
	.optional()
	.describe(
		"'instance_admin' when the user has the instance-wide manage scope of this kind, else 'project_admin'. Absent for a write from environment configuration",
	);

/**
 * Where the editor showed a type restriction. The components that pass it type their prop with
 * `RestrictedTypeSurface`, so the prop and this schema share one list.
 */
const RESTRICTED_TYPE_SURFACES = [
	'node_creator',
	'command_bar',
	'ndv',
	'setup_panel',
	'template',
	'tools_connection',
	'chat_hub_tools',
	'chat_hub_tool_settings',
	'chat_hub_tools_manager',
	'chat_hub_agent_editor',
	'agent_model_selector',
	'agent_tool_config',
	'mcp_server_tool_config',
	'agent_chat',
	'credential_select',
	'credential_select_modal',
	'node_credentials',
	'credential_card',
	'credential_edit',
	'connect_accounts',
	'transfer_dialog',
	'workflow_list',
] as const;
export type RestrictedTypeSurface = (typeof RESTRICTED_TYPE_SURFACES)[number];

const surface = z
	.enum(RESTRICTED_TYPE_SURFACES)
	.describe('Where in the editor the user met the restriction');

const restrictionScope = z
	.enum(['instance', 'project'])
	.nullable()
	.describe('Which scope restricts the type. Null when the editor does not know it');

const contactAudience = z
	.enum(['instance', 'project'])
	.describe('Whose admins the dialog asks the user to contact');

const ruleCounts = {
	rule_count: z.number(),
	allow_rule_count: z.number(),
	deny_rule_count: z.number(),
	delegate_rule_count: z
		.number()
		.describe('Always 0 at project scope, which rejects the delegate action'),
};

export const TYPE_AVAILABILITY_POLICIES_TELEMETRY = defineTelemetryEvents({
	USER_SAVED_TYPE_AVAILABILITY_POLICY: {
		name: 'User saved type availability policy',
		description:
			'A type availability policy (node types or credential types, per `kind`) was saved for one scope through the composed write that the policy UI uses. One event per save, covering both the scope default action and its rules. Rule-level edits through the advanced document and attachment APIs report separately. The type counts and list report what this scope decides on its own, so at project scope they are the project layer before it composes with the instance policy. Adding a project policy through `POST /project-policies` also reports here, with `origin: add-project-policy`.',
		properties: z.object({
			user_id: userId,
			source,
			acting_as: actingAs,
			kind,
			scope,
			project_id: projectId,
			default_action: z
				.enum(['allow', 'deny', 'delegate'])
				.describe('What the scope decides for a type that no rule matches'),
			previous_default_action: z
				.enum(['allow', 'deny', 'delegate'])
				.nullable()
				.describe('Null on the first write to this scope, which had no stored default'),
			is_first_write: z
				.boolean()
				.describe('Whether this write created the scope; an unwritten scope allows every type'),
			...ruleCounts,
			name_selector_count: z.number().describe('Rules that target one exact type name'),
			package_selector_count: z.number().describe('Rules that target a whole package'),
			extends_selector_count: z
				.number()
				.describe('Rules that target a credential type and every type built on it'),
			evaluated_type_count: z
				.number()
				.describe(
					"Types this instance knows for the policy's kind, and so the denominator for the counts below",
				),
			blocked_type_count: z.number(),
			allowed_type_count: z.number(),
			delegated_type_count: z
				.number()
				.describe('Types a project can opt into; always 0 at project scope'),
			blocked_types: z
				.array(z.string())
				.describe(
					'The types this policy makes unavailable, capped at 100. Type names, not user data. Compare the length against blocked_type_count to see whether the cap dropped any',
				),
			allowed_types: z
				.array(z.string())
				.describe('The types this policy leaves available, capped at 100 the same way'),
			previous_rule_count: z.number().nullable().describe('Null on the first write to this scope'),
			shadow_warning_count: z
				.number()
				.describe('Saved rules that can never match, because an earlier rule already covers them'),
			not_loaded_warning_count: z
				.number()
				.describe('Saved rules that name a package or type this instance has not loaded'),
			blocked_by_instance_warning_count: z
				.number()
				.describe(
					'Saved project allow rules that change nothing, because the instance policy denies every type they match. Always 0 at instance scope',
				),
			version: z.number().describe('The scope version after the write'),
			origin: z
				.enum(['save', 'add-project-policy'])
				.optional()
				.describe(
					"'add-project-policy' is the one-call create from the Add project policy dialog. It reports one event for each kind that had no project policy, with no rules and the allow default action",
				),
		}),
	},
	USER_DELETED_TYPE_AVAILABILITY_POLICY: {
		name: 'User deleted type availability policy',
		description:
			'A project policy of one kind (node types or credential types) was deleted. The project policy page and the bulk delete on the all projects list both report here. One event for each kind deleted, so a delete of both kinds reports two rows. The rule counts describe the deleted policy. Fires only after the delete commits.',
		properties: z.object({
			user_id: userId,
			source,
			acting_as: actingAs,
			kind,
			project_id: z.string().describe('The project whose policy was deleted'),
			default_action: z
				.enum(['allow', 'deny', 'delegate'])
				.describe('What the deleted policy decided for a type that no rule matched'),
			...ruleCounts,
		}),
	},
	USER_UPDATED_TYPE_AVAILABILITY_POLICY_DOCUMENT: {
		name: 'User updated type availability policy document',
		description:
			'A policy document was created, edited, or deleted through the advanced instance-only document API. The composed save that the policy UI uses reports as "User saved type availability policy" instead. Rule counts describe the document after the operation, so a delete reports 0 and carries the deleted size in previous_rule_count.',
		properties: z.object({
			user_id: userId,
			source,
			acting_as: actingAs,
			kind,
			operation: z.enum(['created', 'updated', 'deleted']),
			policy_id: z.string(),
			...ruleCounts,
			previous_rule_count: z.number().nullable().describe('Null on a created document'),
		}),
	},
	USER_UPDATED_TYPE_AVAILABILITY_POLICY_ATTACHMENTS: {
		name: 'User updated type availability policy attachments',
		description:
			'The set of policy documents attached to one scope was replaced through the advanced instance-only attachment API. Reports the resulting set, not the individual add or remove.',
		properties: z.object({
			user_id: userId,
			source,
			acting_as: actingAs,
			kind,
			scope,
			project_id: projectId,
			scope_id: z.string(),
			attachment_count: z.number(),
			floor_attachment_count: z
				.number()
				.describe('Attachments that a narrower scope cannot override'),
			previous_attachment_count: z.number(),
		}),
	},
	USER_OPENED_TYPE_ACCESS_DIALOG: {
		name: 'User opened type access dialog',
		description:
			'An admin opened the access dialog of one node or credential type on the instance or a project policy page. Fires once the page knows the type, so a link to a type that the instance does not have does not fire it.',
		properties: z.object({
			kind,
			scope: scope.describe('Which policy page opened the dialog'),
			project_id: projectId,
			type_name: z.string().describe('The node or credential type name, not user data'),
			source: z
				.enum(['table', 'link'])
				.describe("'table' for a click in the policy table, 'link' for a URL that names the type"),
			current_access: z
				.enum(['allow', 'deny', 'delegate'])
				.describe(
					'The access of the type on the page that opened the dialog: the instance access on the instance page, the project access on a project page',
				),
		}),
	},
	USER_OPENED_PROJECT_TYPE_AVAILABILITY_POLICY: {
		name: 'User opened project type availability policy',
		description:
			'An admin opened the policy page of one project: from a project card on the policies landing page, from the all projects list, or from the access by project dialog of a type on the instance policy page. Fires only for a project that has a policy. The add project policy dialog also opens the page, but the save event with `origin: add-project-policy` reports that way in.',
		properties: z.object({
			project_id: z.string(),
			source: z
				.enum(['card', 'all_projects', 'type_projects'])
				.describe(
					"'card' for a project card on the policies landing page, 'all_projects' for a row of the all projects list, 'type_projects' for a project in the access by project dialog of a type on the instance policy page",
				),
		}),
	},
	USER_REVIEWED_TYPE_RESTRICTION: {
		name: 'User reviewed type restriction',
		description:
			'An admin answered the review that opens before a type that workflows use becomes restricted, or before the instance leaves it to projects. A cancel does not reach the backend, so only this event reports it. A type that no workflow uses skips the review and does not fire it. At project scope the counts are of the workflows of that project only.',
		properties: z.object({
			kind,
			scope: scope.describe(
				'Whose workflow counts the review showed: of the instance, or of the open project only',
			),
			type_name: z.string().describe('The node or credential type name, not user data'),
			access: z
				.enum(['deny', 'delegate'])
				.describe(
					"The access that the review asks for: 'deny' restricts the type, 'delegate' leaves it to each project",
				),
			decision: z
				.enum(['confirm', 'cancel'])
				.describe("'cancel' also covers Escape and a click outside the review"),
			use_count: z
				.number()
				.nullable()
				.describe('Nodes that use the type. Null when the review could not load the counts'),
			workflow_count: z
				.number()
				.nullable()
				.describe('Workflows that use the type. Null when the review could not load the counts'),
			active_workflow_count: z
				.number()
				.nullable()
				.describe(
					'Active workflows that use the type. Null when the review could not load the counts',
				),
		}),
	},
	USER_OPENED_RESTRICTED_TYPE_DETAILS: {
		name: 'User opened restricted type details',
		description:
			'The card that explains why a node or credential type is restricted opened in the editor. The card opens on hover or focus of the restricted item, so this measures attention, not only clicks. Fires at most once for each mounted card. A card that opens only because a list selected its row, for example the first search result, does not fire it.',
		properties: z.object({
			kind,
			scope: restrictionScope,
			source: surface,
		}),
	},
	USER_OPENED_CONTACT_ADMIN_DIALOG: {
		name: 'User opened contact admin dialog',
		description:
			'The dialog that lists the admins who can change a type availability policy opened. Fires once each time the dialog opens, from any surface.',
		properties: z.object({
			kind,
			audience: contactAudience,
			source: surface,
			restricted_type_count: z
				.number()
				.describe(
					'How many restricted types the request names. More than 1 for a bulk request. 0 when the request names no type',
				),
		}),
	},
	USER_CLICKED_ADMIN_EMAIL: {
		name: 'User clicked admin email',
		description:
			'The user clicked the email link of an admin in the contact admin dialog. This is the point where a user asks an admin to change a type availability policy.',
		properties: z.object({
			kind,
			audience: contactAudience,
			source: surface,
			admin_count: z.number().describe('How many admins the dialog listed'),
		}),
	},
	USER_CLICKED_REPLACE_RESTRICTED_NODE: {
		name: 'User clicked replace restricted node',
		description:
			'The user chose to replace a restricted node instead of asking an admin for access.',
		properties: z.object({
			scope: restrictionScope,
			source: z
				.enum(RESTRICTED_TYPE_SURFACES)
				.extract(['ndv', 'setup_panel'])
				.describe('Where the user clicked "Replace node"'),
		}),
	},
	USER_CHANGED_WILL_NOT_EXECUTE_FILTER: {
		name: 'User changed will not execute filter',
		description:
			'The user changed the "Won\'t execute" filter of the workflows list. The filter shows the workflows that won\'t run: a type availability policy stops them, or they use a credential that no longer exists. A filter that a URL or a saved state restores does not fire it.',
		properties: z.object({
			selected_causes: z
				.array(z.enum(WORKFLOW_EXECUTION_BLOCK_CAUSES))
				.describe(
					'The causes the filter selects after the change. Empty when the user cleared it, from the filter or from the callout above the list',
				),
		}),
	},
});
