import { z } from 'zod';
import { ARRAY_MAX_LENGTH } from '../schemas/array-limits';

/**
 * Human-in-the-loop approval selection. Absent means no approval required.
 * Shared by MCP servers, where `tools` holds tool names, and channels, where
 * it holds action names such as `send_channel_message`.
 */
export const AgentApprovalSchema = z.discriminatedUnion('mode', [
	z.object({ mode: z.literal('global') }).strict(),
	z
		.object({
			mode: z.literal('selected'),
			tools: z.array(z.string().min(1)).max(ARRAY_MAX_LENGTH).min(1),
		})
		.strict(),
]);

export type AgentApproval = z.infer<typeof AgentApprovalSchema>;

const approval = AgentApprovalSchema.optional().describe(
	'Channel actions that need approval before they run. Absent = no approval required',
);

const createCredIntegrationSchema = <Value extends string, Settings extends z.ZodType>(
	typeName: Value,
	settingsSchema: Settings,
) =>
	z.object({
		type: z.literal<Value>(typeName),
		credentialId: z.string().min(1),
		settings: settingsSchema,
		approval,
	});

const createDraftCredIntegrationSchema = <Value extends string, Settings extends z.ZodType>(
	typeName: Value,
	settingsSchema: Settings,
) =>
	z.object({
		type: z.literal<Value>(typeName),
		credentialId: z.string(),
		settings: settingsSchema,
		approval,
	});

export const AgentChatAccessEntrySchema = z
	.object({
		kind: z.enum(['conversation', 'identity']),
		id: z.string().min(1).max(128),
		name: z.string().min(1).max(256),
	})
	.strict();

export type AgentChatAccessEntry = z.infer<typeof AgentChatAccessEntrySchema>;

/** An unset list allows everyone. An empty list allows no one. */
export const AgentChatAllowlistSchema = z
	.array(AgentChatAccessEntrySchema)
	.max(ARRAY_MAX_LENGTH)
	.optional();

export const AGENT_TELEGRAM_ACCESS_MODES = ['private', 'public'] as const;

/** Minutes of inactivity after which a channel starts a fresh session. Unset or `null` disables rotation. */
const sessionIdleTimeoutMinutes = z.number().int().positive().nullable().optional();

export const AgentTelegramSettingsSchema = z
	.object({
		// Builders read this description in the config schema reference.
		accessMode: z
			.enum(AGENT_TELEGRAM_ACCESS_MODES)
			.describe(
				'The channel setup asks the user for this and allowedUsers. Omit settings when you add the channel',
			),
		allowedUsers: z
			.array(
				z
					.string()
					.trim()
					.regex(
						/^@?[a-zA-Z0-9_]+$/,
						'Enter a valid Telegram user ID (numbers only) or username (letters, numbers, underscores)',
					),
			)
			.max(ARRAY_MAX_LENGTH)
			.prefault([])
			.transform((items) => [...new Set(items)]),
		sessionIdleTimeoutMinutes,
	})
	.strict()
	.superRefine((settings, ctx) => {
		if (settings.accessMode === 'private' && settings.allowedUsers.length === 0) {
			ctx.addIssue({
				code: 'custom',
				path: ['allowedUsers'],
				message: 'Add at least one Telegram user ID or username',
			});
		}
	});

export type AgentTelegramIntegrationSettings = z.infer<typeof AgentTelegramSettingsSchema>;

export const SLACK_MESSAGING_EXPERIENCES = ['assistant', 'agent'] as const;

export const AgentSlackSettingsSchema = z
	.object({
		messagingExperience: z.enum(SLACK_MESSAGING_EXPERIENCES),
		/** Require a mention in shared conversations. Unset keeps automatic thread replies. */
		onlyRespondWhenMentioned: z.boolean().optional(),
		chatAllowlist: AgentChatAllowlistSchema,
		sessionIdleTimeoutMinutes,
	})
	.strict();

export type AgentSlackIntegrationSettings = z.infer<typeof AgentSlackSettingsSchema>;

/** Settings shape for integrations with no platform-specific settings of their own. */
const AgentSessionOnlySettingsSchema = z.object({ sessionIdleTimeoutMinutes }).strict();

export const AgentDiscordSettingsSchema = AgentSessionOnlySettingsSchema;
export type AgentDiscordIntegrationSettings = z.infer<typeof AgentDiscordSettingsSchema>;

export const AgentLinearSettingsSchema = AgentSessionOnlySettingsSchema;
export type AgentLinearIntegrationSettings = z.infer<typeof AgentLinearSettingsSchema>;

export const WHATSAPP_MEDIA_RETENTION_DAYS_MAX = 365;

/**
 * Applied when a setting is unset, so channels saved before these settings
 * existed get the same behavior as new ones.
 */
