import type { InterruptibleToolContext } from '@n8n/agents';
import type { Person, PersonRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { ChatIntegrationRegistry } from '../agent-chat-integration';
import { ChatIntegrationActionExecutor } from '../integration-action-executor';
import { ChatIntegrationContextQueryExecutor } from '../integration-context-query-executor';
import { ChannelRateLimitGuard } from '../channel-rate-limit.guard';
import type { ChatIntegrationService } from '../chat-integration.service';
import { encodeIntegrationMessageContext } from '../integration-message-context';
import { createIntegrationActionTool } from '../integration-tools';
import type {
	IntegrationMessageContext,
	IntegrationToolConnectionDescriptor,
} from '../integration-tools';
import { N8nChatIntegration } from '../platforms/n8n-chat/n8n-chat-integration';
import { AgentOutboundFiles } from '../agent-outbound-files.service';
import type { AgentChatAttachmentService } from '../../agent-chat-attachment.service';
import type { AgentSandboxFilesService } from '../../agent-sandbox-files.service';
import type { AgentChatAttachment } from '../../entities/agent-chat-attachment.entity';

const makeContext = (): IntegrationMessageContext => ({
	integrationConnectionId: 'n8n_chat',
	platform: 'n8n_chat',
	target: { type: 'dm', userId: 'user-1', threadId: 'thread-1' },
	interactingUserId: 'user-1',
	updatedAt: '2026-06-10T00:00:00.000Z',
});

const file = mock<AgentChatAttachment>({
	id: 'file-1',
	fileName: 'outputs/report.pdf',
	mimeType: 'application/pdf',
	fileSizeBytes: 2048,
});
const outputFile = {
	fileId: 'file-1',
	fileName: 'outputs/report.pdf',
	mimeType: 'application/pdf',
	sizeBytes: 2048,
};

describe('N8nChatIntegration', () => {
	const personRepository = mock<PersonRepository>();
	const integration = new N8nChatIntegration(personRepository);

	it('is internal and runs without a chat instance', () => {
		expect(integration.internal).toBe(true);
		expect(integration.requiresChatInstance).toBe(false);
		expect(integration.credentialTypes).toEqual([]);
	});

	it('respond echoes the current message context without posting', async () => {
		const ctx = makeContext();
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'respond',
			input: { message: { text: 'hi', card: { components: [{ type: 'button', value: 'a' }] } } },
			currentMessageContext: ctx,
		});
		expect(result).toMatchObject({ ok: true });
		if (result?.ok) {
			expect(result.messageContext?.target).toEqual(ctx.target);
			expect(result.messageContext?.messageId).toBeUndefined();
			expect(result.messageContext?.updatedAt).not.toBe('2026-06-10T00:00:00.000Z');
		}
	});

	it('respond with text and files returns the files for the reply', async () => {
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'respond',
			input: { message: { text: 'Here is the report' }, fileIds: ['file-1'] },
			currentMessageContext: undefined,
			files: [file],
		});
		expect(result).toEqual({ ok: true, files: [outputFile], note: expect.any(String) });
	});

	it('respond with a card and files returns the files with the message context', async () => {
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'respond',
			input: {
				message: { card: { components: [{ type: 'section', text: 'hi' }] } },
				fileIds: ['file-1'],
			},
			currentMessageContext: makeContext(),
			files: [file],
		});
		expect(result).toMatchObject({ ok: true, files: [outputFile], messageContext: {} });
	});

	it('respond with a table spec succeeds so the chat can render it', async () => {
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'respond',
			input: {
				message: {
					spec: {
						root: 'card',
						elements: {
							card: { type: 'Card', props: { title: 'Flags' }, children: ['table'] },
							table: {
								type: 'Table',
								props: { headers: ['Flag', 'Rollout'], rows: [['agent_cards', '10%']] },
								children: [],
							},
						},
					},
				},
			},
			currentMessageContext: makeContext(),
		});
		expect(result).toMatchObject({ ok: true, messageContext: {} });
	});

	it('respond with a chart spec returns the issue so the model can switch to a card', async () => {
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'respond',
			input: {
				message: {
					spec: {
						root: 'card',
						elements: {
							card: { type: 'Card', children: ['chart'] },
							chart: { type: 'Chart', props: {}, children: [] },
						},
					},
				},
			},
			currentMessageContext: makeContext(),
		});
		expect(result).toMatchObject({
			ok: false,
			error: { code: 'ACTION_FAILED', message: expect.stringContaining('Chart "chart"') },
		});
	});

	it('respond without current context returns NO_MESSAGE_CONTEXT', async () => {
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'respond',
			input: { message: { card: { components: [{ type: 'section', text: 'hi' }] } } },
			currentMessageContext: undefined,
		});
		expect(result).toMatchObject({ ok: false, error: { code: 'NO_MESSAGE_CONTEXT' } });
	});

	it('returns undefined for actions it does not own', async () => {
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'send_dm',
			input: {},
			currentMessageContext: makeContext(),
		});
		expect(result).toBeUndefined();
	});

	it('respond with malformed input returns ACTION_FAILED', async () => {
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'respond',
			input: { message: { card: { components: [] } } },
			currentMessageContext: makeContext(),
		});
		expect(result).toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
	});

	it('respond with only text returns a self-correcting error (nothing renders in-app)', async () => {
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'respond',
			input: { message: { text: 'summary the user will never see' } },
			currentMessageContext: makeContext(),
		});
		expect(result).toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
		if (result && !result.ok) {
			expect(result.error.message).toContain('write the text directly in your reply');
		}
	});

	it('respond with an empty message object fails fast at the schema boundary', async () => {
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'respond',
			input: { message: {} },
			currentMessageContext: makeContext(),
		});
		expect(result).toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
	});

	it('respond with completely wrong input shape returns ACTION_FAILED', async () => {
		const result = await integration.executeAction({
			chat: undefined,
			descriptor: mock(),
			action: 'respond',
			input: { notMessage: true },
			currentMessageContext: makeContext(),
		});
		expect(result).toMatchObject({ ok: false, error: { code: 'ACTION_FAILED' } });
	});

	it('get_user with missing userId returns CONTEXT_QUERY_FAILED', async () => {
		const result = await integration.executeContextQuery({
			chat: undefined,
			descriptor: mock(),
			query: 'get_user',
			input: {},
		});
		expect(result).toMatchObject({ ok: false, error: { code: 'CONTEXT_QUERY_FAILED' } });
	});

	it('unsupported context query returns UNSUPPORTED_QUERY error', async () => {
		const result = await integration.executeContextQuery({
			chat: undefined,
			descriptor: mock(),
			query: 'search_users' as never,
			input: {},
		});
		expect(result).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_QUERY' } });
	});

	it('get_user resolves the n8n user', async () => {
		personRepository.findById.mockResolvedValue({
			id: 'user-1',
			firstName: 'Ada',
			lastName: 'Lovelace',
			email: 'ada@example.com',
		} as Person);
		const result = await integration.executeContextQuery({
			chat: undefined,
			descriptor: mock(),
			query: 'get_user',
			input: { userId: 'user-1' },
		});
		expect(result).toEqual({
			ok: true,
			user: { id: 'user-1', name: 'Ada Lovelace', email: 'ada@example.com' },
		});
	});

	it('get_user falls back to the email when the person has no name', async () => {
		personRepository.findById.mockResolvedValue({
			id: 'user-1',
			firstName: null,
			lastName: null,
			email: 'ada@example.com',
		} as unknown as Person);
		const result = await integration.executeContextQuery({
			chat: undefined,
			descriptor: mock(),
			query: 'get_user',
			input: { userId: 'user-1' },
		});
		expect(result).toEqual({
			ok: true,
			user: { id: 'user-1', name: 'ada@example.com', email: 'ada@example.com' },
		});
	});

	it('get_user fails cleanly for an unknown user or a service account', async () => {
		personRepository.findById.mockResolvedValue(null);
		const result = await integration.executeContextQuery({
			chat: undefined,
			descriptor: mock(),
			query: 'get_user',
			input: { userId: 'missing' },
		});
		expect(result).toMatchObject({ ok: false });
	});

	it('createAdapter throws (no platform surface)', async () => {
		await expect(integration.createAdapter()).rejects.toThrow();
	});
});

