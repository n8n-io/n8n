/* eslint-disable @typescript-eslint/naming-convention */
import type { ChatHubExecutionEnd, ChatHubStreamError } from '@n8n/api-types';
import { mockInstance, testDb, testModules, createActiveWorkflow } from '@n8n/backend-test-utils';
import { PushProxy } from '@n8n/backend-services';
import type { User, CredentialsEntity } from '@n8n/db';
import { ExecutionRepository, SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings, BinaryDataService, Cipher } from 'n8n-core';
import {
	CHAT_TRIGGER_NODE_TYPE,
	CHAT_NODE_TYPE,
	MEMORY_MANAGER_NODE_TYPE,
	createRunExecutionData,
	NodeOperationError,
	type INode,
	type IRun,
	type IWorkflowBase,
} from 'n8n-workflow';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { saveCredential } from '@test-integration/db/credentials';
import { createAdmin, createMember } from '@test-integration/db/users';
import { retryUntil } from '@test-integration/retry-until';

import { ActiveExecutions } from '../../../active-executions';
import { ChatExecutionManager } from '../../../chat/chat-execution-manager';
import { ExecutionPersistence } from '../../../executions/execution-persistence';
import { WorkflowExecutionService } from '../../../workflows/workflow-execution.service';
import { ChatHubAgentRepository } from '../chat-hub-agent.repository';
import { ChatHubExecutionWatcherService } from '../chat-hub-execution-watcher.service';
import { ChatHubWorkflowService } from '../chat-hub-workflow.service';
import { ChatHubService } from '../chat-hub.service';
import { ChatHubMessageRepository } from '../chat-message.repository';
import { ChatHubSessionRepository } from '../chat-session.repository';

mockInstance(BinaryDataService);
mockInstance(WorkflowExecutionService);
const mockPush = mockInstance(PushProxy);
mockPush.sendToUsers.mockReturnValue(undefined);
const mockCipher = mockInstance(Cipher);
mockCipher.encryptV2.mockResolvedValue('encrypted-metadata');

beforeAll(async () => {
	await testModules.loadModules(['chat-hub']);
	await testDb.init();
});

beforeEach(async () => {
	await testDb.truncate([
		'ChatHubMessage',
		'ChatHubSession',
		'ChatHubAgent',
		'ChatHubTool',
		'ExecutionEntity',
		'WorkflowEntity',
		'SharedCredentials',
		'CredentialsEntity',
	]);
});

afterAll(async () => {
	await testDb.terminate();
});

/** Makes the next prepared reply workflow report a dropped tool, as a policy would. */
function stubDroppedTools() {
	const droppedTools = { toolNames: ['My date tool'], violations: [] };
	const workflowService = Container.get(ChatHubWorkflowService);
	const prepare = workflowService.prepareReplyWorkflow.bind(workflowService);
	vi.spyOn(workflowService, 'prepareReplyWorkflow').mockImplementationOnce(async (...args) => ({
		...(await prepare(...args)),
		droppedTools,
	}));
	return droppedTools;
}

