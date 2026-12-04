/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- mocks the ESM-only Chat SDK card factories */
type MockFn = Mock<(...args: any[]) => any>;
const {
	mockButton,
	mockCard,
	mockActions,
	mockCardText,
	mockSection,
	mockDivider,
	mockImage,
	mockSelect,
	mockRadioSelect,
	mockFields,
	mockField,
} = vi.hoisted(() => ({
	mockButton: vi.fn((opts) => ({ type: 'button', ...opts })) as MockFn,
	mockCard: vi.fn((opts) => ({ type: 'card', ...opts })) as MockFn,
	mockActions: vi.fn((children) => ({ type: 'actions', children })) as MockFn,
	mockCardText: vi.fn((content) => ({ type: 'text', content })) as MockFn,
	mockSection: vi.fn((children) => ({ type: 'section', children })) as MockFn,
	mockDivider: vi.fn(() => ({ type: 'divider' })) as MockFn,
	mockImage: vi.fn((opts) => ({ type: 'image', ...opts })) as MockFn,
	mockSelect: vi.fn((opts) => ({ type: 'select', ...opts })) as MockFn,
	mockRadioSelect: vi.fn((opts) => ({ type: 'radio_select', ...opts })) as MockFn,
	mockFields: vi.fn((children) => ({ type: 'fields', children })) as MockFn,
	mockField: vi.fn((opts) => ({ type: 'field', ...opts })) as MockFn,
}));

vi.mock('../esm-loader', () => ({
	loadChatSdk: vi.fn().mockResolvedValue({
		Button: mockButton,
		Card: mockCard,
		Actions: mockActions,
		CardText: mockCardText,
		Section: mockSection,
		Divider: mockDivider,
		Image: mockImage,
		Select: mockSelect,
		RadioSelect: mockRadioSelect,
		Fields: mockFields,
		Field: mockField,
	}),
}));

import type { Mock } from 'vitest';
import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import type { AgentRepository } from '../../repositories/agent.repository';
import {
	AgentChatIntegration,
	ChatIntegrationRegistry,
	type AgentChatIntegrationContext,
} from '../agent-chat-integration';
import { ChatIntegrationActionExecutor } from '../integration-action-executor';
import { inheritIntegrationMessageContext } from '../integration-message-context';
import { ChannelRateLimitGuard } from '../channel-rate-limit.guard';
import { getIntegrationToolConnectionDescriptors } from '../integration-tools';
import type { IntegrationMessageContext } from '../integration-tool-types';
import { LinearIntegration } from '../platforms/linear/linear-integration';
import { SlackIntegration } from '../platforms/slack/slack-integration';
import { TeamsIntegration } from '../platforms/teams/teams-integration';
import { TelegramIntegration } from '../platforms/telegram/telegram-integration';
import type { UrlService } from '@n8n/backend-services';
import type { InstanceSettings } from 'n8n-core';
import type { ChatIntegrationService, ChatInstance } from '../chat-integration.service';
import type { AgentIntegrationConfig } from '@n8n/api-types';
import type { RichCardComponentType } from '@n8n/api-types';
import type { AgentChatAttachmentService } from '../../agent-chat-attachment.service';
import { AgentOutboundFiles } from '../agent-outbound-files.service';
import {
	integrationMemoryResourceId,
	taskRunMemoryResourceId,
} from '../../utils/agent-memory-scope';
import { createWhatsAppIntegration } from './helpers/whatsapp/replay-test-context';
import type { AgentSandboxFilesService } from '../../agent-sandbox-files.service';

const slack: AgentIntegrationConfig = {
	type: 'slack',
	credentialId: 'cred-a',
};

const linear: AgentIntegrationConfig = {
	type: 'linear',
	credentialId: 'cred-linear',
};

const telegram: AgentIntegrationConfig = {
	type: 'telegram',
	credentialId: 'cred-telegram',
};

const discord: AgentIntegrationConfig = {
	type: 'discord',
	credentialId: 'cred-discord',
};

class ShortCallbackTelegramIntegration extends AgentChatIntegration {
	readonly type = 'telegram';

	readonly credentialTypes = ['telegramApi'];

	readonly displayLabel = 'Telegram';

	readonly displayIcon = 'telegram';

	readonly supportedComponents: readonly RichCardComponentType[] = [
		'section',
		'button',
		'divider',
		'fields',
	];

	readonly needsShortCallbackData = true;

	buildOriginDraft() {
		return undefined;
	}

	resolveEpisodicScope() {
		return null;
	}

	async createAdapter(_ctx: AgentChatIntegrationContext): Promise<unknown> {
		return {};
	}
}

function buildRegistry(): ChatIntegrationRegistry {
	const registry = new ChatIntegrationRegistry();
	registry.register(new SlackIntegration(mock<AgentRepository>(), mock()));
	registry.register(new LinearIntegration(mock<Logger>(), mock<OutboundHttp>()));
	return registry;
}

