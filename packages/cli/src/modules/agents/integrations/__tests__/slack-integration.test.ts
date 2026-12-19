/* eslint-disable @typescript-eslint/unbound-method -- mock-based tests intentionally reference unbound methods */
import type { AgentIntegrationConfig } from '@n8n/api-types';
import type { Author, Message, Thread } from 'chat';
import { mock } from 'vitest-mock-extended';

import { ConflictError } from '@n8n/errors';

import type { AgentRepository } from '../../repositories/agent.repository';
import type {
	AgentChatIntegrationContext,
	BridgeMessageContextParams,
	EpisodicScopeContext,
} from '../agent-chat-integration';
import type { ChatInstance } from '../chat-integration.service';
import { loadSlackAdapter } from '../esm-loader';
import { SlackIntegration } from '../platforms/slack/slack-integration';

vi.mock('../esm-loader', () => ({
	loadChatSdk: async () => await import('chat'),
	loadSlackAdapter: vi.fn(),
}));

const mockedLoadSlackAdapter = vi.mocked(loadSlackAdapter);

describe('SlackIntegration', () => {
	let integration: SlackIntegration;
	const adapterConstructor = vi.fn();

	beforeEach(async () => {
		integration = new SlackIntegration(mock<AgentRepository>(), mock());
		adapterConstructor.mockReset();
		mockedLoadSlackAdapter.mockReset();
		mockedLoadSlackAdapter.mockResolvedValue({
			...(await import('@chat-adapter/slack')),
			SlackAdapter: class {
				constructor(config: unknown) {
					adapterConstructor(config);
				}
			},
		} as unknown as Awaited<ReturnType<typeof loadSlackAdapter>>);
	});

	function connectionContext(config: AgentIntegrationConfig): AgentChatIntegrationContext {
		return {
			agentId: 'agent-1',
			projectId: 'project-1',
			integration: config,
			credentialId: config.credentialId,
			credential: {
				accessToken: 'xoxb-token',
				signatureSecret: 'signing-secret',
			},
			ingressEnabled: true,
			webhookUrlFor: () => 'https://example.test/webhook',
		};
	}

	it('advertises Slack messaging and reaction actions', () => {
		expect(integration.actions).toEqual([
			'respond',
			'send_dm',
			'send_channel_message',
			'add_reaction',
			'do_not_respond',
		]);
	});

	it('only advertises Slack bot token credentials for agent integrations', () => {
		expect(integration.credentialTypes).toEqual(['slackApi']);
	});

	it('keeps existing Slack integrations on the Assistant messaging experience', async () => {
		await integration.createAdapter(
			connectionContext({ type: 'slack', credentialId: 'credential-1' }),
		);

		expect(adapterConstructor).toHaveBeenCalledWith({
			botToken: 'xoxb-token',
			signingSecret: 'signing-secret',
			nativeStreaming: false,
			agentView: false,
		});
	});

	it('enables Agent view for new Slack integrations', async () => {
		await integration.createAdapter(
			connectionContext({
				type: 'slack',
				credentialId: 'credential-1',
				settings: { messagingExperience: 'agent' },
			}),
		);

		expect(adapterConstructor).toHaveBeenCalledWith({
			botToken: 'xoxb-token',
			signingSecret: 'signing-secret',
			nativeStreaming: false,
			agentView: true,
		});
	});

	describe('episodic ownership', () => {
		const origin = {
			type: 'slack',
			workspaceId: 'T1',
			conversationKind: 'channel',
			channelId: 'C1',
		} as const;

		function context(overrides: Partial<EpisodicScopeContext> = {}): EpisodicScopeContext {
			return {
				agentId: 'agent-1',
				credentialId: 'cred-1',
				integrationType: 'slack',
				threadId: 'slack:C1:1.2',
				author: { id: 'U1', name: 'Alice' },
				origin,
				...overrides,
			};
		}

		it.each([
			{ kind: 'channel', owner: 'C1' },
			{ kind: 'group', owner: 'C1' },
			{ kind: 'dm', owner: 'U1' },
		] as const)('reads and writes only the $kind owner', ({ kind, owner }) => {
			const scopeId = `slack:agent-1:T1:${kind}:${owner}`;
			expect(
				integration.resolveEpisodicScope(
					context({ origin: { ...origin, conversationKind: kind } }),
				),
			).toEqual({ writeScopeId: scopeId, readScopeIds: [scopeId] });
		});

		it.each(['channel', 'group'] as const)(
			'keeps %s ownership across users, threads, credentials and names',
			(conversationKind) => {
				const first = context({ origin: { ...origin, conversationKind } });
				const next = context({
					author: { id: 'U2', name: 'Bob' },
					threadId: 'slack:C1:9.9',
					credentialId: 'cred-2',
					origin: { ...origin, conversationKind, channelName: 'renamed' },
				});
				expect(integration.resolveEpisodicScope(next)).toEqual(
					integration.resolveEpisodicScope(first),
				);
			},
		);

		it('keeps personal ownership across DM threads, channels and reconnects', () => {
			const first = context({ origin: { ...origin, conversationKind: 'dm', channelId: 'D1' } });
			const next = context({
				credentialId: 'replacement',
				threadId: 'slack:D2:9.9',
				author: { id: 'U1', name: 'Renamed user' },
				origin: { ...origin, conversationKind: 'dm', channelId: 'D2' },
			});
			expect(integration.resolveEpisodicScope(next)).toEqual(
				integration.resolveEpisodicScope(first),
			);
		});

		it.each([
			{ agentId: '' },
			{ integrationType: 'discord' },
			{ origin: undefined },
			{ origin: { ...origin, workspaceId: '' } },
			{ origin: { ...origin, channelId: '' } },
			{
				origin: { ...origin, conversationKind: 'dm' },
				author: { id: '', name: 'Alice' },
			},
			{
				origin: { ...origin, conversationKind: 'dm' },
				author: { id: 'unknown', name: 'Alice' },
			},
		] satisfies Partial<EpisodicScopeContext>[])(
			'disables memory for unresolved identity %j',
			(overrides) => {
				expect(integration.resolveEpisodicScope(context(overrides))).toBeNull();
			},
		);

		it('encodes scope components without delimiter collisions', () => {
			expect(
				integration.resolveEpisodicScope(
					context({
						agentId: 'agent:1',
						origin: { ...origin, workspaceId: 'T:1', channelId: 'C:1' },
					}),
				),
			).toEqual({
				writeScopeId: 'slack:agent%3A1:T%3A1:channel:C%3A1',
				readScopeIds: ['slack:agent%3A1:T%3A1:channel:C%3A1'],
			});
		});
	});

	it('does not subscribe a conversation-scoped DM in Agent view', async () => {
		const subscribe = vi.fn();
		const thread = { id: 'slack:D123:', subscribe } as unknown as Thread<unknown, unknown>;

		await integration.prepareSentThread(thread, {
			type: 'slack',
			credentialId: 'credential-1',
			settings: { messagingExperience: 'agent' },
		});

		expect(subscribe).not.toHaveBeenCalled();
	});

	it('does not subscribe an outbound Slack thread with another platform’s config', async () => {
		const thread = mock<Thread<unknown, unknown>>({ id: 'slack:C123:456' });

		await integration.prepareSentThread(thread, { type: 'telegram', credentialId: 'credential-1' });

		expect(thread.subscribe).not.toHaveBeenCalled();
	});

	it('denies inbound access when the config is missing or belongs to another platform', () => {
		const author = mock<Author>({ userId: 'U123' });
		expect(integration.isUserAllowed(author, undefined)).toBe(false);
		expect(
			integration.isUserAllowed(author, { type: 'telegram', credentialId: 'credential-1' }),
		).toBe(false);
		expect(integration.isUserAllowed(author, { type: 'slack', credentialId: 'credential-1' })).toBe(
			true,
		);
	});

	it('does not handle or subscribe to an inbound mention with another platform’s config', () => {
		const params = {
			integration: { type: 'telegram', credentialId: 'credential-1' } as const,
			message: mock<Message<unknown>>({ isMention: true }),
			thread: mock<Thread<unknown, unknown>>({ id: 'slack:C123:456' }),
		};

		expect(integration.shouldHandleInboundMessage(params)).toBe(false);
		expect(integration.shouldSubscribeToNewMention(params)).toBe(false);
	});

	it('rejects another platform’s config before creating an adapter or execution context', async () => {
		const config = { type: 'telegram', credentialId: 'credential-1' } as const;
		const error = 'Agent integration received a config for a different platform';

		await expect(integration.createAdapter(connectionContext(config))).rejects.toThrow(error);
		await expect(
			integration.createBridgeExecutionContext(
				mock<BridgeMessageContextParams>({ integration: config }),
			),
		).rejects.toThrow(error);
	});

	it('keeps subscribing outbound threads for existing Slack integrations', async () => {
		const subscribe = vi.fn();
		const thread = { id: 'slack:D123:', subscribe } as unknown as Thread<unknown, unknown>;

		await integration.prepareSentThread(thread, {
			type: 'slack',
			credentialId: 'credential-1',
		});

		expect(subscribe).toHaveBeenCalledOnce();
	});

	it.each([
		['slack:C_ALLOWED:123', 1],
		['slack:C_OTHER:123', 0],
		['slack:D123:123', 1],
	] as const)('subscribes to sent thread %s only when permitted', async (id, calls) => {
		const thread = mock<Thread<unknown, unknown>>({ id });

		await integration.prepareSentThread(thread, {
			type: 'slack',
			credentialId: 'credential-1',
			settings: {
				messagingExperience: 'assistant',
				chatAllowlist: [{ kind: 'conversation', id: 'C_ALLOWED', name: 'allowed-channel' }],
			},
		});

		expect(thread.subscribe).toHaveBeenCalledTimes(calls);
	});

	it('rejects a credential already connected to another agent', async () => {
		const agentRepository = mock<AgentRepository>();
		agentRepository.findByIntegrationCredential.mockResolvedValue([
			{ id: 'other-agent', name: 'Other Agent' },
		] as never);
		integration = new SlackIntegration(agentRepository, mock());

		await expect(
			integration.onBeforeConnect({
				agentId: 'agent-1',
				projectId: 'project-1',
				integration: { type: 'slack', credentialId: 'credential-1' },
				credentialId: 'credential-1',
				credential: {},
				ingressEnabled: true,
				webhookUrlFor: vi.fn(),
			}),
		).rejects.toThrow(ConflictError);
	});

	it('extracts the Slack bot user ID for bridge message context', () => {
		const chat = {
			getAdapter: vi.fn().mockReturnValue({ botUserId: 'U_BOT' }),
		} as unknown as ChatInstance;

		expect(integration.getPlatformAgentContext(chat)).toEqual({ agentUserId: 'U_BOT' });
		expect(chat.getAdapter).toHaveBeenCalledWith('slack');
	});

	it('strips Slack bot self-mentions before handing text to the agent', () => {
		expect(integration.prepareInboundText('<@U_BOT> hello', { agentUserId: 'U_BOT' })).toBe(
			'hello',
		);
		expect(integration.prepareInboundText('@U_BOT hello', { agentUserId: 'U_BOT' })).toBe('hello');
	});

	describe('messageThreadId', () => {
		it('anchors a top-level post at the sent message ts', () => {
			expect(integration.messageThreadId({ id: '123.456', threadId: 'slack:C123:' })).toBe(
				'slack:C123:123.456',
			);
			expect(integration.messageThreadId({ id: '123.456', threadId: 'slack:D123:' })).toBe(
				'slack:D123:123.456',
			);
			expect(integration.messageThreadId({ id: '123.456', threadId: 'slack:G123:' })).toBe(
				'slack:G123:123.456',
			);
		});

		it('returns undefined when the message is already in an anchored thread', () => {
			expect(
				integration.messageThreadId({ id: '123.457', threadId: 'slack:C123:123.456' }),
			).toBeUndefined();
			expect(
				integration.messageThreadId({ id: '123.457', threadId: 'slack:D123:123.456' }),
			).toBeUndefined();
			expect(
				integration.messageThreadId({ id: '123.457', threadId: 'slack:G123:123.456' }),
			).toBeUndefined();
		});

		it('returns undefined for non-Slack thread ids', () => {
			expect(
				integration.messageThreadId({ id: 'msg-1', threadId: 'telegram:12345' }),
			).toBeUndefined();
			expect(
				integration.messageThreadId({ id: 'msg-1', threadId: 'linear:issue-1' }),
			).toBeUndefined();
		});

		it('does not re-anchor conversation-scoped DMs on inbound', () => {
			expect(
				integration.messageThreadId({ id: '123.456', threadId: 'slack:D123:' }, { inbound: true }),
			).toBeUndefined();
			expect(
				integration.messageThreadId({ id: '123.456', threadId: 'slack:C123:' }, { inbound: true }),
			).toBe('slack:C123:123.456');
		});

		it('does not re-anchor inbound group DMs, but re-anchors private channels', () => {
			expect(
				integration.messageThreadId(
					{ id: '123.456', threadId: 'slack:G123:', raw: { channel_type: 'mpim' } },
					{ inbound: true },
				),
			).toBeUndefined();
			expect(
				integration.messageThreadId(
					{ id: '123.456', threadId: 'slack:G123:', raw: { channel_type: 'group' } },
					{ inbound: true },
				),
			).toBe('slack:G123:123.456');
			expect(
				integration.messageThreadId({ id: '123.456', threadId: 'slack:G123:' }, { inbound: true }),
			).toBe('slack:G123:123.456');
		});
	});

	it('falls back to typing when the resumed Slack conversation has no thread timestamp', async () => {
		const thread = mock<Thread<unknown, unknown>>({
			id: 'slack:D123:',
			adapter: mock<Thread['adapter']>({
				decodeThreadId: vi.fn().mockReturnValue({ channel: 'D123', threadTs: '' }),
			}),
			startTyping: vi.fn().mockResolvedValue(undefined),
		});

		const context = await integration.createResumeExecutionContext({
			chat: {
				getAdapter: vi.fn().mockReturnValue(undefined),
			} as unknown as ChatInstance,
			thread,
			logger: { warn: vi.fn() } as never,
			agentId: 'agent-1',
		});

		expect(context.forceBuffered).toBe(false);
		expect(context.statusHandle).toBeUndefined();
		expect(thread.startTyping).toHaveBeenCalledWith('Thinking...');
	});

	it.each(['C123', 'D123', 'G123'])(
		'derives a resumable status handle from the Slack thread ID (%s)',
		async (channel) => {
			const threadTs = '1779466577.518139';
			const decodeThreadId = vi.fn().mockReturnValue({ channel, threadTs });
			const thread = mock<Thread<unknown, unknown>>({
				id: `slack:${channel}:${threadTs}`,
				adapter: mock<Thread['adapter']>({ decodeThreadId }),
			});
			const setAssistantStatus = vi.fn().mockResolvedValue(undefined);

			const context = await integration.createResumeExecutionContext({
				chat: mock<ChatInstance>({ getAdapter: () => ({ setAssistantStatus }) }),
				thread,
				logger: { warn: vi.fn() } as never,
				agentId: 'agent-1',
			});

			expect(decodeThreadId).toHaveBeenCalledWith(thread.id);
			expect(context.forceBuffered).toBe(false);
			expect(context.statusHandle?.keepDuringResponse).toBe(true);
			expect(context.statusHandle?.resumeAfterResponse).toBeTypeOf('function');
			await context.statusHandle?.resumeAfterResponse?.();
			expect(setAssistantStatus).toHaveBeenLastCalledWith(channel, threadTs, 'Thinking...', [
				'Thinking...',
			]);
			await context.statusHandle?.clearBeforeResponse();
			expect(setAssistantStatus).toHaveBeenLastCalledWith(channel, threadTs, '');
		},
	);

	describe('getReplyExpectation', () => {
		const platformAgentContext = { agentUserId: 'U_BOT' };

		const slackMessage = (raw: Record<string, unknown>, text = 'hello') => ({ text, raw }) as never;

		it('requires a reply for new mentions and DM starts', () => {
			expect(
				integration.getReplyExpectation({
					message: slackMessage({ channel: 'C123' }),
					isNewMention: true,
					platformAgentContext,
				}),
			).toBe('required');
		});

		it('requires a reply for follow-up messages in a DM', () => {
			expect(
				integration.getReplyExpectation({
					message: slackMessage({ channel: 'D123', channel_type: 'im' }),
					isNewMention: false,
					platformAgentContext,
				}),
			).toBe('required');

			expect(
				integration.getReplyExpectation({
					message: slackMessage({ channel: 'D123' }),
					isNewMention: false,
					platformAgentContext,
				}),
			).toBe('required');
		});

		it('does not infer a mention from raw message text', () => {
			expect(
				integration.getReplyExpectation({
					message: slackMessage({ channel: 'C123', text: '<@U_BOT> what do you think?' }),
					isNewMention: false,
					platformAgentContext,
				}),
			).toBe('optional');
		});

		it('requires a reply when the adapter flags the message as a mention, even without a bot user ID', () => {
			expect(
				integration.getReplyExpectation({
					message: { text: 'hello', isMention: true, raw: { channel: 'C123' } } as never,
					isNewMention: false,
					platformAgentContext: {},
				}),
			).toBe('required');
		});

		it('makes the reply optional for unaddressed follow-ups in subscribed channels', () => {
			expect(
				integration.getReplyExpectation({
					message: slackMessage({ channel: 'C123', channel_type: 'channel' }),
					isNewMention: false,
					platformAgentContext,
				}),
			).toBe('optional');
		});

		it('requires a reply when the raw payload is unavailable', () => {
			expect(
				integration.getReplyExpectation({
					message: slackMessage(undefined as never),
					isNewMention: false,
					platformAgentContext,
				}),
			).toBe('required');
		});
	});

	describe('handleUnauthenticatedWebhook', () => {
		const unauthenticatedWebhookContext = (body: unknown) => ({
			agentId: 'agent-1',
			method: 'POST',
			query: {},
			headers: {},
			body,
		});

		it('echoes the challenge for a url_verification event', () => {
			const result = integration.handleUnauthenticatedWebhook(
				unauthenticatedWebhookContext({ type: 'url_verification', challenge: 'abc123' }),
			);

			expect(result).toEqual({ status: 200, body: { challenge: 'abc123' } });
		});

		it('returns undefined for non-verification events', () => {
			const result = integration.handleUnauthenticatedWebhook(
				unauthenticatedWebhookContext({
					type: 'event_callback',
					event: { type: 'message', text: 'hi' },
				}),
			);

			expect(result).toBeUndefined();
		});

		it.each([
			['missing challenge', { type: 'url_verification' }],
			['non-string challenge', { type: 'url_verification', challenge: 42 }],
		])('returns undefined for malformed url_verification body (%s)', (_label, body) => {
			expect(
				integration.handleUnauthenticatedWebhook(unauthenticatedWebhookContext(body)),
			).toBeUndefined();
		});

		it.each([
			['null', null],
			['undefined', undefined],
			['string', 'hello'],
			['number', 42],
		])('returns undefined for non-object body (%s)', (_label, body) => {
			expect(
				integration.handleUnauthenticatedWebhook(unauthenticatedWebhookContext(body)),
			).toBeUndefined();
		});
	});
});
