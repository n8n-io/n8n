import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';
import { publicApiFields } from '../schemas';
import { setupTelemetryProperties } from '../setup-properties';

const descriptionProperties = {
	has_description: z.boolean().describe('Whether the saved credential has a nonempty description.'),
	description_length: z
		.number()
		.int()
		.nonnegative()
		.describe('Length of the trimmed, saved description in UTF-16 code units. Zero when absent.'),
};

const managedAppVersion = z
	.number()
	.int()
	.positive()
	.optional()
	.describe(
		'Version of the managed app that the credential uses, or that a new connection would use. Absent for a user-owned app or a type with no managed app. Use it to follow a managed app rollout. Reported when the credential is saved, so it does not show that the OAuth flow finished.',
	);

const topUpNudgesVariant = z.enum(['control', 'variant']);
const adoptionNudgesVariant = z.enum(['control', 'variant']);

export const CREDENTIALS_TELEMETRY = defineTelemetryEvents({
	GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED: {
		name: 'Gateway credits adoption nudge exposed',
		description:
			'A user in either group of the Gateway credits adoption experiment reached a point where the experiment applies, such as the Assistant starter prompts, the @ menu, the backup option of a node credential, or the lower-cost model suggestion of a chat model. Fires for the control group too, which sees no change.',
		properties: z.object({
			placement: z
				.enum([
					'assistant_starter_prompts',
					'assistant_offer',
					'assistant_mention_picker',
					'agent_tools_modal',
					'blank_agent',
					'node_credential_backup',
					'chat_model_suggestion',
				])
				.describe('Where the experiment applies'),
			variant: adoptionNudgesVariant,
			'$feature/171_gateway_credits_adoption_nudges': adoptionNudgesVariant,
		}),
	},
	GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED: {
		name: 'Gateway credits top-up nudge exposed',
		description:
			'A user in the top-up nudges experiment reached a point where a nudge applies, such as a low Gateway credits balance after a run. Fires for the control variant too, which sees no nudge.',
		properties: z.object({
			placement: z
				.enum([
					'canvas_run_toast',
					'settings_badge',
					'editor_header',
					'evaluation_run',
					'production_checklist',
					'canvas_chat',
					'n8n_chat',
					'agent_chat',
				])
				.describe('Where the nudge applies'),
			variant: topUpNudgesVariant,
			'$feature/168_gateway_credits_top_up_nudges': topUpNudgesVariant,
		}),
	},
	USER_CLICKED_BYOK_MODEL_SUGGESTION: {
		name: 'User clicked BYOK model suggestion',
		description:
			'A user in the Gateway credits adoption experiment clicked an action in the suggestion to try a lower-cost model on Gateway credits: replace the chat model with a suggested one, switch back to the original model, compare models with n8n Assistant, or dismiss.',
		properties: z.object({
			node_type: z.string(),
			action: z.enum(['try_model', 'compare_models', 'dismiss', 'switch_back']),
			suggested_node_type: z.string().optional(),
			/** The model of the suggested node, for example `qwen4-max`. */
			suggested_model: z.string().optional(),
			/** How much less the suggested model costs than the current one at list prices, in percent. */
			savings_percent: z.number().optional(),
		}),
	},
	USER_TOGGLED_GATEWAY_CREDITS_BACKUP: {
		name: 'User toggled Gateway credits backup',
		description:
			'A user in the Gateway credits adoption experiment turned the "Use Gateway credits as backup" option of a node credential on or off. When it is on, a node whose own credential fails runs again with Gateway credits.',
		properties: z.object({
			node_type: z.string(),
			credential_type: z.string(),
			enabled: z.boolean(),
			variant: adoptionNudgesVariant,
			'$feature/171_gateway_credits_adoption_nudges': adoptionNudgesVariant,
		}),
	},
	USER_VIEWED_GATEWAY_CREDITS_CREDENTIAL_ERROR_NUDGE: {
		name: 'User viewed Gateway credits credential error nudge',
		description:
			'The credential modal showed a Gateway credits suggestion after a failed credential test for an eligible workflow node.',
		properties: z.object({
			credential_type: z.string(),
			node_type: z.string(),
			workflow_id: z.string().optional(),
		}),
	},
	USER_CREATED_CREDENTIALS: {
		name: 'User created credentials',
		description:
			'A credential was created. The server sets source to backend and reports description metadata. Existing editor events omit these properties. Description text is never included.',
		properties: z.object({
			credential_id: z.string(),
			credential_type: z.string(),
			source: z
				.literal('backend')
				.optional()
				.describe('Set by the server. Existing editor events omit it.'),
			...publicApiFields.partial().shape,
			has_description: descriptionProperties.has_description.optional(),
			description_length: descriptionProperties.description_length.optional(),
			user_id: z.string().optional(),
			user_role: z.string().optional(),
			project_id: z.string().optional(),
			project_type: z.string().optional(),
			workflow_id: z.string().nullable().optional(),
			uiContext: z.string().optional().describe('Legacy property for the editor entry point.'),
			is_private: z.boolean().optional(),
			uses_external_secrets: z.boolean().optional(),
			jwe_enabled: z.boolean().optional(),
			credential_supports_managed_auth: z.boolean().optional(),
			credential_uses_managed_auth: z.boolean().optional(),
			credential_managed_app_version: managedAppVersion,
		}),
	},
	USER_UPDATED_CREDENTIALS: {
		name: 'User updated credentials',
		description:
			'The server updated a credential through the internal credential API, Assistant, or MCP. Description metadata comes from the saved record. Description text is never included.',
		properties: z.object({
			user_id: z.string(),
			user_role: z.string().optional(),
			credential_id: z.string(),
			credential_type: z.string(),
			source: z.literal('backend').optional(),
			has_description: descriptionProperties.has_description.optional(),
			description_length: descriptionProperties.description_length.optional(),
			is_private: z.boolean(),
			uses_external_secrets: z.boolean().optional(),
			jwe_enabled: z.boolean().optional(),
			credential_supports_managed_auth: z.boolean().optional(),
			credential_uses_managed_auth: z.boolean().optional(),
			credential_managed_app_version: managedAppVersion,
		}),
	},
	USER_STARTED_CREDENTIAL_CONNECTION: {
		name: 'User started credential connection',
		description:
			'The user started a connection attempt or selected an existing credential in the setup panel. Includes retries.',
		properties: z.object({
			...setupTelemetryProperties,
			source: z.literal('instance_ai_setup_panel'),
			workflow_id: z.string(),
			thread_id: z.string(),
			credential_type: z.string(),
			method: z.enum(['oauth', 'api_key', 'gateway', 'advanced', 'existing']),
		}),
	},
	USER_COMPLETED_CREDENTIAL_CONNECTION: {
		name: 'User completed credential connection',
		description:
			'A setup-panel credential was selected or connected and its workflow binding was applied or queued. This does not report workflow validation.',
		properties: z.object({
			...setupTelemetryProperties,
			source: z.literal('instance_ai_setup_panel'),
			workflow_id: z.string(),
			thread_id: z.string(),
			credential_type: z.string(),
			credential_id: z.string().nullable(),
			method: z.enum(['oauth', 'api_key', 'gateway', 'advanced', 'existing']),
			binding_state: z.enum(['applied', 'noop', 'queued']),
		}),
	},
	USER_PROBED_CREDENTIAL: {
		name: 'User probed credential',
		description:
			"A stored credential was auth-probed against its own persisted test URL (POST /credentials/:id/probe) — the test path for generic credential types that declare no test, currently Simplified Custom Auth. Fires once per probe, including retries. The outcome is the probe's three-state verdict; joins to 'User created credentials' on credential_id.",
		properties: z.object({
			user_id: z.string(),
			credential_id: z.string(),
			outcome: z
				.enum(['accepted', 'rejected', 'unverified'])
				.describe(
					"'accepted' = the service took the credential (2xx, or a service-declared accepted status code); 'rejected' = explicit 401/403 auth rejection; 'unverified' = anything else (wrong test URL, unreachable service) — proves nothing about the credential",
				),
		}),
	},
	USER_REGISTERED_OAUTH_CLIENT: {
		name: 'User registered OAuth client',
		description:
			'n8n tried to register itself as an OAuth2 client of an authorization server when a user connected a credential with automatic client registration. Fires once per attempt, on each connect and reconnect, also when the registration fails. Count credentials, not events, to measure adoption.',
		properties: z.object({
			user_id: z.string().optional().describe('Absent when no user started the flow'),
			credential_id: z.string(),
			credential_type: z.string(),
			method: z
				.enum(['cimd', 'dcr', 'none_available'])
				.optional()
				.describe(
					"The selected registration method. 'none_available' = the server supports neither CIMD nor DCR. Absent when n8n could not read the authorization server metadata",
				),
			success: z.boolean(),
			cimd_enabled: z.boolean().describe('Value of N8N_OAUTH_CIMD_ENABLED'),
			server_supports_cimd: z
				.boolean()
				.optional()
				.describe('Absent when n8n could not read the authorization server metadata'),
			server_supports_dcr: z
				.boolean()
				.optional()
				.describe('Absent when n8n could not read the authorization server metadata'),
		}),
	},
	USER_OPENED_CREDENTIAL_SHARING_FROM_REDACTED_DATA: {
		name: 'User opened credential sharing from redacted data',
		description:
			'A user who can share a credential but cannot use it clicked the link on redacted execution data that opens its sharing tab. Fires once per click.',
		properties: z.object({
			credential_id: z.string(),
			workflow_id: z.string(),
			execution_id: z.string().optional(),
		}),
	},
});