export const WHATSAPP_SETTING_DEFAULTS = {
	typingIndicator: true,
	downloadMedia: true,
	mediaRetentionDays: 30,
} as const;

export const AgentWhatsAppSettingsSchema = z
	.object({
		sessionIdleTimeoutMinutes,
		/**
		 * Shows WhatsApp's "typing…" indicator while the agent works. The Cloud API
		 * sends it together with a read receipt, so this also marks the message read.
		 */
		typingIndicator: z.boolean().optional(),
		/** Whether the agent receives the images, documents and audio customers send. */
		downloadMedia: z.boolean().optional(),
		/** Days to keep downloaded media before it is deleted. */
		mediaRetentionDays: z.number().int().min(1).max(WHATSAPP_MEDIA_RETENTION_DAYS_MAX).optional(),
	})
	.strict();
export type AgentWhatsAppIntegrationSettings = z.infer<typeof AgentWhatsAppSettingsSchema>;

/** The WhatsApp settings in effect, with the defaults for any that were never saved. */
export function resolveWhatsAppSettings(settings?: AgentWhatsAppIntegrationSettings) {
	return {
		typingIndicator: settings?.typingIndicator ?? WHATSAPP_SETTING_DEFAULTS.typingIndicator,
		downloadMedia: settings?.downloadMedia ?? WHATSAPP_SETTING_DEFAULTS.downloadMedia,
		mediaRetentionDays:
			settings?.mediaRetentionDays ?? WHATSAPP_SETTING_DEFAULTS.mediaRetentionDays,
	};
}

/**
 * Where the Teams app may be used, and how much it may read there.
 *
 * These are manifest fields, not runtime switches: they become the bot's
 * `scopes` and its resource-specific permissions, so changing one means a new
 * app package. Direct chat is not listed because it is always on — it is what
 * makes the connection testable.
 *
 * Both reads default off. Without them Teams delivers only @mentions in a
 * shared conversation; with them every message arrives.
 */
/** Teams rejects a longer short name or short description outright. */
export const TEAMS_DISPLAY_NAME_MAX = 30;
export const TEAMS_DESCRIPTION_MAX = 80;

export const AgentTeamsSettingsSchema = z
	.object({
		sessionIdleTimeoutMinutes,
		/**
		 * How the app appears in Teams. Both fall back to the agent's own name
		 * when unset, so a first setup needs neither.
		 */
		displayName: z
			.string()
			.trim()
			.min(1)
			.max(TEAMS_DISPLAY_NAME_MAX)
			// Teams strips control and formatting characters, so a name made only of
			// those would be stored as an override that never appears.
			.refine((value) => /[^\p{Cc}\p{Cf}\s]/u.test(value), {
				message: 'Enter a name with at least one visible character',
			})
			.optional(),
		description: z.string().trim().min(1).max(TEAMS_DESCRIPTION_MAX).optional(),
		teamChannels: z.boolean().optional(),
		groupChats: z.boolean().optional(),
		readAllChannelMessages: z.boolean().optional(),
		readAllGroupMessages: z.boolean().optional(),
	})
	.strict()
	.superRefine((value, ctx) => {
		// A read permission without its surface would sit in the manifest doing
		// nothing, and would read to the user as if it were in effect.
		if (value.readAllChannelMessages && !value.teamChannels) {
			ctx.addIssue({
				code: 'custom',
				path: ['readAllChannelMessages'],
				message: 'Turn on team channels before reading all channel messages',
			});
		}
		if (value.readAllGroupMessages && !value.groupChats) {
			ctx.addIssue({
				code: 'custom',
				path: ['readAllGroupMessages'],
				message: 'Turn on group and meeting chats before reading all group messages',
			});
		}
	});
export type AgentTeamsIntegrationSettings = z.infer<typeof AgentTeamsSettingsSchema>;

export const WEBHOOK_INTEGRATION_TYPE = 'webhook' as const;

export const AGENT_WEBHOOK_AUTHENTICATIONS = ['none', 'headerAuth', 'jwtAuth'] as const;
export type AgentWebhookAuthentication = (typeof AGENT_WEBHOOK_AUTHENTICATIONS)[number];

export const AgentWebhookSettingsSchema = z
	.object({ authentication: z.enum(AGENT_WEBHOOK_AUTHENTICATIONS) })
	.strict();
export type AgentWebhookIntegrationSettings = z.infer<typeof AgentWebhookSettingsSchema>;

/** The credential type that each webhook authentication checks against. */
const WEBHOOK_CREDENTIAL_TYPES = {
	none: undefined,
	headerAuth: 'httpHeaderAuth',
	jwtAuth: 'jwtAuth',
} as const satisfies Record<AgentWebhookAuthentication, string | undefined>;

