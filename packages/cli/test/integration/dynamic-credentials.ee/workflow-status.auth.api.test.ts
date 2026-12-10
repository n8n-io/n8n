import type { MockInstance } from 'vitest';
import { LicenseState } from '@n8n/backend-common';
import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	linkUserToProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import type { CredentialsEntity, User } from '@n8n/db';
import {
	GLOBAL_OWNER_ROLE,
	WorkflowRepository,
	SharedWorkflowRepository,
	WorkflowEntity,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';
import { Cipher, InstanceSettings } from 'n8n-core';
import nock from 'nock';
import { v4 as uuid } from 'uuid';
import { CHAT_TRIGGER_NODE_TYPE, NodeConnectionTypes, type INode } from 'n8n-workflow';

import * as utils from '../shared/utils';
import { SYSTEM_RESOLVER_ID } from '@/modules/dynamic-credentials.ee/constants';
import { DynamicCredentialUserEntryStorage } from '@/modules/dynamic-credentials.ee/credential-resolvers/storage/dynamic-credential-user-entry-storage';
import { DynamicCredentialResolverService } from '@/modules/dynamic-credentials.ee/services/credential-resolver.service';
import { N8nResolverSeeder } from '@/modules/dynamic-credentials.ee/services/n8n-resolver-seeder.service';
import { Telemetry } from '@/telemetry';
import { createCredentials } from '../shared/db/credentials';
import { DynamicCredentialsConfig } from '@/modules/dynamic-credentials.ee/dynamic-credentials.config';

import { createChatUser, createMember, createUser } from '../shared/db/users';
import { credentialsEndpoints } from '@test-integration/endpoint-groups/credentials';

mockInstance(Telemetry);

const licenseMock = mock<LicenseState>();
licenseMock.isLicensed.mockReturnValue(true);
Container.set(LicenseState, licenseMock);

process.env.N8N_ENV_FEAT_DYNAMIC_CREDENTIALS = 'true';

const testServer = utils.setupTestServer({
	endpointGroups: [credentialsEndpoints],
	enabledFeatures: ['feat:externalSecrets'],
	modules: ['dynamic-credentials'],
});

mockInstance(DynamicCredentialsConfig, {
	corsOrigin: 'https://app.example.com',
	corsAllowCredentials: false,
	endpointAuthToken: 'static-test-token',
});

const setupWorkflow = async () => {
	const owner = await createUser({ role: GLOBAL_OWNER_ROLE });
	const resolverService = Container.get(DynamicCredentialResolverService);

	const resolver = await resolverService.create({
		name: 'Test Resolver',
		type: 'credential-resolver.oauth2-1.0',
		config: {
			metadataUri: 'https://auth.example.com/.well-known/openid-configuration',
			clientId: 'test-client-id',
			clientSecret: 'test-client-secret',
			validation: 'oauth2-introspection',
		},
		user: owner,
	});

	const personalProject = await getPersonalProject(owner);

	const savedCredential = await createCredentials(
		{
			name: 'Test Dynamic Credential',
			type: 'OAuth2',
			data: '',
			isResolvable: true,
			resolverId: resolver.id,
		},
		personalProject,
	);

	const node: INode = {
		id: uuid(),
		name: 'Test Node',
		type: 'n8n-nodes-base.httpRequest',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: {
			oAuth2Api: {
				id: savedCredential.id,
				name: savedCredential.name,
			},
		},
	};

	const workflow = new WorkflowEntity();
	workflow.name = 'Test Workflow';
	workflow.nodes = [node];
	workflow.active = true;
	workflow.versionId = uuid();
	workflow.connections = {};

	const workflowRepository = Container.get(WorkflowRepository);
	const savedWorkflow = await workflowRepository.save(workflow);

	await Container.get(SharedWorkflowRepository).save({
		workflow: savedWorkflow,
		user: owner,
		project: personalProject,
		role: 'workflow:owner',
	});

	return { savedWorkflow, savedCredential, owner };
};

describe('Workflow Status API', () => {
	let savedWorkflow: WorkflowEntity;
	let savedCredential: CredentialsEntity;
	let owner: User;
	let unrelatedMember: User;
	let isLeaderSpy: MockInstance;

	beforeAll(async () => {
		// Force leader role so N8nResolverSeeder.seed() runs (not no-op for followers).
		isLeaderSpy = vi
			.spyOn(Container.get(InstanceSettings), 'isLeader', 'get')
			.mockReturnValue(true);

		// Mock OAuth metadata endpoint for resolver validation
		nock.cleanAll();
		nock('https://auth.example.com')
			.persist()
			.get('/.well-known/openid-configuration')
			.reply(200, {
				issuer: 'https://auth.example.com',
				introspection_endpoint: 'https://auth.example.com/oauth/introspect',
				introspection_endpoint_auth_methods_supported: [
					'client_secret_basic',
					'client_secret_post',
				],
			});

		// Mock OAuth introspection endpoint for identity validation
		nock('https://auth.example.com')
			.persist()
			.post('/oauth/introspect')
			.reply(200, {
				active: true,
				sub: 'user-123',
				exp: Math.floor(Date.now() / 1000) + 3600,
			});

		await testDb.truncate([
			'DynamicCredentialUserEntry',
			'User',
			'SharedWorkflow',
			'WorkflowEntity',
			'CredentialsEntity',
			'DynamicCredentialResolver',
		]);

		// Re-seed the system credential resolver, which the dynamic-credentials proxy
		// references for any workflow without an explicit `credentialResolverId`.
		await Container.get(N8nResolverSeeder).seed();

		({ savedWorkflow, savedCredential, owner } = await setupWorkflow());

		// A second regular member with no relationship to the owner's workflow:
		// not the owner, no project membership, no sharing.
		unrelatedMember = await createUser();
	});

	afterAll(async () => {
		nock.cleanAll();
		isLeaderSpy.mockRestore();
		await testDb.terminate();
		testServer.httpServer.close();
	});

	describe('GET /workflows/:workflowId/execution-status', () => {
		describe('when a static auth token is provided', () => {
			it('should return the execution status of a workflow', async () => {
				const response = await testServer.authlessAgent
					.get(`/workflows/${savedWorkflow.id}/execution-status`)
					.set('Authorization', 'Bearer test-token')
					.set('X-Authorization', 'Bearer static-test-token')
					.expect(200);

				expect(response.body.data).toMatchObject({
					workflowId: savedWorkflow.id,
					readyToExecute: expect.any(Boolean),
					credentials: expect.arrayContaining([
						expect.objectContaining({
							credentialId: savedCredential.id,
							credentialName: savedCredential.name,
							credentialType: savedCredential.type,
							credentialStatus: expect.any(String),
						}),
					]),
				});
			});

			it('should return 401 if the static auth token is invalid', async () => {
				await testServer.authlessAgent
					.get(`/workflows/${savedWorkflow.id}/execution-status`)
					.set('Authorization', 'Bearer test-token')
					.set('X-Authorization', 'Bearer invalid-token')
					.expect(401);
			});

			it('should return 401 if the static auth token is missing', async () => {
				await testServer.authlessAgent
					.get(`/workflows/${savedWorkflow.id}/execution-status`)
					.set('Authorization', 'Bearer test-token')
					.expect(401);
			});

			it('should return 401 if the static auth token is empty', async () => {
				await testServer.authlessAgent
					.get(`/workflows/${savedWorkflow.id}/execution-status`)
					.set('Authorization', 'Bearer test-token')
					.set('X-Authorization', 'Bearer ')
					.expect(401);
			});
		});

		it('should return 401 if the authorization header is missing', async () => {
			await testServer.authlessAgent
				.get(`/workflows/${savedWorkflow.id}/execution-status`)
				.set('X-Authorization', 'Bearer static-test-token')
				.expect(401);
		});

		describe('when a user is authenticated via cookie', () => {
			it('should allow access without static auth token', async () => {
				const response = await testServer
					.authAgentFor(owner)
					.get(`/workflows/${savedWorkflow.id}/execution-status`)
					.set('Authorization', 'Bearer test-token')
					// Note: NO X-Authorization header provided
					.expect(200);

				expect(response.body.data).toMatchObject({
					workflowId: savedWorkflow.id,
					readyToExecute: expect.any(Boolean),
					credentials: expect.arrayContaining([
						expect.objectContaining({
							credentialId: savedCredential.id,
							credentialName: savedCredential.name,
							credentialType: savedCredential.type,
							credentialStatus: expect.any(String),
						}),
					]),
				});
			});

			it('should allow access even with invalid static token if cookie auth succeeds', async () => {
				const response = await testServer
					.authAgentFor(owner)
					.get(`/workflows/${savedWorkflow.id}/execution-status`)
					.set('Authorization', 'Bearer test-token')
					.set('X-Authorization', 'Bearer invalid-static-token') // Invalid token
					.expect(200);

				expect(response.body.data).toMatchObject({
					workflowId: savedWorkflow.id,
					readyToExecute: expect.any(Boolean),
					credentials: expect.arrayContaining([
						expect.objectContaining({
							credentialId: savedCredential.id,
							credentialName: savedCredential.name,
							credentialType: savedCredential.type,
							credentialStatus: expect.any(String),
						}),
					]),
				});
			});

			describe("when an unrelated authenticated member targets another user's workflow", () => {
				it('should not expose the credentials of a workflow the member cannot access', async () => {
					const response = await testServer
						.authAgentFor(unrelatedMember)
						.get(`/workflows/${savedWorkflow.id}/execution-status`)
						.set('Authorization', 'Bearer test-token');

					expect([403, 404]).toContain(response.status);
					expect(response.body?.data).toBeUndefined();
				});
			});

			// Regression coverage for IAM-1972: Chat Hub fetches execution status with
			// `authSource=cookie` so users can connect end-user credentials before chatting.
			// Chat users (`project:chatUser`) hold `workflow:execute-chat` without `workflow:read`.
			describe('when a published Chat Hub workflow uses an end-user MCP OAuth2 credential (IAM-1972)', () => {
				let fullAccessMember: User;
				let chatUser: User;
				let mcpEndUserCredential: CredentialsEntity;
				let draftOnlyCredential: CredentialsEntity;
				let publishedChatWorkflow: WorkflowEntity;
				let publishedChatWorkflowWithDraftEdits: WorkflowEntity;
				let unpublishedChatWorkflow: WorkflowEntity;
				let publishedNonChatWorkflow: WorkflowEntity;
				let publishedUnavailableChatWorkflow: WorkflowEntity;
				let archivedChatWorkflow: WorkflowEntity;
				let otherProjectChatWorkflow: WorkflowEntity;

				beforeAll(async () => {
					const teamProject = await createTeamProject('Chat Hub Team Project', owner);
					const otherTeamProject = await createTeamProject('Other Chat Hub Team Project', owner);

					fullAccessMember = await createMember();
					await linkUserToProject(fullAccessMember, teamProject, 'project:admin');

					chatUser = await createChatUser();
					await linkUserToProject(chatUser, teamProject, 'project:chatUser');

					mcpEndUserCredential = await createCredentials(
						{
							name: 'MCP End-User OAuth2',
							type: 'mcpOAuth2Api',
							data: '',
							isResolvable: true,
							resolverId: null,
						},
						teamProject,
					);

					draftOnlyCredential = await createCredentials(
						{
							name: 'Draft-Only MCP End-User OAuth2',
							type: 'mcpOAuth2Api',
							data: '',
							isResolvable: true,
							resolverId: null,
						},
						teamProject,
					);

					const buildChatWorkflowNodes = (): INode[] => [
						{
							id: uuid(),
							name: 'When chat message received',
							type: CHAT_TRIGGER_NODE_TYPE,
							typeVersion: 1.4,
							position: [0, 0],
							parameters: {
								availableInChat: true,
								options: {
									responseMode: 'streaming',
								},
							},
						},
						{
							id: uuid(),
							name: 'AI Agent',
							type: '@n8n/n8n-nodes-langchain.agent',
							typeVersion: 3,
							position: [260, 0],
							parameters: {},
						},
						{
							id: uuid(),
							name: 'MCP Client',
							type: '@n8n/n8n-nodes-langchain.mcpClientTool',
							typeVersion: 1,
							position: [260, 220],
							parameters: {
								authentication: 'mcpOAuth2Api',
							},
							credentials: {
								mcpOAuth2Api: {
									id: mcpEndUserCredential.id,
									name: mcpEndUserCredential.name,
								},
							},
						},
					];

					const chatWorkflowConnections = {
						'When chat message received': {
							main: [[{ node: 'AI Agent', type: NodeConnectionTypes.Main, index: 0 }]],
						},
						'MCP Client': {
							ai_tool: [[{ node: 'AI Agent', type: NodeConnectionTypes.AiTool, index: 0 }]],
						},
					};

					publishedChatWorkflow = await createActiveWorkflow(
						{
							name: 'Published Chat Hub Agent',
							nodes: buildChatWorkflowNodes(),
							connections: chatWorkflowConnections,
						},
						teamProject,
					);

					publishedChatWorkflowWithDraftEdits = await createActiveWorkflow(
						{
							name: 'Published Chat Hub Agent With Draft Edits',
							nodes: buildChatWorkflowNodes(),
							connections: chatWorkflowConnections,
						},
						teamProject,
					);
					// Add an unpublished draft node with a second credential without publishing.
					await Container.get(WorkflowRepository).update(
						{ id: publishedChatWorkflowWithDraftEdits.id },
						{
							nodes: [
								...buildChatWorkflowNodes(),
								{
									id: uuid(),
									name: 'Draft MCP Client',
									type: '@n8n/n8n-nodes-langchain.mcpClientTool',
									typeVersion: 1,
									position: [520, 220],
									parameters: {
										authentication: 'mcpOAuth2Api',
									},
									credentials: {
										mcpOAuth2Api: {
											id: draftOnlyCredential.id,
											name: draftOnlyCredential.name,
										},
									},
								},
							],
						},
					);

					unpublishedChatWorkflow = await createWorkflow(
						{
							name: 'Unpublished Chat Hub Agent',
							active: false,
							nodes: buildChatWorkflowNodes(),
							connections: chatWorkflowConnections,
						},
						teamProject,
					);

					publishedNonChatWorkflow = await createActiveWorkflow(
						{
							name: 'Published Non-Chat Workflow',
							nodes: [
								{
									id: uuid(),
									name: 'HTTP Request',
									type: 'n8n-nodes-base.httpRequest',
									typeVersion: 1,
									position: [0, 0],
									parameters: {},
									credentials: {
										mcpOAuth2Api: {
											id: mcpEndUserCredential.id,
											name: mcpEndUserCredential.name,
										},
									},
								},
							],
							connections: {},
						},
						teamProject,
					);

					publishedUnavailableChatWorkflow = await createActiveWorkflow(
						{
							name: 'Published Chat Workflow Not Available In Chat',
							nodes: buildChatWorkflowNodes().map((node) =>
								node.type === CHAT_TRIGGER_NODE_TYPE
									? { ...node, parameters: { ...node.parameters, availableInChat: false } }
									: node,
							),
							connections: chatWorkflowConnections,
						},
						teamProject,
					);

					archivedChatWorkflow = await createActiveWorkflow(
						{
							name: 'Archived Chat Hub Agent',
							nodes: buildChatWorkflowNodes(),
							connections: chatWorkflowConnections,
						},
						teamProject,
					);
					await Container.get(WorkflowRepository).update(
						{ id: archivedChatWorkflow.id },
						{ isArchived: true },
					);

					otherProjectChatWorkflow = await createActiveWorkflow(
						{
							name: 'Other Project Chat Hub Agent',
							nodes: buildChatWorkflowNodes(),
							connections: chatWorkflowConnections,
						},
						otherTeamProject,
					);
				});

				it('should return end-user credential status for a full-access project member', async () => {
					const response = await testServer
						.authAgentFor(fullAccessMember)
						.get(`/workflows/${publishedChatWorkflow.id}/execution-status`)
						.query({ authSource: 'cookie' });

					expect(response.status).toBe(200);
					expect(response.body.data).toMatchObject({
						workflowId: publishedChatWorkflow.id,
						readyToExecute: false,
						credentials: [
							expect.objectContaining({
								credentialId: mcpEndUserCredential.id,
								credentialName: mcpEndUserCredential.name,
								credentialType: 'mcpOAuth2Api',
								credentialStatus: 'missing',
								authorizationUrl: expect.stringContaining(
									`/credentials/${mcpEndUserCredential.id}/authorize?resolverId=${encodeURIComponent(SYSTEM_RESOLVER_ID)}`,
								),
								revokeUrl: expect.stringContaining(
									`/credentials/${mcpEndUserCredential.id}/revoke?resolverId=${encodeURIComponent(SYSTEM_RESOLVER_ID)}`,
								),
							}),
						],
					});
				});

				it('should return end-user credential status for a Chat user with workflow:execute-chat access', async () => {
					const response = await testServer
						.authAgentFor(chatUser)
						.get(`/workflows/${publishedChatWorkflow.id}/execution-status`)
						.query({ authSource: 'cookie' });

					expect(response.status).toBe(200);
					expect(response.body.data).toMatchObject({
						workflowId: publishedChatWorkflow.id,
						readyToExecute: false,
						credentials: [
							expect.objectContaining({
								credentialId: mcpEndUserCredential.id,
								credentialName: mcpEndUserCredential.name,
								credentialType: 'mcpOAuth2Api',
								credentialStatus: 'missing',
								authorizationUrl: expect.stringContaining(
									`/credentials/${mcpEndUserCredential.id}/authorize?resolverId=${encodeURIComponent(SYSTEM_RESOLVER_ID)}`,
								),
								revokeUrl: expect.stringContaining(
									`/credentials/${mcpEndUserCredential.id}/revoke?resolverId=${encodeURIComponent(SYSTEM_RESOLVER_ID)}`,
								),
							}),
						],
					});
				});

				it('should not expose unpublished draft workflows to a Chat user', async () => {
					const response = await testServer
						.authAgentFor(chatUser)
						.get(`/workflows/${unpublishedChatWorkflow.id}/execution-status`)
						.query({ authSource: 'cookie' });

					expect(response.status).toBe(404);
					expect(response.body?.data).toBeUndefined();
				});

				it('should keep default behavior for workflow:read users on unpublished draft workflows', async () => {
					const response = await testServer
						.authAgentFor(fullAccessMember)
						.get(`/workflows/${unpublishedChatWorkflow.id}/execution-status`)
						.query({ authSource: 'cookie' });

					expect(response.status).toBe(200);
					expect(response.body.data.credentials).toEqual([
						expect.objectContaining({ credentialId: mcpEndUserCredential.id }),
					]);
				});

				it('should inspect only activeVersion nodes for a Chat user while keeping draft nodes for workflow:read users', async () => {
					const chatResponse = await testServer
						.authAgentFor(chatUser)
						.get(`/workflows/${publishedChatWorkflowWithDraftEdits.id}/execution-status`)
						.query({ authSource: 'cookie' });

					expect(chatResponse.status).toBe(200);
					expect(chatResponse.body.data.credentials).toHaveLength(1);
					expect(chatResponse.body.data.credentials).toEqual([
						expect.objectContaining({ credentialId: mcpEndUserCredential.id }),
					]);

					const fullAccessResponse = await testServer
						.authAgentFor(fullAccessMember)
						.get(`/workflows/${publishedChatWorkflowWithDraftEdits.id}/execution-status`)
						.query({ authSource: 'cookie' });

					expect(fullAccessResponse.status).toBe(200);
					expect(fullAccessResponse.body.data.credentials).toHaveLength(2);
					expect(fullAccessResponse.body.data.credentials).toEqual(
						expect.arrayContaining([
							expect.objectContaining({ credentialId: mcpEndUserCredential.id }),
							expect.objectContaining({ credentialId: draftOnlyCredential.id }),
						]),
					);
				});

				it('should not expose published non-chat workflows in the same project to a Chat user', async () => {
					const chatResponse = await testServer
						.authAgentFor(chatUser)
						.get(`/workflows/${publishedNonChatWorkflow.id}/execution-status`)
						.query({ authSource: 'cookie' });

					expect(chatResponse.status).toBe(404);
					expect(chatResponse.body?.data).toBeUndefined();

					const fullAccessResponse = await testServer
						.authAgentFor(fullAccessMember)
						.get(`/workflows/${publishedNonChatWorkflow.id}/execution-status`)
						.query({ authSource: 'cookie' });

					expect(fullAccessResponse.status).toBe(200);
					expect(fullAccessResponse.body.data.credentials).toEqual([
						expect.objectContaining({ credentialId: mcpEndUserCredential.id }),
					]);
				});

				it('should report configured and readyToExecute once the Chat user connects their own end-user credential', async () => {
					const storage = Container.get(DynamicCredentialUserEntryStorage);
					const encrypted = await Container.get(Cipher).encryptV2({
						oauthTokenData: { access_token: 'chat-user-mcp-token' },
					});

					await storage.setCredentialData(
						mcpEndUserCredential.id,
						chatUser.id,
						SYSTEM_RESOLVER_ID,
						encrypted,
						{},
					);

					try {
						const chatResponse = await testServer
							.authAgentFor(chatUser)
							.get(`/workflows/${publishedChatWorkflow.id}/execution-status`)
							.query({ authSource: 'cookie' });

						expect(chatResponse.status).toBe(200);
						expect(chatResponse.body.data).toMatchObject({
							workflowId: publishedChatWorkflow.id,
							readyToExecute: true,
							credentials: [
								expect.objectContaining({
									credentialId: mcpEndUserCredential.id,
									credentialStatus: 'configured',
								}),
							],
						});

						// Another user in the same project still sees their own unconnected status.
						const fullAccessResponse = await testServer
							.authAgentFor(fullAccessMember)
							.get(`/workflows/${publishedChatWorkflow.id}/execution-status`)
							.query({ authSource: 'cookie' });

						expect(fullAccessResponse.status).toBe(200);
						expect(fullAccessResponse.body.data).toMatchObject({
							workflowId: publishedChatWorkflow.id,
							readyToExecute: false,
							credentials: [
								expect.objectContaining({
									credentialId: mcpEndUserCredential.id,
									credentialStatus: 'missing',
								}),
							],
						});
					} finally {
						await storage.deleteCredentialData(
							mcpEndUserCredential.id,
							chatUser.id,
							SYSTEM_RESOLVER_ID,
							{},
						);
					}
				});

				it('should not expose chat workflows with availableInChat=false, archived workflows, or workflows in other projects to a Chat user', async () => {
					for (const workflow of [
						publishedUnavailableChatWorkflow,
						archivedChatWorkflow,
						otherProjectChatWorkflow,
					]) {
						const chatResponse = await testServer
							.authAgentFor(chatUser)
							.get(`/workflows/${workflow.id}/execution-status`)
							.query({ authSource: 'cookie' });

						expect(chatResponse.status).toBe(404);
						expect(chatResponse.body?.data).toBeUndefined();
					}

					const ownerResponse = await testServer
						.authAgentFor(owner)
						.get(`/workflows/${otherProjectChatWorkflow.id}/execution-status`)
						.query({ authSource: 'cookie' });

					expect(ownerResponse.status).toBe(200);
					expect(ownerResponse.body.data.credentials).toEqual([
						expect.objectContaining({ credentialId: mcpEndUserCredential.id }),
					]);
				});
			});
		});
	});
});
