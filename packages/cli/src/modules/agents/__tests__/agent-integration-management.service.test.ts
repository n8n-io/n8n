/* eslint-disable @typescript-eslint/unbound-method -- mock-based tests intentionally reference unbound methods */
import type { AgentIntegrationConfig } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { CredentialsFinderService } from '@n8n/backend-services';
import { GLOBAL_MEMBER_ROLE } from '@n8n/db';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import { AgentIntegrationManagementService } from '../agent-integration-management.service';
import type { AgentIntegrationPersistenceService } from '../agent-integration-persistence.service';
import type { AgentUpdateBroadcaster } from '../agent-update-broadcaster';
import type { ProjectAgent } from '../entities/agent.entity';
import type {
	AgentChatIntegration,
	ChatIntegrationRegistry,
} from '../integrations/agent-chat-integration';
import type { ChatIntegrationService } from '../integrations/chat-integration.service';
import { WebhookIntegration } from '../integrations/platforms/webhook/webhook-integration';
import type { AgentRepository } from '../repositories/agent.repository';

describe('AgentIntegrationManagementService', () => {
	const user = { id: 'user-1', role: GLOBAL_MEMBER_ROLE };
	const integration = {
		type: 'slack',
		credentialId: 'credential-1',
	} satisfies AgentIntegrationConfig;
	const replaced = { type: 'slack', credentialId: 'credential-0' } satisfies AgentIntegrationConfig;

	function makeAgent(overrides: Partial<ProjectAgent> = {}): ProjectAgent {
		return {
			id: 'agent-1',
			projectId: 'project-1',
			activeVersionId: 'version-1',
			integrations: [],
			...overrides,
		} as ProjectAgent;
	}

	function makeService() {
		const persistenceService = mock<AgentIntegrationPersistenceService>();
		const credentialsService = mock<CredentialsService>();
		const chatService = mock<ChatIntegrationService>();
		const registry = mock<ChatIntegrationRegistry>();
		const logger = mock<Logger>();
		const agentRepository = mock<AgentRepository>();
		const agentUpdateBroadcaster = mock<AgentUpdateBroadcaster>();
		const credentialsFinderService = mock<CredentialsFinderService>();
		credentialsFinderService.findCredentialForUser.mockResolvedValue({
			id: integration.credentialId,
		} as never);
		const sharedPersonalCredentialsFlagGate = mock<SharedPersonalCredentialsFlagGate>();
		sharedPersonalCredentialsFlagGate.isEnabled.mockResolvedValue(true);
		const implementation = mock<AgentChatIntegration>({
			type: 'slack',
			displayLabel: 'Slack',
			credentialTypes: ['slackApi'],
		});
		implementation.acceptedCredentialTypes.mockReturnValue(['slackApi']);
		registry.require.mockReturnValue(implementation);
		registry.get.mockReturnValue(implementation);
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			{ id: integration.credentialId, type: 'slackApi' },
		] as never);
		credentialsService.findPersonalRouteCredentials.mockResolvedValue([]);
		persistenceService.applyIntegrationDelta.mockImplementation(async (agent) => ({
			agent,
			changed: true,
		}));
		return {
			service: new AgentIntegrationManagementService(
				persistenceService,
				credentialsService,
				chatService,
				registry,
				logger,
				agentRepository,
				agentUpdateBroadcaster,
				credentialsFinderService,
				sharedPersonalCredentialsFlagGate,
			),
			persistenceService,
			credentialsService,
			chatService,
			implementation,
			registry,
			agentRepository,
			agentUpdateBroadcaster,
			credentialsFinderService,
			sharedPersonalCredentialsFlagGate,
		};
	}

	/**
	 * Mirrors what the real delta does to the entity: it corrects `activeVersionId`
	 * to the row it read, which is what callers derive their response from.
	 */
	function deltaResult(agent: ProjectAgent, published: boolean, extra: object = {}) {
		agent.activeVersionId = published ? 'version-1' : null;
		return { agent, changed: true, published, ...extra };
	}

	/** Stub the persisted row the mutation reads before it touches the runtime. */
	function stubRow(
		agentRepository: ReturnType<typeof mock<AgentRepository>>,
		integrations: AgentIntegrationConfig[],
		activeVersionId: string | null = 'version-1',
	) {
		agentRepository.findIntegrationState.mockResolvedValue({
			integrations,
			versionId: 'draft-1',
			activeVersionId,
		});
	}

	/** First call order of a mock, for asserting one step ran before another. */
	function order(fn: { mock: { invocationCallOrder: number[] } }): number {
		const [first] = fn.mock.invocationCallOrder;
		expect(first).toBeDefined();
		return first;
	}

	describe('adding a channel', () => {
		it('brings the connection up before the durable write, then broadcasts it', async () => {
			const { service, persistenceService, chatService, implementation, agentUpdateBroadcaster } =
				makeService();
			const agent = makeAgent();
			const persisted = createDeferredPromise();
			persistenceService.applyIntegrationDelta.mockImplementationOnce(async () => {
				await persisted.promise;
				return { agent, changed: true };
			});

			const connecting = service.connect({
				agent,
				user: user as never,
				integration,
				pushRef: 'writer-push-ref',
			});
			await vi.waitFor(() => expect(persistenceService.applyIntegrationDelta).toHaveBeenCalled());
			expect(agentUpdateBroadcaster.notify).not.toHaveBeenCalled();
			persisted.resolve();
			await connecting;

			expect(implementation.validateConfig).toHaveBeenCalledWith(integration);
			expect(chatService.connect).toHaveBeenCalledWith(agent.id, integration, agent.projectId);
			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalledWith(
				agent,
				{ add: integration },
				{ user, modifiedBy: 'user' },
			);
			expect(order(chatService.connect)).toBeLessThan(
				order(persistenceService.applyIntegrationDelta),
			);
			expect(chatService.broadcastIntegrationChange).toHaveBeenCalledWith(
				agent.id,
				integration,
				'connect',
			);
			expect(order(persistenceService.applyIntegrationDelta)).toBeLessThan(
				order(chatService.broadcastIntegrationChange),
			);
			expect(agentUpdateBroadcaster.notify).toHaveBeenCalledWith(
				{ projectId: agent.projectId, agentId: agent.id, source: 'user' },
				'writer-push-ref',
			);
			expect(order(persistenceService.applyIntegrationDelta)).toBeLessThan(
				order(agentUpdateBroadcaster.notify),
			);
		});

		it('persists nothing when the connection fails to start', async () => {
			const { service, persistenceService, chatService, agentUpdateBroadcaster } = makeService();
			const startupError = new Error('Slack connect failed');
			chatService.connect.mockRejectedValue(startupError);

			await expect(
				service.connect({ agent: makeAgent(), user: user as never, integration }),
			).rejects.toBe(startupError);

			expect(persistenceService.applyIntegrationDelta).not.toHaveBeenCalled();
			expect(agentUpdateBroadcaster.notify).not.toHaveBeenCalled();
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
		});

		it('releases the new connection when the durable write fails', async () => {
			const { service, persistenceService, chatService, agentUpdateBroadcaster } = makeService();
			const writeError = new Error('write failed');
			persistenceService.applyIntegrationDelta.mockRejectedValue(writeError);
			const agent = makeAgent();

			await expect(service.connect({ agent, user: user as never, integration })).rejects.toBe(
				writeError,
			);

			expect(chatService.connect).toHaveBeenCalled();
			expect(agentUpdateBroadcaster.notify).not.toHaveBeenCalled();
			// Local teardown only: nothing durable changed, so a broadcast would have
			// peers tear down runtimes that are still persisted and still healthy.
			expect(chatService.disconnect).toHaveBeenCalledWith(agent.id, integration);
			expect(chatService.disconnectChannel).not.toHaveBeenCalled();
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
		});

		it('puts a restarted channel back on its persisted entry when the write fails', async () => {
			// Re-saving a channel (e.g. a settings-only edit) restarts its runtime. The
			// row never changed, so the channel must end up running what the row holds
			// — not the settings this failed write was trying to persist.
			const { service, persistenceService, chatService, agentRepository } = makeService();
			const persistedEntry = { type: 'slack', credentialId: 'credential-1' } as const;
			const agent = makeAgent({ integrations: [persistedEntry] });
			stubRow(agentRepository, [persistedEntry]);
			chatService.isChannelLive.mockReturnValue(true);
			persistenceService.applyIntegrationDelta.mockRejectedValue(new Error('write failed'));

			await expect(service.connect({ agent, user: user as never, integration })).rejects.toThrow(
				'write failed',
			);

			// Restoring is enough on its own: `connect` releases the existing key
			// before rebuilding. No broadcast, so peers keep their healthy runtimes.
			expect(chatService.connect).toHaveBeenLastCalledWith(
				agent.id,
				persistedEntry,
				agent.projectId,
			);
			expect(chatService.disconnectChannel).not.toHaveBeenCalled();
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
		});

		it('restores the previous runtime when the restart itself fails', async () => {
			// `connect` releases the live connection before building the new one, so a
			// failed rebuild would otherwise strand a still-persisted channel.
			const { service, persistenceService, chatService, agentRepository } = makeService();
			const persistedEntry = { type: 'slack', credentialId: 'credential-1' } as const;
			const agent = makeAgent({ integrations: [persistedEntry] });
			stubRow(agentRepository, [persistedEntry]);
			chatService.isChannelLive.mockReturnValue(true);
			chatService.connect.mockRejectedValueOnce(new Error('Slack connect failed'));

			await expect(service.connect({ agent, user: user as never, integration })).rejects.toThrow(
				'Slack connect failed',
			);

			expect(chatService.connect).toHaveBeenCalledTimes(2);
			expect(chatService.connect).toHaveBeenLastCalledWith(
				agent.id,
				persistedEntry,
				agent.projectId,
			);
			expect(persistenceService.applyIntegrationDelta).not.toHaveBeenCalled();
		});

		it('does not strand a channel this call created when the restart fails', async () => {
			const { service, chatService } = makeService();
			chatService.connect.mockRejectedValue(new Error('Slack connect failed'));

			await expect(
				service.connect({ agent: makeAgent(), user: user as never, integration }),
			).rejects.toThrow('Slack connect failed');

			// Nothing was live and nothing is persisted, so there is nothing to restore.
			expect(chatService.connect).toHaveBeenCalledTimes(1);
		});

		it('persists an unpublished agent without starting a runtime', async () => {
			const { service, persistenceService, chatService } = makeService();
			const agent = makeAgent({ activeVersionId: null });

			await service.connect({ agent, user: user as never, integration });

			expect(chatService.validateBeforeConnect).toHaveBeenCalledWith(
				agent.id,
				integration,
				agent.projectId,
				user.id,
			);
			expect(chatService.connect).not.toHaveBeenCalled();
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalledWith(
				agent,
				{ add: integration },
				{ user, modifiedBy: 'user' },
			);
		});

		it('persists nothing when the unpublished pre-connect check rejects', async () => {
			const { service, persistenceService, chatService } = makeService();
			const conflict = new Error('credential already in use');
			chatService.validateBeforeConnect.mockRejectedValue(conflict);

			await expect(
				service.connect({
					agent: makeAgent({ activeVersionId: null }),
					user: user as never,
					integration,
				}),
			).rejects.toBe(conflict);

			expect(persistenceService.applyIntegrationDelta).not.toHaveBeenCalled();
		});

		it('rejects a credential the user cannot use', async () => {
			const { service, persistenceService, credentialsService, chatService } = makeService();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);

			await expect(
				service.connect({ agent: makeAgent(), user: user as never, integration }),
			).rejects.toThrow(NotFoundError);

			expect(chatService.connect).not.toHaveBeenCalled();
			expect(persistenceService.applyIntegrationDelta).not.toHaveBeenCalled();
		});

		it('rejects a credential the user can only read', async () => {
			const { service, persistenceService, credentialsFinderService, chatService } = makeService();
			credentialsFinderService.findCredentialForUser.mockImplementation(
				async (_id, _user, scopes) =>
					scopes.includes('credential:connect')
						? null
						: ({ id: integration.credentialId, isGlobal: false, isResolvable: false } as never),
			);

			await expect(
				service.connect({ agent: makeAgent(), user: user as never, integration }),
			).rejects.toThrow(NotFoundError);

			expect(chatService.connect).not.toHaveBeenCalled();
			expect(persistenceService.applyIntegrationDelta).not.toHaveBeenCalled();
		});

		it('rejects a credential of the wrong type for the platform', async () => {
			const { service, persistenceService, credentialsService, chatService } = makeService();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: integration.credentialId, type: 'telegramApi' },
			] as never);

			await expect(
				service.connect({ agent: makeAgent(), user: user as never, integration }),
			).rejects.toThrow(BadRequestError);

			expect(chatService.connect).not.toHaveBeenCalled();
			expect(persistenceService.applyIntegrationDelta).not.toHaveBeenCalled();
		});

		it('rejects a non-publisher connecting a channel with a personal credential on a published agent', async () => {
			const { service, persistenceService, credentialsService, chatService } = makeService();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			credentialsService.findPersonalRouteCredentials.mockResolvedValue([
				{ id: integration.credentialId, name: 'Personal Slack', type: 'slackApi' },
			]);
			const agent = makeAgent({
				activeVersionId: 'version-1',
				activeVersion: { publishedById: 'publisher-2' } as never,
			});

			await expect(service.connect({ agent, user: user as never, integration })).rejects.toThrow(
				BadRequestError,
			);
			await expect(service.connect({ agent, user: user as never, integration })).rejects.toThrow(
				'Only the user who published this agent can connect a channel with a personal credential. Share the credential with the project or republish the agent.',
			);

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(user, {
				projectId: agent.projectId,
				excludeResolvable: true,
				excludePersonalRoute: true,
			});
			expect(chatService.connect).not.toHaveBeenCalled();
			expect(persistenceService.applyIntegrationDelta).not.toHaveBeenCalled();
		});

		it('keeps the personal route closed for the publisher too while the shared personal credentials flag is off', async () => {
			const { service, credentialsService, sharedPersonalCredentialsFlagGate } = makeService();
			sharedPersonalCredentialsFlagGate.isEnabled.mockResolvedValue(false);
			const agent = makeAgent({ activeVersionId: null });

			await service.connect({ agent, user: user as never, integration });

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(user, {
				projectId: agent.projectId,
				excludeResolvable: true,
				excludePersonalRoute: true,
			});
		});

		it('rejects a non-publisher connecting a webhook channel with a personal credential on a published agent', async () => {
			const { service, persistenceService, credentialsService, registry } = makeService();
			const webhook = new WebhookIntegration();
			registry.require.mockReturnValue(webhook);
			registry.get.mockReturnValue(webhook);
			const webhookIntegration = {
				type: 'webhook',
				credentialId: 'personal-webhook-cred',
				settings: { authentication: 'headerAuth' },
			} satisfies AgentIntegrationConfig;
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);
			credentialsService.findPersonalRouteCredentials.mockResolvedValue([
				{ id: 'personal-webhook-cred', name: 'Personal Header', type: 'httpHeaderAuth' },
			]);
			const agent = makeAgent({
				activeVersionId: 'version-1',
				activeVersion: { publishedById: 'publisher-2' } as never,
			});

			await expect(
				service.connect({ agent, user: user as never, integration: webhookIntegration }),
			).rejects.toThrow(BadRequestError);
			await expect(
				service.connect({ agent, user: user as never, integration: webhookIntegration }),
			).rejects.toThrow(
				'Only the user who published this agent can connect a channel with a personal credential. Share the credential with the project or republish the agent.',
			);

			expect(persistenceService.applyIntegrationDelta).not.toHaveBeenCalled();
		});

		it('allows the publisher to connect a channel with a personal credential on a published agent', async () => {
			const { service, credentialsService, chatService } = makeService();
			const agent = makeAgent({
				activeVersionId: 'version-1',
				activeVersion: { publishedById: user.id } as never,
			});

			await service.connect({ agent, user: user as never, integration });

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(user, {
				projectId: agent.projectId,
				excludeResolvable: true,
			});
			expect(chatService.connect).toHaveBeenCalledWith(agent.id, integration, agent.projectId);
		});

		it('allows any editor to connect a channel with a personal credential on an unpublished agent', async () => {
			const { service, credentialsService, chatService } = makeService();
			const agent = makeAgent({ activeVersionId: null });

			await service.connect({ agent, user: user as never, integration });

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(user, {
				projectId: agent.projectId,
				excludeResolvable: true,
			});
			expect(chatService.validateBeforeConnect).toHaveBeenCalledWith(
				agent.id,
				integration,
				agent.projectId,
				user.id,
			);
			expect(chatService.connect).not.toHaveBeenCalled();
		});

		it('starts no runtime when a draft channel fails its pre-connect validation', async () => {
			// A leader-only channel on a follower reports as live without the follower
			// being able to check — so without the publication gate, the rollback below
			// would start a poller for an agent that must not receive events.
			const { service, chatService, agentRepository } = makeService();
			const persistedEntry = { type: 'slack', credentialId: 'credential-1' } as const;
			const agent = makeAgent({ activeVersionId: null, integrations: [persistedEntry] });
			stubRow(agentRepository, [persistedEntry], null);
			chatService.isChannelLive.mockReturnValue(true);
			chatService.validateBeforeConnect.mockRejectedValue(
				new Error('credential is already connected to another agent'),
			);

			await expect(service.connect({ agent, user: user as never, integration })).rejects.toThrow(
				'credential is already connected to another agent',
			);

			// Nothing was running, so there is nothing to put back.
			expect(chatService.connect).not.toHaveBeenCalled();
		});

		it('keeps the settings and approval of the draft it completes', async () => {
			const { service, persistenceService } = makeService();
			const draft = {
				type: 'slack',
				credentialId: '',
				settings: { messagingExperience: 'agent', onlyRespondWhenMentioned: true },
				approval: { mode: 'global' },
			} satisfies AgentIntegrationConfig;
			const agent = makeAgent({ activeVersionId: null, integrations: [draft] });

			await service.connect({ agent, user: user as never, integration });

			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalledWith(
				agent,
				{ add: { ...draft, credentialId: integration.credentialId } },
				{ user, modifiedBy: 'user' },
			);
		});

		it('prefers the settings in the request over the draft settings', async () => {
			const { service, persistenceService } = makeService();
			const draft = {
				type: 'slack',
				credentialId: '',
				settings: { messagingExperience: 'agent', onlyRespondWhenMentioned: true },
				approval: { mode: 'global' },
			} satisfies AgentIntegrationConfig;
			const agent = makeAgent({ activeVersionId: null, integrations: [draft] });
			const settings = { messagingExperience: 'assistant' as const };

			await service.connect({
				agent,
				user: user as never,
				integration: { ...integration, settings },
			});

			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalledWith(
				agent,
				{ add: { ...integration, settings, approval: draft.approval } },
				{ user, modifiedBy: 'user' },
			);
		});
	});

	describe('connecting n8n Chat', () => {
		const n8nChat = { type: 'n8n_chat', credentialId: '' } satisfies AgentIntegrationConfig;

		it('adds the entry without any credential lookup or runtime start', async () => {
			const { service, persistenceService, credentialsService, chatService } = makeService();
			const agent = makeAgent();

			await service.connect({ agent, user: user as never, integration: n8nChat });

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).not.toHaveBeenCalled();
			expect(chatService.connect).not.toHaveBeenCalled();
			expect(chatService.validateBeforeConnect).not.toHaveBeenCalled();
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalledWith(
				agent,
				{ add: n8nChat },
				{ user, modifiedBy: 'user' },
			);
		});

		it('starts no runtime even for an already-published agent', async () => {
			const { service, persistenceService, chatService } = makeService();
			const agent = makeAgent();
			persistenceService.applyIntegrationDelta.mockResolvedValue({
				agent,
				changed: true,
				published: true,
			});

			await service.connect({ agent, user: user as never, integration: n8nChat });

			expect(chatService.connect).not.toHaveBeenCalled();
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
		});

		it('still notifies collaborators through the same push channel as other connects', async () => {
			const { service, persistenceService, agentUpdateBroadcaster } = makeService();
			const agent = makeAgent();
			persistenceService.applyIntegrationDelta.mockResolvedValue({ agent, changed: true });

			await service.connect({
				agent,
				user: user as never,
				integration: n8nChat,
				pushRef: 'writer-1',
			});

			expect(agentUpdateBroadcaster.notify).toHaveBeenCalledWith(
				{ projectId: agent.projectId, agentId: agent.id, source: 'user' },
				'writer-1',
			);
		});

		it('keeps a single entry when connected twice', async () => {
			const { service, persistenceService } = makeService();
			const agent = makeAgent({ integrations: [n8nChat] });

			await service.connect({ agent, user: user as never, integration: n8nChat });

			// The persistence layer's own upsert handles this; the management
			// service must still route it through the same add-delta path.
			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalledWith(
				agent,
				{ add: n8nChat },
				{ user, modifiedBy: 'user' },
			);
		});
	});

	describe('disconnecting n8n Chat', () => {
		const n8nChat = { type: 'n8n_chat', credentialId: '' } satisfies AgentIntegrationConfig;

		it('removes the persisted entry', async () => {
			const { service, persistenceService, chatService } = makeService();
			const agent = makeAgent({ integrations: [n8nChat] });
			persistenceService.applyIntegrationDelta.mockResolvedValue({
				agent,
				changed: true,
				removed: n8nChat,
			});

			await service.disconnect({
				agent,
				user: user as never,
				type: n8nChat.type,
				credentialId: n8nChat.credentialId,
			});

			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalledWith(
				agent,
				{ remove: { type: 'n8n_chat', credentialId: '' } },
				{ user, modifiedBy: 'user' },
			);
			expect(chatService.disconnectChannel).toHaveBeenCalledWith(agent.id, n8nChat);
		});
	});

	describe('publication state changing mid-request', () => {
		it('starts the runtime when the agent was published while the request was in flight', async () => {
			// Loaded as a draft, so step 1 only pre-validated; the write saw it published.
			const { service, persistenceService, chatService } = makeService();
			const agent = makeAgent({ activeVersionId: null });
			persistenceService.applyIntegrationDelta.mockImplementation(async () =>
				deltaResult(agent, true),
			);

			const { savedAgent } = await service.connect({ agent, user: user as never, integration });

			expect(chatService.validateBeforeConnect).toHaveBeenCalled();
			expect(chatService.connect).toHaveBeenCalledWith(agent.id, integration, agent.projectId);
			// The controller reports "configured" vs "connected" off this value, so a
			// started runtime must not come back looking unpublished.
			expect(savedAgent.activeVersionId).not.toBeNull();
			expect(order(persistenceService.applyIntegrationDelta)).toBeLessThan(
				order(chatService.connect),
			);
			expect(chatService.broadcastIntegrationChange).toHaveBeenCalledWith(
				agent.id,
				integration,
				'connect',
			);
		});

		it('does not report a connection when the post-publish start fails', async () => {
			const { service, persistenceService, chatService } = makeService();
			const agent = makeAgent({ activeVersionId: null });
			persistenceService.applyIntegrationDelta.mockImplementation(async () =>
				deltaResult(agent, true),
			);
			chatService.connect.mockRejectedValue(new Error('Slack connect failed'));

			// The entry is already durable, so this must not fail the request.
			await expect(
				service.connect({ agent, user: user as never, integration }),
			).resolves.toMatchObject({ integration });
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
		});

		it('releases the runtime when the agent was unpublished while the request was in flight', async () => {
			// Loaded as published, so step 1 connected; the write saw it unpublished.
			const { service, persistenceService, chatService } = makeService();
			const agent = makeAgent();
			persistenceService.applyIntegrationDelta.mockImplementation(async () =>
				deltaResult(agent, false),
			);

			const { savedAgent } = await service.connect({ agent, user: user as never, integration });

			expect(chatService.connect).toHaveBeenCalled();
			// An unpublished agent must not receive events, and must not be announced
			// to peers as connected. Subscriptions survive for a later publish.
			expect(chatService.disconnectChannel).toHaveBeenCalledWith(agent.id, integration, {
				deleteSubscriptions: false,
			});
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
			// ...and the response must not claim it is connected.
			expect(savedAgent.activeVersionId).toBeNull();
		});

		it('restarts the runtime when a peer tore it down mid-mutation', async () => {
			const { service, persistenceService, chatService, agentRepository } = makeService();
			const agent = makeAgent();
			stubRow(agentRepository, []);
			// Never live: not before the connect, and gone again by the time the write
			// finished — as if a peer's disconnect broadcast landed in between.
			chatService.isChannelLive.mockReturnValue(false);
			persistenceService.applyIntegrationDelta.mockImplementation(async () =>
				deltaResult(agent, true),
			);

			await service.connect({ agent, user: user as never, integration });

			expect(chatService.connect).toHaveBeenCalledTimes(2);
			expect(chatService.broadcastIntegrationChange).toHaveBeenCalledWith(
				agent.id,
				integration,
				'connect',
			);
		});

		it('leaves an unpublished agent alone when the write agrees it is unpublished', async () => {
			const { service, persistenceService, chatService } = makeService();
			const agent = makeAgent({ activeVersionId: null });
			persistenceService.applyIntegrationDelta.mockImplementation(async () =>
				deltaResult(agent, false),
			);

			await service.connect({ agent, user: user as never, integration });

			expect(chatService.connect).not.toHaveBeenCalled();
			expect(chatService.disconnectChannel).not.toHaveBeenCalled();
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
		});
	});

	describe('removing a channel', () => {
		it('runs platform cleanup after durable removal and returns its warning', async () => {
			const { service, persistenceService, chatService, implementation, agentRepository } =
				makeService();
			const agent = makeAgent({ integrations: [integration] });
			const warning = {
				integrationType: 'slack',
				code: 'app_not_deleted',
				action: { type: 'open_url', url: 'https://example.test/settings' },
			} as const;
			const removal = mock<Required<Pick<AgentChatIntegration, 'onRemove'>>>();
			stubRow(agentRepository, [integration]);
			removal.onRemove.mockResolvedValue(warning);
			implementation.onRemove = removal.onRemove;
			persistenceService.applyIntegrationDelta.mockResolvedValue({
				agent,
				changed: true,
				removed: integration,
			});

			await expect(
				service.disconnect({
					agent,
					user: user as never,
					type: integration.type,
					credentialId: integration.credentialId,
					deleteExternalResource: true,
				}),
			).resolves.toMatchObject({ warning });

			expect(order(persistenceService.applyIntegrationDelta)).toBeLessThan(order(removal.onRemove));
			expect(order(removal.onRemove)).toBeLessThan(order(chatService.disconnectChannel));
		});

		it('tears down the runtime when platform cleanup fails after durable removal', async () => {
			const { service, persistenceService, chatService, implementation, agentUpdateBroadcaster } =
				makeService();
			const agent = makeAgent({ integrations: [integration] });
			const cleanupError = new Error('Slack cleanup failed');
			const removal = mock<Required<Pick<AgentChatIntegration, 'onRemove'>>>();
			removal.onRemove.mockRejectedValue(cleanupError);
			implementation.onRemove = removal.onRemove;
			persistenceService.applyIntegrationDelta.mockResolvedValue({
				agent,
				changed: true,
				removed: integration,
			});

			await expect(
				service.disconnect({
					agent,
					user: user as never,
					type: integration.type,
					credentialId: integration.credentialId,
					deleteExternalResource: true,
					modifiedBy: 'mcp',
				}),
			).rejects.toBe(cleanupError);

			expect(agentUpdateBroadcaster.notify).toHaveBeenCalledExactlyOnceWith(
				{ projectId: agent.projectId, agentId: agent.id, source: 'mcp' },
				undefined,
			);
			expect(chatService.disconnectChannel).toHaveBeenCalledWith(agent.id, integration);
			expect(order(persistenceService.applyIntegrationDelta)).toBeLessThan(order(removal.onRemove));
			expect(order(persistenceService.applyIntegrationDelta)).toBeLessThan(
				order(agentUpdateBroadcaster.notify),
			);
			expect(order(agentUpdateBroadcaster.notify)).toBeLessThan(order(removal.onRemove));
			expect(order(removal.onRemove)).toBeLessThan(order(chatService.disconnectChannel));
		});

		it('removes persistence before tearing down the runtime channel', async () => {
			const { service, persistenceService, chatService, agentUpdateBroadcaster } = makeService();
			const agent = makeAgent({ integrations: [integration] });
			persistenceService.applyIntegrationDelta.mockResolvedValue({
				agent,
				changed: true,
				removed: integration,
			});

			await service.disconnect({
				agent,
				user: user as never,
				type: integration.type,
				credentialId: integration.credentialId,
				modifiedBy: 'mcp',
			});

			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalledWith(
				agent,
				{ remove: { type: integration.type, credentialId: integration.credentialId } },
				{ user, modifiedBy: 'mcp' },
			);
			expect(chatService.disconnectChannel).toHaveBeenCalledWith(agent.id, integration);
			expect(agentUpdateBroadcaster.notify).toHaveBeenCalledWith(
				{ projectId: agent.projectId, agentId: agent.id, source: 'mcp' },
				undefined,
			);
			expect(order(persistenceService.applyIntegrationDelta)).toBeLessThan(
				order(chatService.disconnectChannel),
			);
		});

		it('leaves the channel and its managed resources intact when durable removal fails', async () => {
			const {
				service,
				persistenceService,
				chatService,
				implementation,
				agentRepository,
				agentUpdateBroadcaster,
			} = makeService();
			const removalError = new Error('write failed');
			persistenceService.applyIntegrationDelta.mockRejectedValue(removalError);
			stubRow(agentRepository, [integration]);

			await expect(
				service.disconnect({
					agent: makeAgent({ integrations: [integration] }),
					user: user as never,
					type: integration.type,
					credentialId: integration.credentialId,
					deleteExternalResource: true,
				}),
			).rejects.toBe(removalError);

			expect(agentUpdateBroadcaster.notify).not.toHaveBeenCalled();
			expect(implementation.onRemove).not.toHaveBeenCalled();
			expect(chatService.disconnectChannel).not.toHaveBeenCalled();
			expect(chatService.disconnect).not.toHaveBeenCalled();
		});

		it('clears a stray runtime connection when nothing was persisted under that reference', async () => {
			const { service, persistenceService, chatService, agentUpdateBroadcaster } = makeService();
			const agent = makeAgent();
			persistenceService.applyIntegrationDelta.mockResolvedValue({ agent, changed: false });

			await service.disconnect({
				agent,
				user: user as never,
				type: 'slack',
				credentialId: '',
			});

			expect(chatService.disconnectChannel).not.toHaveBeenCalled();
			expect(agentUpdateBroadcaster.notify).not.toHaveBeenCalled();
			expect(chatService.disconnect).toHaveBeenCalledWith(agent.id, {
				type: 'slack',
				credentialId: '',
			});
			// A draft reference is not a real connection anywhere, so it stays local.
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
		});

		it('tells peer mains about a stray connection that is no longer persisted', async () => {
			const { service, persistenceService, chatService } = makeService();
			const agent = makeAgent();
			persistenceService.applyIntegrationDelta.mockResolvedValue({ agent, changed: false });

			await service.disconnect({
				agent,
				user: user as never,
				type: integration.type,
				credentialId: integration.credentialId,
			});

			expect(chatService.disconnect).toHaveBeenCalledWith(agent.id, integration);
			expect(chatService.broadcastIntegrationChange).toHaveBeenCalledWith(
				agent.id,
				integration,
				'disconnect',
			);
		});
	});

	describe('concurrent mutations on the same agent', () => {
		it('does not let a removal tear down a connection a queued re-connect made', async () => {
			const { service, persistenceService, chatService } = makeService();
			const agent = makeAgent({ integrations: [integration] });
			let releaseWrite!: () => void;
			const writeGate = new Promise<void>((resolve) => {
				releaseWrite = resolve;
			});

			persistenceService.applyIntegrationDelta.mockImplementationOnce(async () => {
				await writeGate;
				return { agent, changed: true, published: true, removed: integration };
			});
			persistenceService.applyIntegrationDelta.mockImplementation(async () => ({
				agent,
				changed: true,
				published: true,
			}));

			const removal = service.disconnect({
				agent,
				user: user as never,
				type: integration.type,
				credentialId: integration.credentialId,
			});
			const reconnect = service.connect({ agent, user: user as never, integration });

			// Give the re-connect every chance to run while the removal's write is
			// still pending. Queued, it cannot have touched the runtime yet;
			// interleaved, it would already have connected — and the removal's release
			// would then tear that connection down and leave the row configured with
			// nothing running.
			for (let tick = 0; tick < 10; tick++) await new Promise((resolve) => setTimeout(resolve, 0));
			expect(chatService.connect).not.toHaveBeenCalled();

			releaseWrite();
			await Promise.all([removal, reconnect]);

			expect(order(chatService.disconnectChannel)).toBeLessThan(order(chatService.connect));
		});
	});

	describe('replacing a channel', () => {
		it('starts the new channel, swaps in one write, then releases the old one', async () => {
			const { service, persistenceService, chatService, implementation } = makeService();
			const agent = makeAgent({ integrations: [replaced] });
			persistenceService.applyIntegrationDelta.mockResolvedValue({
				agent,
				changed: true,
				removed: replaced,
			});

			await service.connect({
				agent,
				user: user as never,
				integration,
				replaces: { type: replaced.type, credentialId: replaced.credentialId },
			});

			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalledWith(
				agent,
				{ add: integration, remove: { type: 'slack', credentialId: replaced.credentialId } },
				{ user, modifiedBy: 'user' },
			);
			expect(order(chatService.connect)).toBeLessThan(
				order(persistenceService.applyIntegrationDelta),
			);
			expect(implementation.onRemove).not.toHaveBeenCalled();
			expect(chatService.disconnectChannel).toHaveBeenCalledWith(agent.id, replaced);
			expect(order(persistenceService.applyIntegrationDelta)).toBeLessThan(
				order(chatService.disconnectChannel),
			);
		});

		it('does not release the connection it just made when asked to replace it with itself', async () => {
			const { service, persistenceService, chatService } = makeService();
			const agent = makeAgent({ integrations: [integration] });

			await service.connect({
				agent,
				user: user as never,
				integration,
				replaces: { type: integration.type, credentialId: integration.credentialId },
			});

			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalledWith(
				agent,
				{ add: integration, remove: undefined },
				{ user, modifiedBy: 'user' },
			);
			expect(chatService.disconnectChannel).not.toHaveBeenCalled();
			expect(chatService.disconnect).not.toHaveBeenCalled();
			expect(chatService.broadcastIntegrationChange).toHaveBeenCalledWith(
				agent.id,
				integration,
				'connect',
			);
		});

		it('keeps the old channel live and persisted when the new one fails to start', async () => {
			const { service, persistenceService, chatService } = makeService();
			chatService.connect.mockRejectedValue(new Error('Slack connect failed'));

			await expect(
				service.connect({
					agent: makeAgent({ integrations: [replaced] }),
					user: user as never,
					integration,
					replaces: { type: replaced.type, credentialId: replaced.credentialId },
				}),
			).rejects.toThrow('Slack connect failed');

			expect(persistenceService.applyIntegrationDelta).not.toHaveBeenCalled();
			expect(chatService.disconnectChannel).not.toHaveBeenCalled();
		});

		it('keeps the old channel live when the swap fails to persist', async () => {
			const { service, persistenceService, chatService, implementation } = makeService();
			persistenceService.applyIntegrationDelta.mockRejectedValue(new Error('write failed'));
			const agent = makeAgent({ integrations: [replaced] });

			await expect(
				service.connect({
					agent,
					user: user as never,
					integration,
					replaces: { type: replaced.type, credentialId: replaced.credentialId },
				}),
			).rejects.toThrow('write failed');

			// Only the connection we just brought up is released, locally, and the old
			// one stays — on this main and on every peer.
			expect(chatService.disconnect).toHaveBeenCalledWith(agent.id, integration);
			expect(implementation.onRemove).not.toHaveBeenCalled();
			expect(chatService.disconnectChannel).not.toHaveBeenCalled();
			expect(chatService.broadcastIntegrationChange).not.toHaveBeenCalled();
		});
	});

	it.each([
		['unpublished', null, undefined, true],
		['published', 'version-1', undefined, false],
		['unpublished with an explicit opt-out', null, false, false],
		['published with an explicit opt-in', 'version-1', true, true],
	])(
		'uses the expected external deletion policy for %s agents',
		async (_scenario, activeVersionId, deleteExternalResource, expected) => {
			const { service, persistenceService, implementation, agentRepository } = makeService();
			const connectedAgent = makeAgent({ activeVersionId, integrations: [integration] });
			stubRow(agentRepository, [integration], activeVersionId);
			persistenceService.applyIntegrationDelta.mockResolvedValue({
				agent: connectedAgent,
				changed: true,
				removed: integration,
			});

			await service.disconnect({
				agent: connectedAgent,
				user: user as never,
				type: integration.type,
				credentialId: integration.credentialId,
				deleteExternalResource,
			});

			expect(implementation.onRemove).toHaveBeenCalledWith({
				agentId: connectedAgent.id,
				projectId: connectedAgent.projectId,
				credentialId: integration.credentialId,
				user,
				deleteExternalResource: expected,
			});
		},
	);

	describe('webhook channel', () => {
		function makeWebhookService() {
			const deps = makeService();
			const webhook = new WebhookIntegration();
			deps.registry.require.mockReturnValue(webhook);
			deps.registry.get.mockReturnValue(webhook);
			stubRow(deps.agentRepository, []);
			return deps;
		}

		it('connects authentication none without a credential lookup or a runtime', async () => {
			const { service, credentialsService, chatService, persistenceService } = makeWebhookService();
			const agent = makeAgent();
			persistenceService.applyIntegrationDelta.mockResolvedValue(deltaResult(agent, true));

			await service.connect({
				agent,
				user: user as never,
				integration: { type: 'webhook', credentialId: '', settings: { authentication: 'none' } },
			});

			expect(persistenceService.applyIntegrationDelta).toHaveBeenCalled();
			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).not.toHaveBeenCalled();
			expect(chatService.connect).not.toHaveBeenCalled();
			expect(chatService.validateBeforeConnect).not.toHaveBeenCalled();
		});

		it('rejects a credential that does not match the authentication', async () => {
			const { service, credentialsService, persistenceService } = makeWebhookService();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
				{ id: 'cred-jwt', type: 'jwtAuth' },
			] as never);

			await expect(
				service.connect({
					agent: makeAgent(),
					user: user as never,
					integration: {
						type: 'webhook',
						credentialId: 'cred-jwt',
						settings: { authentication: 'headerAuth' },
					},
				}),
			).rejects.toBeInstanceOf(BadRequestError);
			expect(persistenceService.applyIntegrationDelta).not.toHaveBeenCalled();
		});
	});
});