describe('ChatIntegrationRegistry.listPublic', () => {
	it('excludes internal integrations', () => {
		const registry = new ChatIntegrationRegistry();
		registry.register(new N8nChatIntegration(mock<PersonRepository>()));
		expect(registry.list().map((i) => i.type)).toContain('n8n_chat');
		expect(registry.listPublic().map((i) => i.type)).not.toContain('n8n_chat');
	});
});

describe('internal integration dispatch', () => {
	const chatIntegrationService = mock<ChatIntegrationService>();
	const registry = new ChatIntegrationRegistry();
	const personRepository = mock<PersonRepository>();
	const n8nChat = new N8nChatIntegration(personRepository);
	registry.register(n8nChat);

	const descriptor: IntegrationToolConnectionDescriptor = {
		agentId: 'agent-1',
		integration: { type: 'n8n_chat' },
		integrationConnectionId: 'n8n_chat',
		contextToolName: 'chat_context',
		actionToolName: 'chat_action',
		contextQueries: ['get_current_message_context', 'get_current_subject', 'get_current_user'],
		actions: ['respond'],
		contextToolDefinitions: [...n8nChat.contextToolDefinitions],
		actionToolDefinitions: [...n8nChat.actionToolDefinitions],
		actionToolGuidance: n8nChat.actionToolGuidance,
	};

	it('action tool description warns against plain-text responds on the in-app channel', () => {
		const tool = createIntegrationActionTool({
			descriptor,
			messageContextStore: mock(),
			actionExecutor: mock(),
		}).build();
		expect(tool.description).toContain('NEVER call respond with only message.text');
	});

	it('action executor routes respond to the integration without a chat instance', async () => {
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const result = await executor.execute({
			descriptor,
			action: 'respond',
			input: { message: { card: { components: [{ type: 'section', text: 'hello' }] } } },
			awaitResponse: false,
			currentMessageContext: makeContext(),
		});
		expect(result).toMatchObject({ ok: true });
		expect(chatIntegrationService.getChatInstanceForTools).not.toHaveBeenCalled();
	});

	describe('reply files', () => {
		const attachmentService = mock<AgentChatAttachmentService>();
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			new AgentOutboundFiles(attachmentService, registry, {
				resolveFileRefs: async (refs: string[]) => refs,
			} as unknown as AgentSandboxFilesService),
		);
		const fileScope = { projectId: 'project-1', threadId: 'thread-1' };
		const respondWithFile = {
			descriptor,
			action: 'respond' as const,
			input: { message: { text: 'Here is the report' }, fileIds: ['file-1'] },
			awaitResponse: false,
			currentMessageContext: makeContext(),
			fileScope,
		};

		it('checks read access in the thread of the run and returns the files', async () => {
			attachmentService.getReadable.mockResolvedValueOnce(file);
			const result = await executor.execute(respondWithFile);
			expect(attachmentService.getReadable).toHaveBeenCalledWith('file-1', fileScope);
			expect(result).toMatchObject({ ok: true, files: [outputFile] });
		});

		it('rejects a file that the thread cannot read', async () => {
			attachmentService.getReadable.mockResolvedValueOnce(null);
			const result = await executor.execute(respondWithFile);
			expect(result).toMatchObject({ ok: false, error: { code: 'FILE_NOT_FOUND' } });
		});

		describe('with a card', () => {
			const tool = createIntegrationActionTool({
				descriptor,
				messageContextStore: mock(),
				actionExecutor: executor,
				projectId: 'project-1',
			}).build();
			const makeCtx = (overrides: Partial<InterruptibleToolContext> = {}) =>
				({
					resumeData: undefined,
					suspend: vi.fn().mockResolvedValue(undefined as never),
					runId: 'run-1',
					toolCallId: 'tool-1',
					persistence: {
						threadId: 'thread-1',
						resourceId: 'resource-1',
						hostMetadata: encodeIntegrationMessageContext(makeContext()),
					},
					...overrides,
				}) satisfies InterruptibleToolContext;
			const respondWithCard = (components: unknown[]) => ({
				action: 'respond',
				input: { message: { card: { components } }, fileIds: ['file-1'] },
			});

			it('returns the files of a static card after the read check', async () => {
				attachmentService.getReadable.mockResolvedValueOnce(file);
				const ctx = makeCtx();

				const result = await tool.handler!(
					respondWithCard([{ type: 'section', text: 'The report' }]),
					ctx,
				);

				expect(attachmentService.getReadable).toHaveBeenCalledWith('file-1', fileScope);
				expect(result).toMatchObject({ ok: true, files: [outputFile] });
				expect(ctx.suspend).not.toHaveBeenCalled();
			});

			it('suspends an interactive card with its files after the read check', async () => {
				attachmentService.getReadable.mockResolvedValueOnce(file);
				const ctx = makeCtx();

				await tool.handler!(
					respondWithCard([{ type: 'button', label: 'Approve', value: 'approve' }]),
					ctx,
				);

				expect(attachmentService.getReadable).toHaveBeenCalledWith('file-1', fileScope);
				expect(ctx.suspend).toHaveBeenCalledWith(
					expect.objectContaining({ type: 'integration_action', files: [outputFile] }),
					expect.anything(),
				);
			});

			it('does not suspend an interactive card with a file that the thread cannot read', async () => {
				attachmentService.getReadable.mockResolvedValueOnce(null);
				const ctx = makeCtx();

				const result = await tool.handler!(
					respondWithCard([{ type: 'button', label: 'Approve', value: 'approve' }]),
					ctx,
				);

				expect(result).toMatchObject({ ok: false, error: { code: 'FILE_NOT_FOUND' } });
				expect(ctx.suspend).not.toHaveBeenCalled();
			});

			it('returns the answer of the user on resume and does not send the card again', async () => {
				attachmentService.getReadable.mockClear();
				const ctx = makeCtx({
					resumeData: { value: 'approve' },
					suspendPayload: {
						type: 'integration_action',
						action: 'respond',
						integrationConnectionId: 'n8n_chat',
						files: [outputFile],
					},
				});

				const result = await tool.handler!(
					respondWithCard([{ type: 'button', label: 'Approve', value: 'approve' }]),
					ctx,
				);

				expect(result).toEqual({ value: 'approve' });
				expect(attachmentService.getReadable).not.toHaveBeenCalled();
			});
		});
	});

	it('action executor returns UNSUPPORTED_ACTION for send_dm on n8n_chat', async () => {
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const result = await executor.execute({
			descriptor,
			action: 'send_dm',
			input: { userId: 'user-1', message: { text: 'hi' } },
			awaitResponse: false,
		});
		expect(result).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED_ACTION' } });
		expect(chatIntegrationService.getChatInstanceForTools).not.toHaveBeenCalled();
	});

	it('context executor queries internal integrations without a chat instance', async () => {
		personRepository.findById.mockResolvedValue({
			id: 'user-1',
			firstName: 'Ada',
			lastName: 'Lovelace',
			email: 'ada@example.com',
		} as Person);
		const executor = new ChatIntegrationContextQueryExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
		);
		const result = await executor.execute({
			descriptor,
			query: 'get_user',
			input: { userId: 'user-1' },
		});
		expect(result).toMatchObject({ ok: true });
		expect(chatIntegrationService.getChatInstanceForTools).not.toHaveBeenCalled();
	});
});