describe('chatHub', () => {
	let chatHubService: ChatHubService;
	let messagesRepository: ChatHubMessageRepository;
	let sessionsRepository: ChatHubSessionRepository;
	let agentRepository: ChatHubAgentRepository;
	let executionRepository: ExecutionRepository;
	let executionPersistence: ExecutionPersistence;
	let instanceSettings: InstanceSettings;
	let settingsRepository: SettingsRepository;

	let admin: User;
	let member: User;

	beforeAll(() => {
		chatHubService = Container.get(ChatHubService);
		messagesRepository = Container.get(ChatHubMessageRepository);
		sessionsRepository = Container.get(ChatHubSessionRepository);
		agentRepository = Container.get(ChatHubAgentRepository);
		executionRepository = Container.get(ExecutionRepository);
		executionPersistence = Container.get(ExecutionPersistence);
		instanceSettings = Container.get(InstanceSettings);
		settingsRepository = Container.get(SettingsRepository);
	});

	beforeEach(async () => {
		admin = await createAdmin();
		member = await createMember();
	});

	afterEach(async () => {
		await chatHubService.deleteAllSessions();
	});

	describe('getConversations', () => {
		it('should list empty conversations', async () => {
			const conversations = await chatHubService.getConversations(member.id, 20);
			expect(conversations).toBeDefined();
			expect(conversations.data).toHaveLength(0);
		});

		it("should list user's own conversations in expected order", async () => {
			const session1 = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session 1',
				lastMessageAt: new Date('2025-01-03T00:00:00Z'),
			});
			const session2 = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session 2',
				lastMessageAt: new Date('2025-01-02T00:00:00Z'),
			});
			const session3 = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session 3',
				lastMessageAt: new Date('2025-01-01T00:00:00Z'),
			});
			await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: admin.id,
				title: 'admin session',
				lastMessageAt: new Date('2025-01-01T00:00:00Z'),
			});

			const conversations = await chatHubService.getConversations(member.id, 20);
			expect(conversations.data).toHaveLength(3);
			expect(conversations.data[0].id).toBe(session1.id);
			expect(conversations.data[1].id).toBe(session2.id);
			expect(conversations.data[2].id).toBe(session3.id);
		});

		it('should return agentIcon for sessions with custom agents', async () => {
			const agent = await agentRepository.createAgent({
				id: crypto.randomUUID(),
				name: 'Test Agent',
				description: 'Test agent description',
				icon: { type: 'emoji', value: '🤖' },
				systemPrompt: 'You are a helpful assistant',
				ownerId: member.id,
				provider: 'openai',
				model: 'gpt-4',
				credentialId: null,
			});

			await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session with agent',
				lastMessageAt: new Date('2025-01-01T00:00:00Z'),
				provider: 'custom-agent',
				agentId: agent.id,
			});

			const conversations = await chatHubService.getConversations(member.id, 20);
			expect(conversations.data).toHaveLength(1);
			expect(conversations.data[0].agentIcon).toEqual({ type: 'emoji', value: '🤖' });
		});

		it('should return agentIcon for sessions with n8n workflow agents', async () => {
			const agentIcon = { type: 'icon', value: 'workflow' };

			// Create an active workflow with chat trigger
			const workflow = await createActiveWorkflow(
				{
					name: 'Chat Workflow',
					nodes: [
						{
							id: 'chat-trigger-1',
							name: 'Chat Trigger',
							type: CHAT_TRIGGER_NODE_TYPE,
							typeVersion: 1.4,
							position: [0, 0],
							parameters: {
								availableInChat: true,
								agentIcon,
							},
						},
					],
					connections: {},
				},
				member,
			);

			// Create a session with the workflow
			await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session with workflow',
				lastMessageAt: new Date('2025-01-01T00:00:00Z'),
				provider: 'n8n',
				workflowId: workflow.id,
			});

			const conversations = await chatHubService.getConversations(member.id, 20);
			expect(conversations.data).toHaveLength(1);
			expect(conversations.data[0].agentIcon).toEqual(agentIcon);
		});

		describe('pagination', () => {
			it('should return hasMore=false and nextCursor=null when all sessions fit in one page', async () => {
				await sessionsRepository.createChatSession({
					id: crypto.randomUUID(),
					ownerId: member.id,
					title: 'session 1',
					lastMessageAt: new Date('2025-01-01T00:00:00Z'),
				});

				const conversations = await chatHubService.getConversations(member.id, 10);

				expect(conversations.data).toHaveLength(1);
				expect(conversations.hasMore).toBe(false);
				expect(conversations.nextCursor).toBeNull();
			});

			it('should fetch next page using cursor', async () => {
				const session1 = await sessionsRepository.createChatSession({
					id: crypto.randomUUID(),
					ownerId: member.id,
					title: 'session 1',
					lastMessageAt: new Date('2025-01-05T00:00:00Z'),
				});

				const session2 = await sessionsRepository.createChatSession({
					id: crypto.randomUUID(),
					ownerId: member.id,
					title: 'session 2',
					lastMessageAt: new Date('2025-01-04T00:00:00Z'),
				});

				const session3 = await sessionsRepository.createChatSession({
					id: crypto.randomUUID(),
					ownerId: member.id,
					title: 'session 3',
					lastMessageAt: new Date('2025-01-03T00:00:00Z'),
				});

				const session4 = await sessionsRepository.createChatSession({
					id: crypto.randomUUID(),
					ownerId: member.id,
					title: 'session 4',
					lastMessageAt: new Date('2025-01-02T00:00:00Z'),
				});

				// First page
				const page1 = await chatHubService.getConversations(member.id, 2);
				expect(page1.data).toHaveLength(2);
				expect(page1.data[0].id).toBe(session1.id);
				expect(page1.data[1].id).toBe(session2.id);
				expect(page1.hasMore).toBe(true);
				expect(page1.nextCursor).toBe(session2.id);

				// Second page using cursor
				const page2 = await chatHubService.getConversations(member.id, 2, page1.nextCursor!);
				expect(page2.data).toHaveLength(2);
				expect(page2.data[0].id).toBe(session3.id);
				expect(page2.data[1].id).toBe(session4.id);
				expect(page2.hasMore).toBe(false);
				expect(page2.nextCursor).toBeNull();
			});

			it('should handle sessions with same lastMessageAt using id for ordering', async () => {
				const sameDate = new Date('2025-01-01T00:00:00Z');

				const session1 = await sessionsRepository.createChatSession({
					id: '00000000-0000-0000-0000-000000000001',
					ownerId: member.id,
					title: 'Session 1',
					lastMessageAt: sameDate,
				});

				const session2 = await sessionsRepository.createChatSession({
					id: '00000000-0000-0000-0000-000000000002',
					ownerId: member.id,
					title: 'Session 2',
					lastMessageAt: sameDate,
				});

				const session3 = await sessionsRepository.createChatSession({
					id: '00000000-0000-0000-0000-000000000003',
					ownerId: member.id,
					title: 'Session 3',
					lastMessageAt: sameDate,
				});

				// Fetch first page
				const page1 = await chatHubService.getConversations(member.id, 2);
				expect(page1.data).toHaveLength(2);
				expect(page1.data[0].id).toBe(session1.id);
				expect(page1.data[1].id).toBe(session2.id);
				expect(page1.hasMore).toBe(true);

				// Fetch second page
				const page2 = await chatHubService.getConversations(member.id, 2, page1.nextCursor!);
				expect(page2.data).toHaveLength(1);
				expect(page2.data[0].id).toBe(session3.id);
				expect(page2.hasMore).toBe(false);
			});

			it('should throw error when cursor session does not exist', async () => {
				await sessionsRepository.createChatSession({
					id: crypto.randomUUID(),
					ownerId: member.id,
					title: 'session 1',
					lastMessageAt: new Date('2025-01-01T00:00:00Z'),
				});

				const nonExistentCursor = '00000000-0000-0000-0000-000000000000';

				await expect(
					chatHubService.getConversations(member.id, 10, nonExistentCursor),
				).rejects.toThrow('Cursor session not found');
			});

			it('should throw error when cursor session belongs to different user', async () => {
				await sessionsRepository.createChatSession({
					id: crypto.randomUUID(),
					ownerId: member.id,
					title: 'Member Session',
					lastMessageAt: new Date('2025-01-02T00:00:00Z'),
				});

				const adminSession = await sessionsRepository.createChatSession({
					id: crypto.randomUUID(),
					ownerId: admin.id,
					title: 'Admin Session',
					lastMessageAt: new Date('2025-01-01T00:00:00Z'),
				});

				await expect(
					chatHubService.getConversations(member.id, 10, adminSession.id),
				).rejects.toThrow('Cursor session not found');
			});

			it('should disallow sessions without lastMessageAt', async () => {
				await expect(
					sessionsRepository.createChatSession({
						id: crypto.randomUUID(),
						ownerId: member.id,
						title: 'Session with date',
					}),
				).rejects.toThrow();
			});
		});
	});

	describe('getConversation', () => {
		it('should fail to get non-existing conversation', async () => {
			await expect(
				chatHubService.getConversation(member.id, '00000000-4040-4040-4040-000000000000'),
			).rejects.toThrow('Chat session not found');
		});

		it("should fail to get another user's conversation", async () => {
			const session = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: admin.id,
				title: 'admin session',
				lastMessageAt: new Date('2025-01-01T00:00:00Z'),
			});
			await expect(chatHubService.getConversation(member.id, session.id)).rejects.toThrow(
				'Chat session not found',
			);
		});

		it('should get conversation with no messages', async () => {
			const session = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session 1',
				lastMessageAt: new Date('2025-01-03T00:00:00Z'),
			});
			const conversation = await chatHubService.getConversation(member.id, session.id);
			expect(conversation).toBeDefined();
			expect(conversation.session.id).toBe(session.id);
			expect(conversation.conversation.messages).toEqual({});
		});

		it('should return agentIcon for conversation with custom agent', async () => {
			const agent = await agentRepository.createAgent({
				id: crypto.randomUUID(),
				name: 'Test Agent',
				description: 'Test agent description',
				icon: { type: 'emoji', value: '🤖' },
				systemPrompt: 'You are a helpful assistant',
				ownerId: member.id,
				provider: 'openai',
				model: 'gpt-4',
				credentialId: null,
			});

			const session = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session with agent',
				lastMessageAt: new Date('2025-01-01T00:00:00Z'),
				provider: 'custom-agent',
				agentId: agent.id,
			});

			const conversation = await chatHubService.getConversation(member.id, session.id);
			expect(conversation).toBeDefined();
			expect(conversation.session.agentIcon).toEqual({ type: 'emoji', value: '🤖' });
		});

		it('should return agentIcon for conversation with n8n workflow agent', async () => {
			const agentIcon = { type: 'icon', value: 'workflow' };

			// Create an active workflow with chat trigger
			const workflow = await createActiveWorkflow(
				{
					name: 'Chat Workflow',
					nodes: [
						{
							id: 'chat-trigger-1',
							name: 'Chat Trigger',
							type: CHAT_TRIGGER_NODE_TYPE,
							typeVersion: 1.4,
							position: [0, 0],
							parameters: {
								availableInChat: true,
								agentIcon,
							},
						},
					],
					connections: {},
				},
				member,
			);

			// Create a session with the workflow
			const session = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session with workflow',
				lastMessageAt: new Date('2025-01-01T00:00:00Z'),
				provider: 'n8n',
				workflowId: workflow.id,
			});

			const conversation = await chatHubService.getConversation(member.id, session.id);
			expect(conversation).toBeDefined();
			expect(conversation.session.agentIcon).toEqual(agentIcon);
		});

		it('should get conversation with messages in expected order', async () => {
			const session = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session 1',
				lastMessageAt: new Date('2025-01-03T00:00:00Z'),
			});
			const ids = [
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
			];

			await messagesRepository.createChatMessage({
				id: ids[0],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 1',
				createdAt: new Date('2025-01-03T00:00:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[1],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 2',
				previousMessageId: ids[0],
				createdAt: new Date('2025-01-03T00:05:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[2],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 3',
				previousMessageId: ids[1],
				createdAt: new Date('2025-01-03T00:10:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[3],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 4',
				previousMessageId: ids[2],
				createdAt: new Date('2025-01-03T00:15:00Z'),
			});

			const response = await chatHubService.getConversation(member.id, session.id);
			expect(response.session.id).toBe(session.id);
			expect(response).toBeDefined();

			const {
				conversation: { messages },
			} = response;

			expect(Object.keys(messages)).toHaveLength(4);
			expect(messages[ids[0]].content[0].content).toBe('message 1');
			expect(messages[ids[0]].type).toBe('human');
			expect(messages[ids[1]].content[0].content).toBe('message 2');
			expect(messages[ids[1]].type).toBe('ai');
			expect(messages[ids[2]].content[0].content).toBe('message 3');
			expect(messages[ids[2]].type).toBe('human');
			expect(messages[ids[3]].content[0].content).toBe('message 4');
			expect(messages[ids[3]].type).toBe('ai');
		});

		it('should get conversation with a edit branch', async () => {
			const ids = [
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
			];

			const session = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session 1',
				lastMessageAt: new Date('2025-01-03T00:00:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[0],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 1',
				createdAt: new Date('2025-01-03T00:00:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[1],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 2',
				previousMessageId: ids[0],
				createdAt: new Date('2025-01-03T00:05:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[2],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 3a',
				previousMessageId: ids[1],
				createdAt: new Date('2025-01-03T00:10:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[3],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 4a',
				previousMessageId: ids[2],
				createdAt: new Date('2025-01-03T00:15:00Z'),
			});
			// Edit message 3 to create a branch
			await messagesRepository.createChatMessage({
				id: ids[4],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 3b',
				previousMessageId: ids[1],
				revisionOfMessageId: ids[2],
				createdAt: new Date('2025-01-03T00:20:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[5],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 4b',
				previousMessageId: ids[4],
				createdAt: new Date('2025-01-03T00:25:00Z'),
			});

			const response = await chatHubService.getConversation(member.id, session.id);
			expect(response.session.id).toBe(session.id);
			expect(response).toBeDefined();

			const {
				conversation: { messages },
			} = response;

			expect(Object.keys(messages)).toHaveLength(6);
			expect(messages[ids[0]].content[0].content).toBe('message 1');
			expect(messages[ids[1]].content[0].content).toBe('message 2');
			expect(messages[ids[2]].content[0].content).toBe('message 3a');
			expect(messages[ids[3]].content[0].content).toBe('message 4a');
			expect(messages[ids[4]].content[0].content).toBe('message 3b');
			expect(messages[ids[5]].content[0].content).toBe('message 4b');
			expect(messages[ids[4]].previousMessageId).toBe(ids[1]);
		});

		it('should get conversation with a edit branch at first message', async () => {
			const ids = [
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
			];
			const session = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session 1',
				lastMessageAt: new Date('2025-01-03T00:00:00Z'),
			});

			await messagesRepository.createChatMessage({
				id: ids[0],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 1a',
				createdAt: new Date('2025-01-03T00:00:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[1],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 2a',
				previousMessageId: ids[0],
				createdAt: new Date('2025-01-03T00:05:00Z'),
			});
			// Edit message 1 to create a branch
			await messagesRepository.createChatMessage({
				id: ids[2],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 1b',
				revisionOfMessageId: ids[0],
				createdAt: new Date('2025-01-03T00:10:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[3],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 2b',
				previousMessageId: ids[2],
				createdAt: new Date('2025-01-03T00:15:00Z'),
			});

			const response = await chatHubService.getConversation(member.id, session.id);
			expect(response.session.id).toBe(session.id);
			expect(response).toBeDefined();

			const {
				conversation: { messages },
			} = response;

			expect(Object.keys(messages)).toHaveLength(4);
		});

		it('should get conversation with a retry branch at last message', async () => {
			const ids = [
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
			];

			const session = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session 1',
				lastMessageAt: new Date('2025-01-03T00:00:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[0],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 1',
				createdAt: new Date('2025-01-03T00:00:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[1],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 2',
				previousMessageId: ids[0],
				createdAt: new Date('2025-01-03T00:05:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[2],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 3',
				previousMessageId: ids[1],
				createdAt: new Date('2025-01-03T00:10:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[3],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 4a',
				previousMessageId: ids[2],
				createdAt: new Date('2025-01-03T00:15:00Z'),
			});
			// Retry message 4 to create a branch
			await messagesRepository.createChatMessage({
				id: ids[4],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 4b',
				previousMessageId: ids[2],
				retryOfMessageId: ids[3],
				createdAt: new Date('2025-01-03T00:20:00Z'),
			});

			const response = await chatHubService.getConversation(member.id, session.id);
			expect(response).toBeDefined();
			expect(response.session.id).toBe(session.id);

			const {
				conversation: { messages },
			} = response;

			expect(Object.keys(messages)).toHaveLength(5);
			expect(messages[ids[4]].previousMessageId).toBe(ids[2]);
			expect(messages[ids[4]].retryOfMessageId).toBe(ids[3]);
		});

		it('should get a complex conversation with multiple branches', async () => {
			// This test creates a complex conversation with multiple edits and retries to ensure
			// the conversation tree is built correctly in all cases.
			const ids = [
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
				crypto.randomUUID(),
			];

			const session = await sessionsRepository.createChatSession({
				id: crypto.randomUUID(),
				ownerId: member.id,
				title: 'session 1',
				lastMessageAt: new Date('2025-01-03T00:00:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[0],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 1',
				createdAt: new Date('2025-01-03T00:00:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[1],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 2a',
				previousMessageId: ids[0],
				createdAt: new Date('2025-01-03T00:05:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[2],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 3a',
				previousMessageId: ids[1],
				createdAt: new Date('2025-01-03T00:10:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[3],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 4a',
				previousMessageId: ids[2],
				createdAt: new Date('2025-01-03T00:15:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[4],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 3b',
				revisionOfMessageId: ids[2],
				previousMessageId: ids[1],
				createdAt: new Date('2025-01-03T00:20:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[5],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 4b',
				previousMessageId: ids[4],
				createdAt: new Date('2025-01-03T00:25:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[6],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 1b',
				revisionOfMessageId: ids[0],
				createdAt: new Date('2025-01-03T00:30:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[7],
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 2b',
				previousMessageId: ids[0],
				retryOfMessageId: ids[1],
				createdAt: new Date('2025-01-03T00:35:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: ids[8],
				sessionId: session.id,
				name: 'Nathan',
				type: 'human',
				content: 'message 3d',
				previousMessageId: ids[7],
				createdAt: new Date('2025-01-03T00:40:00Z'),
			});
			await messagesRepository.createChatMessage({
				id: crypto.randomUUID(),
				sessionId: session.id,
				name: 'ChatGPT',
				type: 'ai',
				content: 'message 4c',
				previousMessageId: ids[8],
				createdAt: new Date('2025-01-03T00:45:00Z'),
			});

			const response = await chatHubService.getConversation(member.id, session.id);
			expect(response).toBeDefined();
			expect(response.session.id).toBe(session.id);

			const {
				conversation: { messages },
			} = response;

			expect(Object.keys(messages)).toHaveLength(10);

			expect(messages[ids[7]].previousMessageId).toBe(ids[0]);
			expect(messages[ids[7]].retryOfMessageId).toBe(ids[1]);
		});
	});

	describe('sendHumanMessage', () => {
		describe('Base LLM chats', () => {
			let anthropicCredential: CredentialsEntity;

			let sessionId: string;
			let messageId: string;

			let spyExecute: MockInstance<WorkflowExecutionService['executeChatWorkflow']>;
			let finishRun = (_: IRun) => {};

			beforeEach(async () => {
				vi.spyOn(instanceSettings, 'isMultiMain', 'get').mockReturnValue(false);

				// Mock settings repository to allow anthropic provider
				vi.spyOn(settingsRepository, 'findByKey').mockResolvedValue(null);

				spyExecute = vi.mocked(Container.get(WorkflowExecutionService).executeChatWorkflow);

				vi.spyOn(Container.get(ActiveExecutions), 'getPostExecutePromise')
					// eslint-disable-next-line @typescript-eslint/promise-function-async
					.mockImplementation(() => {
						return new Promise((r) => {
							finishRun = r;
						});
					});

				// Create an Anthropic credential for testing
				anthropicCredential = await saveCredential(
					{
						name: 'Test Anthropic Credential',
						type: 'anthropicApi',
						data: { apiKey: 'test-api-key' },
					},
					{ user: member, role: 'credential:owner' },
				);

				sessionId = crypto.randomUUID();
				messageId = crypto.randomUUID();
			});

			it('should respond and persist generated response chunks sent from workflow execution', async () => {
				// First call: main message execution with stream
				spyExecute.mockImplementationOnce(async (_user, workflowData, executionData, stream) => {
					const executionId = await executionPersistence.createRecordWithoutRun({
						finished: false,
						mode: 'chat',
						status: 'running',
						workflowId: workflowData.id,
						data: executionData,
						workflowData,
					});

					setTimeout(() => stream!.write('{"type":"begin","metadata":{}}\n'));
					setTimeout(() =>
						stream!.write('{"type":"item","content":"How are you?","metadata":{}}\n'),
					);
					setTimeout(() => stream!.write('{"type":"end","metadata":{}}\n'));
					setTimeout(() => stream!.end());
					setTimeout(async () => {
						await executionRepository.updateExistingExecution(executionId, { status: 'success' });
					});
					setTimeout(() => finishRun({} as IRun));

					return { executionId };
				});

				// Second call: title generation (don't care in this test)
				spyExecute.mockRejectedValue(Error());

				await chatHubService.sendHumanMessage(
					member,
					{
						userId: member.id,
						sessionId,
						messageId,
						message: 'Test message',
						model: { provider: 'anthropic', model: 'claude-3-5-sonnet-20241022' },
						credentials: {
							anthropicApi: { id: anthropicCredential.id, name: anthropicCredential.name },
						},
						previousMessageId: null,
						attachments: [],
					},
					{
						authToken: 'authtoken',
						method: 'POST',
						endpoint: '/api/chat/message',
					},
				);

				const messages = await retryUntil(async () => {
					const messages = await messagesRepository.getManyBySessionId(sessionId);
					expect(messages[1]?.status).toBe('success');
					return messages;
				});

				expect(messages[0]?.sessionId).toBe(sessionId);
				expect(messages[0]?.id).toBe(messageId);
				expect(messages[0]?.type).toBe('human');
				expect(messages[0]?.status).toBe('success');
				expect(messages[0]?.content).toBe('Test message');
				expect(messages[0]?.previousMessageId).toBeNull();

				expect(messages[1]?.sessionId).toBe(sessionId);
				expect(messages[1]?.type).toBe('ai');
				expect(messages[1]?.status).toBe('success');
				expect(messages[1]?.content).toBe('How are you?');
				expect(messages[1]?.previousMessageId).toBe(messageId);
			});

			it('should return the tools the workflow left out for a policy', async () => {
				const droppedTools = stubDroppedTools();
				spyExecute.mockImplementationOnce(async (_user, workflowData, executionData, stream) => {
					const executionId = await executionPersistence.createRecordWithoutRun({
						finished: false,
						mode: 'chat',
						status: 'running',
						workflowId: workflowData.id,
						data: executionData,
						workflowData,
					});
					setTimeout(() => stream!.end());
					setTimeout(() => finishRun({} as IRun));
					return { executionId };
				});
				spyExecute.mockRejectedValue(Error());

				const result = await chatHubService.sendHumanMessage(
					member,
					{
						userId: member.id,
						sessionId,
						messageId,
						message: 'Test message',
						model: { provider: 'anthropic', model: 'claude-3-5-sonnet-20241022' },
						credentials: {
							anthropicApi: { id: anthropicCredential.id, name: anthropicCredential.name },
						},
						previousMessageId: null,
						attachments: [],
					},
					{
						authToken: 'authtoken',
						method: 'POST',
						endpoint: '/api/chat/message',
					},
				);

				expect(result).toEqual(droppedTools);
			});

			it('should respond and persist an error chunk sent from workflow execution', async () => {
				// First call: main message execution with stream
				spyExecute.mockImplementationOnce(async (_user, workflowData, executionData, stream) => {
					const executionId = await executionPersistence.createRecordWithoutRun({
						finished: false,
						mode: 'chat',
						status: 'running',
						workflowId: workflowData.id,
						data: executionData,
						workflowData,
					});

					setTimeout(() => stream!.write('{"type":"begin","metadata":{}}\n'));
					setTimeout(() => stream!.write('{"type":"error","content":"chunk error","metadata":{}}'));
					setTimeout(() => stream!.end());
					setTimeout(async () => {
						await executionRepository.updateExistingExecution(executionId, { status: 'error' });
					});
					setTimeout(() => finishRun({} as IRun));

					return { executionId };
				});

				// Second call: title generation (don't care in this test)
				spyExecute.mockRejectedValue(Error());

				await chatHubService.sendHumanMessage(
					member,
					{
						userId: member.id,
						sessionId,
						messageId,
						message: 'Test message',
						model: { provider: 'anthropic', model: 'claude-3-5-sonnet-20241022' },
						credentials: {
							anthropicApi: { id: anthropicCredential.id, name: anthropicCredential.name },
						},
						previousMessageId: null,
						attachments: [],
					},
					{
						authToken: 'authtoken',
						method: 'POST',
						endpoint: '/api/chat/message',
					},
				);

				const messages = await retryUntil(async () => {
					const messages = await messagesRepository.getManyBySessionId(sessionId);
					expect(messages[1]?.status).toBe('error');
					return messages;
				});

				expect(messages[0]?.sessionId).toBe(sessionId);
				expect(messages[0]?.id).toBe(messageId);
				expect(messages[0]?.type).toBe('human');
				expect(messages[0]?.status).toBe('success');
				expect(messages[0]?.content).toBe('Test message');
				expect(messages[0]?.previousMessageId).toBeNull();

				expect(messages[1]?.sessionId).toBe(sessionId);
				expect(messages[1]?.type).toBe('ai');
				expect(messages[1]?.status).toBe('error');
				expect(messages[1]?.content).toBe('chunk error');
				expect(messages[1]?.previousMessageId).toBe(messageId);
			});

			it('should respond and persist an error set in the workflow execution', async () => {
				// First call: main message execution with stream
				spyExecute.mockImplementationOnce(async (_user, workflowData, executionData, stream) => {
					const executionId = await executionPersistence.createRecordWithoutRun({
						finished: false,
						mode: 'chat',
						status: 'running',
						workflowId: workflowData.id,
						data: executionData,
						workflowData,
					});

					setTimeout(() => stream!.write('{"type":"begin","metadata":{}}\n'));
					setTimeout(() => stream!.write('{"type":"error","metadata":{}}\n'));

					// Simulate an extra message after error that caused CHA-97
					setTimeout(() => stream!.write('{"type":"begin","metadata":{}}\n'));
					setTimeout(() => stream!.write('{"type":"end","metadata":{}}\n'));

					setTimeout(() => stream!.end());
					setTimeout(async () => {
						await executionRepository.updateExistingExecution(executionId, {
							status: 'error',
							data: createRunExecutionData({
								resultData: {
									runData: {},
									error: new NodeOperationError(mock<INode>(), 'wf error'),
								},
							}),
						});
					});
					setTimeout(() => finishRun({} as IRun));
					return { executionId };
				});

				// Second call: title generation (don't care in this test)
				spyExecute.mockRejectedValue(Error());

				await chatHubService.sendHumanMessage(
					member,
					{
						userId: member.id,
						sessionId,
						messageId,
						message: 'Test message',
						model: { provider: 'anthropic', model: 'claude-3-5-sonnet-20241022' },
						credentials: {
							anthropicApi: { id: anthropicCredential.id, name: anthropicCredential.name },
						},
						previousMessageId: null,
						attachments: [],
					},
					{
						authToken: 'authtoken',
						method: 'POST',
						endpoint: '/api/chat/message',
					},
				);

				const messages = await retryUntil(async () => {
					const messages = await messagesRepository.getManyBySessionId(sessionId);
					expect(messages[1]?.status).toBe('error');
					return messages;
				});

				expect(messages[0]?.sessionId).toBe(sessionId);
				expect(messages[0]?.id).toBe(messageId);
				expect(messages[0]?.type).toBe('human');
				expect(messages[0]?.status).toBe('success');
				expect(messages[0]?.content).toBe('Test message');
				expect(messages[0]?.previousMessageId).toBeNull();

				expect(messages[1]?.sessionId).toBe(sessionId);
				expect(messages[1]?.type).toBe('ai');
				expect(messages[1]?.status).toBe('error');
				expect(messages[1]?.content).toBe('wf error');
				expect(messages[1]?.previousMessageId).toBe(messageId);
			});

			it('should handle early errors before streaming starts by saving error message and notifying frontend', async () => {
				// Mock executeChatWorkflow to throw immediately before any streaming starts
				spyExecute.mockRejectedValueOnce(new Error('Early execution failure'));

				// Clear previous push calls
				mockPush.sendToUsers.mockClear();

				await chatHubService.sendHumanMessage(
					member,
					{
						userId: member.id,
						sessionId,
						messageId,
						message: 'Test message',
						model: { provider: 'anthropic', model: 'claude-3-5-sonnet-20241022' },
						credentials: {
							anthropicApi: { id: anthropicCredential.id, name: anthropicCredential.name },
						},
						previousMessageId: null,
						attachments: [],
					},
					{
						authToken: 'authtoken',
						method: 'POST',
						endpoint: '/api/chat/message',
					},
				);

				// Wait for the error to be processed
				const messages = await retryUntil(async () => {
					const messages = await messagesRepository.getManyBySessionId(sessionId);
					expect(messages.length).toBeGreaterThanOrEqual(2);
					expect(messages[1]?.status).toBe('error');
					return messages;
				});

				// Verify human message was saved
				expect(messages[0]?.sessionId).toBe(sessionId);
				expect(messages[0]?.id).toBe(messageId);
				expect(messages[0]?.type).toBe('human');
				expect(messages[0]?.status).toBe('success');
				expect(messages[0]?.content).toBe('Test message');

				// Verify error AI message was saved with proper linking
				expect(messages[1]?.sessionId).toBe(sessionId);
				expect(messages[1]?.type).toBe('ai');
				expect(messages[1]?.status).toBe('error');
				expect(messages[1]?.content).toBe('Early execution failure');
				expect(messages[1]?.previousMessageId).toBe(messageId);

				// Verify frontend was notified via push
				const pushCalls = mockPush.sendToUsers.mock.calls;
				const errorEvent = pushCalls.find(
					(call) => call[0]?.type === 'chatHubStreamError' && call[1]?.includes(member.id),
				) as [ChatHubStreamError, string[]] | undefined;
				expect(errorEvent).toBeDefined();
				expect(errorEvent![0].data.error).toBe('Early execution failure');
				expect(errorEvent![0].data.sessionId).toBe(sessionId);

				// Verify execution end was sent with error status
				const endEvent = pushCalls.find(
					(call) =>
						call[0]?.type === 'chatHubExecutionEnd' &&
						call[0]?.data?.status === 'error' &&
						call[1]?.includes(member.id),
				) as [ChatHubExecutionEnd, string[]] | undefined;
				expect(endEvent).toBeDefined();
				expect(endEvent![0].data.sessionId).toBe(sessionId);
			});
		});

		describe('regenerateAIMessage', () => {
			let anthropicCredential: CredentialsEntity;
			let sessionId: string;
			let messageId: string;

			let spyExecute: MockInstance<WorkflowExecutionService['executeChatWorkflow']>;
			let finishRun = (_: IRun) => {};

			beforeEach(async () => {
				vi.spyOn(instanceSettings, 'isMultiMain', 'get').mockReturnValue(false);
				vi.spyOn(settingsRepository, 'findByKey').mockResolvedValue(null);

				spyExecute = vi.mocked(Container.get(WorkflowExecutionService).executeChatWorkflow);

				vi.spyOn(Container.get(ActiveExecutions), 'getPostExecutePromise')
					// eslint-disable-next-line @typescript-eslint/promise-function-async
					.mockImplementation(() => {
						return new Promise((r) => {
							finishRun = r;
						});
					});

				anthropicCredential = await saveCredential(
					{
						name: 'Test Anthropic Credential',
						type: 'anthropicApi',
						data: { apiKey: 'test-api-key' },
					},
					{ user: member, role: 'credential:owner' },
				);

				sessionId = crypto.randomUUID();
				messageId = crypto.randomUUID();
			});

			it('should not include the last human message in restored memory history', async () => {
				// Step 1: Send a human message and get an AI response
				spyExecute.mockImplementationOnce(async (_user, workflowData, executionData, stream) => {
					const executionId = await executionPersistence.createRecordWithoutRun({
						finished: false,
						mode: 'chat',
						status: 'running',
						workflowId: workflowData.id,
						data: executionData,
						workflowData,
					});

					setTimeout(() => stream!.write('{"type":"begin","metadata":{}}\n'));
					setTimeout(() =>
						stream!.write('{"type":"item","content":"AI response","metadata":{}}\n'),
					);
					setTimeout(() => stream!.write('{"type":"end","metadata":{}}\n'));
					setTimeout(() => stream!.end());
					setTimeout(async () => {
						await executionRepository.updateExistingExecution(executionId, { status: 'success' });
					});
					setTimeout(() => finishRun({} as IRun));

					return { executionId };
				});

				// Title generation mock — needed because sendHumanMessage triggers it for new sessions
				spyExecute.mockRejectedValueOnce(Error());

				await chatHubService.sendHumanMessage(
					member,
					{
						userId: member.id,
						sessionId,
						messageId,
						message: 'Hello',
						model: { provider: 'anthropic', model: 'claude-3-5-sonnet-20241022' },
						credentials: {
							anthropicApi: { id: anthropicCredential.id, name: anthropicCredential.name },
						},
						previousMessageId: null,
						attachments: [],
					},
					{
						authToken: 'authtoken',
						method: 'POST',
						endpoint: '/api/chat/message',
					},
				);

				// Wait for the AI response to be persisted
				const messages = await retryUntil(async () => {
					const messages = await messagesRepository.getManyBySessionId(sessionId);
					expect(messages.length).toBeGreaterThanOrEqual(2);
					expect(messages[1]?.status).toBe('success');
					return messages;
				});

				const aiMessageId = messages[1].id;

				// Step 2: Regenerate the AI message — capture the workflow
				let capturedWorkflowData: IWorkflowBase | undefined;
				spyExecute.mockImplementationOnce(async (_user, workflowData, executionData, stream) => {
					capturedWorkflowData = workflowData;

					const executionId = await executionPersistence.createRecordWithoutRun({
						finished: false,
						mode: 'chat',
						status: 'running',
						workflowId: workflowData.id,
						data: executionData,
						workflowData,
					});

					setTimeout(() => stream!.write('{"type":"begin","metadata":{}}\n'));
					setTimeout(() =>
						stream!.write('{"type":"item","content":"Regenerated","metadata":{}}\n'),
					);
					setTimeout(() => stream!.write('{"type":"end","metadata":{}}\n'));
					setTimeout(() => stream!.end());
					setTimeout(async () => {
						await executionRepository.updateExistingExecution(executionId, { status: 'success' });
					});
					setTimeout(() => finishRun({} as IRun));

					return { executionId };
				});

				await chatHubService.regenerateAIMessage(
					member,
					{
						userId: member.id,
						sessionId,
						retryId: aiMessageId,
						model: { provider: 'anthropic', model: 'claude-3-5-sonnet-20241022' },
						credentials: {
							anthropicApi: { id: anthropicCredential.id, name: anthropicCredential.name },
						},
					},
					{
						authToken: 'authtoken',
						method: 'POST',
						endpoint: '/api/chat/message',
					},
				);

				await retryUntil(async () => {
					expect(capturedWorkflowData).toBeDefined();
				});

				// Verify the "Restore Chat Memory" node does NOT contain the human message
				// The human message is already replayed via the chat trigger input,
				// so including it in memory would cause the agent to see it twice
				const restoreMemoryNode = capturedWorkflowData!.nodes.find(
					(n) => n.type === MEMORY_MANAGER_NODE_TYPE && n.name === 'Restore Chat Memory',
				);
				expect(restoreMemoryNode).toBeDefined();

				const messageValues = (
					restoreMemoryNode!.parameters as {
						messages: { messageValues: Array<{ type: string; message: string }> };
					}
				).messages.messageValues;

				// Memory should be empty — the human message "Hello" should NOT be in the history
				// because it's sent as the current chat input, not as part of memory restoration
				const userMessages = messageValues.filter((m) => m.type === 'user');
				expect(userMessages).toHaveLength(0);
			});

			it('should return the tools the regenerated workflow left out for a policy', async () => {
				const respond = (content: string) =>
					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData, stream) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'chat',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});
						setTimeout(() => stream!.write('{"type":"begin","metadata":{}}\n'));
						setTimeout(() =>
							stream!.write(`{"type":"item","content":"${content}","metadata":{}}\n`),
						);
						setTimeout(() => stream!.write('{"type":"end","metadata":{}}\n'));
						setTimeout(() => stream!.end());
						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'success',
							});
						});
						setTimeout(() => finishRun({} as IRun));
						return { executionId };
					});
				const model = { provider: 'anthropic', model: 'claude-3-5-sonnet-20241022' } as const;
				const credentials = {
					anthropicApi: { id: anthropicCredential.id, name: anthropicCredential.name },
				};
				const requestContext = {
					authToken: 'authtoken',
					method: 'POST',
					endpoint: '/api/chat/message',
				};

				respond('AI response');
				spyExecute.mockRejectedValueOnce(Error());
				await chatHubService.sendHumanMessage(
					member,
					{
						userId: member.id,
						sessionId,
						messageId,
						message: 'Hello',
						model,
						credentials,
						previousMessageId: null,
						attachments: [],
					},
					requestContext,
				);
				const messages = await retryUntil(async () => {
					const messages = await messagesRepository.getManyBySessionId(sessionId);
					expect(messages[1]?.status).toBe('success');
					return messages;
				});

				const droppedTools = stubDroppedTools();
				respond('Regenerated');

				const result = await chatHubService.regenerateAIMessage(
					member,
					{ userId: member.id, sessionId, retryId: messages[1].id, model, credentials },
					requestContext,
				);

				expect(result).toEqual(droppedTools);
				await retryUntil(async () => {
					const messages = await messagesRepository.getManyBySessionId(sessionId);
					expect(messages.find((m) => m.retryOfMessageId)?.status).toBe('success');
				});
			});
		});

		describe('n8n workflow agents', () => {
			let sessionId: string;
			let messageId: string;
			let watcherService: ChatHubExecutionWatcherService;

			let spyExecute: MockInstance<WorkflowExecutionService['executeChatWorkflow']>;

			beforeEach(() => {
				vi.spyOn(instanceSettings, 'isMultiMain', 'get').mockReturnValue(false);

				// Mock settings repository
				vi.spyOn(settingsRepository, 'findByKey').mockResolvedValue(null);

				spyExecute = vi.mocked(Container.get(WorkflowExecutionService).executeChatWorkflow);
				watcherService = Container.get(ChatHubExecutionWatcherService);

				sessionId = crypto.randomUUID();
				messageId = crypto.randomUUID();
			});

			describe('"When Last Node Finishes" response mode', () => {
				it('should respond with "lastNode" response mode and extract output from json', async () => {
					// Create an active workflow with chat trigger configured for lastNode response mode
					const workflow = await createActiveWorkflow(
						{
							name: 'Last Node Chat Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'lastNode',
										},
									},
								},
								{
									id: 'agent-1',
									name: 'AI Agent',
									type: '@n8n/n8n-nodes-langchain.agent',
									typeVersion: 2.2,
									position: [200, 0],
									parameters: {},
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'AI Agent', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					// Mock the execution to return lastNode output
					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});

						const runData: IRun = {
							finished: true,
							status: 'success',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {
										'AI Agent': [
											{
												startTime: Date.now(),
												executionTime: 100,
												executionIndex: 0,
												executionStatus: 'success',
												source: [],
												data: {
													main: [
														[
															{
																json: { output: 'Hello from last node!' },
															},
														],
													],
												},
											},
										],
									},
									lastNodeExecuted: 'AI Agent',
								},
							}),
						};

						// Update execution and trigger watcher
						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'success',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: true,
							});
						});

						return { executionId };
					});

					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Test message',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					const messages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						expect(messages.length).toBeGreaterThanOrEqual(2);
						expect(messages[1]?.status).toBe('success');
						return messages;
					});

					// Verify human message
					expect(messages[0]?.type).toBe('human');
					expect(messages[0]?.content).toBe('Test message');

					// Verify AI message with lastNode output
					expect(messages[1]?.type).toBe('ai');
					expect(messages[1]?.status).toBe('success');
					expect(messages[1]?.content).toBe('Hello from last node!');
				});

				it('should respond with "lastNode" response mode and handle errors', async () => {
					// Create an active workflow with chat trigger configured for lastNode response mode
					const workflow = await createActiveWorkflow(
						{
							name: 'Last Node Error Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'lastNode',
										},
									},
								},
								{
									id: 'agent-1',
									name: 'AI Agent',
									type: '@n8n/n8n-nodes-langchain.agent',
									typeVersion: 2.2,
									position: [200, 0],
									parameters: {},
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'AI Agent', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					// Mock the execution to return an error
					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});

						const runData: IRun = {
							finished: true,
							status: 'error',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {},
									error: new NodeOperationError(mock<INode>(), 'Workflow execution failed'),
								},
							}),
						};

						// Update execution and trigger watcher
						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'error',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: true,
							});
						});

						return { executionId };
					});

					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Test message',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					const messages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						expect(messages.length).toBeGreaterThanOrEqual(2);
						expect(messages[1]?.status).toBe('error');
						return messages;
					});

					// Verify AI message has error status
					expect(messages[1]?.type).toBe('ai');
					expect(messages[1]?.status).toBe('error');
					expect(messages[1]?.content).toBe('Workflow execution failed');
				});

				it('should extract text field when output is not present in "lastNode" mode', async () => {
					// Create an active workflow
					const workflow = await createActiveWorkflow(
						{
							name: 'Text Field Chat Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'lastNode',
										},
									},
								},
								{
									id: 'code-1',
									name: 'Code Node',
									type: 'n8n-nodes-base.code',
									typeVersion: 1,
									position: [200, 0],
									parameters: {},
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'Code Node', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					// Mock the execution to return text field instead of output
					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});

						const runData: IRun = {
							finished: true,
							status: 'success',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {
										'Code Node': [
											{
												startTime: Date.now(),
												executionTime: 100,
												executionIndex: 0,
												executionStatus: 'success',
												source: [],
												data: {
													main: [
														[
															{
																json: { text: 'Response from text field!' },
															},
														],
													],
												},
											},
										],
									},
									lastNodeExecuted: 'Code Node',
								},
							}),
						};

						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'success',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: true,
							});
						});

						return { executionId };
					});

					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Test message',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					const messages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						expect(messages.length).toBeGreaterThanOrEqual(2);
						expect(messages[1]?.status).toBe('success');
						return messages;
					});

					// Verify AI message extracts text field
					expect(messages[1]?.content).toBe('Response from text field!');
				});
			});

			describe('"Using Response Nodes" response mode', () => {
				it('should respond with "responseNodes" response mode and resume immediately when waitUserReply is false', async () => {
					// Create an active workflow with Respond to Chat node that doesn't wait for user reply
					const workflow = await createActiveWorkflow(
						{
							name: 'Auto Resume Chat Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'responseNodes',
										},
									},
								},
								{
									id: 'respond-1',
									name: 'Respond to Chat',
									type: CHAT_NODE_TYPE,
									typeVersion: 1,
									position: [200, 0],
									parameters: {
										message: 'Intermediate message',
										waitUserReply: false, // Key: causes shouldResumeImmediately to return true
									},
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'Respond to Chat', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					let capturedExecutionId: string;
					let capturedWorkflowData: IWorkflowBase;

					// Mock initial execution - returns waiting status
					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});
						capturedExecutionId = executionId;
						capturedWorkflowData = workflowData;

						const runData: IRun = {
							finished: false,
							status: 'waiting',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {
										'Respond to Chat': [
											{
												startTime: Date.now(),
												executionTime: 100,
												executionIndex: 0,
												executionStatus: 'success',
												source: [],
												data: {
													main: [
														[
															{
																json: {},
																sendMessage: 'Intermediate message',
															},
														],
													],
												},
											},
										],
									},
									lastNodeExecuted: 'Respond to Chat',
								},
							}),
						};

						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'waiting',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: false,
							});
						});

						return { executionId };
					});

					// Mock ChatExecutionManager.runWorkflow for the resume - updates to success
					const executionManager = Container.get(ChatExecutionManager);
					vi.spyOn(executionManager, 'runWorkflow').mockImplementationOnce(async () => {
						const runData: IRun = {
							finished: true,
							status: 'success',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {
										'Respond to Chat': [
											{
												startTime: Date.now(),
												executionTime: 100,
												executionIndex: 0,
												executionStatus: 'success',
												source: [],
												data: {
													main: [
														[
															{
																json: {},
																sendMessage: 'Final message',
															},
														],
													],
												},
											},
										],
									},
									lastNodeExecuted: 'Respond to Chat',
								},
							}),
						};

						setTimeout(async () => {
							await executionRepository.updateExistingExecution(capturedExecutionId, {
								status: 'success',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: capturedWorkflowData,
								runData,
								newStaticData: {},
								executionId: capturedExecutionId,
								executedInThisProcess: true,
								endedByThisSave: true,
							});
						});
					});

					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Test message',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					const messages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						// Should have 3 messages: human, AI (intermediate marked success), AI (final)
						expect(messages.length).toBeGreaterThanOrEqual(3);
						return messages;
					});

					// All AI messages should have status 'success' (auto-resumed and completed)
					const aiMessages = messages.filter((m) => m.type === 'ai');
					expect(aiMessages.length).toBeGreaterThanOrEqual(2);
					expect(aiMessages[aiMessages.length - 1]?.status).toBe('success');
				});

				it('should respond with "responseNodes" response mode and wait for user when waitUserReply is true', async () => {
					// Create an active workflow with Respond to Chat node that waits for user reply
					const workflow = await createActiveWorkflow(
						{
							name: 'Wait Chat Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'responseNodes',
										},
									},
								},
								{
									id: 'respond-1',
									name: 'Respond to Chat',
									type: CHAT_NODE_TYPE,
									typeVersion: 1,
									position: [200, 0],
									parameters: {
										message: 'Please provide input',
										waitUserReply: true, // Key: causes shouldResumeImmediately to return false
									},
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'Respond to Chat', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					// Mock execution - returns waiting status
					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});

						const runData: IRun = {
							finished: false,
							status: 'waiting',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {
										'Respond to Chat': [
											{
												startTime: Date.now(),
												executionTime: 100,
												executionIndex: 0,
												executionStatus: 'success',
												source: [],
												data: {
													main: [
														[
															{
																json: {},
																sendMessage: 'Please provide input',
															},
														],
													],
												},
											},
										],
									},
									lastNodeExecuted: 'Respond to Chat',
								},
							}),
						};

						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'waiting',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: false,
							});
						});

						return { executionId };
					});

					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Test message',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					const messages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						expect(messages.length).toBeGreaterThanOrEqual(2);
						expect(messages[1]?.status).toBe('waiting'); // Should stay waiting
						return messages;
					});

					// AI message should have status 'waiting' (no auto-resume)
					expect(messages[1]?.type).toBe('ai');
					expect(messages[1]?.status).toBe('waiting');
					expect(messages[1]?.content).toBe('Please provide input');
				});

				it('should resume waiting execution when user sends a follow-up message', async () => {
					// Create an active workflow with Respond to Chat node that waits for user reply
					const workflow = await createActiveWorkflow(
						{
							name: 'Resume Chat Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'responseNodes',
										},
									},
								},
								{
									id: 'respond-1',
									name: 'Respond to Chat',
									type: CHAT_NODE_TYPE,
									typeVersion: 1,
									position: [200, 0],
									parameters: {
										message: 'What is your name?',
										waitUserReply: true,
									},
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'Respond to Chat', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					let capturedExecutionId: string;
					let capturedWorkflowData: IWorkflowBase;

					// First message: workflow goes into waiting state
					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});
						capturedExecutionId = executionId;
						capturedWorkflowData = workflowData;

						const runData: IRun = {
							finished: false,
							status: 'waiting',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {
										'Respond to Chat': [
											{
												startTime: Date.now(),
												executionTime: 100,
												executionIndex: 0,
												executionStatus: 'success',
												source: [],
												data: {
													main: [
														[
															{
																json: {},
																sendMessage: 'What is your name?',
															},
														],
													],
												},
											},
										],
									},
									lastNodeExecuted: 'Respond to Chat',
								},
							}),
						};

						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'waiting',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: false,
							});
						});

						return { executionId };
					});

					// Send first message
					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Hello',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					// Wait for the first message to be processed and AI to be in waiting state
					const initialMessages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						expect(messages.length).toBeGreaterThanOrEqual(2);
						expect(messages[1]?.status).toBe('waiting');
						return messages;
					});

					const waitingMessageId = initialMessages[1].id;

					// Mock ChatExecutionManager.runWorkflow for the resume
					const executionManager = Container.get(ChatExecutionManager);
					// The chat-resume allowlist resolves node types via the registry, which
					// this suite doesn't load; it's covered against the real registry in
					// chat-resume-node-types.integration.test.ts. Here the parked node is a
					// legitimate chat node, so treat it as resumable.
					vi.spyOn(executionManager, 'canResumeOverChat').mockReturnValue(true);
					const runWorkflowSpy = vi
						.spyOn(executionManager, 'runWorkflow')
						.mockImplementationOnce(async () => {
							const runData: IRun = {
								finished: true,
								status: 'success',
								mode: 'webhook',
								startedAt: new Date(),
								stoppedAt: new Date(),
								storedAt: 'db',
								data: createRunExecutionData({
									resultData: {
										runData: {
											'Respond to Chat': [
												{
													startTime: Date.now(),
													executionTime: 100,
													executionIndex: 0,
													executionStatus: 'success',
													source: [],
													data: {
														main: [
															[
																{
																	json: {},
																	sendMessage: 'Nice to meet you, Alice!',
																},
															],
														],
													},
												},
											],
										},
										lastNodeExecuted: 'Respond to Chat',
									},
								}),
							};

							setTimeout(async () => {
								await executionRepository.updateExistingExecution(capturedExecutionId, {
									status: 'success',
									data: runData.data,
								});
								await watcherService.handleWorkflowExecuteAfter({
									type: 'workflowExecuteAfter',
									mode: runData.mode,
									workflow: capturedWorkflowData,
									runData,
									newStaticData: {},
									executionId: capturedExecutionId,
									executedInThisProcess: true,
									endedByThisSave: true,
								});
							});
						});

					// Send second message (HITL) - this should resume the waiting execution
					const secondMessageId = crypto.randomUUID();
					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId: secondMessageId,
							message: 'My name is Alice',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: waitingMessageId, // Reference the waiting message
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					// Wait for the resumed execution to complete
					const finalMessages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						// Should have: human1, ai1 (waiting->success), human2, ai2 (success)
						expect(messages.length).toBeGreaterThanOrEqual(4);
						// The last AI message should be successful
						const aiMessages = messages.filter((m) => m.type === 'ai');
						expect(aiMessages[aiMessages.length - 1]?.status).toBe('success');
						return messages;
					});

					// Verify the execution was resumed via runWorkflow, not started fresh
					// The key assertion is that runWorkflow was called with the correct execution and message
					expect(runWorkflowSpy).toHaveBeenCalledWith(
						expect.objectContaining({ id: capturedExecutionId! }),
						expect.objectContaining({
							action: 'sendMessage',
							chatInput: 'My name is Alice',
							sessionId,
						}),
					);

					// Verify message structure
					const humanMessages = finalMessages.filter((m) => m.type === 'human');
					const aiMessages = finalMessages.filter((m) => m.type === 'ai');

					expect(humanMessages).toHaveLength(2);
					expect(humanMessages[0]?.content).toBe('Hello');
					expect(humanMessages[1]?.content).toBe('My name is Alice');

					expect(aiMessages.length).toBeGreaterThanOrEqual(2);
					// First AI message should now be marked as success (was waiting)
					expect(aiMessages[0]?.status).toBe('success');
					// Last AI message should be the response after resume
					expect(aiMessages[aiMessages.length - 1]?.status).toBe('success');
					expect(aiMessages[aiMessages.length - 1]?.content).toBe('Nice to meet you, Alice!');
				});

				it('refuses a follow-up when the suspended node is not chat-resumable', async () => {
					// A workflow parked on a non-chat gate (e.g. a Send-and-Wait approval)
					// must not be advanced by the next chat message. The allowlist decision
					// itself is covered against the real registry elsewhere; here we force a
					// refusal to assert the chat-hub wiring: the send fails and the parked
					// execution is never resumed.
					const workflow = await createActiveWorkflow(
						{
							name: 'Non-Resumable Gate Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: { responseMode: 'responseNodes' },
									},
								},
								{
									id: 'respond-1',
									name: 'Respond to Chat',
									type: CHAT_NODE_TYPE,
									typeVersion: 1,
									position: [200, 0],
									parameters: { message: 'What is your name?', waitUserReply: true },
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'Respond to Chat', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					// First message: workflow goes into waiting state
					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});

						const runData: IRun = {
							finished: false,
							status: 'waiting',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {
										'Respond to Chat': [
											{
												startTime: Date.now(),
												executionTime: 100,
												executionIndex: 0,
												executionStatus: 'success',
												source: [],
												data: { main: [[{ json: {}, sendMessage: 'What is your name?' }]] },
											},
										],
									},
									lastNodeExecuted: 'Respond to Chat',
								},
							}),
						};

						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'waiting',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: false,
							});
						});

						return { executionId };
					});

					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Hello',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{ authToken: 'authtoken', method: 'POST', endpoint: '/api/chat/message' },
					);

					const initialMessages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						expect(messages.length).toBeGreaterThanOrEqual(2);
						expect(messages[1]?.status).toBe('waiting');
						return messages;
					});
					const waitingMessageId = initialMessages[1].id;

					// Force the allowlist to refuse, and assert the resume sink is not called.
					const executionManager = Container.get(ChatExecutionManager);
					vi.spyOn(executionManager, 'canResumeOverChat').mockReturnValue(false);
					const runWorkflowSpy = vi.spyOn(executionManager, 'runWorkflow');

					await expect(
						chatHubService.sendHumanMessage(
							member,
							{
								userId: member.id,
								sessionId,
								messageId: crypto.randomUUID(),
								message: 'anything',
								model: { provider: 'n8n', workflowId: workflow.id },
								credentials: {},
								previousMessageId: waitingMessageId,
								attachments: [],
							},
							{ authToken: 'authtoken', method: 'POST', endpoint: '/api/chat/message' },
						),
					).rejects.toThrow('cannot be provided from chat');

					expect(runWorkflowSpy).not.toHaveBeenCalled();

					// The parked AI message stays waiting; the gate is untouched.
					const afterMessages = await messagesRepository.getManyBySessionId(sessionId);
					expect(afterMessages.find((m) => m.id === waitingMessageId)?.status).toBe('waiting');
				});
			});

			describe('"Using \'Respond to Webhook\' Node" response mode', () => {
				it('should throw error when "responseNode" mode is used', async () => {
					// Create an active workflow with chat trigger configured for responseNode mode
					// (which is not supported for chat hub)
					const workflow = await createActiveWorkflow(
						{
							name: 'Response Node Chat Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'responseNode',
										},
									},
								},
							],
							connections: {},
						},
						member,
					);

					await expect(
						chatHubService.sendHumanMessage(
							member,
							{
								userId: member.id,
								sessionId,
								messageId,
								message: 'Test message',
								model: { provider: 'n8n', workflowId: workflow.id },
								credentials: {},
								previousMessageId: null,
								attachments: [],
							},
							{
								authToken: 'authtoken',
								method: 'POST',
								endpoint: '/api/chat/message',
							},
						),
					).rejects.toThrow('Chat Trigger node response mode must be set to');
				});
			});

			describe('multi-main mode execution handling', () => {
				it('should complete when execution finishes with "waiting" status', async () => {
					vi.spyOn(instanceSettings, 'isMultiMain', 'get').mockReturnValue(true);

					const workflow = await createActiveWorkflow(
						{
							name: 'Multi-Main Wait Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'responseNodes',
										},
									},
								},
								{
									id: 'respond-1',
									name: 'Respond to Chat',
									type: CHAT_NODE_TYPE,
									typeVersion: 1,
									position: [200, 0],
									parameters: {
										message: 'Waiting for your input',
										waitUserReply: true,
									},
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'Respond to Chat', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});

						const runData: IRun = {
							finished: false,
							status: 'waiting',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {
										'Respond to Chat': [
											{
												startTime: Date.now(),
												executionTime: 100,
												executionIndex: 0,
												executionStatus: 'success',
												source: [],
												data: {
													main: [
														[
															{
																json: {},
																sendMessage: 'Waiting for your input',
															},
														],
													],
												},
											},
										],
									},
									lastNodeExecuted: 'Respond to Chat',
								},
							}),
						};

						// Trigger watcher service after updating execution
						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'waiting',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: false,
							});
						});

						return { executionId };
					});

					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Test message',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					const messages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						expect(messages.length).toBeGreaterThanOrEqual(2);
						expect(messages[1]?.status).toBe('waiting');
						return messages;
					});

					expect(messages[0]?.type).toBe('human');
					expect(messages[0]?.content).toBe('Test message');

					expect(messages[1]?.type).toBe('ai');
					expect(messages[1]?.status).toBe('waiting');
					expect(messages[1]?.content).toBe('Waiting for your input');
				});

				it('should complete when execution finishes with "success" status', async () => {
					vi.spyOn(instanceSettings, 'isMultiMain', 'get').mockReturnValue(true);

					const workflow = await createActiveWorkflow(
						{
							name: 'Multi-Main Success Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'lastNode',
										},
									},
								},
								{
									id: 'agent-1',
									name: 'AI Agent',
									type: '@n8n/n8n-nodes-langchain.agent',
									typeVersion: 2.2,
									position: [200, 0],
									parameters: {},
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'AI Agent', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});

						const runData: IRun = {
							finished: true,
							status: 'success',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {
										'AI Agent': [
											{
												startTime: Date.now(),
												executionTime: 100,
												executionIndex: 0,
												executionStatus: 'success',
												source: [],
												data: {
													main: [
														[
															{
																json: { output: 'Hello from multi-main!' },
															},
														],
													],
												},
											},
										],
									},
									lastNodeExecuted: 'AI Agent',
								},
							}),
						};

						// Trigger watcher service after updating execution
						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'success',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: true,
							});
						});

						return { executionId };
					});

					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Test message',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					const messages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						expect(messages.length).toBeGreaterThanOrEqual(2);
						expect(messages[1]?.status).toBe('success');
						return messages;
					});

					expect(messages[0]?.type).toBe('human');
					expect(messages[0]?.content).toBe('Test message');

					expect(messages[1]?.type).toBe('ai');
					expect(messages[1]?.status).toBe('success');
					expect(messages[1]?.content).toBe('Hello from multi-main!');
				});

				it('should complete when execution finishes with "error" status', async () => {
					vi.spyOn(instanceSettings, 'isMultiMain', 'get').mockReturnValue(true);

					const workflow = await createActiveWorkflow(
						{
							name: 'Multi-Main Error Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'lastNode',
										},
									},
								},
								{
									id: 'agent-1',
									name: 'AI Agent',
									type: '@n8n/n8n-nodes-langchain.agent',
									typeVersion: 2.2,
									position: [200, 0],
									parameters: {},
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'AI Agent', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});

						const runData: IRun = {
							finished: true,
							status: 'error',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {},
									error: new NodeOperationError(mock<INode>(), 'Multi-main execution failed'),
								},
							}),
						};

						// Trigger watcher service after updating execution
						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'error',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: true,
							});
						});

						return { executionId };
					});

					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Test message',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					const messages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						expect(messages.length).toBeGreaterThanOrEqual(2);
						expect(messages[1]?.status).toBe('error');
						return messages;
					});

					expect(messages[0]?.type).toBe('human');
					expect(messages[0]?.content).toBe('Test message');

					expect(messages[1]?.type).toBe('ai');
					expect(messages[1]?.status).toBe('error');
					expect(messages[1]?.content).toBe('Multi-main execution failed');
				});

				it('should handle execution error by saving error to message', async () => {
					vi.spyOn(instanceSettings, 'isMultiMain', 'get').mockReturnValue(true);

					const workflow = await createActiveWorkflow(
						{
							name: 'Test Workflow',
							nodes: [
								{
									id: 'chat-trigger-1',
									name: 'Chat Trigger',
									type: CHAT_TRIGGER_NODE_TYPE,
									typeVersion: 1.4,
									position: [0, 0],
									parameters: {
										availableInChat: true,
										options: {
											responseMode: 'lastNode',
										},
									},
								},
								{
									id: 'agent-1',
									name: 'AI Agent',
									type: '@n8n/n8n-nodes-langchain.agent',
									typeVersion: 2.2,
									position: [200, 0],
									parameters: {},
								},
							],
							connections: {
								'Chat Trigger': {
									main: [[{ node: 'AI Agent', type: 'main', index: 0 }]],
								},
							},
						},
						member,
					);

					spyExecute.mockImplementationOnce(async (_user, workflowData, executionData) => {
						const executionId = await executionPersistence.createRecordWithoutRun({
							finished: false,
							mode: 'webhook',
							status: 'running',
							workflowId: workflowData.id,
							data: executionData,
							workflowData,
						});

						const runData: IRun = {
							finished: true,
							status: 'error',
							mode: 'webhook',
							startedAt: new Date(),
							stoppedAt: new Date(),
							storedAt: 'db',
							data: createRunExecutionData({
								resultData: {
									runData: {},
									error: new NodeOperationError(mock<INode>(), 'Database error'),
								},
							}),
						};

						// Trigger watcher service with error status
						setTimeout(async () => {
							await executionRepository.updateExistingExecution(executionId, {
								status: 'error',
								data: runData.data,
							});
							await watcherService.handleWorkflowExecuteAfter({
								type: 'workflowExecuteAfter',
								mode: runData.mode,
								workflow: workflowData,
								runData,
								newStaticData: {},
								executionId,
								executedInThisProcess: true,
								endedByThisSave: true,
							});
						});

						return { executionId };
					});

					await chatHubService.sendHumanMessage(
						member,
						{
							userId: member.id,
							sessionId,
							messageId,
							message: 'Test message',
							model: { provider: 'n8n', workflowId: workflow.id },
							credentials: {},
							previousMessageId: null,
							attachments: [],
						},
						{
							authToken: 'authtoken',
							method: 'POST',
							endpoint: '/api/chat/message',
						},
					);

					// Wait for the error to be processed
					const messages = await retryUntil(async () => {
						const messages = await messagesRepository.getManyBySessionId(sessionId);
						expect(messages.length).toBeGreaterThanOrEqual(2);
						expect(messages[1]?.status).toBe('error');
						return messages;
					});

					expect(messages[0]?.type).toBe('human');
					expect(messages[0]?.content).toBe('Test message');

					expect(messages[1]?.type).toBe('ai');
					expect(messages[1]?.status).toBe('error');
					expect(messages[1]?.content).toBe('Database error');
				});
			});
		});
	});
});