export function webhookCredentialType(settings: AgentWebhookIntegrationSettings | undefined) {
	return settings ? WEBHOOK_CREDENTIAL_TYPES[settings.authentication] : undefined;
}

/** The authentication of a webhook entry. `undefined` while the entry has no settings. */
export function webhookAuthentication(integration: {
	settings?: unknown;
}): AgentWebhookAuthentication | undefined {
	const settings = AgentWebhookSettingsSchema.safeParse(integration.settings);
	return settings.success ? settings.data.authentication : undefined;
}

export const AgentIntegrationSettingsSchema = z.union([
	AgentTelegramSettingsSchema,
	AgentSlackSettingsSchema,
	AgentDiscordSettingsSchema,
	AgentLinearSettingsSchema,
	AgentWhatsAppSettingsSchema,
	// Teams was left out while it aliased the shared shape, when the entry was a
	// no-op. Its settings now differ, so leaving it out would reject them.
	AgentTeamsSettingsSchema,
	AgentWebhookSettingsSchema,
	z.undefined(),
]);
export type AgentIntegrationSettings = z.infer<typeof AgentIntegrationSettingsSchema>;

const credentialIntegrations = [
	createCredIntegrationSchema('telegram', AgentTelegramSettingsSchema).extend({
		// keep optional for older agents
		settings: AgentTelegramSettingsSchema.optional(),
	}),
	createCredIntegrationSchema('slack', AgentSlackSettingsSchema).extend({
		// Existing Slack integrations use the legacy Assistant messaging experience.
		settings: AgentSlackSettingsSchema.optional(),
	}),
	createCredIntegrationSchema('linear', AgentLinearSettingsSchema).extend({
		settings: AgentLinearSettingsSchema.optional(),
	}),
	createCredIntegrationSchema('discord', AgentDiscordSettingsSchema).extend({
		settings: AgentDiscordSettingsSchema.optional(),
	}),
	createCredIntegrationSchema('whatsapp', AgentWhatsAppSettingsSchema).extend({
		settings: AgentWhatsAppSettingsSchema.optional(),
	}),
	createCredIntegrationSchema('teams', AgentTeamsSettingsSchema).extend({
		settings: AgentTeamsSettingsSchema.optional(),
	}),
] as const;

const draftCredentialIntegrations = [
	createDraftCredIntegrationSchema('telegram', AgentTelegramSettingsSchema).extend({
		settings: AgentTelegramSettingsSchema.optional(),
	}),
	createDraftCredIntegrationSchema('slack', AgentSlackSettingsSchema).extend({
		settings: AgentSlackSettingsSchema.optional(),
	}),
	createDraftCredIntegrationSchema('linear', AgentLinearSettingsSchema).extend({
		settings: AgentLinearSettingsSchema.optional(),
	}),
	createDraftCredIntegrationSchema('discord', AgentDiscordSettingsSchema).extend({
		settings: AgentDiscordSettingsSchema.optional(),
	}),
	createDraftCredIntegrationSchema('whatsapp', AgentWhatsAppSettingsSchema).extend({
		settings: AgentWhatsAppSettingsSchema.optional(),
	}),
	createDraftCredIntegrationSchema('teams', AgentTeamsSettingsSchema).extend({
		settings: AgentTeamsSettingsSchema.optional(),
	}),
] as const;

const n8nChatIntegration = z
	.object({
		type: z.literal('n8n_chat'),
		credentialId: z.literal('').prefault(''),
	})
	.strict();

/**
 * The authentication decides whether the webhook holds a credential. A copy of
 * an agent drops the settings, so the copy is a draft until its setup is done.
 */
const webhookIntegration = z.object({
	type: z.literal(WEBHOOK_INTEGRATION_TYPE),
	credentialId: z.string(),
	settings: AgentWebhookSettingsSchema.optional(),
	approval,
});

export const AgentIntegrationSchema = z.discriminatedUnion('type', credentialIntegrations);

/** Draft config variant that allows cleared stale credential IDs. */
export const AgentIntegrationConfigSchema = z.discriminatedUnion('type', [
	...draftCredentialIntegrations,
	n8nChatIntegration,
	webhookIntegration,
]);

export type AgentIntegrationConfig = z.infer<typeof AgentIntegrationConfigSchema>;

export type AgentWebhookIntegrationConfig = z.infer<typeof webhookIntegration>;

export type CredentialAgentIntegrationConfig = Exclude<
	AgentIntegrationConfig,
	{ type: 'n8n_chat' }
>;

export function isCredentialAgentIntegration(
	integration: AgentIntegrationConfig,
): integration is CredentialAgentIntegrationConfig {
	return integration.type !== 'n8n_chat';
}
