import type { AgentDefinitionService } from '@/modules/agents/agent-definition.service';
import { TransactionRunner } from '@n8n/db';
// Experiment cleanup (123_surface_mcp_to_claude_trial_users): restore a type-only EventService import; keep the import.
import {
	EventService,
	type PostHogClient,
	type TelemetryProxy,
	type UrlService,
} from '@n8n/backend-services';
/* eslint-disable @typescript-eslint/unbound-method -- mock-based tests intentionally reference unbound methods */
import type { AgentIntegrationConfig, AgentJsonConfig } from '@n8n/api-types';
import type { AgentsConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { BadRequestError, OperationalError, UserError } from '@n8n/errors';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';

import type { CredentialsService } from '@/credentials/credentials.service';

import { N8nChatFlagService } from '../integrations/platforms/n8n-chat/n8n-chat-flag.service';

import { AgentIntegrationPersistenceService } from '../agent-integration-persistence.service';
import { AgentModificationTelemetryService } from '../agent-modification-telemetry.service';
import type { AgentRuntimeCacheService } from '../agent-runtime-cache.service';
import type { AgentSetupCompletionService } from '../agent-setup-completion.service';
import type { AgentSkillVersionTelemetryService } from '../agent-skill-version-telemetry.service';
import type { ProjectAgent } from '../entities/agent.entity';
import type {
	AgentChatIntegration,
	ChatIntegrationRegistry,
} from '../integrations/agent-chat-integration';
import type { AgentRepository } from '../repositories/agent.repository';
import { createAgentSkillRefsService, storedAgentConfig } from './test-utils/stored-agent-config';

const agentId = 'agent-1';
const projectId = 'project-1';
const user = { id: 'user-1' } as User;
const byUser = { user, modifiedBy: 'user' as const };

const blankConfig: AgentJsonConfig = {
	name: 'Support Agent',
	model: '',
	instructions: '',
};

const configuredConfig: AgentJsonConfig = {
	name: 'Support Agent',
	model: 'anthropic/claude-sonnet-5-5',
	instructions: 'Help users',
};

type SetupOptions = {
	/** Persisted channels; also seeds the caller's entity unless `stale` overrides it. */
	integrations?: AgentIntegrationConfig[];
	/** What the caller's entity believes is persisted, when that has gone stale. */
	stale?: AgentIntegrationConfig[];
	versionId?: string | null;
	activeVersionId?: string | null;
	schema?: AgentJsonConfig | null;
	/** `N8N_AGENTS_CONNECTIONS_ENFORCED`. Defaults to on. */
	connectionsEnforced?: boolean;
};

/**
 * Backs the repository with a mutable row so the delta projection and the
 * compare-and-set are actually exercised, and assertions can read the persisted
 * result rather than inspect a save call.
 */
function setup(options: SetupOptions = {}) {
	const agentRepository = mock<AgentRepository>();
	const runtimeCacheService = mock<AgentRuntimeCacheService>();
	const chatIntegrationRegistry = mock<ChatIntegrationRegistry>();
	const eventService = mock<EventService>();
	const telemetry = mock<TelemetryProxy>();
	const credentialsService = mock<CredentialsService>();
	const setupCompletionService = mock<AgentSetupCompletionService>();
	const postHogClient = mock<PostHogClient>();
	const urlService = mock<UrlService>();
	urlService.getWebhookBaseUrl.mockReturnValue('https://n8n.example.com/');

	const row = {
		id: agentId,
		projectId,
		revision: 0,
		schema: options.schema === undefined ? configuredConfig : options.schema,
		integrations: options.integrations ?? [],
		versionId: options.versionId ?? 'version-1',
		activeVersionId: options.activeVersionId === undefined ? 'version-1' : options.activeVersionId,
		setupCompletedAt: null,
		updatedAt: new Date('2025-01-01T00:00:00Z'),
	} as ProjectAgent;

	agentRepository.findById.mockImplementation(async () => ({
		...row,
		integrations: [...(row.integrations ?? [])],
	}));
	agentRepository.updateIntegrations.mockImplementation(
		async (_id, integrations, expected, versionId) => {
			if (row.revision !== expected.revision) return false;
			if (row.versionId !== expected.versionId) return false;
			if (row.activeVersionId !== expected.activeVersionId) return false;
			row.integrations = integrations;
			row.versionId = versionId;
			row.revision += 1;
			return true;
		},
	);
	setupCompletionService.recordIfSetupComplete.mockResolvedValue(null);

	const agent = {
		...row,
		integrations: options.stale ?? [...(row.integrations ?? [])],
	};

	return {
		service: new AgentIntegrationPersistenceService(
			agentRepository,
			runtimeCacheService,
			chatIntegrationRegistry,
			eventService,
			// Experiment cleanup (123_surface_mcp_to_claude_trial_users): remove only the mock<EventService>() argument.
			new AgentModificationTelemetryService(
				telemetry,
				mock<InstanceSettings>(),
				mock<EventService>(),
			),
			credentialsService,
			setupCompletionService,
			createAgentSkillRefsService(),
			new N8nChatFlagService(postHogClient),
			mock<AgentDefinitionService>(),
			historyTransactionRunner(),
			urlService,
			mock<AgentSkillVersionTelemetryService>(),
			mock<AgentsConfig>({ connectionsEnforced: options.connectionsEnforced ?? true }),
		),
		agent,
		row,
		agentRepository,
		runtimeCacheService,
		chatIntegrationRegistry,
		eventService,
		telemetry,
		credentialsService,
		setupCompletionService,
		postHogClient,
		urlService,
	};
}

describe('AgentIntegrationPersistenceService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('lists public descriptor metadata from the integration registry', () => {
		const { service, chatIntegrationRegistry } = setup();
		chatIntegrationRegistry.list.mockReturnValue([
			{
				type: 'n8n_chat',
				displayLabel: 'n8n Chat',
				displayIcon: 'message-square',
				credentialTypes: [],
				internal: true,
			},
		] as never);
		chatIntegrationRegistry.listPublic.mockReturnValue([
			{
				type: 'slack',
				displayLabel: 'Slack',
				displayIcon: 'slack',
				credentialTypes: ['slackApi'],
				builderGuidance: { capabilities: ['respond'] },
				actionToolDefinitions: [
					{ name: 'respond' },
					{ name: 'send_channel_message', sensitive: true },
				],
			},
		] as never);

		expect(service.listChatIntegrations()).toEqual([
			{
				type: 'slack',
				label: 'Slack',
				icon: 'slack',
				credentialTypes: ['slackApi'],
				capabilities: ['respond'],
				useIntegrationWhen: undefined,
				useNodeToolWhen: undefined,
				// The channel approval control offers these, pre-selecting the
				// sensitive ones, so it never duplicates the action list.
				approvableActions: [
					{ name: 'respond', sensitive: false },
					{ name: 'send_channel_message', sensitive: true },
				],
				selectableCapabilities: ['respond', 'send_channel_message'],
			},
		]);
		expect(chatIntegrationRegistry.listPublic).toHaveBeenCalled();
		expect(chatIntegrationRegistry.list).not.toHaveBeenCalled();
	});

	// A restriction that nothing enforces would tell the builder the agent cannot
	// run a capability that it can still run.
	it('offers no channel capabilities while the connection checks are off', () => {
		const { service, chatIntegrationRegistry } = setup({ connectionsEnforced: false });
		chatIntegrationRegistry.listPublic.mockReturnValue([
			{
				type: 'slack',
				displayLabel: 'Slack',
				displayIcon: 'slack',
				credentialTypes: ['slackApi'],
				actionToolDefinitions: [{ name: 'respond' }],
			},
		] as never);

		expect(service.listChatIntegrations()).toEqual([
			{
				type: 'slack',
				label: 'Slack',
				icon: 'slack',
				credentialTypes: ['slackApi'],
				approvableActions: [{ name: 'respond', sensitive: false }],
			},
		]);
	});

	describe('listBuilderChatIntegrations', () => {
		const user = mock<User>({ id: 'user-1' });
		const slack = {
			type: 'slack',
			displayLabel: 'Slack',
			displayIcon: 'slack',
			credentialTypes: ['slackApi'],
			actionToolDefinitions: [],
		};
		const n8nChat = {
			type: 'n8n_chat',
			displayLabel: 'n8n Chat',
			displayIcon: 'message-square',
			credentialTypes: [],
			internal: true,
			builderGuidance: {
				capabilities: ['Chat in n8n'],
				useIntegrationWhen: ['Make it available in n8n Chat'],
				useNodeToolWhen: ['Never'],
			},
			actionToolDefinitions: [{ name: 'respond' }],
		};

		function setupGate() {
			const context = setup();
			context.chatIntegrationRegistry.listPublic.mockReturnValue([slack] as never);
			context.chatIntegrationRegistry.get.mockImplementation(
				(type) => (type === 'n8n_chat' ? n8nChat : undefined) as never,
			);
			return context;
		}

		it.each(['variant-a', 'variant-b'])('adds n8n Chat for the %s arm', async (variant) => {
			const { service, postHogClient } = setupGate();
			postHogClient.getFeatureFlags.mockResolvedValue({ '125_agents_n8n_chat': variant });

			const integrations = await service.listBuilderChatIntegrations(user);

			expect(postHogClient.getFeatureFlags).toHaveBeenCalledWith(user);
			expect(integrations.map((i) => i.type)).toEqual(['slack', 'n8n_chat']);
			expect(integrations[1]).toEqual({
				type: 'n8n_chat',
				label: 'n8n Chat',
				icon: 'message-square',
				credentialTypes: [],
				approvableActions: [{ name: 'respond', sensitive: false }],
				selectableCapabilities: ['respond'],
				capabilities: ['Chat in n8n'],
				useIntegrationWhen: ['Make it available in n8n Chat'],
				useNodeToolWhen: ['Never'],
			});
		});

		it.each([{ '125_agents_n8n_chat': 'control' }, { '125_agents_n8n_chat': false }, {}])(
			'omits n8n Chat when the flag is off (%j)',
			async (flags) => {
				const { service, postHogClient } = setupGate();
				postHogClient.getFeatureFlags.mockResolvedValue(flags);

				const integrations = await service.listBuilderChatIntegrations(user);

				expect(integrations.map((i) => i.type)).toEqual(['slack']);
			},
		);

		it('omits n8n Chat when PostHog fails', async () => {
			const { service, postHogClient } = setupGate();
			postHogClient.getFeatureFlags.mockRejectedValue(new Error('PostHog down'));

			const integrations = await service.listBuilderChatIntegrations(user);

			expect(integrations.map((i) => i.type)).toEqual(['slack']);
		});

		it('adds setup steps for the builder but not to the public catalog', async () => {
			const { service, postHogClient, chatIntegrationRegistry } = setupGate();
			postHogClient.getFeatureFlags.mockResolvedValue({});
			chatIntegrationRegistry.listPublic.mockReturnValue([
				{
					...slack,
					builderGuidance: {
						capabilities: ['respond'],
						useIntegrationWhen: [],
						useNodeToolWhen: [],
						setupSteps: ['Create a new Slack app.'],
					},
				},
			] as never);

			const [builderSlack] = await service.listBuilderChatIntegrations(user);
			const [publicSlack] = service.listChatIntegrations();

			expect(builderSlack.setupSteps).toEqual(['Create a new Slack app.']);
			expect(publicSlack).not.toHaveProperty('setupSteps');
		});

		it('warns the builder when a channel cannot reach a local webhook URL', async () => {
			const { service, postHogClient, chatIntegrationRegistry, urlService } = setupGate();
			postHogClient.getFeatureFlags.mockResolvedValue({});
			urlService.getWebhookBaseUrl.mockReturnValue('http://localhost:5678/');
			chatIntegrationRegistry.listPublic.mockReturnValue([
				{ ...slack, displayLabel: 'Slack', needsPublicWebhookUrl: true },
				{ ...slack, type: 'telegram', displayLabel: 'Telegram', needsPublicWebhookUrl: false },
			] as never);

			const [builderSlack, builderTelegram] = await service.listBuilderChatIntegrations(user);
			const [publicSlack] = service.listChatIntegrations();

			expect(builderSlack.webhookUrlWarning).toContain('http://localhost:5678/');
			expect(builderSlack.webhookUrlWarning).toContain('N8N_WEBHOOK_URL');
			expect(builderTelegram).not.toHaveProperty('webhookUrlWarning');
			expect(publicSlack).not.toHaveProperty('webhookUrlWarning');
		});

		it('does not warn when the webhook URL is public', async () => {
			const { service, postHogClient, chatIntegrationRegistry } = setupGate();
			postHogClient.getFeatureFlags.mockResolvedValue({});
			chatIntegrationRegistry.listPublic.mockReturnValue([
				{ ...slack, displayLabel: 'Slack', needsPublicWebhookUrl: true },
			] as never);

			const [builderSlack] = await service.listBuilderChatIntegrations(user);

			expect(builderSlack).not.toHaveProperty('webhookUrlWarning');
		});

		it('lists one warning for each published channel that needs a public URL', () => {
			const { service, chatIntegrationRegistry, urlService } = setupGate();
			urlService.getWebhookBaseUrl.mockReturnValue('http://localhost:5678/');
			const integrations: Record<string, unknown> = {
				slack: { displayLabel: 'Slack', needsPublicWebhookUrl: true },
				telegram: { displayLabel: 'Telegram', needsPublicWebhookUrl: false },
			};
			chatIntegrationRegistry.get.mockImplementation((type) => integrations[type] as never);

			const warnings = service.webhookUrlWarnings(['slack', 'slack', 'telegram', 'unknown']);

			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toMatch(/^Slack sends its events/);
		});

		it('leaves the public catalog without n8n Chat', () => {
			const { service } = setupGate();

			expect(service.listChatIntegrations().map((i) => i.type)).toEqual(['slack']);
		});
	});

	describe('adding a channel', () => {
		it('appends to an empty list, starts a draft, and invalidates the runtime cache', async () => {
			const { service, agent, row, runtimeCacheService, eventService } = setup();

			const result = await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(result.changed).toBe(true);
			expect(row.integrations).toEqual([{ type: 'slack', credentialId: 'slack-1' }]);
			expect(row.versionId).not.toBe(row.activeVersionId);
			expect(agent.integrations).toEqual(row.integrations);
			expect(agent.versionId).toBe(row.versionId);
			expect(agent.revision).toBe(1);
			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledWith(agentId);
			expect(eventService.emit).toHaveBeenCalledWith('agent-saved', { agentId });
		});

		it('writes only the integration columns, never the whole entity', async () => {
			const { service, agent, agentRepository } = setup();

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(agentRepository.save).not.toHaveBeenCalled();
			expect(agentRepository.updateIntegrations).toHaveBeenCalledWith(
				agentId,
				[{ type: 'slack', credentialId: 'slack-1' }],
				{ revision: 0, versionId: 'version-1', activeVersionId: 'version-1' },
				expect.not.stringMatching('^version-1$'),
				{},
			);
		});

		it('projects onto the persisted row, not the stale entity the caller loaded', async () => {
			// A concurrent request added Linear after this caller loaded the agent.
			const { service, agent, row } = setup({
				integrations: [{ type: 'linear', credentialId: 'linear-1' }],
				stale: [],
			});

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(row.integrations).toEqual([
				{ type: 'linear', credentialId: 'linear-1' },
				{ type: 'slack', credentialId: 'slack-1' },
			]);
		});

		it('consumes a same-type draft entry when connecting a real credential', async () => {
			const { service, agent, row } = setup({
				integrations: [{ type: 'slack', credentialId: '' }],
			});

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'c1' } },
				byUser,
			);

			expect(row.integrations).toEqual([{ type: 'slack', credentialId: 'c1' }]);
		});

		it('updates in place when the same type and credential is already persisted', async () => {
			const { service, agent, row } = setup({
				integrations: [
					{
						type: 'telegram',
						credentialId: 'telegram-1',
						settings: { accessMode: 'public', allowedUsers: [] },
					},
					{ type: 'linear', credentialId: 'linear-1' },
				],
			});

			await service.applyIntegrationDelta(
				agent,
				{
					add: {
						type: 'telegram',
						credentialId: 'telegram-1',
						settings: { accessMode: 'private', allowedUsers: ['@alice'] },
					},
				},
				byUser,
			);

			expect(row.integrations).toEqual([
				{
					type: 'telegram',
					credentialId: 'telegram-1',
					settings: { accessMode: 'private', allowedUsers: ['@alice'] },
				},
				{ type: 'linear', credentialId: 'linear-1' },
			]);
		});

		describe('platform with one connection per agent', () => {
			const teams = (credentialId: string): AgentIntegrationConfig => ({
				type: 'teams',
				credentialId,
			});

			function setupTeams(integrations: AgentIntegrationConfig[]) {
				const context = setup({ integrations });
				context.chatIntegrationRegistry.get.mockReturnValue(
					mock<AgentChatIntegration>({ singleConnectionPerAgent: true }),
				);
				return context;
			}

			it('rejects a second credential that does not replace the first', async () => {
				const { service, agent, row } = setupTeams([teams('teams-1')]);

				await expect(
					service.applyIntegrationDelta(agent, { add: teams('teams-2') }, byUser),
				).rejects.toThrow(BadRequestError);
				expect(row.integrations).toEqual([teams('teams-1')]);
			});

			it('accepts a second credential that replaces the first', async () => {
				const { service, agent, row } = setupTeams([teams('teams-1')]);

				await service.applyIntegrationDelta(
					agent,
					{ add: teams('teams-2'), remove: teams('teams-1') },
					byUser,
				);

				expect(row.integrations).toEqual([teams('teams-2')]);
			});

			it('accepts the same credential again', async () => {
				const { service, agent, row } = setupTeams([teams('teams-1')]);

				await service.applyIntegrationDelta(agent, { add: teams('teams-1') }, byUser);

				expect(row.integrations).toEqual([teams('teams-1')]);
			});

			it('lets an agent that holds two remove one', async () => {
				const { service, agent, row } = setupTeams([teams('teams-1'), teams('teams-2')]);

				await service.applyIntegrationDelta(agent, { remove: teams('teams-2') }, byUser);

				expect(row.integrations).toEqual([teams('teams-1')]);
			});
		});

		it('keeps a second credential beside the first on a platform that allows it', async () => {
			const { service, agent, row } = setup({
				integrations: [{ type: 'discord', credentialId: 'discord-1' }],
			});

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'discord', credentialId: 'discord-2' } },
				byUser,
			);

			expect(row.integrations).toEqual([
				{ type: 'discord', credentialId: 'discord-1' },
				{ type: 'discord', credentialId: 'discord-2' },
			]);
		});

		it('rotates the draft version even when the agent is already dirty', async () => {
			const { service, agent, row } = setup({ versionId: 'draft-9', activeVersionId: 'version-1' });

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(row.versionId).not.toBe('draft-9');
			expect(row.versionId).not.toBe(row.activeVersionId);
			expect(agent.versionId).toBe(row.versionId);
		});

		it.each([
			['already dirty', { versionId: 'draft-9', activeVersionId: 'version-1' }],
			['in sync with its published version', { versionId: 'v', activeVersionId: 'v' }],
			['never published', { versionId: 'v', activeVersionId: null }],
		])('starts a new version for an agent %s', async (_case, versions) => {
			const { service, agent, agentRepository } = setup(versions);

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			const [, , expected, writtenVersionId] = agentRepository.updateIntegrations.mock.calls[0];
			expect(expected.versionId).toBe(versions.versionId);
			expect(writtenVersionId).not.toBe(expected.versionId);
		});

		it('rejects payloads that would persist a channel without a credential', async () => {
			const { service, agent, agentRepository } = setup();

			await expect(
				service.applyIntegrationDelta(agent, { add: { type: 'slack', credentialId: '' } }, byUser),
			).rejects.toThrow(UserError);
			expect(agentRepository.updateIntegrations).not.toHaveBeenCalled();
		});

		it('persists n8n Chat despite its empty credentialId', async () => {
			const { service, agent, row } = setup();

			const result = await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'n8n_chat', credentialId: '' } },
				byUser,
			);

			expect(result.changed).toBe(true);
			expect(row.integrations).toEqual([{ type: 'n8n_chat', credentialId: '' }]);
		});

		it('keeps a single n8n Chat entry when connected twice', async () => {
			const { service, agent, row } = setup({
				integrations: [{ type: 'n8n_chat', credentialId: '' }],
			});

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'n8n_chat', credentialId: '' } },
				byUser,
			);

			expect(row.integrations).toEqual([{ type: 'n8n_chat', credentialId: '' }]);
		});
	});

	describe('removing a channel', () => {
		it('removes only the matching entry and reports it for runtime teardown', async () => {
			const { service, agent, row, runtimeCacheService } = setup({
				integrations: [
					{ type: 'slack', credentialId: 'slack-1' },
					{ type: 'linear', credentialId: 'linear-1' },
				],
			});

			const result = await service.applyIntegrationDelta(
				agent,
				{ remove: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(result.changed).toBe(true);
			expect(result.removed).toEqual({ type: 'slack', credentialId: 'slack-1' });
			expect(row.integrations).toEqual([{ type: 'linear', credentialId: 'linear-1' }]);
			expect(row.versionId).not.toBe(row.activeVersionId);
			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledWith(agentId);
		});

		it('writes nothing when the list is empty', async () => {
			const { service, agent, agentRepository, telemetry } = setup();

			const result = await service.applyIntegrationDelta(
				agent,
				{ remove: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(result.changed).toBe(false);
			expect(result.removed).toBeUndefined();
			expect(agentRepository.updateIntegrations).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('writes nothing when the entry is already gone', async () => {
			const { service, agent, agentRepository, telemetry } = setup({
				integrations: [{ type: 'linear', credentialId: 'linear-1' }],
			});

			const result = await service.applyIntegrationDelta(
				agent,
				{ remove: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(result.changed).toBe(false);
			expect(result.removed).toBeUndefined();
			expect(agentRepository.updateIntegrations).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});
	});

	describe('replacing a channel', () => {
		it('swaps both entries in a single write', async () => {
			const { service, agent, row, agentRepository } = setup({
				integrations: [
					{ type: 'slack', credentialId: 'old' },
					{ type: 'linear', credentialId: 'linear-1' },
				],
			});

			const result = await service.applyIntegrationDelta(
				agent,
				{
					add: { type: 'slack', credentialId: 'new' },
					remove: { type: 'slack', credentialId: 'old' },
				},
				byUser,
			);

			expect(row.integrations).toEqual([
				{ type: 'linear', credentialId: 'linear-1' },
				{ type: 'slack', credentialId: 'new' },
			]);
			expect(result.removed).toEqual({ type: 'slack', credentialId: 'old' });
			expect(agentRepository.updateIntegrations).toHaveBeenCalledTimes(1);
		});

		it('reports no removal when the replaced credential is the added one', async () => {
			const { service, agent, row } = setup({
				integrations: [{ type: 'slack', credentialId: 'same' }],
			});

			const result = await service.applyIntegrationDelta(
				agent,
				{
					add: { type: 'slack', credentialId: 'same' },
					remove: { type: 'slack', credentialId: 'same' },
				},
				byUser,
			);

			expect(row.integrations).toEqual([{ type: 'slack', credentialId: 'same' }]);
			expect(result.removed).toBeUndefined();
		});

		it('still adds the new channel when the replaced entry is already gone', async () => {
			const { service, agent, row } = setup();

			const result = await service.applyIntegrationDelta(
				agent,
				{
					add: { type: 'slack', credentialId: 'new' },
					remove: { type: 'slack', credentialId: 'old' },
				},
				byUser,
			);

			expect(row.integrations).toEqual([{ type: 'slack', credentialId: 'new' }]);
			expect(result.changed).toBe(true);
			expect(result.removed).toBeUndefined();
		});
	});

	describe('publication state', () => {
		it('reports the state of the row, not the entity the caller loaded', async () => {
			// The caller loaded the agent while it was still a draft; a publish landed
			// before this write.
			const { service, agent, row } = setup({ versionId: 'v', activeVersionId: null });
			agent.activeVersionId = null;
			row.activeVersionId = 'version-1';

			const result = await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(result.published).toBe(true);
			// Callers derive their response from the entity, so it has to agree.
			expect(result.agent.activeVersionId).toBe('version-1');
		});

		it('reports an unpublished row even when the caller thought it was published', async () => {
			const { service, agent, row } = setup({ versionId: 'v', activeVersionId: 'version-1' });
			agent.activeVersionId = 'version-1';
			row.activeVersionId = null;

			const result = await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(result.published).toBe(false);
			expect(result.agent.activeVersionId).toBeNull();
		});

		it('corrects the entity even when the delta turned out to be a no-op', async () => {
			const { service, agent, row } = setup({ versionId: 'v', activeVersionId: null });
			agent.activeVersionId = null;
			row.activeVersionId = 'version-1';

			const result = await service.applyIntegrationDelta(
				agent,
				{ remove: { type: 'slack', credentialId: 'gone' } },
				byUser,
			);

			expect(result.changed).toBe(false);
			expect(result.published).toBe(true);
			expect(result.agent.activeVersionId).toBe('version-1');
		});
	});

	describe('concurrent writers', () => {
		it('reapplies the delta and validates the current draft after a revision conflict', async () => {
			const { service, agent, row, setupCompletionService } = setup({
				versionId: 'draft-1',
				activeVersionId: 'version-1',
			});
			const discardedCompletion = vi.fn(async () => {});
			const savedCompletion = vi.fn(async () => {});
			const updatedSchema = storedAgentConfig({
				...configuredConfig,
				instructions: 'Updated instructions',
			});
			setupCompletionService.recordIfSetupComplete
				.mockImplementationOnce(async () => {
					row.revision = 1;
					row.schema = updatedSchema;
					row.integrations = [{ type: 'linear', credentialId: 'linear-1' }];
					return discardedCompletion;
				})
				.mockImplementationOnce(async (candidate) => {
					expect(candidate.schema).toEqual(updatedSchema);
					expect(candidate.revision).toBe(1);
					return savedCompletion;
				});

			const result = await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(result.changed).toBe(true);
			expect(result.agent.schema).toEqual(updatedSchema);
			expect(result.agent.revision).toBe(2);
			expect(row.revision).toBe(2);
			expect(discardedCompletion).not.toHaveBeenCalled();
			expect(savedCompletion).toHaveBeenCalledOnce();
			// The winner's change survives, and ours is applied on top of it.
			expect(row.integrations).toEqual([
				{ type: 'linear', credentialId: 'linear-1' },
				{ type: 'slack', credentialId: 'slack-1' },
			]);
		});

		it('re-reads when a publication lands between the read and the write', async () => {
			// A publish writes only `activeVersionId`, so `versionId` is untouched and
			// that guard alone cannot catch it.
			const { service, agent, row, agentRepository } = setup({
				versionId: 'v',
				activeVersionId: null,
			});
			agentRepository.findById.mockImplementationOnce(async () => {
				const snapshot = { ...row, integrations: [...(row.integrations ?? [])] };
				row.activeVersionId = 'version-1';
				return snapshot;
			});

			const result = await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			// The first attempt is refused, and the retry guards on what is now there.
			expect(agentRepository.updateIntegrations).toHaveBeenCalledTimes(2);
			expect(agentRepository.updateIntegrations.mock.calls[0][2]).toEqual({
				revision: 0,
				versionId: 'v',
				activeVersionId: null,
			});
			expect(agentRepository.updateIntegrations.mock.calls[1][2]).toEqual({
				revision: 0,
				versionId: 'v',
				activeVersionId: 'version-1',
			});
			// The point of guarding it: the caller must not gate runtime work on the
			// publication state that was read before the publish landed.
			expect(result.published).toBe(true);
			expect(result.agent.activeVersionId).toBe('version-1');
			expect(row.integrations).toEqual([{ type: 'slack', credentialId: 'slack-1' }]);
		});

		it('re-reads when an unpublish lands between the read and the write', async () => {
			const { service, agent, row, agentRepository } = setup({
				versionId: 'v',
				activeVersionId: 'version-1',
			});
			agentRepository.findById.mockImplementationOnce(async () => {
				const snapshot = { ...row, integrations: [...(row.integrations ?? [])] };
				row.activeVersionId = null;
				return snapshot;
			});

			const result = await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(agentRepository.updateIntegrations).toHaveBeenCalledTimes(2);
			// Reported unpublished, so the caller releases the runtime instead of
			// leaving an unpublished agent receiving events.
			expect(result.published).toBe(false);
			expect(result.agent.activeVersionId).toBeNull();
			expect(row.integrations).toEqual([{ type: 'slack', credentialId: 'slack-1' }]);
		});

		it('gives up rather than write blindly when the row keeps changing', async () => {
			const { service, agent, agentRepository, eventService, telemetry } = setup();
			agentRepository.updateIntegrations.mockResolvedValue(false);

			await expect(
				service.applyIntegrationDelta(
					agent,
					{ add: { type: 'slack', credentialId: 'slack-1' } },
					byUser,
				),
			).rejects.toThrow(OperationalError);

			expect(agentRepository.updateIntegrations).toHaveBeenCalledTimes(3);
			expect(eventService.emit).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('fails when the agent was deleted underneath the mutation', async () => {
			const { service, agent, agentRepository } = setup();
			agentRepository.findById.mockResolvedValue(null);

			await expect(
				service.applyIntegrationDelta(
					agent,
					{ add: { type: 'slack', credentialId: 'slack-1' } },
					byUser,
				),
			).rejects.toThrow(UserError);
			expect(agentRepository.updateIntegrations).not.toHaveBeenCalled();
		});
	});

	describe('setup completion', () => {
		it('evaluates the gate against the pending state and reports only after the write lands', async () => {
			const { service, agent, agentRepository, credentialsService, setupCompletionService } =
				setup();
			const emitSetupCompleted = vi.fn(async () => {});
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			setupCompletionService.recordIfSetupComplete.mockImplementation(
				async (candidate, _skillRefs, candidateProjectId, credentialProvider, actingUser) => {
					expect(candidate.integrations).toEqual([{ type: 'slack', credentialId: 'slack-1' }]);
					expect(candidateProjectId).toBe(projectId);
					expect(actingUser).toBe(user);
					expect(agentRepository.updateIntegrations).not.toHaveBeenCalled();
					await credentialProvider.list();
					return emitSetupCompleted;
				},
			);

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(user, {
				projectId,
				excludePersonalRoute: true,
				excludeResolvable: true,
			});
			expect(emitSetupCompleted).toHaveBeenCalledOnce();
			expect(agentRepository.updateIntegrations.mock.invocationCallOrder[0]).toBeLessThan(
				emitSetupCompleted.mock.invocationCallOrder[0],
			);
		});

		it('never reports a completion for a write that failed', async () => {
			const { service, agent, agentRepository, setupCompletionService } = setup();
			const emitSetupCompleted = vi.fn(async () => {});
			setupCompletionService.recordIfSetupComplete.mockResolvedValue(emitSetupCompleted);
			agentRepository.updateIntegrations.mockRejectedValue(new Error('write failed'));

			await expect(
				service.applyIntegrationDelta(
					agent,
					{ add: { type: 'slack', credentialId: 'slack-1' } },
					byUser,
				),
			).rejects.toThrow('write failed');

			expect(emitSetupCompleted).not.toHaveBeenCalled();
		});
	});

	describe('modification telemetry', () => {
		it('reports the first channel on a saved draft as a modification', async () => {
			const { service, agent, telemetry } = setup({ schema: blankConfig });

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
				expect.objectContaining({
					agent_id: agentId,
					project_id: projectId,
					user_id: user.id,
					changed_parts: ['triggers'],
					changed_settings: [],
					trigger_count: 1,
					event_version: '2',
				}),
			);
			expect(telemetry.track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT,
				expect.anything(),
			);
		});

		it('reports a channel change on a configured agent as a modification', async () => {
			const { service, agent, telemetry } = setup({
				integrations: [{ type: 'linear', credentialId: 'linear-1' }],
			});

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
				expect.objectContaining({
					agent_id: agentId,
					changed_parts: ['triggers'],
					trigger_count: 2,
					event_version: '2',
				}),
			);
			expect(telemetry.track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_CREATED_AGENT,
				expect.anything(),
			);
		});

		it('diffs against the persisted row so a concurrent addition is not counted as ours', async () => {
			const { service, agent, telemetry } = setup({
				integrations: [{ type: 'linear', credentialId: 'linear-1' }],
				stale: [],
			});

			await service.applyIntegrationDelta(
				agent,
				{ add: { type: 'slack', credentialId: 'slack-1' } },
				byUser,
			);

			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_MODIFIED_AGENT,
				expect.objectContaining({ changed_parts: ['triggers'], trigger_count: 2 }),
			);
		});
	});
});

function historyTransactionRunner() {
	const runner = mock<TransactionRunner>();
	runner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
	return runner;
}
