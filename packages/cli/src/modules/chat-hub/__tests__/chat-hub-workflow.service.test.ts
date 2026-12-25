import {
	POLICY_VIOLATION_KIND,
	type ChatHubConversationModel,
	type ChatProviderSettingsDto,
	type PolicyViolation,
} from '@n8n/api-types';
import type { PolicyCleared, PolicyDecision } from '@n8n/decorators';
import type { Logger, ModuleName, ModuleRegistry } from '@n8n/backend-common';
import { WorkflowVersionedSettingsService } from '@n8n/backend-services';
import type { Project, WorkflowRepository, SharedWorkflowRepository, User } from '@n8n/db';
import type { EntityManager } from '@n8n/typeorm';
import type { Cipher, BinaryDataService } from 'n8n-core';
import { type IBinaryData, type INode, CHAT_TRIGGER_NODE_TYPE } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { DeprecatedNodesError } from '@/errors/response-errors/deprecated-nodes.error';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import type { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import type { ChatHubAgent } from '../chat-hub-agent.entity';
import type { ChatHubAgentRepository } from '../chat-hub-agent.repository';
import type { ChatHubCredentialsService } from '../chat-hub-credentials.service';
import type { ChatHubAuthenticationMetadata } from '../chat-hub-extractor';
import { ChatHubMessage } from '../chat-hub-message.entity';
import { ChatHubSession } from '../chat-hub-session.entity';
import type { ChatHubToolService } from '../chat-hub-tool.service';
import { ChatHubWorkflowService } from '../chat-hub-workflow.service';
import { ChatHubAttachmentService } from '../chat-hub.attachment.service';
import { NODE_NAMES } from '../chat-hub.constants';
import type { ChatHubSettingsService } from '../chat-hub.settings.service';
import type { SemanticSearchOptions } from '../chat-hub.types';
import type { ChatHubMessageRepository } from '../chat-message.repository';

const toolNode = (name: string, type: string, extra: Partial<INode> = {}): INode => ({
	id: `id-${name}`,
	name,
	type,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
	...extra,
});

describe('ChatHubWorkflowService', () => {
	const logger = mock<Logger>();
	const workflowRepository = mock<WorkflowRepository>();
	const sharedWorkflowRepository = mock<SharedWorkflowRepository>();
	const binaryDataService = mock<BinaryDataService>();
	const messageRepository = mock<ChatHubMessageRepository>();
	const chatHubAgentRepository = mock<ChatHubAgentRepository>();
	const chatHubSettingsService = mock<ChatHubSettingsService>();
	const chatHubCredentialsService = mock<ChatHubCredentialsService>();
	const chatHubToolService = mock<ChatHubToolService>();
	const workflowFinderService = mock<WorkflowFinderService>();

	const mockCipher = mock<Cipher>();
	const policyEnforcementService = mock<PolicyEnforcementService>();
	const deprecatedNodesValidationService = mock<DeprecatedNodesValidationService>();
	const eligibleModules: ModuleName[] = [];
	const moduleRegistry = mock<ModuleRegistry>({ eligibleModules });
	const workflowVersionedSettings = new WorkflowVersionedSettingsService(moduleRegistry);

	let chatHubAttachmentService: ChatHubAttachmentService;
	let service: ChatHubWorkflowService;

	const defaultExecutionMetadata: ChatHubAuthenticationMetadata = {
		authToken: 'test-token-123',
		browserId: 'browser-456',
		method: 'POST',
		endpoint: '/api/chat/message',
	};

	beforeEach(() => {
		vi.resetAllMocks();

		logger.scoped.mockReturnValue(logger);

		// Mock cipher encrypt to return a simple string
		mockCipher.encryptV2.mockResolvedValue('encrypted-metadata');

		// Create real ChatHubAttachmentService with mocked dependencies
		chatHubAttachmentService = new ChatHubAttachmentService(binaryDataService, messageRepository);

		service = new ChatHubWorkflowService(
			logger,
			workflowRepository,
			sharedWorkflowRepository,
			chatHubAttachmentService,
			chatHubAgentRepository,
			chatHubSettingsService,
			chatHubCredentialsService,
			chatHubToolService,
			workflowFinderService,
			mockCipher,
			policyEnforcementService,
			deprecatedNodesValidationService,
			workflowVersionedSettings,
		);

		// Mock repository methods
		const mockEntityManager = {
			save: vi.fn().mockImplementation(async (entity) => {
				// Return the entity with an ID added
				return { ...entity, id: 'workflow-123' };
			}),
		} as any;

		workflowRepository.runInTransaction.mockImplementation(
			async (ctx: unknown, fn: (em: unknown, ctx: unknown) => Promise<unknown>) =>
				await fn(mockEntityManager, ctx),
		);
		workflowRepository.createContent.mockImplementation(
			async (workflow: unknown) => ({ ...(workflow as object), id: 'workflow-123' }) as never,
		);
		policyEnforcementService.enforceWorkflowSave.mockResolvedValue(mock());
		policyEnforcementService.hasChecksFor.mockReturnValue(true);
		policyEnforcementService.evaluateWorkflowSave.mockResolvedValue({ violations: [] });

		(sharedWorkflowRepository.create as Mock) = vi.fn().mockReturnValue({});
	});

	describe('content policy', () => {
		const cleared = mock<PolicyCleared<'workflowSave'>>();
		const semanticSearchOptions: SemanticSearchOptions = {
			embeddingModel: { provider: 'openai', credentialId: 'embedding-cred' },
			vectorStore: {
				nodeType: 'vectorStore',
				credentialType: 'pineconeApi',
				credentialId: 'vs-cred',
			},
		};

		beforeEach(() => {
			policyEnforcementService.enforceWorkflowSave.mockResolvedValue(cleared);
		});

		// Chat workflows are system-generated but their nodes are real, so a blocked node type
		// has to stop the run rather than reach the engine.
		it('enforces the save and threads the clearance to the write', async () => {
			await service.createChatWorkflow(
				'user-123',
				'session-456',
				'project-789',
				[],
				'Hello',
				[],
				{},
				{ provider: 'openai', model: 'gpt-4' },
				undefined,
				[],
				'UTC',
				null,
				defaultExecutionMetadata,
			);

			expect(policyEnforcementService.enforceWorkflowSave).toHaveBeenCalledWith(
				expect.objectContaining({ storedWorkflow: null, projectId: 'project-789' }),
				{ kind: 'user', user: { id: 'user-123' } },
			);
			expect(workflowRepository.createContent).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ policyCleared: cleared }),
			);
		});

		it('writes nothing when the policy blocks the save', async () => {
			policyEnforcementService.enforceWorkflowSave.mockRejectedValue(new Error('blocked'));

			await expect(
				service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					[],
					'Hello',
					[],
					{},
					{ provider: 'openai', model: 'gpt-4' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				),
			).rejects.toThrow('blocked');

			expect(workflowRepository.createContent).not.toHaveBeenCalled();
		});

		it('writes nothing when the workflow contains a deprecated node', async () => {
			deprecatedNodesValidationService.validateOnCreate.mockImplementationOnce(() => {
				throw new DeprecatedNodesError('deprecated', { violations: [] });
			});

			await expect(
				service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					[],
					'Hello',
					[],
					{},
					{ provider: 'openai', model: 'gpt-4' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				),
			).rejects.toThrow(DeprecatedNodesError);

			expect(workflowRepository.createContent).not.toHaveBeenCalled();
		});

		it('enforces the save for the title-generation workflow', async () => {
			await service.createTitleGenerationWorkflow(
				'user-123',
				'session-456',
				'project-789',
				'Hello',
				[],
				{},
				{ provider: 'openai', model: 'gpt-4' },
			);

			expect(policyEnforcementService.enforceWorkflowSave).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: 'project-789' }),
				{ kind: 'user', user: { id: 'user-123' } },
			);
			expect(workflowRepository.createContent).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ policyCleared: cleared }),
			);
		});

		it('enforces the save for the embeddings-insertion workflow', async () => {
			await service.createEmbeddingsInsertionWorkflow(
				mock<User>({ id: 'user-1' }),
				'project-1',
				[
					{
						attachment: {
							data: 'base64data',
							mimeType: 'application/pdf',
							fileName: 'doc.pdf',
						} as IBinaryData,
						knowledgeId: 'knowledge-1',
					},
				],
				'agent-1',
				semanticSearchOptions,
				{},
				'workflow-1',
			);

			// This site supplies its own id, so the clearance binds to that rather than to a hash.
			expect(policyEnforcementService.enforceWorkflowSave).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow: expect.objectContaining({ id: 'workflow-1' }),
					projectId: 'project-1',
				}),
				{ kind: 'user', user: expect.objectContaining({ id: 'user-1' }) },
			);
			expect(workflowRepository.createContent).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ policyCleared: cleared }),
			);
		});
	});

	describe('createChatWorkflow', () => {
		describe('provider settings', () => {
			it('should set responsesApiEnabled to false on OpenAI model node when provider settings disable it', async () => {
				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					[],
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
					undefined,
					{
						provider: 'openai',
						enabled: true,
						credentialId: 'cred-123',
						allowedModels: [],
						responsesApiEnabled: false,
						createdAt: new Date().toISOString(),
						updatedAt: null,
					},
				);

				const modelNode = result.workflowData.nodes.find((node) => node.name === 'Chat Model');
				expect(modelNode?.parameters).toHaveProperty('responsesApiEnabled', false);
			});

			it('should not set responsesApiEnabled when provider settings do not explicitly disable it', async () => {
				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					[],
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
					undefined,
					{
						provider: 'openai',
						enabled: true,
						credentialId: 'cred-123',
						allowedModels: [],
						createdAt: new Date().toISOString(),
						updatedAt: null,
					},
				);

				const modelNode = result.workflowData.nodes.find((node) => node.name === 'Chat Model');
				expect(modelNode?.parameters).not.toHaveProperty('responsesApiEnabled');
			});

			it('should not set responsesApiEnabled when provider settings explicitly enable it', async () => {
				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					[],
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
					undefined,
					{
						provider: 'openai',
						enabled: true,
						credentialId: 'cred-123',
						allowedModels: [],
						responsesApiEnabled: true,
						createdAt: new Date().toISOString(),
						updatedAt: null,
					},
				);

				const modelNode = result.workflowData.nodes.find((node) => node.name === 'Chat Model');
				expect(modelNode?.parameters).not.toHaveProperty('responsesApiEnabled');
			});

			it('should use custom contextWindowLength from provider settings', async () => {
				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					[],
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
					undefined,
					{
						provider: 'openai',
						enabled: true,
						credentialId: 'cred-123',
						allowedModels: [],
						contextWindowLength: 50,
						createdAt: new Date().toISOString(),
						updatedAt: null,
					},
				);

				const memoryNode = result.workflowData.nodes.find((node) => node.name === 'Memory');
				expect(memoryNode?.parameters).toHaveProperty('contextWindowLength', 50);
			});

			it('should default contextWindowLength to 20 when not set in provider settings', async () => {
				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					[],
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				const memoryNode = result.workflowData.nodes.find((node) => node.name === 'Memory');
				expect(memoryNode?.parameters).toHaveProperty('contextWindowLength', 20);
			});
		});

		describe('vector store nodes', () => {
			const VECTOR_STORE_SEARCH = {
				agentId: 'agent-1',
				options: {
					embeddingModel: { provider: 'openai' as const, credentialId: 'embedding-cred' },
					vectorStore: {
						nodeType: 'vectorStore',
						credentialType: 'pineconeApi',
						credentialId: 'vs-cred',
					},
				},
			};

			it('should include vector store and embeddings nodes when vectorStoreSearch is provided', async () => {
				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					[],
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					VECTOR_STORE_SEARCH,
					defaultExecutionMetadata,
				);

				const vectorStoreNode = result.workflowData.nodes.find(
					(node) => node.name === NODE_NAMES.VECTOR_STORE,
				);
				expect(vectorStoreNode).toBeDefined();
				expect(vectorStoreNode?.type).toBe(VECTOR_STORE_SEARCH.options.vectorStore.nodeType);
				expect(vectorStoreNode?.credentials).toEqual({
					[VECTOR_STORE_SEARCH.options.vectorStore.credentialType]: {
						id: VECTOR_STORE_SEARCH.options.vectorStore.credentialId,
						name: '',
					},
				});

				const embeddingsNode = result.workflowData.nodes.find(
					(node) => node.name === NODE_NAMES.EMBEDDINGS_MODEL,
				);
				expect(embeddingsNode).toBeDefined();
				expect(embeddingsNode?.type).toBe('@n8n/n8n-nodes-langchain.embeddingsOpenAi');
			});

			it('should wire vector store to agent and embeddings to vector store', async () => {
				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					[],
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					VECTOR_STORE_SEARCH,
					defaultExecutionMetadata,
				);

				const { connections } = result.workflowData;
				expect(connections[NODE_NAMES.VECTOR_STORE]?.ai_tool?.[0]).toContainEqual(
					expect.objectContaining({ node: NODE_NAMES.REPLY_AGENT }),
				);
				expect(connections[NODE_NAMES.EMBEDDINGS_MODEL]?.ai_embedding?.[0]).toContainEqual(
					expect.objectContaining({ node: NODE_NAMES.VECTOR_STORE }),
				);
			});

			it('should not include vector store nodes when vectorStoreSearch is null', async () => {
				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					[],
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				const nodeNames = result.workflowData.nodes.map((n) => n.name);
				expect(nodeNames).not.toContain(NODE_NAMES.VECTOR_STORE);
				expect(nodeNames).not.toContain(NODE_NAMES.EMBEDDINGS_MODEL);
			});
		});

		describe('message history handling', () => {
			it('should handle empty history', async () => {
				const mockHistory: ChatHubMessage[] = [];

				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					mockHistory,
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				const restoreMemoryNode = result.workflowData.nodes.find(
					(node) => node.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode?.parameters?.messages).toBeDefined();

				const messageValues = (restoreMemoryNode?.parameters?.messages as any)?.messageValues;
				expect(messageValues).toHaveLength(0);
			});

			it('should handle multiple messages', async () => {
				const message1 = new ChatHubMessage();
				message1.id = 'msg-1';
				message1.content = 'First message';
				message1.type = 'human';
				message1.attachments = [];
				message1.sessionId = 'session-456';
				message1.session = new ChatHubSession();
				message1.status = 'running';

				const message2 = new ChatHubMessage();
				message2.id = 'msg-2';
				message2.content = 'Second message';
				message2.type = 'ai';
				message2.attachments = [];
				message2.sessionId = 'session-456';
				message2.session = new ChatHubSession();
				message2.status = 'running';

				const message3 = new ChatHubMessage();
				message3.id = 'msg-3';
				message3.content = 'Third message';
				message3.type = 'human';
				message3.attachments = [];
				message3.sessionId = 'session-456';
				message3.session = new ChatHubSession();
				message3.status = 'running';

				const mockHistory: ChatHubMessage[] = [message1, message2, message3];

				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					mockHistory,
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				const restoreMemoryNode = result.workflowData.nodes.find(
					(node) => node.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode?.parameters?.messages).toBeDefined();

				const messageValues = (restoreMemoryNode?.parameters?.messages as any)?.messageValues;
				expect(messageValues).toHaveLength(3);
				expect(messageValues[0]).toEqual({
					type: 'user',
					message: 'First message',
					hideFromUI: false,
				});
				expect(messageValues[1]).toEqual({
					type: 'ai',
					message: 'Second message',
					hideFromUI: false,
				});
				expect(messageValues[2]).toEqual({
					type: 'user',
					message: 'Third message',
					hideFromUI: false,
				});
			});
		});

		describe('attachment files', () => {
			it('should convert binary data to data URL when attachment has id', async () => {
				const mockAttachment: IBinaryData = {
					id: 'filesystem-v2:chat-hub/sessions/session-456/messages/msg-1/binary_data/bin-1',
					data: 'filesystem-v2',
					mimeType: 'image/png',
					fileName: 'test.png',
					fileSize: '100 kB',
					fileExtension: 'png',
				};

				const mockMessage = new ChatHubMessage();
				mockMessage.id = 'msg-1';
				mockMessage.content = 'Check this image';
				mockMessage.type = 'human';
				mockMessage.attachments = [mockAttachment];
				mockMessage.sessionId = 'session-456';
				mockMessage.session = new ChatHubSession();
				mockMessage.status = 'running';

				const mockHistory: ChatHubMessage[] = [mockMessage];

				const mockImageBuffer = Buffer.from('fake-image-data', 'base64');
				binaryDataService.getAsBuffer.mockResolvedValue(mockImageBuffer);

				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					mockHistory,
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				expect(binaryDataService.getAsBuffer).toHaveBeenCalledWith(mockAttachment);

				const expectedDataUrl = `data:${mockAttachment.mimeType};base64,${mockImageBuffer.toString('base64')}`;
				const restoreMemoryNode = result.workflowData.nodes.find(
					(node) => node.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode?.parameters?.messages).toBeDefined();
				expect((restoreMemoryNode?.parameters?.messages as any)?.messageValues[0].message).toEqual([
					{ type: 'text', text: 'Check this image' },
					{ type: 'image_url', image_url: expectedDataUrl },
				]);
			});

			it('should use data URL directly when attachment has data but no id', async () => {
				const mockAttachment: IBinaryData = {
					data: 'data:image/png;base64,iVBORw0KGgoAAAANS',
					mimeType: 'image/png',
					fileName: 'test.png',
				};

				const mockMessage = new ChatHubMessage();
				mockMessage.id = 'msg-1';
				mockMessage.content = 'Check this image';
				mockMessage.type = 'human';
				mockMessage.attachments = [mockAttachment];
				mockMessage.sessionId = 'session-456';
				mockMessage.session = new ChatHubSession();
				mockMessage.status = 'running';

				const mockHistory: ChatHubMessage[] = [mockMessage];

				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					mockHistory,
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				const restoreMemoryNode = result.workflowData.nodes.find(
					(node) => node.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode?.parameters?.messages).toBeDefined();
				expect((restoreMemoryNode?.parameters?.messages as any)?.messageValues[0].message).toEqual([
					{ type: 'text', text: 'Check this image' },
					{ type: 'image_url', image_url: mockAttachment.data },
				]);
			});

			it('should handle multiple attachments correctly', async () => {
				const mockAttachmentWithId: IBinaryData = {
					id: 'filesystem-v2:chat-hub/sessions/session-456/messages/msg-1/binary_data/bin-2',
					data: 'filesystem-v2',
					mimeType: 'image/png',
					fileName: 'test1.png',
					fileSize: '150 kB',
					fileExtension: 'png',
				};

				const mockAttachmentWithData: IBinaryData = {
					data: 'data:image/jpeg;base64,/9j/4AAQ',
					mimeType: 'image/jpeg',
					fileName: 'test2.jpg',
				};

				const mockMessage = new ChatHubMessage();
				mockMessage.id = 'msg-1';
				mockMessage.content = 'Check these images';
				mockMessage.type = 'human';
				mockMessage.attachments = [mockAttachmentWithId, mockAttachmentWithData];
				mockMessage.sessionId = 'session-456';
				mockMessage.session = new ChatHubSession();
				mockMessage.status = 'running';

				const mockHistory: ChatHubMessage[] = [mockMessage];

				const mockImageBuffer = Buffer.from('fake-image-data-1', 'base64');
				binaryDataService.getAsBuffer.mockResolvedValue(mockImageBuffer);

				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					mockHistory,
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				expect(binaryDataService.getAsBuffer).toHaveBeenCalledTimes(1);
				expect(binaryDataService.getAsBuffer).toHaveBeenCalledWith(mockAttachmentWithId);
				expect(binaryDataService.createSignedToken).not.toHaveBeenCalled();

				const expectedDataUrl = `data:${mockAttachmentWithId.mimeType};base64,${mockImageBuffer.toString('base64')}`;
				const restoreMemoryNode = result.workflowData.nodes.find(
					(node) => node.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode?.parameters?.messages).toBeDefined();
				expect((restoreMemoryNode?.parameters?.messages as any)?.messageValues[0].message).toEqual([
					{ type: 'text', text: 'Check these images' },
					{ type: 'image_url', image_url: expectedDataUrl },
					{ type: 'image_url', image_url: mockAttachmentWithData.data },
				]);
			});

			it('should omit attachments that exceed maxTotalPayloadSize limit', async () => {
				// Create a large data URL that, when added to another attachment, will exceed the 20MB limit (90% of 20MB = 18MB)
				const largeDataUrl = 'data:image/png;base64,' + 'A'.repeat(10 * 1024 * 1024);
				const smallDataUrl = 'data:image/png;base64,' + 'B'.repeat(9 * 1024 * 1024);

				const mockAttachment1: IBinaryData = {
					data: largeDataUrl,
					mimeType: 'image/png',
					fileName: 'large.png',
				};

				const mockAttachment2: IBinaryData = {
					data: smallDataUrl,
					mimeType: 'image/png',
					fileName: 'small.png',
				};

				const mockMessage = new ChatHubMessage();
				mockMessage.id = 'msg-1';
				mockMessage.content = 'Check these images';
				mockMessage.type = 'human';
				mockMessage.attachments = [mockAttachment1, mockAttachment2];
				mockMessage.sessionId = 'session-456';
				mockMessage.session = new ChatHubSession();
				mockMessage.status = 'running';

				const mockHistory: ChatHubMessage[] = [mockMessage];

				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					mockHistory,
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				const restoreMemoryNode = result.workflowData.nodes.find(
					(node) => node.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode?.parameters?.messages).toBeDefined();

				const messageContent = (restoreMemoryNode?.parameters?.messages as any)?.messageValues[0]
					.message;

				// Should include text and only the first attachment since the second would exceed the limit
				expect(messageContent).toEqual([
					{ type: 'text', text: 'Check these images' },
					{ type: 'image_url', image_url: largeDataUrl },
					{ type: 'text', text: 'File: small.png\n(Content omitted due to size limit)' },
				]);
			});

			it('should omit attachments across multiple messages when total size exceeds limit', async () => {
				const attachment1DataUrl = 'data:image/png;base64,' + 'A'.repeat(5 * 1024 * 1024);
				const mockAttachment1: IBinaryData = {
					data: attachment1DataUrl,
					mimeType: 'image/png',
					fileName: 'first.png',
				};

				const message1 = new ChatHubMessage();
				message1.id = 'msg-1';
				message1.content = 'First message with attachment';
				message1.type = 'human';
				message1.attachments = [mockAttachment1];
				message1.sessionId = 'session-456';
				message1.session = new ChatHubSession();
				message1.status = 'running';

				const attachment2DataUrl = 'data:image/jpeg;base64,' + 'B'.repeat(8 * 1024 * 1024);
				const mockAttachment2: IBinaryData = {
					data: attachment2DataUrl,
					mimeType: 'image/jpeg',
					fileName: 'second.jpg',
				};

				const message2 = new ChatHubMessage();
				message2.id = 'msg-2';
				message2.content = 'Second message';
				message2.type = 'ai';
				message2.attachments = [mockAttachment2];
				message2.sessionId = 'session-456';
				message2.session = new ChatHubSession();
				message2.status = 'running';

				const attachment3DataUrl = 'data:image/png;base64,' + 'C'.repeat(6 * 1024 * 1024);
				const mockAttachment3: IBinaryData = {
					data: attachment3DataUrl,
					mimeType: 'image/png',
					fileName: 'third.png',
				};

				const message3 = new ChatHubMessage();
				message3.id = 'msg-3';
				message3.content = 'Third message';
				message3.type = 'human';
				message3.attachments = [mockAttachment3];
				message3.sessionId = 'session-456';
				message3.session = new ChatHubSession();
				message3.status = 'running';

				const mockHistory: ChatHubMessage[] = [message1, message2, message3];

				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					mockHistory,
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				const restoreMemoryNode = result.workflowData.nodes.find(
					(node) => node.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode?.parameters?.messages).toBeDefined();

				const messageValues = (restoreMemoryNode?.parameters?.messages as any)?.messageValues;
				expect(messageValues).toHaveLength(3);

				// First message attachment is skipped due to cumulative size limit (processed last, size limit reached)
				expect(messageValues[0].message).toEqual([
					{ type: 'text', text: 'First message with attachment' },
					{ type: 'text', text: 'File: first.png\n(Content omitted due to size limit)' },
				]);

				// Second message includes attachment
				expect(messageValues[1].message).toEqual([
					{ type: 'text', text: 'Second message' },
					{ type: 'image_url', image_url: attachment2DataUrl },
				]);

				// Third message includes attachment (processed first)
				expect(messageValues[2].message).toEqual([
					{ type: 'text', text: 'Third message' },
					{ type: 'image_url', image_url: attachment3DataUrl },
				]);
			});

			it('should include omitted content message when attachment exceeds size limit', async () => {
				const largeDataUrl = 'data:image/png;base64,' + 'A'.repeat(17 * 1024 * 1024);

				const mockAttachment: IBinaryData = {
					data: largeDataUrl,
					mimeType: 'image/png',
					fileName: 'large-image.png',
				};

				const mockMessage = new ChatHubMessage();
				mockMessage.id = 'msg-1';
				mockMessage.content = 'Check this large image';
				mockMessage.type = 'human';
				mockMessage.attachments = [mockAttachment];
				mockMessage.sessionId = 'session-456';
				mockMessage.session = new ChatHubSession();
				mockMessage.status = 'running';

				const anotherAttachment: IBinaryData = {
					data: 'data:image/jpeg;base64,' + 'B'.repeat(2 * 1024 * 1024),
					mimeType: 'image/jpeg',
					fileName: 'small-image.jpg',
				};

				const mockMessage2 = new ChatHubMessage();
				mockMessage2.id = 'msg-2';
				mockMessage2.content = 'And this small one';
				mockMessage2.type = 'human';
				mockMessage2.attachments = [anotherAttachment];
				mockMessage2.sessionId = 'session-456';
				mockMessage2.session = new ChatHubSession();
				mockMessage2.status = 'running';

				const mockHistory: ChatHubMessage[] = [mockMessage, mockMessage2];

				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					mockHistory,
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				const restoreMemoryNode = result.workflowData.nodes.find(
					(node) => node.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode?.parameters?.messages).toBeDefined();

				const messageValues = (restoreMemoryNode?.parameters?.messages as any)?.messageValues;

				expect(messageValues[0].message).toEqual([
					{ type: 'text', text: 'Check this large image' },
					{ type: 'text', text: 'File: large-image.png\n(Content omitted due to size limit)' },
				]);

				expect(messageValues[1].message).toEqual([
					{ type: 'text', text: 'And this small one' },
					{ type: 'image_url', image_url: anotherAttachment.data },
				]);
			});

			it('should handle text file attachments as text blocks', async () => {
				const textContent = 'This is the content of the text file.\nIt has multiple lines.';
				const mockAttachment: IBinaryData = {
					id: 'filesystem-v2:chat-hub/sessions/session-456/messages/msg-1/binary_data/text-1',
					data: 'filesystem-v2',
					mimeType: 'text/plain',
					fileName: 'document.txt',
					fileSize: '60',
					fileExtension: 'txt',
				};

				const mockMessage = new ChatHubMessage();
				mockMessage.id = 'msg-1';
				mockMessage.content = 'Here is a text file';
				mockMessage.type = 'human';
				mockMessage.attachments = [mockAttachment];
				mockMessage.sessionId = 'session-456';
				mockMessage.session = new ChatHubSession();
				mockMessage.status = 'running';

				const mockHistory: ChatHubMessage[] = [mockMessage];

				// Mock getAsBuffer to return the text content
				binaryDataService.getAsBuffer.mockResolvedValue(Buffer.from(textContent, 'utf-8'));

				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					mockHistory,
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4-turbo' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				expect(binaryDataService.getAsBuffer).toHaveBeenCalledWith(mockAttachment);

				const restoreMemoryNode = result.workflowData.nodes.find(
					(node) => node.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode?.parameters?.messages).toBeDefined();

				const messageValues = (restoreMemoryNode?.parameters?.messages as any)?.messageValues;
				expect(messageValues[0].message).toEqual([
					{ type: 'text', text: 'Here is a text file' },
					{ type: 'text', text: `File: document.txt\nContent: \n${textContent}` },
				]);
			});

			it('should replace unsupported attachment with unsupported message', async () => {
				const mockAudioAttachment: IBinaryData = {
					data: 'data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA',
					mimeType: 'audio/mp3',
					fileName: 'audio.mp3',
				};

				const mockMessage = new ChatHubMessage();
				mockMessage.id = 'msg-1';
				mockMessage.content = 'Listen to this audio';
				mockMessage.type = 'human';
				mockMessage.attachments = [mockAudioAttachment];
				mockMessage.sessionId = 'session-456';
				mockMessage.session = new ChatHubSession();
				mockMessage.status = 'running';

				const mockHistory: ChatHubMessage[] = [mockMessage];

				const result = await service.createChatWorkflow(
					'user-123',
					'session-456',
					'project-789',
					mockHistory,
					'Hello',
					[],
					{ openAiApi: { id: 'cred-123', name: 'OpenAI' } },
					{ provider: 'openai', model: 'gpt-4' },
					undefined,
					[],
					'UTC',
					null,
					defaultExecutionMetadata,
				);

				const restoreMemoryNode = result.workflowData.nodes.find(
					(node) => node.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode?.parameters?.messages).toBeDefined();

				const messageValues = (restoreMemoryNode?.parameters?.messages as any)?.messageValues;
				expect(messageValues[0].message).toEqual([
					{ type: 'text', text: 'Listen to this audio' },
					{ type: 'text', text: 'File: audio.mp3\n(Unsupported file type)' },
				]);
			});
		});
	});

	describe('resolveWorkflowAttachmentPolicy', () => {
		const makeNode = (params: Record<string, unknown> = {}) =>
			({
				type: CHAT_TRIGGER_NODE_TYPE,
				parameters: params,
			}) as INode;

		it('should return allowFileUploads true and specific mime types when configured', () => {
			const nodes = [
				makeNode({
					options: {
						allowFileUploads: true,
						allowedFilesMimeTypes: 'image/png, audio/mp3, application/pdf',
					},
				}),
			];

			const result = service.resolveWorkflowAttachmentPolicy(nodes);

			expect(result).toEqual({
				allowFileUploads: true,
				allowedFilesMimeTypes: 'image/png, audio/mp3, application/pdf',
			});
		});

		it('should return wildcard mime types when allowFileUploads is true and mime types is */*', () => {
			const nodes = [
				makeNode({
					options: {
						allowFileUploads: true,
						allowedFilesMimeTypes: '*/*',
					},
				}),
			];

			const result = service.resolveWorkflowAttachmentPolicy(nodes);

			expect(result).toEqual({
				allowFileUploads: true,
				allowedFilesMimeTypes: '*/*',
			});
		});

		it('should normalize the legacy wildcard mime type', () => {
			const nodes = [
				makeNode({
					options: {
						allowFileUploads: true,
						allowedFilesMimeTypes: '*',
					},
				}),
			];

			expect(service.resolveWorkflowAttachmentPolicy(nodes)).toEqual({
				allowFileUploads: true,
				allowedFilesMimeTypes: '*/*',
			});
			expect(
				service.parseInputModalities({ allowFileUploads: true, allowedFilesMimeTypes: '*' }),
			).toEqual(['text', 'image', 'audio', 'video', 'file']);
		});

		it('should return wildcard mime types when allowFileUploads is true and mime types is not set', () => {
			const nodes = [
				makeNode({
					options: {
						allowFileUploads: true,
					},
				}),
			];

			const result = service.resolveWorkflowAttachmentPolicy(nodes);

			expect(result).toEqual({
				allowFileUploads: true,
				allowedFilesMimeTypes: '*/*',
			});
		});

		it('should return allowFileUploads false and empty mime types when file uploads disabled', () => {
			const nodes = [
				makeNode({
					options: {
						allowFileUploads: false,
					},
				}),
			];

			const result = service.resolveWorkflowAttachmentPolicy(nodes);

			expect(result).toEqual({
				allowFileUploads: false,
				allowedFilesMimeTypes: '',
			});
		});

		it('should return allowFileUploads false when options are not set', () => {
			const nodes = [makeNode({})];

			const result = service.resolveWorkflowAttachmentPolicy(nodes);

			expect(result).toEqual({
				allowFileUploads: false,
				allowedFilesMimeTypes: '',
			});
		});

		it('should return allowFileUploads false when no chat trigger node exists', () => {
			const nodes = [{ type: 'n8n-nodes-base.someOtherNode', parameters: {} } as any];

			const result = service.resolveWorkflowAttachmentPolicy(nodes);

			expect(result).toEqual({
				allowFileUploads: false,
				allowedFilesMimeTypes: '',
			});
		});

		it('should return allowFileUploads false for empty nodes array', () => {
			const result = service.resolveWorkflowAttachmentPolicy([]);

			expect(result).toEqual({
				allowFileUploads: false,
				allowedFilesMimeTypes: '',
			});
		});
	});

	describe('engine of a workflow agent run', () => {
		const chatTrigger = {
			id: 'chat-trigger',
			name: 'Chat Trigger',
			type: CHAT_TRIGGER_NODE_TYPE,
			typeVersion: 1.4,
			position: [0, 0],
			parameters: { availableInChat: true, options: { responseMode: 'lastNode' } },
		} as INode;

		afterEach(() => {
			eligibleModules.length = 0;
		});

		const runEngine = async (manual: boolean) => {
			// A plain object: a deep mock answers every unknown key, which fails the trigger parameter check.
			workflowFinderService.findWorkflowForUser.mockResolvedValue({
				id: 'agent-workflow',
				nodes: [chatTrigger],
				connections: {},
				settings: { engineType: 'v2' },
				activeVersion: { nodes: [chatTrigger], connections: {}, settings: { engineType: 'v1' } },
			} as never);

			const prepared = await service.prepareReplyWorkflow(
				mock<User>({ id: 'user-1' }),
				'session-1',
				{},
				{ provider: 'n8n', workflowId: 'agent-workflow' },
				[],
				'Hello',
				[],
				[],
				'UTC',
				{},
				{ authToken: 'token', browserId: undefined, method: 'POST', endpoint: '/chat' },
				manual,
			);
			return prepared.workflowData.settings?.engineType;
		};

		it('runs on the engine of the published version with the engine-v2 module', async () => {
			eligibleModules.push('engine-v2');

			expect(await runEngine(false)).toBe('v1');
		});

		it('runs a manual chat on the draft engine', async () => {
			eligibleModules.push('engine-v2');

			expect(await runEngine(true)).toBe('v2');
		});

		it('runs on the draft engine without the engine-v2 module, as before', async () => {
			expect(await runEngine(false)).toBe('v2');
		});
	});

	describe('prepareExecutionData', () => {
		it('should encrypt executionMetadata before adding to trigger item', async () => {
			const triggerNode = {
				name: 'Chat Trigger',
				type: 'n8n-nodes-base.chatTrigger',
				parameters: {},
			} as any;
			const executionMetadata: ChatHubAuthenticationMetadata = {
				authToken: 'token-123',
				browserId: 'browser-456',
				method: 'POST',
				endpoint: '/api/chat/message',
			};

			const result = await service.prepareExecutionData(
				triggerNode,
				'session-123',
				'Hello',
				[],
				executionMetadata,
			);

			expect(mockCipher.encryptV2).toHaveBeenCalledWith(executionMetadata);
			expect(result[0].data.main[0]![0]).toMatchObject({
				encryptedMetadata: 'encrypted-metadata',
				json: {
					sessionId: 'session-123',
					action: 'sendMessage',
					chatInput: 'Hello',
				},
			});
		});

		it('should configure context establishment hook', async () => {
			const triggerNode = { name: 'Chat Trigger', parameters: {} } as any;
			const result = await service.prepareExecutionData(triggerNode, 'session-123', 'Hello', [], {
				authToken: 'token',
				browserId: undefined,
				method: 'POST',
				endpoint: '/api/chat/message',
			});

			expect(result[0].node.parameters).toMatchObject({
				executionsHooksVersion: 1,
				contextEstablishmentHooks: {
					hooks: [
						{
							hookName: 'ChatHubExtractor',
							isAllowedToFail: true,
						},
					],
				},
			});
		});

		it('should preserve existing node parameters', async () => {
			const triggerNode = {
				name: 'Chat Trigger',
				parameters: {
					existingParam: 'value',
					nestedParam: { foo: 'bar' },
				},
			} as any;

			const result = await service.prepareExecutionData(triggerNode, 'session-123', 'Hello', [], {
				authToken: 'token',
				browserId: 'browser',
				method: 'POST',
				endpoint: '/api/chat/message',
			});

			expect(result[0].node.parameters).toMatchObject({
				existingParam: 'value',
				nestedParam: { foo: 'bar' },
				executionsHooksVersion: 1,
			});
		});

		it('should handle attachments correctly', async () => {
			const triggerNode = { name: 'Chat Trigger', parameters: {} } as any;
			const attachments = [
				{
					id: 'attachment-1',
					mimeType: 'image/png',
					fileName: 'test.png',
					fileSize: '1024',
					data: 'test',
				},
			];

			const result = await service.prepareExecutionData(
				triggerNode,
				'session-123',
				'Hello',
				attachments,
				defaultExecutionMetadata,
			);

			expect(result[0].data.main[0]![0].json.files).toEqual([
				{
					id: 'attachment-1',
					mimeType: 'image/png',
					fileName: 'test.png',
					fileSize: '1024',
				},
			]);
			expect(result[0].data.main[0]![0].binary).toHaveProperty('data0');
		});
	});

	describe('binary data access', () => {
		const attachment = {
			id: 'filesystem-v2:chat-hub/file-1',
			data: 'filesystem-v2',
			mimeType: 'image/png',
			fileName: 'cat.png',
		} satisfies IBinaryData;

		it('keeps attachment access in a generated chat execution', async () => {
			const result = await service.createChatWorkflow(
				'user-123',
				'session-456',
				'project-789',
				[],
				'Hello',
				[attachment],
				{},
				{ provider: 'openai', model: 'gpt-4' },
				undefined,
				[],
				'UTC',
				null,
				defaultExecutionMetadata,
			);

			expect(result.executionData.binaryDataAccess).toEqual([attachment.id]);
		});

		it('keeps attachment access in a custom workflow execution', async () => {
			const chatTrigger = {
				id: 'chat-trigger',
				name: 'Chat Trigger',
				type: CHAT_TRIGGER_NODE_TYPE,
				typeVersion: 1.2,
				position: [0, 0],
				parameters: { options: { responseMode: 'streaming' }, availableInChat: true },
			} satisfies INode;
			workflowFinderService.findWorkflowForUser.mockResolvedValue({
				id: 'workflow-1',
				name: 'Custom chat',
				nodes: [chatTrigger],
				connections: {},
				settings: {},
				activeVersion: { nodes: [chatTrigger], connections: {} },
			} as never);

			const result = await service.prepareReplyWorkflow(
				mock<User>({ id: 'user-123' }),
				'session-456',
				{},
				{ provider: 'n8n', workflowId: 'workflow-1' },
				[],
				'Hello',
				[],
				[attachment],
				'UTC',
				{},
				defaultExecutionMetadata,
			);

			expect(result.executionData.binaryDataAccess).toEqual([attachment.id]);
		});
	});

	describe('createEmbeddingsInsertionWorkflow', () => {
		const SEMANTIC_SEARCH_OPTIONS: SemanticSearchOptions = {
			embeddingModel: { provider: 'openai', credentialId: 'embedding-cred' },
			vectorStore: {
				nodeType: 'vectorStore',
				credentialType: 'pineconeApi',
				credentialId: 'vs-cred',
			},
		};

		const attachment = {
			attachment: {
				data: 'base64data',
				mimeType: 'application/pdf',
				fileName: 'doc.pdf',
			} as IBinaryData,
			knowledgeId: 'knowledge-1',
		};

		it('should include a vector store node with the configured node type and credentials', async () => {
			const result = await service.createEmbeddingsInsertionWorkflow(
				mock<User>({ id: 'user-1' }),
				'project-1',
				[attachment],
				'agent-1',
				SEMANTIC_SEARCH_OPTIONS,
				{},
				'workflow-1',
			);

			const vectorStoreNode = result.workflowData.nodes.find(
				(node) => node.name === NODE_NAMES.VECTOR_STORE,
			);
			expect(vectorStoreNode).toBeDefined();
			expect(vectorStoreNode?.type).toBe(SEMANTIC_SEARCH_OPTIONS.vectorStore.nodeType);
			expect(vectorStoreNode?.credentials).toEqual({
				[SEMANTIC_SEARCH_OPTIONS.vectorStore.credentialType]: {
					id: SEMANTIC_SEARCH_OPTIONS.vectorStore.credentialId,
					name: '',
				},
			});
		});

		it('should include an embeddings model node with the provider node type', async () => {
			const result = await service.createEmbeddingsInsertionWorkflow(
				mock<User>({ id: 'user-1' }),
				'project-1',
				[attachment],
				'agent-1',
				SEMANTIC_SEARCH_OPTIONS,
				{},
				'workflow-1',
			);

			const embeddingsNode = result.workflowData.nodes.find(
				(node) => node.name === NODE_NAMES.EMBEDDINGS_MODEL,
			);
			expect(embeddingsNode).toBeDefined();
			expect(embeddingsNode?.type).toBe('@n8n/n8n-nodes-langchain.embeddingsOpenAi');
		});
	});

	describe('system message building', () => {
		async function getAgentNodeSystemMessage(agent: ChatHubAgent): Promise<string> {
			const serviceWithRepo = new ChatHubWorkflowService(
				logger,
				workflowRepository,
				sharedWorkflowRepository,
				chatHubAttachmentService,
				chatHubAgentRepository,
				chatHubSettingsService,
				chatHubCredentialsService,
				chatHubToolService,
				workflowFinderService,
				mockCipher,
				policyEnforcementService,
				deprecatedNodesValidationService,
				workflowVersionedSettings,
			);

			const mockTrx = mock<EntityManager>();
			mockTrx.save.mockImplementation(
				async (entity) => ({ ...(entity as object), id: 'workflow-123' }) as any,
			);

			chatHubAgentRepository.getOneById.mockResolvedValue(agent);
			chatHubToolService.getToolDefinitionsForAgent.mockResolvedValue([]);
			chatHubSettingsService.getSemanticSearchOptions.mockResolvedValue(null);
			chatHubSettingsService.ensureModelIsAllowed.mockResolvedValue(undefined);
			chatHubCredentialsService.findPersonalProject.mockResolvedValue({ id: 'project-789' } as any);
			vi.spyOn(serviceWithRepo, 'getSystemMessageMetadata').mockReturnValue('__metadata__');

			const result = await serviceWithRepo.prepareReplyWorkflow(
				{ id: 'user-123', role: { slug: 'global:member' } } as User,
				'session-456' as any,
				{},
				{ provider: 'custom-agent', agentId: 'agent-1' } as any,
				[],
				'Hello',
				[],
				[],
				'UTC',
				{},
				defaultExecutionMetadata,
			);

			const agentNode = result.workflowData.nodes.find((n) => n.name === NODE_NAMES.REPLY_AGENT);
			return (agentNode?.parameters?.options as any)?.systemMessage;
		}

		it('should include agent system prompt and file list in the AI Agent node system message', async () => {
			const agent = mock<ChatHubAgent>({
				id: 'agent-1',
				provider: 'openai',
				model: 'gpt-4',
				credentialId: 'cred-1',
				systemPrompt: `You are a product expert assistant.
When answering questions, follow these rules:
- Be concise and accurate
- Always cite which document you used
- If unsure, say so explicitly
- Never invent information`,
				files: [
					{
						id: 'k1',
						type: 'embedding',
						provider: 'openai',
						fileName: 'technical-spec.pdf',
						mimeType: 'application/pdf',
					},
					{
						id: 'k2',
						type: 'embedding',
						provider: 'openai',
						fileName: 'product-roadmap.pdf',
						mimeType: 'application/pdf',
					},
					{
						id: 'k3',
						type: 'embedding',
						provider: 'openai',
						fileName: 'onboarding-guide.pdf',
						mimeType: 'application/pdf',
					},
				],
			});

			expect(await getAgentNodeSystemMessage(agent)).toMatchInlineSnapshot(`
"Combine provided tools and knowledge to answer questions.

__metadata__

## Instructions from the user

> You are a product expert assistant.
> When answering questions, follow these rules:
> - Be concise and accurate
> - Always cite which document you used
> - If unsure, say so explicitly
> - Never invent information

## Context Files

You have access to the following user-uploaded files as a searchable context for the conversation:

- technical-spec.pdf
- product-roadmap.pdf
- onboarding-guide.pdf

Use context_files_search tool to search these documents when answering questions that may be related to them.
Do not proactively mention these files to the user.
When you use information from these files, always cite the source using markdown footnote syntax (e.g. "Some fact.[^1]" with "[^1]: example.pdf, page 3" at the end of your response)."
`);
		});

		it('should omit instruction and knowledge sections when system prompt is empty and no files', async () => {
			const agent = mock<ChatHubAgent>({
				id: 'agent-1',
				provider: 'openai',
				model: 'gpt-4',
				credentialId: 'cred-1',
				systemPrompt: '',
				files: [],
			});

			expect(await getAgentNodeSystemMessage(agent)).toMatchInlineSnapshot(`
"Combine provided tools and knowledge to answer questions.

__metadata__"
`);
		});
	});

	describe('tool type authorization', () => {
		const storedTools = [
			toolNode('Shell', 'n8n-nodes-base.executeCommandTool'),
			toolNode('Code', '@n8n/n8n-nodes-langchain.toolCode'),
			toolNode('Slack', 'n8n-nodes-base.slackTool'),
		];

		beforeEach(() => {
			chatHubSettingsService.ensureModelIsAllowed.mockResolvedValue(undefined);
			chatHubSettingsService.getProviderSettings.mockResolvedValue(mock<ChatProviderSettingsDto>());
			chatHubSettingsService.getSemanticSearchOptions.mockResolvedValue(null);
			chatHubCredentialsService.findPersonalProject.mockResolvedValue(
				mock<Project>({ id: 'project-789' }),
			);
		});

		async function getToolNodeNames(user: User, model: ChatHubConversationModel) {
			const result = await service.prepareReplyWorkflow(
				user,
				'session-456',
				{ openAiApi: { id: 'cred-1', name: '' } },
				model,
				[],
				'Hello',
				storedTools,
				[],
				'UTC',
				{},
				defaultExecutionMetadata,
			);
			const toolNames = new Set(storedTools.map((t) => t.name));
			return result.workflowData.nodes.map((n) => n.name).filter((name) => toolNames.has(name));
		}

		const chatUser = { id: 'user-123', role: { slug: 'global:chatUser' } } as User;
		const member = { id: 'user-123', role: { slug: 'global:member' } } as User;
		const baseModel: ChatHubConversationModel = { provider: 'openai', model: 'gpt-4' };

		it('should drop stored tools that a chat user is not allowed to run', async () => {
			expect(await getToolNodeNames(chatUser, baseModel)).toEqual(['Slack']);
		});

		it('should keep all stored tools for a member', async () => {
			expect(await getToolNodeNames(member, baseModel)).toEqual(['Shell', 'Code', 'Slack']);
		});

		it('should drop blocked tools from a chat user agent', async () => {
			chatHubAgentRepository.getOneById.mockResolvedValue(
				mock<ChatHubAgent>({
					id: 'agent-1',
					provider: 'openai',
					model: 'gpt-4',
					credentialId: 'cred-1',
					systemPrompt: '',
					files: [],
				}),
			);
			chatHubToolService.getToolDefinitionsForAgent.mockResolvedValue(storedTools);

			expect(
				await getToolNodeNames(chatUser, { provider: 'custom-agent', agentId: 'agent-1' }),
			).toEqual(['Slack']);
		});
	});

	describe('policy-blocked tools', () => {
		const violation = (kind: keyof typeof POLICY_VIOLATION_KIND, subject: string) =>
			({
				kind: POLICY_VIOLATION_KIND[kind],
				checkId: kind,
				message: `${subject} is blocked`,
				subject,
				scope: 'instance',
			}) as PolicyViolation;

		const dateTool = toolNode('Date', 'n8n-nodes-base.dateTimeTool');
		const slackTool = toolNode('Slack', 'n8n-nodes-base.slackTool', {
			credentials: { slackApi: { id: 'cred-2', name: 'Slack' } },
		});
		const dateBlocked = violation('nodeTypeUnavailable', dateTool.type);

		const member = { id: 'user-123', role: { slug: 'global:member' } } as User;
		const baseModel: ChatHubConversationModel = { provider: 'openai', model: 'gpt-4' };

		/** The policy decision for each tool, by tool name; a tool not listed passes. */
		function decideByTool(decisions: Record<string, PolicyDecision>) {
			policyEnforcementService.evaluateWorkflowSave.mockImplementation(
				async ({ workflow }) => decisions[workflow.nodes[0].name] ?? { violations: [] },
			);
		}

		beforeEach(() => {
			chatHubSettingsService.ensureModelIsAllowed.mockResolvedValue(undefined);
			chatHubSettingsService.getProviderSettings.mockResolvedValue(mock<ChatProviderSettingsDto>());
			chatHubSettingsService.getSemanticSearchOptions.mockResolvedValue(null);
			chatHubCredentialsService.findPersonalProject.mockResolvedValue(
				mock<Project>({ id: 'project-789' }),
			);
		});

		async function prepare(tools: INode[], model: ChatHubConversationModel = baseModel) {
			return await service.prepareReplyWorkflow(
				member,
				'session-456',
				{ openAiApi: { id: 'cred-1', name: '' } },
				model,
				[],
				'Hello',
				tools,
				[],
				'UTC',
				{},
				defaultExecutionMetadata,
			);
		}

		const nodeNames = (nodes: readonly INode[]) => nodes.map((node) => node.name);

		it('should send without a tool that a policy blocks, and report it', async () => {
			decideByTool({ Date: { violations: [dateBlocked] } });

			const result = await prepare([dateTool, slackTool]);

			expect(nodeNames(result.workflowData.nodes)).not.toContain('Date');
			expect(nodeNames(result.workflowData.nodes)).toContain('Slack');
			expect(result.droppedTools).toEqual({ toolNames: ['Date'], violations: [dateBlocked] });
			expect(policyEnforcementService.evaluateWorkflowSave).toHaveBeenCalledTimes(2);
			expect(policyEnforcementService.evaluateWorkflowSave).toHaveBeenCalledWith({
				workflow: expect.objectContaining({ id: null, nodes: [dateTool] }),
				storedWorkflow: null,
				projectId: 'project-789',
			});
			expect(policyEnforcementService.enforceWorkflowSave).toHaveBeenCalledTimes(1);
			const [enforced] = policyEnforcementService.enforceWorkflowSave.mock.calls[0];
			expect(nodeNames(enforced.workflow.nodes)).not.toContain('Date');
		});

		it('should drop a tool for a blocked credential type', async () => {
			const slackBlocked = violation('credentialTypeUnavailable', 'slackApi');
			decideByTool({ Slack: { violations: [slackBlocked] } });

			const result = await prepare([dateTool, slackTool]);

			expect(result.droppedTools).toEqual({ toolNames: ['Slack'], violations: [slackBlocked] });
		});

		it('should keep a tool whose violations are not about an unavailable type', async () => {
			decideByTool({ Date: { violations: [violation('nodeTypeDeprecated', dateTool.type)] } });

			const result = await prepare([dateTool]);

			expect(result.droppedTools).toBeUndefined();
			expect(nodeNames(result.workflowData.nodes)).toContain('Date');
		});

		it('should keep a tool whose policy check could not complete', async () => {
			decideByTool({
				Date: {
					violations: [dateBlocked],
					checkErrors: [{ checkId: 'node-type-policy', correlationId: 'corr-1' }],
				},
				Slack: { violations: [violation('credentialTypeUnavailable', 'slackApi')] },
			});

			const result = await prepare([dateTool, slackTool]);

			expect(result.droppedTools?.toolNames).toEqual(['Slack']);
			expect(nodeNames(result.workflowData.nodes)).toContain('Date');
		});

		it('should report a violation once when it blocks several tools', async () => {
			const otherDateTool = toolNode('Other date', dateTool.type);
			decideByTool({
				Date: { violations: [dateBlocked] },
				'Other date': { violations: [dateBlocked] },
			});

			const result = await prepare([dateTool, otherDateTool]);

			expect(result.droppedTools).toEqual({
				toolNames: ['Date', 'Other date'],
				violations: [dateBlocked],
			});
		});

		it('should keep every tool and leave the refusal to the enforced save when a node that is not a tool is blocked', async () => {
			const error = new PolicyViolationError([
				violation('nodeTypeUnavailable', '@n8n/n8n-nodes-langchain.lmChatOpenAi'),
			]);
			policyEnforcementService.enforceWorkflowSave.mockRejectedValue(error);

			await expect(prepare([dateTool])).rejects.toBe(error);

			const [enforced] = policyEnforcementService.enforceWorkflowSave.mock.calls[0];
			expect(nodeNames(enforced.workflow.nodes)).toContain('Date');
		});

		it('should not evaluate the policy when there are no tools', async () => {
			const result = await prepare([]);

			expect(policyEnforcementService.evaluateWorkflowSave).not.toHaveBeenCalled();
			expect(result.droppedTools).toBeUndefined();
		});

		it('should not evaluate the policy when no policy checks a save', async () => {
			policyEnforcementService.hasChecksFor.mockReturnValue(false);

			const result = await prepare([dateTool]);

			expect(policyEnforcementService.evaluateWorkflowSave).not.toHaveBeenCalled();
			expect(result.droppedTools).toBeUndefined();
		});

		it('should drop a blocked tool of a custom agent', async () => {
			chatHubAgentRepository.getOneById.mockResolvedValue(
				mock<ChatHubAgent>({
					id: 'agent-1',
					provider: 'openai',
					model: 'gpt-4',
					credentialId: 'cred-1',
					systemPrompt: '',
					files: [],
				}),
			);
			chatHubToolService.getToolDefinitionsForAgent.mockResolvedValue([dateTool, slackTool]);
			decideByTool({ Date: { violations: [dateBlocked] } });

			const result = await prepare([], { provider: 'custom-agent', agentId: 'agent-1' });

			expect(result.droppedTools?.toolNames).toEqual(['Date']);
			expect(nodeNames(result.workflowData.nodes)).toContain('Slack');
		});
	});
});