describe('ChatIntegrationActionExecutor', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('posts channel messages through the selected integration connection and returns message context', async () => {
		const sentMessage = {
			id: '123.456',
			threadId: 'slack:C123:123.456',
		};
		const channel = {
			post: vi.fn().mockResolvedValue(sentMessage),
		};
		const sentThread = {
			subscribe: vi.fn().mockResolvedValue(undefined),
		};
		const chat = mock<ChatInstance>();
		chat.channel.mockReturnValue(channel as never);
		chat.thread.mockReturnValue(sentThread as never);

		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'send_channel_message',
			input: { channelId: 'C123', message: { text: 'Hello channel' } },
			awaitResponse: false,
		});

		expect(chatIntegrationService.getChatInstanceForTools).toHaveBeenCalledWith('agent-1', {
			type: 'slack',
			credentialId: 'cred-a',
		});
		expect(chat.channel).toHaveBeenCalledWith('slack:C123');
		expect(channel.post).toHaveBeenCalledWith({ markdown: 'Hello channel' });
		expect(chat.thread).toHaveBeenCalledWith('slack:C123:123.456');
		expect(sentThread.subscribe).toHaveBeenCalled();
		expect(result).toEqual({
			ok: true,
			messageContext: {
				integrationConnectionId: 'slack:cred-a',
				platform: 'slack',
				target: {
					type: 'channel',
					channelId: 'slack:C123',
					threadId: 'slack:C123:123.456',
				},
				messageId: '123.456',
				updatedAt: expect.any(String),
			},
		});
	});

	it('lets a slow Slack message finish after the context query deadline', async () => {
		vi.useFakeTimers();
		try {
			const sentMessage = { id: '123.456', threadId: 'slack:C123:123.456' };
			const channel = {
				post: vi.fn().mockImplementation(
					async () =>
						await new Promise((resolve) => {
							setTimeout(() => resolve(sentMessage), 35_000);
						}),
				),
			};
			const chat = mock<ChatInstance>();
			chat.channel.mockReturnValue(channel as never);
			chat.thread.mockReturnValue({ subscribe: vi.fn().mockResolvedValue(undefined) } as never);
			const service = mock<ChatIntegrationService>();
			service.getChatInstanceForTools.mockResolvedValue(chat);
			const executor = new ChatIntegrationActionExecutor(
				service,
				buildRegistry(),
				new ChannelRateLimitGuard(),
				mock<AgentOutboundFiles>(),
			);
			const settled = vi.fn();
			const result = executor.execute({
				descriptor: getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0],
				action: 'send_channel_message',
				input: { channelId: 'C123', message: { text: 'Hello channel' } },
				awaitResponse: false,
			});
			void result.then(settled, settled);

			await vi.advanceTimersByTimeAsync(31_000);
			expect(channel.post).toHaveBeenCalledTimes(1);
			expect(settled).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(4_000);
			await expect(result).resolves.toMatchObject({
				ok: true,
				messageContext: { messageId: sentMessage.id },
			});
			expect(channel.post).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not subscribe channel message threads for non-Slack integrations', async () => {
		const sentMessage = {
			id: 'linear-message-1',
		};
		const channel = {
			post: vi.fn().mockResolvedValue(sentMessage),
		};
		const chat = mock<ChatInstance>();
		chat.channel.mockReturnValue(channel as never);
		chat.thread.mockImplementation(() => {
			throw new Error('This integration does not support threads.');
		});

		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([linear], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'send_channel_message',
			input: { channelId: 'team-1', message: { text: 'Hello channel' } },
			awaitResponse: false,
		});

		expect(chat.channel).toHaveBeenCalledWith('linear:team-1');
		expect(channel.post).toHaveBeenCalledWith({ markdown: 'Hello channel' });
		expect(chat.thread).not.toHaveBeenCalled();
		expect(result).toMatchObject({
			ok: true,
			messageContext: {
				integrationConnectionId: 'linear:cred-linear',
				platform: 'linear',
				target: {
					type: 'channel',
					channelId: 'linear:team-1',
				},
				messageId: 'linear-message-1',
			},
		});
	});

	it('opens WhatsApp DMs with the normalised phone number', async () => {
		const sentMessage = { id: 'wamid.1', threadId: 'whatsapp:pn-1:447397567320' };
		const thread = {
			id: 'whatsapp:pn-1:447397567320',
			post: vi.fn().mockResolvedValue(sentMessage),
			subscribe: vi.fn().mockResolvedValue(undefined),
		};
		const adapter = { openDM: vi.fn().mockResolvedValue(thread.id) };
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue(adapter as never);
		chat.thread.mockReturnValue(thread as never);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const registry = buildRegistry();
		registry.register(createWhatsAppIntegration());
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const whatsapp: AgentIntegrationConfig = { type: 'whatsapp', credentialId: 'cred-wa' };
		const descriptor = getIntegrationToolConnectionDescriptors([whatsapp], 'agent-1')[0];

		await executor.execute({
			descriptor,
			action: 'send_dm',
			input: { userId: '+447397567320', message: { text: 'Hello' } },
			awaitResponse: false,
			resourceId: taskRunMemoryResourceId('task-1'),
		});

		expect(adapter.openDM).toHaveBeenCalledWith('447397567320');
	});

	it('subscribes Slack DM threads after sending messages', async () => {
		const sentMessage = {
			id: '123.456',
			threadId: 'slack:D123:123.456',
		};
		const thread = {
			id: 'slack:D123:123.456',
			post: vi.fn().mockResolvedValue(sentMessage),
			subscribe: vi.fn().mockResolvedValue(undefined),
		};
		const chat = mock<ChatInstance>();
		chat.openDM.mockResolvedValue(thread as never);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(undefined);
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'send_dm',
			input: { userId: 'U123', message: { text: 'Hello' } },
			awaitResponse: false,
		});

		expect(chatIntegrationService.getChatInstanceForTools).toHaveBeenCalledWith('agent-1', slack);
		expect(thread.post).toHaveBeenCalledWith({ markdown: 'Hello' });
		expect(thread.subscribe).toHaveBeenCalled();
		expect(result).toEqual({
			ok: true,
			messageContext: {
				integrationConnectionId: 'slack:cred-a',
				platform: 'slack',
				target: {
					type: 'dm',
					userId: 'U123',
					threadId: 'slack:D123:123.456',
				},
				messageId: '123.456',
				updatedAt: expect.any(String),
			},
		});
	});

	it('opens a WhatsApp DM on the WhatsApp adapter instead of inferring it from the user ID', async () => {
		const sentMessage = { id: 'wamid.1', threadId: 'whatsapp:111:447700900123' };
		const thread = {
			id: 'whatsapp:111:447700900123',
			post: vi.fn().mockResolvedValue(sentMessage),
		};
		const adapter = { openDM: vi.fn().mockResolvedValue('whatsapp:111:447700900123') };
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue(adapter);
		chat.thread.mockReturnValue(thread as never);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors(
			[{ type: 'whatsapp', credentialId: 'cred-whatsapp' }],
			'agent-1',
		)[0];

		const result = await executor.execute({
			descriptor,
			action: 'send_dm',
			input: { userId: '447700900123', message: { text: 'Hello' } },
			awaitResponse: false,
		});

		expect(chat.getAdapter).toHaveBeenCalledWith('whatsapp');
		expect(adapter.openDM).toHaveBeenCalledWith('447700900123');
		expect(chat.openDM).not.toHaveBeenCalled();
		expect(chat.thread).toHaveBeenCalledWith('whatsapp:111:447700900123');
		expect(thread.post).toHaveBeenCalledWith({ markdown: 'Hello' });
		expect(result).toMatchObject({
			ok: true,
			messageContext: {
				target: { type: 'dm', userId: '447700900123', threadId: 'whatsapp:111:447700900123' },
				messageId: 'wamid.1',
			},
		});
	});

	describe('WhatsApp recipient check', () => {
		const setup = () => {
			const adapter = { openDM: vi.fn().mockResolvedValue('whatsapp:111:447700900123') };
			const thread = {
				id: 'whatsapp:111:447700900123',
				post: vi.fn().mockResolvedValue({ id: 'w1' }),
			};
			const chat = mock<ChatInstance>();
			chat.getAdapter.mockReturnValue(adapter);
			chat.thread.mockReturnValue(thread as never);
			const chatIntegrationService = mock<ChatIntegrationService>();
			chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
			const registry = buildRegistry();
			registry.register(createWhatsAppIntegration());
			const executor = new ChatIntegrationActionExecutor(
				chatIntegrationService,
				registry,
				new ChannelRateLimitGuard(),
				mock<AgentOutboundFiles>(),
			);
			const descriptor = getIntegrationToolConnectionDescriptors(
				[{ type: 'whatsapp', credentialId: 'cred-whatsapp' }],
				'agent-1',
			)[0];
			return { adapter, executor, descriptor };
		};

		it('refuses a send to another number from a customer chat', async () => {
			const { adapter, executor, descriptor } = setup();

			const result = await executor.execute({
				descriptor,
				action: 'send_dm',
				input: { userId: '447700900123', message: { text: 'Hello' } },
				awaitResponse: false,
				resourceId: integrationMemoryResourceId('whatsapp', '447397567320'),
			});

			expect(result).toMatchObject({ ok: false, error: { code: 'ACTION_DECLINED' } });
			expect(adapter.openDM).not.toHaveBeenCalled();
		});

		it('asks the integration about the recipient before an approval would start', () => {
			const { executor, descriptor } = setup();

			expect(
				executor.checkRecipient({
					descriptor,
					action: 'send_template',
					input: { userId: '447700900123' },
					resourceId: integrationMemoryResourceId('whatsapp', '447397567320'),
				}),
			).toEqual(expect.any(String));
			expect(
				executor.checkRecipient({
					descriptor,
					action: 'send_template',
					input: { userId: '447700900123' },
					resourceId: taskRunMemoryResourceId('task-1'),
				}),
			).toBeUndefined();
		});

		it('sends to any number from a scheduled task', async () => {
			const { adapter, executor, descriptor } = setup();

			const result = await executor.execute({
				descriptor,
				action: 'send_dm',
				input: { userId: '447700900123', message: { text: 'Hello' } },
				awaitResponse: false,
				resourceId: taskRunMemoryResourceId('task-1'),
			});

			expect(result).toMatchObject({ ok: true });
			expect(adapter.openDM).toHaveBeenCalledWith('447700900123');
		});
	});

	it('returns an unsupported-action error when the WhatsApp adapter cannot open a DM', async () => {
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue({});
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors(
			[{ type: 'whatsapp', credentialId: 'cred-whatsapp' }],
			'agent-1',
		)[0];

		const result = await executor.execute({
			descriptor,
			action: 'send_dm',
			input: { userId: '447700900123', message: { text: 'Hello' } },
			awaitResponse: false,
		});

		expect(result).toMatchObject({ ok: false });
		expect(chat.openDM).not.toHaveBeenCalled();
	});

	it('falls back to chat.openDM when a non-WhatsApp adapter cannot open a DM', async () => {
		const thread = { id: 'telegram:42', post: vi.fn().mockResolvedValue({ id: '1' }) };
		const chat = mock<ChatInstance>();
		chat.openDM.mockResolvedValue(thread as never);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([telegram], 'agent-1')[0];

		await executor.execute({
			descriptor,
			action: 'send_dm',
			input: { userId: '42', message: { text: 'Hello' } },
			awaitResponse: false,
		});

		expect(chat.getAdapter).toHaveBeenCalledWith('telegram');
		expect(chat.openDM).toHaveBeenCalledWith('42');
	});

	it('re-anchors a Slack DM at the sent message ts when openDM returns the channel pseudo-thread', async () => {
		// openDM returns the conversation-scoped pseudo-thread (empty thread_ts);
		// follow-ups arrive in the thread anchored at the sent message's own ts.
		const sentMessage = { id: '100.200', threadId: 'slack:D123:' };
		const dmThread = {
			id: 'slack:D123:',
			post: vi.fn().mockResolvedValue(sentMessage),
		};
		const sentThread = {
			id: 'slack:D123:100.200',
			subscribe: vi.fn().mockResolvedValue(undefined),
		};
		const chat = mock<ChatInstance>();
		chat.openDM.mockResolvedValue(dmThread as never);
		chat.thread.mockReturnValue(sentThread as never);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'send_dm',
			input: { userId: 'U123', message: { text: 'Hello' } },
			awaitResponse: false,
		});

		expect(chat.thread).toHaveBeenCalledWith('slack:D123:100.200');
		expect(sentThread.subscribe).toHaveBeenCalled();
		expect(result).toMatchObject({
			ok: true,
			messageContext: {
				target: { type: 'dm', userId: 'U123', threadId: 'slack:D123:100.200' },
				messageId: '100.200',
			},
		});
	});

	it('re-anchors a Slack channel post at the sent message ts', async () => {
		// A top-level channel post returns the channel pseudo-thread (empty
		// thread_ts); threaded replies arrive anchored at the sent message ts.
		const sentMessage = { id: '456.789', threadId: 'slack:C123:' };
		const channel = { post: vi.fn().mockResolvedValue(sentMessage) };
		const sentThread = { subscribe: vi.fn().mockResolvedValue(undefined) };
		const chat = mock<ChatInstance>();
		chat.channel.mockReturnValue(channel as never);
		chat.thread.mockReturnValue(sentThread as never);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'send_channel_message',
			input: { channelId: 'C123', message: { text: 'Scheduled update' } },
			awaitResponse: false,
		});

		expect(chat.thread).toHaveBeenCalledWith('slack:C123:456.789');
		expect(sentThread.subscribe).toHaveBeenCalled();
		expect(result).toMatchObject({
			ok: true,
			messageContext: {
				target: { type: 'channel', channelId: 'slack:C123', threadId: 'slack:C123:456.789' },
				messageId: '456.789',
			},
		});
	});

	it('posts generic message card buttons with their labels', async () => {
		const sentMessage = {
			id: '123.456',
			threadId: 'slack:C123:123.456',
		};
		const thread = {
			post: vi.fn().mockResolvedValue(sentMessage),
			subscribe: vi.fn().mockResolvedValue(undefined),
		};
		const chat = mock<ChatInstance>();
		chat.thread.mockReturnValue(thread as never);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const registry = buildRegistry();
		Container.set(ChatIntegrationRegistry, registry);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'respond',
			input: {
				message: {
					text: 'Approve/Reject button demo',
					card: {
						title: 'Approve / Reject Demo',
						components: [
							{ type: 'section', text: 'Choose an action.' },
							{ type: 'button', label: 'Approve', value: 'approve', style: 'primary' },
							{ type: 'button', label: 'Reject', value: 'reject', style: 'danger' },
							{ type: 'button', label: 'Revise', value: 'revise' },
						],
					},
				},
			},
			awaitResponse: true,
			runId: 'run-1',
			toolCallId: 'tool-1',
			currentMessageContext: {
				integrationConnectionId: 'slack:cred-a',
				platform: 'slack',
				target: {
					type: 'thread',
					threadId: 'slack:C123:123.456',
					channelId: 'slack:C123',
				},
				messageId: '123.456',
				updatedAt: '2026-05-18T10:00:00.000Z',
			},
		});

		expect(result).toEqual(expect.objectContaining({ ok: true }));
		const postable = thread.post.mock.calls[0][0] as {
			card: { children: Array<{ type: string; children?: Array<{ label?: string }> }> };
		};
		const actions = postable.card.children.find((child) => child.type === 'actions');
		expect(actions?.children?.map((button) => button.label)).toEqual([
			'Approve',
			'Reject',
			'Revise',
		]);
	});

	describe('json-render spec', () => {
		const currentMessageContext = {
			integrationConnectionId: 'slack:cred-a',
			platform: 'slack',
			target: {
				type: 'thread' as const,
				threadId: 'slack:C123:123.456',
				channelId: 'slack:C123',
			},
			messageId: '123.456',
			updatedAt: '2026-05-18T10:00:00.000Z',
		};

		const setup = () => {
			const thread = {
				post: vi.fn().mockResolvedValue({ id: '123.456', threadId: 'slack:C123:123.456' }),
				subscribe: vi.fn().mockResolvedValue(undefined),
			};
			const chat = mock<ChatInstance>();
			chat.thread.mockReturnValue(thread as never);
			const chatIntegrationService = mock<ChatIntegrationService>();
			chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
			const registry = buildRegistry();
			Container.set(ChatIntegrationRegistry, registry);
			const executor = new ChatIntegrationActionExecutor(
				chatIntegrationService,
				registry,
				new ChannelRateLimitGuard(),
				mock<AgentOutboundFiles>(),
			);
			const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];
			return { thread, executor, descriptor };
		};

		it('posts a table spec as a native card', async () => {
			const { thread, executor, descriptor } = setup();

			const result = await executor.execute({
				descriptor,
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
				awaitResponse: false,
				currentMessageContext,
			});

			expect(result).toEqual(expect.objectContaining({ ok: true }));
			const postable = thread.post.mock.calls[0][0] as {
				card: { children: Array<{ type: string; rows?: string[][] }> };
			};
			expect(postable.card.children).toEqual([
				expect.objectContaining({ type: 'table', rows: [['agent_cards', '10%']] }),
			]);
		});

		it('returns the spec issues to the model when a component is invalid', async () => {
			const { thread, executor, descriptor } = setup();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: {
					message: {
						spec: {
							root: 'card',
							elements: {
								card: { type: 'Card', props: { title: 'Broken' }, children: ['table'] },
								table: { type: 'Table', props: { rows: [['a', '100%']] }, children: [] },
							},
						},
					},
				},
				awaitResponse: false,
				currentMessageContext,
			});

			expect(result).toEqual(expect.objectContaining({ ok: false }));
			expect(JSON.stringify(result)).toContain('headers');
			expect(thread.post).not.toHaveBeenCalled();
		});
	});

	it('shortens Telegram action card callback payloads before posting', async () => {
		const sentMessage = {
			id: 'telegram-message-1',
			threadId: 'telegram-thread-1',
		};
		const thread = {
			post: vi.fn().mockResolvedValue(sentMessage),
		};
		const chat = mock<ChatInstance>();
		chat.thread.mockReturnValue(thread as never);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const shortenCallback = vi.fn(async (_actionId: string, _value: string, _label?: string) => ({
			id: 'short1234',
			value: '',
		}));
		Object.assign(chatIntegrationService, {
			getShortenCallback: vi.fn().mockReturnValue(shortenCallback),
		});
		const registry = buildRegistry();
		registry.register(new ShortCallbackTelegramIntegration());
		Container.set(ChatIntegrationRegistry, registry);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([telegram], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'respond',
			input: {
				message: {
					text: 'Telegram callback repro',
					card: {
						components: [
							{ type: 'section', text: 'Click Approve to continue.' },
							{ type: 'button', label: 'Approve', value: 'approve', style: 'primary' },
						],
					},
				},
			},
			awaitResponse: true,
			runId: 'run-1234567890',
			toolCallId: 'tool-call-1234567890',
			currentMessageContext: {
				integrationConnectionId: 'telegram:cred-telegram',
				platform: 'telegram',
				target: {
					type: 'thread',
					threadId: 'telegram-thread-1',
				},
				messageId: 'telegram-message-0',
				updatedAt: '2026-05-18T10:00:00.000Z',
			},
		});

		expect(result).toEqual(expect.objectContaining({ ok: true }));
		expect(chatIntegrationService.getShortenCallback).toHaveBeenCalledWith(
			'agent-1',
			{ type: 'telegram', credentialId: 'cred-telegram' },
			{ groupId: JSON.stringify(['run-1234567890', 'tool-call-1234567890']) },
		);
		expect(shortenCallback).toHaveBeenCalledWith(
			'resume:run-1234567890:tool-call-1234567890:0',
			JSON.stringify({ type: 'button', value: 'approve' }),
			'Approve',
		);
		expect(mockButton).toHaveBeenLastCalledWith({
			id: 'short1234',
			label: 'Approve',
			style: 'primary',
			value: '',
		});
	});

	it('edits an explicit message in the current Telegram conversation', async () => {
		const editMessage = vi.fn().mockResolvedValue({
			id: '123456:1000',
			threadId: 'telegram:123456',
			raw: {},
		});
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue({ editMessage });
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const registry = buildRegistry();
		registry.register(new ShortCallbackTelegramIntegration());
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([telegram], 'agent-1', () => ({
			actions: ['respond', 'send_dm', 'edit_message'],
		}))[0];
		const currentMessageContext = {
			integrationConnectionId: 'telegram:cred-telegram',
			platform: 'telegram',
			target: { type: 'thread' as const, threadId: 'telegram:123456' },
			messageId: '123456:11',
			interactingUserId: '123456',
			updatedAt: '2026-05-18T10:00:00.000Z',
		};

		const result = await executor.execute({
			descriptor,
			action: 'edit_message',
			input: { messageId: '123456:1000', message: { text: 'Updated status' } },
			awaitResponse: false,
			currentMessageContext,
		});

		expect(chat.getAdapter).toHaveBeenCalledWith('telegram');
		expect(editMessage).toHaveBeenCalledWith('telegram:123456', '123456:1000', {
			markdown: 'Updated status',
		});
		expect(result).toEqual({
			ok: true,
			messageContext: {
				...currentMessageContext,
				messageId: '123456:1000',
				updatedAt: expect.any(String),
			},
		});
	});

	it('returns a structured error when edit_message has no current thread', async () => {
		const editMessage = vi.fn();
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue({ editMessage });
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const registry = buildRegistry();
		registry.register(new ShortCallbackTelegramIntegration());
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([telegram], 'agent-1', () => ({
			actions: ['respond', 'send_dm', 'edit_message'],
		}))[0];

		const result = await executor.execute({
			descriptor,
			action: 'edit_message',
			input: { messageId: '123456:1000', message: { text: 'Updated status' } },
			awaitResponse: false,
			currentMessageContext: {
				integrationConnectionId: 'telegram:cred-telegram',
				platform: 'telegram',
				target: { type: 'channel', channelId: 'telegram:123456' },
				updatedAt: '2026-05-18T10:00:00.000Z',
			},
		});

		expect(chat.getAdapter).not.toHaveBeenCalled();
		expect(editMessage).not.toHaveBeenCalled();
		expect(result).toEqual({
			ok: false,
			error: {
				code: 'NO_MESSAGE_CONTEXT',
				message: 'There is no current conversation to edit. Send a message first, then try again.',
			},
		});
	});

	it('returns a structured error when the active adapter cannot edit messages', async () => {
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue({});
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const registry = buildRegistry();
		registry.register(new ShortCallbackTelegramIntegration());
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([telegram], 'agent-1', () => ({
			actions: ['respond', 'send_dm', 'edit_message'],
		}))[0];

		const result = await executor.execute({
			descriptor,
			action: 'edit_message',
			input: { messageId: '123456:1000', message: { text: 'Updated status' } },
			awaitResponse: false,
			currentMessageContext: {
				integrationConnectionId: 'telegram:cred-telegram',
				platform: 'telegram',
				target: { type: 'thread', threadId: 'telegram:123456' },
				updatedAt: '2026-05-18T10:00:00.000Z',
			},
		});

		expect(result).toEqual({
			ok: false,
			error: {
				code: 'UNSUPPORTED_ACTION',
				message: "The telegram integration can't edit messages. Use a supported action instead.",
			},
		});
	});

	it('maps and shortens callbacks when editing a Telegram rich card', async () => {
		const editMessage = vi.fn().mockResolvedValue({
			id: '123456:1000',
			threadId: 'telegram:123456',
			raw: {},
		});
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue({ editMessage });
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const shortenCallback = vi.fn(async (_actionId: string, _value: string) => ({
			id: 'short1234',
			value: '',
		}));
		Object.assign(chatIntegrationService, {
			getShortenCallback: vi.fn().mockReturnValue(shortenCallback),
		});
		const registry = buildRegistry();
		registry.register(new ShortCallbackTelegramIntegration());
		Container.set(ChatIntegrationRegistry, registry);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([telegram], 'agent-1', () => ({
			actions: ['respond', 'send_dm', 'edit_message'],
		}))[0];

		const result = await executor.execute({
			descriptor,
			action: 'edit_message',
			input: {
				messageId: '123456:1000',
				message: {
					text: 'Choose the next step',
					card: {
						components: [
							{ type: 'section', text: 'Review the updated status.' },
							{ type: 'button', label: 'Approve', value: 'approve', style: 'primary' },
						],
					},
				},
			},
			awaitResponse: true,
			runId: 'run-1',
			toolCallId: 'tool-1',
			currentMessageContext: {
				integrationConnectionId: 'telegram:cred-telegram',
				platform: 'telegram',
				target: { type: 'thread', threadId: 'telegram:123456' },
				messageId: '123456:11',
				updatedAt: '2026-05-18T10:00:00.000Z',
			},
		});

		expect(result).toEqual(expect.objectContaining({ ok: true }));
		expect(shortenCallback).toHaveBeenCalledWith(
			'resume:run-1:tool-1:0',
			JSON.stringify({ type: 'button', value: 'approve' }),
			'Approve',
		);
		expect(chatIntegrationService.getShortenCallback).toHaveBeenCalledWith(
			'agent-1',
			{ type: 'telegram', credentialId: 'cred-telegram' },
			{ groupId: JSON.stringify(['run-1', 'tool-1']) },
		);
		expect(editMessage).toHaveBeenCalledWith(
			'telegram:123456',
			'123456:1000',
			expect.objectContaining({ card: expect.any(Object) }),
		);
		expect(mockButton).toHaveBeenLastCalledWith({
			id: 'short1234',
			label: 'Approve',
			style: 'primary',
			value: '',
		});
	});

	it('adds Slack reactions to the current message context', async () => {
		const slackAdapter = {
			addReaction: vi.fn().mockResolvedValue(undefined),
		};
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue(slackAdapter);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: { emoji: 'eyes' },
			awaitResponse: false,
			currentMessageContext: {
				integrationConnectionId: 'slack:cred-a',
				platform: 'slack',
				target: {
					type: 'thread',
					threadId: 'slack:C123:123.456',
					channelId: 'slack:C123',
				},
				messageId: '123.456',
				updatedAt: '2026-05-18T10:00:00.000Z',
			},
		});

		expect(slackAdapter.addReaction).toHaveBeenCalledWith('slack:C123:123.456', '123.456', 'eyes');
		expect(result).toEqual({
			ok: true,
			reaction: {
				emoji: 'eyes',
				threadId: 'slack:C123:123.456',
				messageId: '123.456',
			},
			messageContext: {
				integrationConnectionId: 'slack:cred-a',
				platform: 'slack',
				target: {
					type: 'thread',
					threadId: 'slack:C123:123.456',
					channelId: 'slack:C123',
				},
				messageId: '123.456',
				updatedAt: expect.any(String),
			},
		});
	});

	it('adds Slack reactions to an explicit message target', async () => {
		const slackAdapter = {
			addReaction: vi.fn().mockResolvedValue(undefined),
		};
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue(slackAdapter);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: {
				emoji: ':white_check_mark:',
				threadId: 'slack:C999:999.000',
				messageId: '999.000',
			},
			awaitResponse: false,
		});

		expect(slackAdapter.addReaction).toHaveBeenCalledWith(
			'slack:C999:999.000',
			'999.000',
			':white_check_mark:',
		);
		expect(result).toEqual({
			ok: true,
			reaction: {
				emoji: ':white_check_mark:',
				threadId: 'slack:C999:999.000',
				messageId: '999.000',
			},
			messageContext: {
				integrationConnectionId: 'slack:cred-a',
				platform: 'slack',
				target: {
					type: 'thread',
					threadId: 'slack:C999:999.000',
					channelId: 'slack:C999',
				},
				messageId: '999.000',
				updatedAt: expect.any(String),
			},
		});
	});

	it('adds Discord reactions to the inbound message after sending a DM', async () => {
		const addReaction = vi.fn().mockResolvedValue(undefined);
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue({ addReaction });
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([discord], 'agent-1')[0];
		const inboundThreadId = 'discord:800000000000000001:700000000000000001:600000000000000001';
		const inboundTarget = {
			type: 'thread' as const,
			threadId: inboundThreadId,
			channelId: 'discord:800000000000000001:700000000000000001',
		};
		const currentMessageContext = {
			integrationConnectionId: 'discord:cred-discord',
			platform: 'discord',
			target: {
				type: 'dm' as const,
				userId: 'user-1',
				threadId: 'discord:@me:dm-thread',
			},
			messageId: 'dm-message',
			replyTarget: inboundTarget,
			replyMessageId: 'message-1',
			updatedAt: '2026-08-04T00:00:00.000Z',
		};

		const explicitReaction = await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: { emoji: '✅', messageId: 'message-1' },
			awaitResponse: false,
			currentMessageContext,
		});
		expect(explicitReaction).toMatchObject({
			ok: true,
			reaction: { emoji: '✅', threadId: inboundThreadId, messageId: 'message-1' },
			messageContext: {
				integrationConnectionId: 'discord:cred-discord',
				platform: 'discord',
				target: {
					type: 'dm',
					userId: 'user-1',
					threadId: 'discord:@me:dm-thread',
				},
				messageId: 'dm-message',
			},
		});

		const nextMessageContext =
			explicitReaction.ok && 'messageContext' in explicitReaction
				? explicitReaction.messageContext
				: undefined;
		await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: { emoji: '📨' },
			awaitResponse: false,
			currentMessageContext: nextMessageContext,
		});

		expect(addReaction).toHaveBeenNthCalledWith(1, inboundThreadId, 'message-1', '✅');
		expect(addReaction).toHaveBeenNthCalledWith(2, 'discord:@me:dm-thread', 'dm-message', '📨');
	});

	it('keeps an explicit reaction thread current when its message ID matches the reply target', async () => {
		const addReaction = vi.fn().mockResolvedValue(undefined);
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue({ addReaction });
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([discord], 'agent-1')[0];
		const explicitThreadId = 'discord:800000000000000001:700000000000000002:600000000000000001';

		const explicitReaction = await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: { emoji: '✅', threadId: explicitThreadId, messageId: 'message-1' },
			awaitResponse: false,
			currentMessageContext: {
				integrationConnectionId: 'discord:cred-discord',
				platform: 'discord',
				target: {
					type: 'dm',
					userId: 'user-1',
					threadId: 'discord:@me:dm-thread',
				},
				messageId: 'dm-message',
				replyTarget: {
					type: 'thread',
					threadId: 'discord:800000000000000001:700000000000000001:600000000000000001',
					channelId: 'discord:800000000000000001:700000000000000001',
				},
				replyMessageId: 'message-1',
				updatedAt: '2026-08-04T00:00:00.000Z',
			},
		});
		expect(explicitReaction).toMatchObject({
			ok: true,
			messageContext: {
				target: { type: 'thread', threadId: explicitThreadId },
				messageId: 'message-1',
			},
		});

		const nextMessageContext =
			explicitReaction.ok && 'messageContext' in explicitReaction
				? explicitReaction.messageContext
				: undefined;
		await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: { emoji: '📨' },
			awaitResponse: false,
			currentMessageContext: nextMessageContext,
		});

		expect(addReaction).toHaveBeenNthCalledWith(1, explicitThreadId, 'message-1', '✅');
		expect(addReaction).toHaveBeenNthCalledWith(2, explicitThreadId, 'message-1', '📨');
	});

	it('returns a structured error when a Slack reaction has no message target', async () => {
		const slackAdapter = {
			addReaction: vi.fn().mockResolvedValue(undefined),
		};
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue(slackAdapter);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: { emoji: 'eyes' },
			awaitResponse: false,
		});

		expect(slackAdapter.addReaction).not.toHaveBeenCalled();
		expect(result).toEqual({
			ok: false,
			error: {
				code: 'NO_MESSAGE_CONTEXT',
				message: 'Slack reactions require a messageId and threadId or current message context.',
			},
		});
	});

	it('returns a structured error when the selected connection is unavailable', async () => {
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(undefined);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'send_dm',
			input: { userId: 'U123', message: { text: 'Hello' } },
			awaitResponse: false,
		});

		expect(result).toEqual({
			ok: false,
			error: {
				code: 'CONNECTION_NOT_AVAILABLE',
				message: 'The integration connection is not currently available.',
			},
		});
	});

	it('creates Linear issues and returns issue message context', async () => {
		const issue = {
			id: 'issue-uuid',
			identifier: 'ENG-123',
			title: 'Fix signup',
			description: 'Signup fails for invited users',
			url: 'https://linear.app/n8n/issue/ENG-123/fix-signup',
			createdAt: new Date('2026-05-18T10:00:00.000Z'),
			updatedAt: new Date('2026-05-18T10:01:00.000Z'),
			state: Promise.resolve({ id: 'state-1', name: 'Todo', type: 'unstarted' }),
			assignee: Promise.resolve({
				id: 'user-1',
				name: 'Michael Drury',
				displayName: 'Michael',
				email: 'michael@example.com',
				active: true,
				app: false,
				isAssignable: true,
				isMentionable: true,
				url: 'https://linear.app/n8n/profiles/user-1',
			}),
			labels: vi.fn().mockResolvedValue({ nodes: [{ id: 'label-1', name: 'Bug' }] }),
		};
		const linearClient = {
			createIssue: vi.fn().mockResolvedValue({
				issue: Promise.resolve(issue),
				issueId: 'issue-uuid',
			}),
		};
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue({ client: linearClient });
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([linear], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'create_issue',
			input: {
				teamId: 'team-1',
				title: 'Fix signup',
				description: 'Signup fails for invited users',
				assigneeId: 'user-1',
				projectId: 'project-1',
				labelIds: ['label-1'],
				priority: 2,
				stateId: 'state-1',
				parentId: 'parent-issue-1',
			},
			awaitResponse: false,
		});

		expect(linearClient.createIssue).toHaveBeenCalledWith({
			teamId: 'team-1',
			title: 'Fix signup',
			description: 'Signup fails for invited users',
			assigneeId: 'user-1',
			projectId: 'project-1',
			labelIds: ['label-1'],
			priority: 2,
			stateId: 'state-1',
			parentId: 'parent-issue-1',
		});
		expect(result).toEqual({
			ok: true,
			issue: {
				issueId: 'issue-uuid',
				identifier: 'ENG-123',
				title: 'Fix signup',
				description: 'Signup fails for invited users',
				url: 'https://linear.app/n8n/issue/ENG-123/fix-signup',
				state: { id: 'state-1', name: 'Todo', type: 'unstarted' },
				assignee: {
					userId: 'user-1',
					name: 'Michael Drury',
					displayName: 'Michael',
					email: 'michael@example.com',
					active: true,
					isBot: false,
					isAssignable: true,
					isMentionable: true,
					url: 'https://linear.app/n8n/profiles/user-1',
				},
				labels: [{ labelId: 'label-1', name: 'Bug' }],
				createdAt: '2026-05-18T10:00:00.000Z',
				updatedAt: '2026-05-18T10:01:00.000Z',
			},
			messageContext: {
				integrationConnectionId: 'linear:cred-linear',
				platform: 'linear',
				target: { type: 'thread', threadId: 'linear:issue-uuid' },
				subject: {
					type: 'issue',
					id: 'ENG-123',
					title: 'Fix signup',
					description: 'Signup fails for invited users',
					url: 'https://linear.app/n8n/issue/ENG-123/fix-signup',
					status: 'Todo',
					labels: ['Bug'],
					assignee: { id: 'user-1', name: 'Michael Drury' },
				},
				updatedAt: expect.any(String),
			},
		});
	});

	it('creates Linear comments and returns comment message context', async () => {
		const comment = {
			id: 'comment-1',
			body: 'I can reproduce this.',
			url: 'https://linear.app/n8n/issue/ENG-123#comment-1',
			createdAt: new Date('2026-05-18T10:02:00.000Z'),
			updatedAt: new Date('2026-05-18T10:03:00.000Z'),
			user: Promise.resolve({
				id: 'user-1',
				name: 'Michael Drury',
				displayName: 'Michael',
				email: 'michael@example.com',
				active: true,
				app: false,
			}),
		};
		const linearClient = {
			createComment: vi.fn().mockResolvedValue({
				comment: Promise.resolve(comment),
				commentId: 'comment-1',
			}),
		};
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue({ client: linearClient });
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([linear], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'create_comment',
			input: {
				issueId: 'issue-uuid',
				body: 'I can reproduce this.',
				parentCommentId: 'parent-1',
			},
			awaitResponse: false,
		});

		expect(linearClient.createComment).toHaveBeenCalledWith({
			issueId: 'issue-uuid',
			body: 'I can reproduce this.',
			parentId: 'parent-1',
		});
		expect(result).toEqual({
			ok: true,
			comment: {
				commentId: 'comment-1',
				body: 'I can reproduce this.',
				url: 'https://linear.app/n8n/issue/ENG-123#comment-1',
				createdAt: '2026-05-18T10:02:00.000Z',
				updatedAt: '2026-05-18T10:03:00.000Z',
				author: {
					userId: 'user-1',
					name: 'Michael Drury',
					displayName: 'Michael',
					email: 'michael@example.com',
					active: true,
					isBot: false,
				},
			},
			messageContext: {
				integrationConnectionId: 'linear:cred-linear',
				platform: 'linear',
				target: { type: 'thread', threadId: 'linear:issue-uuid:c:parent-1' },
				messageId: 'comment-1',
				subject: { type: 'issue', id: 'issue-uuid' },
				updatedAt: expect.any(String),
			},
		});
	});

	it('updates Linear issues and returns updated issue message context', async () => {
		const issue = {
			id: 'issue-uuid',
			identifier: 'ENG-123',
			title: 'Updated signup fix',
			description: 'Updated description',
			url: 'https://linear.app/n8n/issue/ENG-123/fix-signup',
			updatedAt: new Date('2026-05-18T10:05:00.000Z'),
			state: Promise.resolve({ id: 'state-2', name: 'In Progress', type: 'started' }),
			labels: vi.fn().mockResolvedValue({ nodes: [{ id: 'label-2', name: 'Customer' }] }),
		};
		const linearClient = {
			updateIssue: vi.fn().mockResolvedValue({
				issue: Promise.resolve(issue),
			}),
		};
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue({ client: linearClient });
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([linear], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'update_issue',
			input: {
				issueId: 'issue-uuid',
				title: 'Updated signup fix',
				description: null,
				assigneeId: null,
				projectId: 'project-1',
				labelIds: ['label-2'],
				priority: 3,
				stateId: 'state-2',
			},
			awaitResponse: false,
		});

		expect(linearClient.updateIssue).toHaveBeenCalledWith('issue-uuid', {
			title: 'Updated signup fix',
			description: null,
			assigneeId: null,
			projectId: 'project-1',
			labelIds: ['label-2'],
			priority: 3,
			stateId: 'state-2',
		});
		expect(result).toEqual({
			ok: true,
			issue: {
				issueId: 'issue-uuid',
				identifier: 'ENG-123',
				title: 'Updated signup fix',
				description: 'Updated description',
				url: 'https://linear.app/n8n/issue/ENG-123/fix-signup',
				state: { id: 'state-2', name: 'In Progress', type: 'started' },
				labels: [{ labelId: 'label-2', name: 'Customer' }],
				updatedAt: '2026-05-18T10:05:00.000Z',
			},
			messageContext: {
				integrationConnectionId: 'linear:cred-linear',
				platform: 'linear',
				target: { type: 'thread', threadId: 'linear:issue-uuid' },
				subject: {
					type: 'issue',
					id: 'ENG-123',
					title: 'Updated signup fix',
					description: 'Updated description',
					url: 'https://linear.app/n8n/issue/ENG-123/fix-signup',
					status: 'In Progress',
					labels: ['Customer'],
				},
				updatedAt: expect.any(String),
			},
		});
	});

	describe('respond in chat-triggered turns', () => {
		const chatTurnTarget = {
			type: 'thread' as const,
			threadId: 'slack:C123:123.456',
			channelId: 'slack:C123',
		};
		const chatTurnContext = {
			integrationConnectionId: 'slack:cred-a',
			platform: 'slack',
			target: chatTurnTarget,
			replyExpectation: 'required' as const,
			replyTarget: chatTurnTarget,
			updatedAt: '2026-05-18T10:00:00.000Z',
		};

		function buildExecutor() {
			const thread = { post: vi.fn().mockResolvedValue({ id: '123.457' }) };
			const chat = mock<ChatInstance>();
			chat.thread.mockReturnValue(thread as never);
			const chatIntegrationService = mock<ChatIntegrationService>();
			chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
			const registry = buildRegistry();
			Container.set(ChatIntegrationRegistry, registry);
			const executor = new ChatIntegrationActionExecutor(
				chatIntegrationService,
				registry,
				new ChannelRateLimitGuard(),
				mock<AgentOutboundFiles>(),
			);
			const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];
			return { executor, descriptor, thread };
		}

		it('rejects a text-only respond because the reply text is already delivered', async () => {
			const { executor, descriptor, thread } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Hello again' } },
				awaitResponse: false,
				currentMessageContext: chatTurnContext,
			});

			expect(result).toEqual({
				ok: false,
				error: {
					code: 'ACTION_FAILED',
					message: expect.stringContaining('already delivered'),
				},
			});
			expect(thread.post).not.toHaveBeenCalled();
		});

		it('allows a respond that carries a card', async () => {
			const { executor, descriptor, thread } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: {
					message: {
						text: 'Summary',
						card: { components: [{ type: 'section', text: 'Details' }] },
					},
				},
				awaitResponse: false,
				currentMessageContext: chatTurnContext,
			});

			expect(result).toEqual(expect.objectContaining({ ok: true }));
			expect(thread.post).toHaveBeenCalled();
		});

		it('allows a text-only respond outside chat-triggered turns', async () => {
			const { executor, descriptor, thread } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Task update' } },
				awaitResponse: false,
				currentMessageContext: { ...chatTurnContext, replyExpectation: undefined },
			});

			expect(result).toEqual(expect.objectContaining({ ok: true }));
			expect(thread.post).toHaveBeenCalledWith({ markdown: 'Task update' });
		});

		it('allows a text-only respond after the action target changes', async () => {
			const { executor, descriptor, thread } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'DM follow-up' } },
				awaitResponse: false,
				currentMessageContext: {
					...chatTurnContext,
					target: { type: 'dm', userId: 'U123', threadId: 'slack:D123:' },
					replyTarget: chatTurnContext.target,
				},
			});

			expect(result).toEqual(expect.objectContaining({ ok: true }));
			expect(thread.post).toHaveBeenCalledWith({ markdown: 'DM follow-up' });
		});
	});

	describe('do_not_respond', () => {
		const slackMessageContext = {
			integrationConnectionId: 'slack:cred-a',
			platform: 'slack',
			target: {
				type: 'thread' as const,
				threadId: 'slack:C123:123.456',
				channelId: 'slack:C123',
			},
			updatedAt: '2026-05-18T10:00:00.000Z',
		};

		it('succeeds without touching the chat instance when the reply is optional', async () => {
			const chatIntegrationService = mock<ChatIntegrationService>();
			const executor = new ChatIntegrationActionExecutor(
				chatIntegrationService,
				buildRegistry(),
				new ChannelRateLimitGuard(),
				mock<AgentOutboundFiles>(),
			);
			const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

			const result = await executor.execute({
				descriptor,
				action: 'do_not_respond',
				input: {},
				awaitResponse: false,
				currentMessageContext: { ...slackMessageContext, replyExpectation: 'optional' },
			});

			expect(result).toEqual({
				ok: true,
				silent: true,
				note: expect.stringContaining('No reply will be sent'),
			});
			expect(chatIntegrationService.getChatInstanceForTools).not.toHaveBeenCalled();
		});

		it('returns the reason for the run record', async () => {
			const chatIntegrationService = mock<ChatIntegrationService>();
			const executor = new ChatIntegrationActionExecutor(
				chatIntegrationService,
				buildRegistry(),
				new ChannelRateLimitGuard(),
				mock<AgentOutboundFiles>(),
			);
			const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

			const result = await executor.execute({
				descriptor,
				action: 'do_not_respond',
				input: { reason: 'not delivered, no suitable template' },
				awaitResponse: false,
				currentMessageContext: { ...slackMessageContext, replyExpectation: 'optional' },
			});

			expect(result).toEqual({
				ok: true,
				silent: true,
				reason: 'not delivered, no suitable template',
				note: expect.stringContaining('No reply will be sent'),
			});
		});

		it('rejects when the reply expectation is required', async () => {
			const chatIntegrationService = mock<ChatIntegrationService>();
			const executor = new ChatIntegrationActionExecutor(
				chatIntegrationService,
				buildRegistry(),
				new ChannelRateLimitGuard(),
				mock<AgentOutboundFiles>(),
			);
			const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

			const result = await executor.execute({
				descriptor,
				action: 'do_not_respond',
				input: {},
				awaitResponse: false,
				currentMessageContext: { ...slackMessageContext, replyExpectation: 'required' },
			});

			expect(result).toEqual({
				ok: false,
				error: { code: 'REPLY_REQUIRED', message: expect.stringContaining('reply is expected') },
			});
			expect(chatIntegrationService.getChatInstanceForTools).not.toHaveBeenCalled();
		});

		it('rejects when the reply expectation is unset or the message context is missing', async () => {
			const chatIntegrationService = mock<ChatIntegrationService>();
			const executor = new ChatIntegrationActionExecutor(
				chatIntegrationService,
				buildRegistry(),
				new ChannelRateLimitGuard(),
				mock<AgentOutboundFiles>(),
			);
			const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

			for (const currentMessageContext of [slackMessageContext, undefined]) {
				const result = await executor.execute({
					descriptor,
					action: 'do_not_respond',
					input: {},
					awaitResponse: false,
					currentMessageContext,
				});

				expect(result).toEqual({
					ok: false,
					error: { code: 'REPLY_REQUIRED', message: expect.any(String) },
				});
			}
			expect(chatIntegrationService.getChatInstanceForTools).not.toHaveBeenCalled();
		});
	});
});

