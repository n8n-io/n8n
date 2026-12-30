import { mock } from 'vitest-mock-extended';
import { unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';

import { JwtService, type UrlService } from '@n8n/backend-services';

import type { CredentialsHelper } from '@/credentials-helper';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';

import type { Agent, ProjectAgent } from '../../../../entities/agent.entity';
import { AgentCredentialLookupService } from '../../../agent-credential-lookup.service';
import type { AgentRepository } from '../../../../repositories/agent.repository';
import { TeamsArmTemplateService } from '../teams-arm-template.service';
import { TeamsManifestService } from '../teams-manifest.service';
import { TeamsSetupService } from '../teams-setup.service';

const getBaseMock = vi.fn<(...args: unknown[]) => Promise<object>>();
vi.mock('@/workflow-execute-additional-data', () => ({
	getBase: async (...args: unknown[]) => await getBaseMock(...args),
}));

const PROJECT_ID = 'project-1';
const AGENT_ID = 'agent-1';
const CREDENTIAL_ID = 'cred-1';
const CLIENT_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = '99999999-8888-7777-6666-555555555555';

const user = mock<User>({ id: 'user-1' });

function enabledSharedPersonalCredentialsFlagGate(): SharedPersonalCredentialsFlagGate {
	const gate = mock<SharedPersonalCredentialsFlagGate>();
	gate.isEnabled.mockResolvedValue(true);
	return gate;
}

const jwtService = new JwtService(
	mock<InstanceSettings>({ encryptionKey: 'test-encryption-key' }),
	mock<GlobalConfig>({ userManagement: { jwtSecret: 'test-jwt-secret' } }),
	mock(),
);

describe('TeamsSetupService', () => {
	let agentRepository: ReturnType<typeof mock<AgentRepository>>;
	let credentialsService: ReturnType<typeof mock<CredentialsService>>;
	let credentialsHelper: ReturnType<typeof mock<CredentialsHelper>>;
	let urlService: ReturnType<typeof mock<UrlService>>;
	let armTemplateService: TeamsArmTemplateService;
	let service: TeamsSetupService;

	/**
	 * `integrations` and `schema` are assigned rather than passed to `mock`,
	 * which proxies nested objects: the integration's `settings` would come back
	 * as mock functions, so an absent `displayName` would read as present.
	 */
	const agentWith = (integrations: Agent['integrations'], schema: Agent['schema'] = null) =>
		Object.assign(
			mock<ProjectAgent>({
				id: AGENT_ID,
				projectId: PROJECT_ID,
				name: 'Support Bot',
				updatedAt: new Date('2026-09-15T10:00:00.000Z'),
			}),
			{ integrations, schema },
		);

	const connectTeamsCredential = (type = 'microsoftEntraServicePrincipalApi') => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(
			agentWith([{ type: 'teams', credentialId: CREDENTIAL_ID, settings: {} }]),
		);
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			mock({ id: CREDENTIAL_ID, type }),
		]);
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			mock({ id: CREDENTIAL_ID, type }),
		]);
		credentialsHelper.getDecrypted.mockResolvedValue({
			clientId: CLIENT_ID,
			tenantId: TENANT_ID,
			clientSecret: 'super-secret',
		});
	};

	beforeEach(() => {
		agentRepository = mock<AgentRepository>();
		credentialsService = mock<CredentialsService>();
		credentialsHelper = mock<CredentialsHelper>();
		getBaseMock.mockResolvedValue({});
		urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('https://n8n.example.com/');
		urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com');
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([]);
		credentialsService.findAllGlobalCredentialIds.mockResolvedValue([]);
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			mock({ id: CREDENTIAL_ID, type: 'microsoftEntraServicePrincipalApi' }),
		]);
		agentRepository.findByIdAndProjectId.mockResolvedValue(agentWith([]));
		agentRepository.findByIntegrationCredentialAnyProject.mockResolvedValue([]);

		armTemplateService = new TeamsArmTemplateService(jwtService, urlService);
		service = new TeamsSetupService(
			agentRepository,
			new AgentCredentialLookupService(
				credentialsService,
				credentialsHelper,
				enabledSharedPersonalCredentialsFlagGate(),
			),
			new TeamsManifestService(),
			armTemplateService,
			urlService,
		);
	});

	describe('getSetupState', () => {
		it('always shows the messaging endpoint URL, credential or not', async () => {
			const state = await service.getSetupState(user, { projectId: PROJECT_ID, agentId: AGENT_ID });

			expect(state.messagingEndpointUrl).toBe(
				'https://n8n.example.com/rest/projects/project-1/agents/v2/agent-1/webhooks/teams',
			);
		});

		it('withholds the deployment until a credential supplies the Entra IDs', async () => {
			const state = await service.getSetupState(user, { projectId: PROJECT_ID, agentId: AGENT_ID });

			expect(state.botId).toBeNull();
			expect(state.deployToAzureUrl).toBeNull();
		});

		it('pre-fills the deployment from a credential that is picked but not yet connected', async () => {
			credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
				mock({ id: CREDENTIAL_ID, type: 'microsoftEntraServicePrincipalApi' }),
			]);
			credentialsHelper.getDecrypted.mockResolvedValue({
				clientId: CLIENT_ID,
				tenantId: TENANT_ID,
				clientSecret: 'super-secret',
			});

			const state = await service.getSetupState(
				user,
				{
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
				},
				CREDENTIAL_ID,
			);

			expect(state.botId).toBe(CLIENT_ID);
			expect(state.deployToAzureUrl).toContain('portal.azure.com');
		});

		it('reports the bot once a credential is connected', async () => {
			connectTeamsCredential();

			const state = await service.getSetupState(user, { projectId: PROJECT_ID, agentId: AGENT_ID });

			expect(state.botId).toBe(CLIENT_ID);
		});

		it('ignores a connected credential of the wrong type', async () => {
			connectTeamsCredential('slackApi');

			const state = await service.getSetupState(user, { projectId: PROJECT_ID, agentId: AGENT_ID });

			expect(state.botId).toBeNull();
		});

		it('never leaks the client secret', async () => {
			connectTeamsCredential();

			const state = await service.getSetupState(user, { projectId: PROJECT_ID, agentId: AGENT_ID });

			expect(JSON.stringify(state)).not.toContain('super-secret');
		});

		/**
		 * The channel settings offer publishing only for an app n8n made for this
		 * agent. Reading the provenance too loosely offers it for an app n8n
		 * cannot change, and reading it too strictly sends the user back to the
		 * manual package.
		 */
		describe('the provenance that offers the managed app', () => {
			const provisionedFor = (agentId: string) => {
				connectTeamsCredential();
				credentialsHelper.getDecrypted.mockResolvedValue({
					clientId: CLIENT_ID,
					tenantId: TENANT_ID,
					clientSecret: 'super-secret',
					provisionedForAgentId: agentId,
				});
			};

			it('claims the credential the recommended setup made for this agent', async () => {
				provisionedFor(AGENT_ID);

				const state = await service.getSetupState(user, {
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
				});

				expect(state.provisionedByN8n).toBe(true);
				expect(state.fileAccessConsentUrl).toContain('/adminconsent?client_id=');
			});

			it('links the Azure Bot the recommended setup recorded', async () => {
				provisionedFor(AGENT_ID);
				credentialsHelper.getDecrypted.mockResolvedValue({
					clientId: CLIENT_ID,
					tenantId: TENANT_ID,
					provisionedForAgentId: AGENT_ID,
					azureBotName: 'support-bot-abcd1234',
					azureSubscriptionId: 'sub-1',
				});

				const state = await service.getSetupState(user, {
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
				});

				expect(state.azureBot).toEqual({
					name: 'support-bot-abcd1234',
					portalUrl: `https://portal.azure.com/#@${TENANT_ID}/resource/subscriptions/sub-1/resourceGroups/n8n-agents/providers/Microsoft.BotService/botServices/support-bot-abcd1234/overview`,
				});
			});

			it('has no bot link before the bot was recorded', async () => {
				provisionedFor(AGENT_ID);

				const state = await service.getSetupState(user, {
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
				});

				expect(state.azureBot).toBeNull();
			});

			it('disclaims a hand-made credential, which carries no provenance', async () => {
				connectTeamsCredential();

				const state = await service.getSetupState(user, {
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
				});

				expect(state.provisionedByN8n).toBe(false);
				// A hand-made app registered no return address for the consent screen.
				expect(state.fileAccessConsentUrl).toBeNull();
			});

			it('disclaims one the recommended setup made for a different agent', async () => {
				provisionedFor('agent-2');

				const state = await service.getSetupState(user, {
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
				});

				expect(state.provisionedByN8n).toBe(false);
			});
		});
	});

	describe('whether Teams holds an older version', () => {
		const scope = { projectId: PROJECT_ID, agentId: AGENT_ID };
		const recorded = (teamsAppFingerprint: string) =>
			credentialsHelper.getDecrypted.mockResolvedValue({
				clientId: CLIENT_ID,
				tenantId: TENANT_ID,
				teamsAppFingerprint,
			});

		it('says nothing without a record of what n8n handed over', async () => {
			connectTeamsCredential();

			expect((await service.getSetupState(user, scope)).appOutdated).toBe(false);
		});

		it('matches the app n8n last handed over', async () => {
			connectTeamsCredential();
			const { fingerprint } = await service.buildPackage(user, scope);
			recorded(fingerprint);

			expect((await service.getSetupState(user, scope)).appOutdated).toBe(false);
		});

		// The package carries the agent's accent colour, which the check does not draw.
		it("matches an app drawn with the agent's own icon", async () => {
			connectTeamsCredential();
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				agentWith([{ type: 'teams', credentialId: CREDENTIAL_ID, settings: {} }], {
					personalisation: {
						icon: 'heart',
						gradient: { from: '#2563EB', to: '#7C3AED', angle: 135, fromStop: 0, toStop: 100 },
					},
				} as Agent['schema']),
			);
			const { fingerprint } = await service.buildPackage(user, scope);
			recorded(fingerprint);

			expect((await service.getSetupState(user, scope)).appOutdated).toBe(false);
		});

		it('flags an agent renamed since then', async () => {
			connectTeamsCredential();
			const { fingerprint } = await service.buildPackage(user, scope);
			recorded(fingerprint);
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				Object.assign(agentWith([{ type: 'teams', credentialId: CREDENTIAL_ID, settings: {} }]), {
					name: 'Helpdesk',
					updatedAt: new Date('2026-09-16T10:00:00.000Z'),
				}),
			);

			expect((await service.getSetupState(user, scope)).appOutdated).toBe(true);
		});

		it('flags an agent whose icon changed since then', async () => {
			const withIcon = (icon: string) =>
				agentRepository.findByIdAndProjectId.mockResolvedValue(
					Object.assign(agentWith([{ type: 'teams', credentialId: CREDENTIAL_ID, settings: {} }]), {
						schema: { personalisation: { icon } },
					}),
				);
			connectTeamsCredential();
			withIcon('robot');
			const { fingerprint } = await service.buildPackage(user, scope);
			recorded(fingerprint);
			withIcon('rocket');

			expect((await service.getSetupState(user, scope)).appOutdated).toBe(true);
		});
	});

	describe('a credential another agent already uses', () => {
		const claimedByOtherAgent = () => {
			agentRepository.findByIntegrationCredentialAnyProject.mockResolvedValue([
				mock<ProjectAgent>({ name: 'Sales Bot' }),
			]);
		};

		it('names the agent holding it', async () => {
			connectTeamsCredential();
			claimedByOtherAgent();

			const state = await service.getSetupState(
				user,
				{
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
				},
				CREDENTIAL_ID,
			);

			expect(state.credentialClaimedBy).toBe('Sales Bot');
		});

		it('withholds the deployment, which the portal would refuse', async () => {
			connectTeamsCredential();
			claimedByOtherAgent();

			const state = await service.getSetupState(
				user,
				{
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
				},
				CREDENTIAL_ID,
			);

			expect(state.deployToAzureUrl).toBeNull();
		});

		it("looks beyond the agent's own project, because the clash is at Microsoft", async () => {
			connectTeamsCredential();

			await service.getSetupState(
				user,
				{ projectId: PROJECT_ID, agentId: AGENT_ID },
				CREDENTIAL_ID,
			);

			expect(agentRepository.findByIntegrationCredentialAnyProject).toHaveBeenCalledWith(
				'teams',
				CREDENTIAL_ID,
				AGENT_ID,
			);
		});

		it("refuses to build the package, which would name the other agent's bot", async () => {
			connectTeamsCredential();
			claimedByOtherAgent();

			await expect(
				service.buildPackage(user, { projectId: PROJECT_ID, agentId: AGENT_ID }, CREDENTIAL_ID),
			).rejects.toThrow(/already backs the Teams channel/);
		});

		it('leaves the deployment alone when nothing else uses the credential', async () => {
			connectTeamsCredential();

			const state = await service.getSetupState(
				user,
				{
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
				},
				CREDENTIAL_ID,
			);

			expect(state.credentialClaimedBy).toBeNull();
			expect(state.deployToAzureUrl).toContain('portal.azure.com');
		});
	});

	describe('botIdentityFor', () => {
		/**
		 * An Azure bot carries one messaging endpoint, so provisioning against a
		 * credential another agent holds re-points that agent's bot here.
		 */
		it("refuses the identity another agent's bot is built on", async () => {
			connectTeamsCredential();
			agentRepository.findByIntegrationCredentialAnyProject.mockResolvedValue([
				mock<Agent>({ name: 'Sales Bot' }),
			]);

			await expect(
				service.botIdentityFor(user, { projectId: PROJECT_ID, agentId: AGENT_ID }, CREDENTIAL_ID),
			).rejects.toThrow(/already backs the Teams channel/);
		});

		it('reads the bot identity from the credential the channel runs on', async () => {
			connectTeamsCredential();

			await expect(
				service.botIdentityFor(user, { projectId: PROJECT_ID, agentId: AGENT_ID }, CREDENTIAL_ID),
			).resolves.toEqual({
				clientId: CLIENT_ID,
				tenantId: TENANT_ID,
				messagingEndpoint: expect.stringContaining('/webhooks/teams'),
				agentName: 'Support Bot',
			});
		});

		it('refuses before a credential supplies the client ID', async () => {
			await expect(
				service.botIdentityFor(user, { projectId: PROJECT_ID, agentId: AGENT_ID }, CREDENTIAL_ID),
			).rejects.toThrow(/Create the Teams app/);
		});

		/** The credential is read as the signed-in user, not as the project. */
		it('refuses a credential this user may not use', async () => {
			connectTeamsCredential();
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);

			await expect(
				service.botIdentityFor(user, { projectId: PROJECT_ID, agentId: AGENT_ID }, CREDENTIAL_ID),
			).rejects.toThrow(/Create the Teams app/);
		});
	});

	describe('buildPackage', () => {
		it('refuses to build a package before a credential supplies the client ID', async () => {
			await expect(
				service.buildPackage(user, { projectId: PROJECT_ID, agentId: AGENT_ID }),
			).rejects.toThrow(/Add the credential/);
		});

		it('builds a package from a credential that is picked but not yet connected', async () => {
			credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
				mock({ id: CREDENTIAL_ID, type: 'microsoftEntraServicePrincipalApi' }),
			]);
			credentialsHelper.getDecrypted.mockResolvedValue({
				clientId: CLIENT_ID,
				tenantId: TENANT_ID,
			});

			await expect(
				service.buildPackage(user, { projectId: PROJECT_ID, agentId: AGENT_ID }, CREDENTIAL_ID),
			).resolves.toMatchObject({ archive: expect.any(Buffer), credentialId: CREDENTIAL_ID });
		});

		it('builds a package once a credential is connected', async () => {
			connectTeamsCredential();

			await expect(
				service.buildPackage(user, { projectId: PROJECT_ID, agentId: AGENT_ID }),
			).resolves.toMatchObject({ archive: expect.any(Buffer), credentialId: CREDENTIAL_ID });
		});

		it('refuses a client ID that is not a GUID, which Teams rejects at upload', async () => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(agentWith([]));
			credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
				mock({ id: CREDENTIAL_ID, type: 'microsoftEntraServicePrincipalApi' }),
			]);
			credentialsHelper.getDecrypted.mockResolvedValue({
				clientId: 'not-a-guid',
				tenantId: TENANT_ID,
			});

			await expect(
				service.buildPackage(user, { projectId: PROJECT_ID, agentId: AGENT_ID }, CREDENTIAL_ID),
			).rejects.toThrow(/not a GUID/);
		});

		const manifestOf = ({ archive }: { archive: Buffer }) =>
			JSON.parse(Buffer.from(unzipSync(new Uint8Array(archive))['manifest.json']).toString());

		it('builds from the settings it is given, which are not stored during setup', async () => {
			connectTeamsCredential();

			const archive = await service.buildPackage(
				user,
				{ projectId: PROJECT_ID, agentId: AGENT_ID },
				CREDENTIAL_ID,
				{ teamChannels: true, groupChats: true, displayName: 'Helpdesk' },
			);

			const manifest = manifestOf(archive);
			expect(manifest.bots[0].scopes).toEqual(['personal', 'team', 'groupChat']);
			expect(manifest.name.short).toBe('Helpdesk');
		});

		it('raises the version when settings are supplied, so Teams applies the package', async () => {
			connectTeamsCredential();

			const stored = manifestOf(
				await service.buildPackage(user, { projectId: PROJECT_ID, agentId: AGENT_ID }),
			).version;
			const chosen = manifestOf(
				await service.buildPackage(
					user,
					{ projectId: PROJECT_ID, agentId: AGENT_ID },
					CREDENTIAL_ID,
					{
						teamChannels: true,
					},
				),
			).version;

			// The agent's own timestamp does not move when unsaved settings change,
			// and Teams ignores a package whose version it has already seen.
			expect(chosen).not.toBe(stored);
		});

		describe('app icons', () => {
			const bundled = (name: string) => readFileSync(join(__dirname, '..', 'assets', name));
			const packageFor = async (icon: string, from = '#2563EB') => {
				connectTeamsCredential();
				agentRepository.findByIdAndProjectId.mockResolvedValue(
					agentWith([{ type: 'teams', credentialId: CREDENTIAL_ID, settings: {} }], {
						name: 'Support Bot',
						model: 'anthropic/claude-sonnet-4-5',
						instructions: '',
						personalisation: {
							icon,
							gradient: { from, to: '#2563EB', angle: 90, fromStop: 0, toStop: 100 },
						},
					}),
				);
				const { archive } = await service.buildPackage(user, {
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
				});
				return unzipSync(archive);
			};

			it("draws the agent's icon and colour into the package", async () => {
				const entries = await packageFor('heart');
				const manifest = JSON.parse(Buffer.from(entries['manifest.json']).toString('utf8'));

				expect(Buffer.from(entries['color.png']).equals(bundled('color.png'))).toBe(false);
				expect(Buffer.from(entries['outline.png']).equals(bundled('outline.png'))).toBe(false);
				expect(manifest.accentColor).toBe('#2563EB');
			});

			it('draws the default icon on the agent colour for an icon name Lucide does not have', async () => {
				expect(await packageFor('not-a-lucide-icon')).toEqual(await packageFor('bot'));
			});

			it('takes the accent colour from the default gradient for a stored colour that is not #RRGGBB', async () => {
				const entries = await packageFor('heart', '#X000FF');
				const manifest = JSON.parse(Buffer.from(entries['manifest.json']).toString('utf8'));

				// The middle of the default red-orange gradient.
				expect(manifest.accentColor).toBe('#FF4A00');
			});
		});

		it('falls back to the stored settings when none are given', async () => {
			agentRepository.findByIdAndProjectId.mockResolvedValue(
				agentWith([{ type: 'teams', credentialId: CREDENTIAL_ID, settings: { groupChats: true } }]),
			);
			credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
				mock({ id: CREDENTIAL_ID, type: 'microsoftEntraServicePrincipalApi' }),
			]);
			credentialsHelper.getDecrypted.mockResolvedValue({
				clientId: CLIENT_ID,
				tenantId: TENANT_ID,
			});

			const archive = await service.buildPackage(user, {
				projectId: PROJECT_ID,
				agentId: AGENT_ID,
			});

			expect(manifestOf(archive).bots[0].scopes).toEqual(['personal', 'groupChat']);
		});
	});

	it('withholds the deployment when the credential carries no Entra IDs', async () => {
		agentRepository.findByIdAndProjectId.mockResolvedValue(agentWith([]));
		credentialsService.findAllCredentialIdsForProject.mockResolvedValue([
			mock({ id: CREDENTIAL_ID, type: 'microsoftEntraServicePrincipalApi' }),
		]);
		credentialsHelper.getDecrypted.mockResolvedValue({ clientId: '', tenantId: '' });

		const state = await service.getSetupState(
			user,
			{
				projectId: PROJECT_ID,
				agentId: AGENT_ID,
			},
			CREDENTIAL_ID,
		);

		// The portal would fetch the template and be told the credential is
		// incomplete, which reads as an n8n outage.
		expect(state.deployToAzureUrl).toBeNull();
	});

	it('refuses to build a package on a credential the caller may not use', async () => {
		connectTeamsCredential();
		// Present in the project, but not shared with this user.
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);

		await expect(
			service.buildPackage(user, { projectId: PROJECT_ID, agentId: AGENT_ID }, CREDENTIAL_ID),
		).rejects.toThrow(/Add the credential/);
	});

	it('hides the bot ID of a credential the caller may not use', async () => {
		connectTeamsCredential();
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([]);

		const state = await service.getSetupState(
			user,
			{ projectId: PROJECT_ID, agentId: AGENT_ID },
			CREDENTIAL_ID,
		);

		// The client ID is credential content, and the deploy link would serve
		// it plus the tenant ID to an unauthenticated fetch.
		expect(state.botId).toBeNull();
		expect(state.deployToAzureUrl).toBeNull();
	});

	describe('buildArmTemplate', () => {
		const validToken = () =>
			new URL(
				armTemplateService.buildTemplateUrl(PROJECT_ID, AGENT_ID, CREDENTIAL_ID),
			).searchParams.get('token') ?? '';

		it('rejects a request without a usable token', async () => {
			connectTeamsCredential();

			await expect(
				service.buildArmTemplate({
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
					credentialId: CREDENTIAL_ID,
					token: 'nope',
				}),
			).rejects.toThrow(/expired/);
		});

		it('does not read the agent at all when the token is bad', async () => {
			await expect(
				service.buildArmTemplate({
					projectId: PROJECT_ID,
					agentId: AGENT_ID,
					credentialId: CREDENTIAL_ID,
					token: 'nope',
				}),
			).rejects.toThrow();

			expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
		});

		it('returns a template carrying the credential values for a valid token', async () => {
			connectTeamsCredential();

			const template = await service.buildArmTemplate({
				projectId: PROJECT_ID,
				agentId: AGENT_ID,
				credentialId: CREDENTIAL_ID,
				token: validToken(),
			});

			const parameters = template.parameters as Record<string, { defaultValue: unknown }>;
			expect(parameters.msaAppId.defaultValue).toBe(CLIENT_ID);
			expect(parameters.msaAppTenantId.defaultValue).toBe(TENANT_ID);
			expect(parameters.messagingEndpoint.defaultValue).toBe(
				'https://n8n.example.com/rest/projects/project-1/agents/v2/agent-1/webhooks/teams',
			);
		});

		it('never puts the client secret in the template', async () => {
			connectTeamsCredential();

			const template = await service.buildArmTemplate({
				projectId: PROJECT_ID,
				agentId: AGENT_ID,
				credentialId: CREDENTIAL_ID,
				token: validToken(),
			});

			expect(JSON.stringify(template)).not.toContain('super-secret');
		});
	});
});
