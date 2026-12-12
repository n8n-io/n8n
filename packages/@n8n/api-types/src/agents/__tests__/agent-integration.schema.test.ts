import {
	AgentIntegrationConfigSchema,
	AgentIntegrationSchema,
	resolveWhatsAppSettings,
} from '../agent-integration.schema';
import { AgentJsonConfigSchema } from '../agent-json-config.schema';

describe('AgentIntegrationSchema', () => {
	it('accepts n8n Chat without a credential in agent configuration', () => {
		expect(AgentIntegrationConfigSchema.parse({ type: 'n8n_chat' })).toEqual({
			type: 'n8n_chat',
			credentialId: '',
		});
		expect(AgentIntegrationSchema.safeParse({ type: 'n8n_chat' }).success).toBe(false);
	});

	it('rejects duplicate n8n Chat channel entries', () => {
		expect(
			AgentJsonConfigSchema.safeParse({
				name: 'Agent',
				model: 'openai/gpt-4o-mini',
				instructions: 'Help',
				integrations: [{ type: 'n8n_chat' }, { type: 'n8n_chat' }],
			}).success,
		).toBe(false);
	});
	it('accepts a telegram integration with credential id', () => {
		const result = AgentIntegrationSchema.safeParse({
			type: 'telegram',
			credentialId: 'cred-123',
			settings: { accessMode: 'private', allowedUsers: ['123'] },
		});
		expect(result.success).toBe(true);
	});

	it.each(['discord', 'linear', 'teams'])(
		'accepts a %s integration with or without a session idle timeout',
		(type) => {
			expect(AgentIntegrationSchema.safeParse({ type, credentialId: 'cred-123' }).success).toBe(
				true,
			);
			expect(
				AgentIntegrationSchema.safeParse({
					type,
					credentialId: 'cred-123',
					settings: { sessionIdleTimeoutMinutes: 30 },
				}).success,
			).toBe(true);
		},
	);

	it('rejects Teams settings it does not define', () => {
		const result = AgentIntegrationSchema.safeParse({
			type: 'teams',
			credentialId: 'cred-123',
			settings: { accessMode: 'public' },
		});
		expect(result.success).toBe(false);
	});

	it('accepts an existing Slack integration without messaging settings', () => {
		const result = AgentIntegrationSchema.safeParse({
			type: 'slack',
			credentialId: 'cred-123',
		});
		expect(result.success).toBe(true);
	});

	it('accepts a Slack integration that uses the Agent messaging experience', () => {
		const result = AgentIntegrationSchema.safeParse({
			type: 'slack',
			credentialId: 'cred-123',
			settings: { messagingExperience: 'agent' },
		});
		expect(result.success).toBe(true);
	});

	it.each([
		{},
		{ chatAllowlist: [] },
		{
			chatAllowlist: [
				{ kind: 'conversation', id: 'C1', name: '#general' },
				{ kind: 'identity', id: 'U1', name: 'Alex' },
			],
		},
	])('preserves a chat allowlist in draft and published Slack configurations: %j', (settings) => {
		const integration = {
			type: 'slack',
			credentialId: 'cred-123',
			settings: { messagingExperience: 'agent', ...settings },
		};
		expect(AgentIntegrationConfigSchema.parse(integration)).toEqual(integration);
		expect(AgentIntegrationSchema.parse(integration)).toEqual(integration);
	});

	it.each([
		['unknown kind', { kind: 'user', id: 'U1', name: 'Alex' }],
		['missing name', { kind: 'identity', id: 'U1' }],
		['empty ID', { kind: 'identity', id: '', name: 'Alex' }],
		['extra field', { kind: 'identity', id: 'U1', name: 'Alex', extra: true }],
	])('rejects a Slack chat allowlist entry with an invalid field: %s', (_label, entry) => {
		const integration = {
			type: 'slack',
			credentialId: 'cred-123',
			settings: { messagingExperience: 'agent', chatAllowlist: [entry] },
		};
		expect(AgentIntegrationConfigSchema.safeParse(integration).success).toBe(false);
		expect(AgentIntegrationSchema.safeParse(integration).success).toBe(false);
	});

	it('rejects an unknown Slack messaging experience', () => {
		const result = AgentIntegrationSchema.safeParse({
			type: 'slack',
			credentialId: 'cred-123',
			settings: { messagingExperience: 'unknown' },
		});
		expect(result.success).toBe(false);
	});

	it.each([true, false])(
		'preserves the Slack mention-only setting: %s',
		(onlyRespondWhenMentioned) => {
			const config = {
				type: 'slack',
				credentialId: 'cred-123',
				settings: { messagingExperience: 'agent', onlyRespondWhenMentioned },
			};
			expect(AgentIntegrationSchema.parse(config)).toEqual(config);
			expect(AgentIntegrationConfigSchema.parse(config)).toEqual(config);
		},
	);

	it('rejects a non-boolean Slack mention-only setting', () => {
		expect(
			AgentIntegrationSchema.safeParse({
				type: 'slack',
				credentialId: 'cred-123',
				settings: { messagingExperience: 'agent', onlyRespondWhenMentioned: 'true' },
			}).success,
		).toBe(false);
	});

	it('rejects Telegram private settings without allowed users', () => {
		const result = AgentIntegrationSchema.safeParse({
			type: 'telegram',
			credentialId: 'cred-telegram',
			settings: { accessMode: 'private', allowedUsers: [] },
		});
		expect(result.success).toBe(false);
	});

	it('accepts a Discord integration with a session idle timeout', () => {
		const result = AgentIntegrationSchema.safeParse({
			type: 'discord',
			credentialId: 'cred-123',
			settings: { sessionIdleTimeoutMinutes: 60 },
		});
		expect(result.success).toBe(true);
	});

	it('accepts a Linear integration without settings', () => {
		const result = AgentIntegrationSchema.safeParse({
			type: 'linear',
			credentialId: 'cred-123',
		});
		expect(result.success).toBe(true);
	});

	it('rejects a non-positive session idle timeout', () => {
		const result = AgentIntegrationSchema.safeParse({
			type: 'telegram',
			credentialId: 'cred-123',
			settings: { accessMode: 'public', allowedUsers: [], sessionIdleTimeoutMinutes: 0 },
		});
		expect(result.success).toBe(false);
	});

	it('rejects the removed schedule integration type', () => {
		const result = AgentIntegrationSchema.safeParse({
			type: 'schedule',
			active: true,
			cronExpression: '0 9 * * *',
		});
		expect(result.success).toBe(false);
	});

	describe('action approval', () => {
		it.each(['slack', 'telegram', 'discord', 'linear'])(
			'accepts selected actions on a %s integration',
			(type) => {
				const result = AgentIntegrationSchema.safeParse({
					type,
					credentialId: 'cred-123',
					approval: { mode: 'selected', tools: ['send_channel_message'] },
				});
				expect(result.success).toBe(true);
			},
		);

		it('leaves approval undefined when it is absent', () => {
			const result = AgentIntegrationSchema.safeParse({
				type: 'slack',
				credentialId: 'cred-123',
			});
			expect(result.success && result.data.approval).toBeUndefined();
		});

		it('accepts the global mode without a list', () => {
			const result = AgentIntegrationSchema.safeParse({
				type: 'slack',
				credentialId: 'cred-123',
				approval: { mode: 'global' },
			});
			expect(result.success).toBe(true);
		});

		it('rejects selected approval with nothing selected', () => {
			const result = AgentIntegrationSchema.safeParse({
				type: 'slack',
				credentialId: 'cred-123',
				approval: { mode: 'selected', tools: [] },
			});
			expect(result.success).toBe(false);
		});

		it('rejects an unknown approval mode', () => {
			const result = AgentIntegrationSchema.safeParse({
				type: 'slack',
				credentialId: 'cred-123',
				approval: { mode: 'always' },
			});
			expect(result.success).toBe(false);
		});
	});

	describe('Teams availability settings', () => {
		const parse = (settings: Record<string, unknown>) =>
			AgentIntegrationSchema.safeParse({ type: 'teams', credentialId: 'cred-123', settings });

		it.each([
			['nothing beyond the shared shape', {}],
			['team channels', { teamChannels: true }],
			['group chats', { groupChats: true }],
			['a read permission with its scope', { teamChannels: true, readAllChannelMessages: true }],
			[
				'both reads with both scopes',
				{
					teamChannels: true,
					groupChats: true,
					readAllChannelMessages: true,
					readAllGroupMessages: true,
				},
			],
		])('accepts %s', (_label, settings) => {
			expect(parse(settings).success).toBe(true);
		});

		it.each([
			['reading channels without team channels', { readAllChannelMessages: true }],
			['reading group chats without group chats', { readAllGroupMessages: true }],
			[
				'reading channels while team channels are off',
				{ teamChannels: false, readAllChannelMessages: true },
			],
		])('rejects %s', (_label, settings) => {
			expect(parse(settings).success).toBe(false);
		});

		it('still rejects an unknown setting', () => {
			expect(parse({ somethingElse: true }).success).toBe(false);
		});
	});

	describe('webhook channel', () => {
		it('accepts a webhook without settings, which is a copied draft', () => {
			expect(
				AgentIntegrationConfigSchema.safeParse({ type: 'webhook', credentialId: '' }).success,
			).toBe(true);
		});

		it('rejects an unknown authentication', () => {
			expect(
				AgentIntegrationConfigSchema.safeParse({
					type: 'webhook',
					credentialId: '',
					settings: { authentication: 'basicAuth' },
				}).success,
			).toBe(false);
		});
	});

	describe('WhatsApp settings', () => {
		const parse = (settings: Record<string, unknown>) =>
			AgentIntegrationSchema.safeParse({ type: 'whatsapp', credentialId: 'cred-123', settings });

		it('accepts a WhatsApp integration without settings', () => {
			expect(
				AgentIntegrationSchema.safeParse({ type: 'whatsapp', credentialId: 'cred-123' }).success,
			).toBe(true);
		});

		it('accepts the typing indicator, media download and retention settings', () => {
			const result = parse({
				sessionIdleTimeoutMinutes: 30,
				typingIndicator: false,
				downloadMedia: false,
				mediaRetentionDays: 7,
			});

			expect(result.success).toBe(true);
			expect(result.data?.settings).toEqual({
				sessionIdleTimeoutMinutes: 30,
				typingIndicator: false,
				downloadMedia: false,
				mediaRetentionDays: 7,
			});
		});

		it.each([1, 365])('accepts a retention of %i days', (mediaRetentionDays) => {
			expect(parse({ mediaRetentionDays }).success).toBe(true);
		});

		it.each([0, 366, 1.5, -1])('rejects a retention of %s days', (mediaRetentionDays) => {
			expect(parse({ mediaRetentionDays }).success).toBe(false);
		});

		it.each([
			['typingIndicator', 'yes'],
			['downloadMedia', 1],
		])('rejects a non-boolean %s', (key, value) => {
			expect(parse({ [key]: value }).success).toBe(false);
		});

		it('rejects an unknown setting', () => {
			expect(parse({ accessMode: 'public' }).success).toBe(false);
		});
	});

	describe('resolveWhatsAppSettings', () => {
		it('applies the defaults when no settings are saved', () => {
			const defaults = { typingIndicator: true, downloadMedia: true, mediaRetentionDays: 30 };

			expect(resolveWhatsAppSettings()).toEqual(defaults);
			expect(resolveWhatsAppSettings({})).toEqual(defaults);
			expect(resolveWhatsAppSettings({ sessionIdleTimeoutMinutes: 10 })).toEqual(defaults);
		});

		it('keeps the saved values', () => {
			expect(
				resolveWhatsAppSettings({
					typingIndicator: false,
					downloadMedia: false,
					mediaRetentionDays: 90,
				}),
			).toEqual({ typingIndicator: false, downloadMedia: false, mediaRetentionDays: 90 });
		});

		it('fills only the settings that are unset', () => {
			expect(resolveWhatsAppSettings({ downloadMedia: false })).toEqual({
				typingIndicator: true,
				downloadMedia: false,
				mediaRetentionDays: 30,
			});
		});
	});
});