// ---------------------------------------------------------------------------
// Rate-limit handling
// ---------------------------------------------------------------------------

describe('ChatIntegrationActionExecutor — rate-limit handling', () => {
	it('returns RATE_LIMIT_EXCEEDED when the adapter throws a 429', async () => {
		const slackAdapter = {
			addReaction: vi
				.fn()
				.mockRejectedValue(Object.assign(new Error('rate limited'), { response: { status: 429 } })),
		};
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue(slackAdapter);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const guard = new ChannelRateLimitGuard();
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			guard,
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: { emoji: 'eyes' },
			awaitResponse: false,
			currentMessageContext: {
				integrationConnectionId: 'slack:cred-a',
				platform: 'slack',
				target: {
					type: 'thread',
					threadId: 'slack:C123:123.456',
					channelId: 'slack:C123',
				},
				messageId: '123.456',
				updatedAt: '2026-05-18T10:00:00.000Z',
			},
		});

		expect(result).toEqual({
			ok: false,
			error: {
				code: 'RATE_LIMIT_EXCEEDED',
				message: expect.stringContaining('Slack'),
			},
		});
		expect(guard.isBlocked('slack:cred-a')).toBe(true);
	});

	it('does not call the adapter again on a blocked connection', async () => {
		const slackAdapter = {
			addReaction: vi
				.fn()
				.mockRejectedValue(Object.assign(new Error('rate limited'), { response: { status: 429 } })),
		};
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue(slackAdapter);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const guard = new ChannelRateLimitGuard();
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			guard,
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const ctx: IntegrationMessageContext = {
			integrationConnectionId: 'slack:cred-a',
			platform: 'slack',
			target: {
				type: 'thread',
				threadId: 'slack:C123:123.456',
				channelId: 'slack:C123',
			},
			messageId: '123.456',
			updatedAt: '2026-05-18T10:00:00.000Z',
		};

		// First call: 429 → records the block
		await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: { emoji: 'eyes' },
			awaitResponse: false,
			currentMessageContext: ctx,
		});

		expect(slackAdapter.addReaction).toHaveBeenCalledTimes(1);

		// Second call: blocked → adapter never called
		const result2 = await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: { emoji: 'thumbsup' },
			awaitResponse: false,
			currentMessageContext: ctx,
		});

		expect(slackAdapter.addReaction).toHaveBeenCalledTimes(1);
		expect(chatIntegrationService.getChatInstanceForTools).toHaveBeenCalledTimes(1);
		expect(result2).toEqual({
			ok: false,
			error: {
				code: 'RATE_LIMIT_EXCEEDED',
				message: expect.stringContaining('Slack'),
			},
		});
	});

	it('still returns ACTION_FAILED for a non-429 error', async () => {
		const slackAdapter = {
			addReaction: vi.fn().mockRejectedValue(new Error('network failure')),
		};
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue(slackAdapter);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const guard = new ChannelRateLimitGuard();
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			buildRegistry(),
			guard,
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([slack], 'agent-1')[0];

		const result = await executor.execute({
			descriptor,
			action: 'add_reaction',
			input: { emoji: 'eyes' },
			awaitResponse: false,
			currentMessageContext: {
				integrationConnectionId: 'slack:cred-a',
				platform: 'slack',
				target: {
					type: 'thread',
					threadId: 'slack:C123:123.456',
					channelId: 'slack:C123',
				},
				messageId: '123.456',
				updatedAt: '2026-05-18T10:00:00.000Z',
			},
		});

		expect(result).toEqual({
			ok: false,
			error: {
				code: 'ACTION_FAILED',
				message: 'network failure',
			},
		});
		expect(guard.isBlocked('slack:cred-a')).toBe(false);
	});
});

describe('ChatIntegrationActionExecutor — Teams sends without an inbound message', () => {
	const teams: AgentIntegrationConfig = { type: 'teams', credentialId: 'cred-teams' };

	function setup(adapter: Record<string, unknown> = {}) {
		const registry = new ChatIntegrationRegistry();
		registry.register(new TeamsIntegration(mock<Logger>(), mock<AgentRepository>()));
		const chat = mock<ChatInstance>();
		chat.getAdapter.mockReturnValue(adapter);
		const chatIntegrationService = mock<ChatIntegrationService>();
		chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
		const executor = new ChatIntegrationActionExecutor(
			chatIntegrationService,
			registry,
			new ChannelRateLimitGuard(),
			mock<AgentOutboundFiles>(),
		);
		const descriptor = getIntegrationToolConnectionDescriptors([teams], 'agent-1')[0];
		return { chat, executor, descriptor };
	}

	it('opens a DM for an Entra object ID through the Teams adapter', async () => {
		const objectId = '6b1f0c4e-1111-4222-8333-944455556666';
		const thread = {
			id: 'teams:dm',
			post: vi.fn().mockResolvedValue({ id: 'msg-1', threadId: 'teams:dm' }),
		};
		const openDM = vi.fn().mockResolvedValue('teams:dm');
		const { chat, executor, descriptor } = setup({ openDM });
		chat.thread.mockReturnValue(thread as never);

		const result = await executor.execute({
			descriptor,
			action: 'send_dm',
			input: { userId: objectId, message: { text: 'Morning brief' } },
			awaitResponse: false,
		});

		expect(openDM).toHaveBeenCalledWith(objectId);
		expect(chat.openDM).not.toHaveBeenCalled();
		expect(thread.post).toHaveBeenCalledWith({ markdown: 'Morning brief' });
		expect(result).toMatchObject({
			ok: true,
			messageContext: { target: { type: 'dm', userId: objectId, threadId: 'teams:dm' } },
		});
	});

	it('posts to a raw Teams conversation ID', async () => {
		const channel = { post: vi.fn().mockResolvedValue({ id: 'msg-1' }) };
		const encodeThreadId = vi.fn(() => 'teams:encoded');
		const { chat, executor, descriptor } = setup({ encodeThreadId });
		chat.channel.mockReturnValue(channel as never);

		const result = await executor.execute({
			descriptor,
			action: 'send_channel_message',
			input: { channelId: '19:abc@thread.tacv2', message: { text: 'Morning brief' } },
			awaitResponse: false,
		});

		expect(encodeThreadId).toHaveBeenCalledWith(
			expect.objectContaining({ conversationId: '19:abc@thread.tacv2' }),
		);
		expect(chat.channel).toHaveBeenCalledWith('teams:encoded');
		expect(channel.post).toHaveBeenCalledWith({ markdown: 'Morning brief' });
		expect(result).toMatchObject({ ok: true });
	});

	it('explains a refused send instead of passing the adapter error through', async () => {
		const openDM = vi
			.fn()
			.mockRejectedValue(
				Object.assign(new Error('Permission denied'), { code: 'PERMISSION_DENIED' }),
			);
		const { executor, descriptor } = setup({ openDM });

		const result = await executor.execute({
			descriptor,
			action: 'send_dm',
			input: { userId: '29:abc', message: { text: 'Morning brief' } },
			awaitResponse: false,
		});

		expect(result).toEqual({
			ok: false,
			error: { code: 'PERMISSION_NOT_GRANTED', message: expect.stringContaining('installed') },
		});
	});

	describe('files', () => {
		const fileScope = { projectId: 'project-1', threadId: 'thread-1' };
		const currentMessageContext: IntegrationMessageContext = {
			integrationConnectionId: 'slack:cred-a',
			platform: 'slack',
			target: { type: 'thread', threadId: 'slack:C123:123.456', channelId: 'slack:C123' },
			replyExpectation: 'required',
			replyTarget: { type: 'thread', threadId: 'slack:C123:123.456', channelId: 'slack:C123' },
			updatedAt: '2026-05-18T10:00:00.000Z',
		};
		const chartFile = {
			id: 'file-1',
			binaryDataId: 'filesystem-v2:agents/a/attachments/file-1',
			fileName: 'chart.png',
			mimeType: 'image/png',
			fileSizeBytes: 3,
		};

		function buildExecutor(integration: AgentIntegrationConfig = slack, files = [chartFile]) {
			const sent = { id: '123.457', threadId: 'slack:C123:123.457' };
			const thread = { post: vi.fn().mockResolvedValue(sent), subscribe: vi.fn() };
			const channel = { post: vi.fn().mockResolvedValue(sent) };
			const chat = mock<ChatInstance>();
			chat.thread.mockReturnValue(thread as never);
			chat.channel.mockReturnValue(channel as never);
			const chatIntegrationService = mock<ChatIntegrationService>();
			chatIntegrationService.getChatInstanceForTools.mockResolvedValue(chat);
			const attachmentService = mock<AgentChatAttachmentService>();
			attachmentService.getReadable.mockImplementation(
				async (fileId) => (files.find((file) => file.id === fileId) as never) ?? null,
			);
			attachmentService.getBuffer.mockResolvedValue(Buffer.from('png'));
			const registry = buildRegistry();
			registry.register(
				new TelegramIntegration(
					mock<Logger>(),
					mock<UrlService>(),
					mock<AgentRepository>(),
					mock<InstanceSettings>(),
					mock<OutboundHttp>(),
				),
			);
			const executor = new ChatIntegrationActionExecutor(
				chatIntegrationService,
				registry,
				new ChannelRateLimitGuard(),
				new AgentOutboundFiles(attachmentService, registry, {
					resolveFileRefs: async (refs: string[]) => refs,
				} as unknown as AgentSandboxFilesService),
			);
			const descriptor = getIntegrationToolConnectionDescriptors([integration], 'agent-1')[0];
			return { executor, descriptor, thread, channel, attachmentService };
		}

		it('queues the files of a respond in a chat-triggered turn for the final reply', async () => {
			const { executor, descriptor, thread, attachmentService } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Here is the chart' }, fileIds: ['file-1'] },
				awaitResponse: false,
				currentMessageContext,
				fileScope,
			});

			expect(result).toEqual({
				ok: true,
				queuedFileIds: ['file-1'],
				note: expect.stringContaining('final reply'),
			});
			expect(attachmentService.getReadable).toHaveBeenCalledWith('file-1', fileScope);
			expect(attachmentService.getBuffer).not.toHaveBeenCalled();
			expect(thread.post).not.toHaveBeenCalled();
		});

		it('records the queued files of the run in the message context', async () => {
			const { executor, descriptor } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Here is the chart' }, fileIds: ['file-1'] },
				awaitResponse: false,
				runId: 'run-1',
				currentMessageContext,
				fileScope,
			});

			expect(result).toMatchObject({
				ok: true,
				queuedFileIds: ['file-1'],
				messageContext: { queuedFiles: { runId: 'run-1', fileIds: ['file-1'] } },
			});
		});

		it('returns the limit error when the files of all responds of the run are too many', async () => {
			const files = Array.from({ length: 31 }, (_, index) => ({
				...chartFile,
				id: `file-${index}`,
			}));
			const { executor, descriptor, thread } = buildExecutor(slack, files);
			const earlierFileIds = files.slice(0, 30).map((file) => file.id);

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'One more' }, fileIds: ['file-30'] },
				awaitResponse: false,
				runId: 'run-1',
				currentMessageContext: {
					...currentMessageContext,
					queuedFiles: { runId: 'run-1', fileIds: earlierFileIds },
				},
				fileScope,
			});

			expect(result).toEqual({
				ok: false,
				error: {
					code: 'FILE_UPLOAD_LIMIT_EXCEEDED',
					message: expect.stringContaining('the 30 files that you queued before'),
				},
			});
			expect(thread.post).not.toHaveBeenCalled();
		});

		it('counts the files that the run queued before a resume', async () => {
			const files = Array.from({ length: 31 }, (_, index) => ({
				...chartFile,
				id: `file-${index}`,
			}));
			const { executor, descriptor, thread } = buildExecutor(slack, files);
			// The click on an approval card gives a new context without queued files.
			const resumeContext = inheritIntegrationMessageContext(currentMessageContext, {
				...currentMessageContext,
				queuedFiles: { runId: 'r1', fileIds: files.slice(0, 30).map((file) => file.id) },
			});

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'One more' }, fileIds: ['file-30'] },
				awaitResponse: false,
				runId: 'r1',
				currentMessageContext: resumeContext,
				fileScope,
			});

			expect(result).toMatchObject({ ok: false, error: { code: 'FILE_UPLOAD_LIMIT_EXCEEDED' } });
			expect(thread.post).not.toHaveBeenCalled();
		});

		it('ignores files that another run queued', async () => {
			const files = Array.from({ length: 31 }, (_, index) => ({
				...chartFile,
				id: `file-${index}`,
			}));
			const { executor, descriptor } = buildExecutor(slack, files);

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'One more' }, fileIds: ['file-30'] },
				awaitResponse: false,
				runId: 'run-2',
				currentMessageContext: {
					...currentMessageContext,
					queuedFiles: { runId: 'run-1', fileIds: files.slice(0, 30).map((file) => file.id) },
				},
				fileScope,
			});

			expect(result).toMatchObject({
				ok: true,
				messageContext: { queuedFiles: { runId: 'run-2', fileIds: ['file-30'] } },
			});
		});

		it('posts the files of a respond outside chat-triggered turns at once', async () => {
			const { executor, descriptor, thread } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Here is the chart' }, fileIds: ['file-1'] },
				awaitResponse: false,
				currentMessageContext: { ...currentMessageContext, replyExpectation: undefined },
				fileScope,
			});

			expect(result).toEqual(expect.objectContaining({ ok: true }));
			expect(thread.post).toHaveBeenCalledWith({
				markdown: 'Here is the chart',
				files: [{ data: Buffer.from('png'), filename: 'chart.png', mimeType: 'image/png' }],
			});
		});

		it('uploads files with a channel message card', async () => {
			const { executor, descriptor, channel } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'send_channel_message',
				input: {
					channelId: 'C123',
					message: { card: { components: [{ type: 'section', text: 'Weekly report' }] } },
					fileIds: ['file-1'],
				},
				awaitResponse: false,
				fileScope,
			});

			expect(result).toEqual(expect.objectContaining({ ok: true }));
			expect(channel.post).toHaveBeenCalledWith({
				card: expect.objectContaining({ type: 'card' }),
				files: [expect.objectContaining({ filename: 'chart.png' })],
			});
		});

		it('posts a respond card with files at once in a chat-triggered turn', async () => {
			const { executor, descriptor, thread } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: {
					message: { card: { components: [{ type: 'section', text: 'Chart' }] } },
					fileIds: ['file-1'],
				},
				awaitResponse: false,
				currentMessageContext,
				fileScope,
			});

			expect(result).toEqual(
				expect.objectContaining({ ok: true, messageContext: expect.anything() }),
			);
			expect(thread.post).toHaveBeenCalledWith({
				card: expect.objectContaining({ type: 'card' }),
				files: [expect.objectContaining({ filename: 'chart.png' })],
			});
		});

		it('posts Telegram files as attachments typed by MIME type', async () => {
			const { executor, descriptor, thread } = buildExecutor(telegram);

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Here is the chart' }, fileIds: ['file-1'] },
				awaitResponse: false,
				currentMessageContext: {
					...currentMessageContext,
					integrationConnectionId: 'telegram:cred-telegram',
					platform: 'telegram',
					replyExpectation: undefined,
				},
				fileScope,
			});

			expect(result).toEqual(expect.objectContaining({ ok: true }));
			expect(thread.post).toHaveBeenCalledWith({
				markdown: 'Here is the chart',
				attachments: [
					{ type: 'image', data: Buffer.from('png'), name: 'chart.png', mimeType: 'image/png' },
				],
			});
		});

		it('posts Telegram images and documents as separate messages with the text on the first', async () => {
			const report = {
				...chartFile,
				id: 'file-2',
				fileName: 'report.pdf',
				mimeType: 'application/pdf',
			};
			const { executor, descriptor, thread } = buildExecutor(telegram, [chartFile, report]);

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Files' }, fileIds: ['file-1', 'file-2'] },
				awaitResponse: false,
				currentMessageContext: {
					...currentMessageContext,
					integrationConnectionId: 'telegram:cred-telegram',
					platform: 'telegram',
					replyExpectation: undefined,
				},
				fileScope,
			});

			expect(result).toEqual(expect.objectContaining({ ok: true }));
			expect(thread.post).toHaveBeenCalledTimes(2);
			expect(thread.post).toHaveBeenNthCalledWith(1, {
				markdown: 'Files',
				attachments: [expect.objectContaining({ type: 'image', name: 'chart.png' })],
			});
			expect(thread.post).toHaveBeenNthCalledWith(2, {
				raw: '',
				attachments: [expect.objectContaining({ type: 'file', name: 'report.pdf' })],
			});
		});

		it('returns FILE_NOT_FOUND when the thread cannot read a file', async () => {
			const { executor, descriptor, thread, attachmentService } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Chart' }, fileIds: ['file-1', 'other-file'] },
				awaitResponse: false,
				currentMessageContext,
				fileScope,
			});

			expect(result).toEqual({
				ok: false,
				error: { code: 'FILE_NOT_FOUND', message: expect.stringContaining('other-file') },
			});
			expect(attachmentService.getBuffer).not.toHaveBeenCalled();
			expect(thread.post).not.toHaveBeenCalled();
		});

		it('returns FILE_UPLOAD_LIMIT_EXCEEDED for a Slack file above the platform limit', async () => {
			const { executor, descriptor, thread, attachmentService } = buildExecutor();
			attachmentService.getReadable.mockResolvedValue({
				...chartFile,
				fileSizeBytes: 1025 * 1024 * 1024,
			} as never);

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Chart' }, fileIds: ['file-1'] },
				awaitResponse: false,
				currentMessageContext,
				fileScope,
			});

			expect(result).toEqual({
				ok: false,
				error: {
					code: 'FILE_UPLOAD_LIMIT_EXCEEDED',
					message: 'File "chart.png" is 1025 MB. The slack integration sends files up to 1024 MB.',
				},
			});
			expect(attachmentService.getBuffer).not.toHaveBeenCalled();
			expect(thread.post).not.toHaveBeenCalled();
		});

		it('returns FILE_UPLOAD_LIMIT_EXCEEDED for more files than one action sends', async () => {
			const { executor, descriptor, attachmentService } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'send_dm',
				input: {
					userId: 'U123',
					message: { text: 'Charts' },
					fileIds: Array.from({ length: 31 }, (_, index) => `file-${index}`),
				},
				awaitResponse: false,
				fileScope,
			});

			expect(result).toEqual({
				ok: false,
				error: { code: 'FILE_UPLOAD_LIMIT_EXCEEDED', message: expect.stringContaining('30 files') },
			});
			expect(attachmentService.getReadable).not.toHaveBeenCalled();
		});

		it('returns UNSUPPORTED_ACTION on a platform that cannot send files', async () => {
			const { executor, descriptor, attachmentService } = buildExecutor(linear);

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Chart' }, fileIds: ['file-1'] },
				awaitResponse: false,
				currentMessageContext: {
					...currentMessageContext,
					integrationConnectionId: 'linear:cred-linear',
				},
				fileScope,
			});

			expect(result).toEqual({
				ok: false,
				error: { code: 'UNSUPPORTED_ACTION', message: expect.stringContaining("can't send files") },
			});
			expect(attachmentService.getReadable).not.toHaveBeenCalled();
		});

		it('returns NO_THREAD_CONTEXT when the run has no thread', async () => {
			const { executor, descriptor } = buildExecutor();

			const result = await executor.execute({
				descriptor,
				action: 'respond',
				input: { message: { text: 'Chart' }, fileIds: ['file-1'] },
				awaitResponse: false,
				currentMessageContext,
			});

			expect(result).toEqual({
				ok: false,
				error: { code: 'NO_THREAD_CONTEXT', message: expect.any(String) },
			});
		});
	});
});
