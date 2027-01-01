/* eslint-disable @typescript-eslint/unbound-method -- mock-based tests intentionally reference unbound methods */
import type { Mock, Mocked, MockedFunction } from 'vitest';
import type { Logger } from '@n8n/backend-common';
import type { HttpRequestClient, OutboundHttp } from '@n8n/backend-network';
import type { Author } from 'chat';
import { createHmac } from 'crypto';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';

import { BadRequestError, ConflictError } from '@n8n/errors';
import type { UrlService } from '@n8n/backend-services';
import type { AgentsConfig } from '@n8n/config';

import type { ProjectAgent } from '../../../../entities/agent.entity';
import type { AgentRepository } from '../../../../repositories/agent.repository';
import { queuedAccessSender } from '../../../../types/agent-queued-message';
import type { AgentChatIntegrationContext } from '../../../agent-chat-integration';
import { loadTelegramAdapter } from '../../../esm-loader';
import { TelegramIntegration } from '../../telegram/telegram-integration';

vi.mock('../../../esm-loader', () => ({
	loadTelegramAdapter: vi.fn(),
}));

const mockedLoadTelegramAdapter = loadTelegramAdapter as MockedFunction<typeof loadTelegramAdapter>;

const expectedSecret = (encryptionKey: string, agentId: string, credentialId: string) =>
	createHmac('sha256', encryptionKey).update(`telegram:${agentId}:${credentialId}`).digest('hex');

const makeAgent = (
	id: string,
	name: string,
	integrations: Array<{ type: string; credentialId: string }>,
) => ({ id, name, integrations }) as ProjectAgent;

const makeContext = (
	overrides: Partial<AgentChatIntegrationContext> = {},
): AgentChatIntegrationContext => ({
	agentId: 'agent-1',
	projectId: 'proj-1',
	integration: {
		type: 'telegram',
		credentialId: 'cred-1',
		settings: { accessMode: 'public', allowedUsers: [] },
	},
	credentialId: 'cred-1',
	credential: { accessToken: 'bot-token' },
	ingressEnabled: true,
	webhookUrlFor: (platform) =>
		`https://n8n.example.com/rest/projects/proj-1/agents/v2/agent-1/webhooks/${platform}`,
	...overrides,
});

const makeIntegration = (
	opts: {
		urlService?: Mocked<UrlService>;
		agentRepository?: Mocked<AgentRepository>;
		encryptionKey?: string;
		telegramMode?: AgentsConfig['telegramMode'];
	} = {},
) => {
	const urlService =
		opts.urlService ??
		(() => {
			const u = mock<UrlService>();
			u.getWebhookBaseUrl.mockReturnValue('https://n8n.example.com/');
			return u;
		})();
	const agentRepository = opts.agentRepository ?? mock<AgentRepository>();
	const instanceSettings = mock<InstanceSettings>({
		encryptionKey: opts.encryptionKey ?? 'test-encryption-key',
	});
	const httpClient = mock<HttpRequestClient>();
	const requestMock = httpClient.request as Mock;
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.requests.mockReturnValue(httpClient);
	const integration = new TelegramIntegration(
		mock<Logger>(),
		urlService,
		agentRepository,
		instanceSettings,
		outboundHttp,
		mock<AgentsConfig>({ telegramMode: opts.telegramMode ?? 'auto' }),
	);
	return {
		integration,
		urlService,
		agentRepository,
		instanceSettings,
		outboundHttp,
		requestMock,
	};
};

describe('TelegramIntegration capabilities', () => {
	it('exposes message editing', () => {
		const { integration } = makeIntegration();

		expect(integration.actions).toEqual(['respond', 'send_dm', 'edit_message']);
	});
});

describe('TelegramIntegration.validateConfig', () => {
	it('requires Telegram settings', () => {
		const { integration } = makeIntegration();

		expect(() =>
			integration.validateConfig({ type: 'telegram', credentialId: 'credential-1' }),
		).toThrow(BadRequestError);
	});
});

describe('TelegramIntegration.onBeforeConnect', () => {
	let agentRepository: Mocked<AgentRepository>;
	let integration: TelegramIntegration;
	let requestMock: Mock;

	beforeEach(() => {
		const built = makeIntegration();
		integration = built.integration;
		agentRepository = built.agentRepository;
		requestMock = built.requestMock;
	});

	it('passes through when no other agent uses the credential', async () => {
		agentRepository.findByIntegrationCredential.mockResolvedValue([]);

		await expect(integration.onBeforeConnect(makeContext())).resolves.toBeUndefined();

		expect(agentRepository.findByIntegrationCredential).toHaveBeenCalledWith(
			'telegram',
			'cred-1',
			'proj-1',
			'agent-1',
		);
		// onBeforeConnect must not call Telegram — the connect flow overwrites
		// any leftover webhook in onAfterConnect, so probing here would just
		// burn an API call and risk false-positive conflicts.
		expect(requestMock).not.toHaveBeenCalled();
	});

	it('throws ConflictError naming the owning agent when DB has another claimant', async () => {
		agentRepository.findByIntegrationCredential.mockResolvedValue([
			makeAgent('agent-other', 'Agent Other', [{ type: 'telegram', credentialId: 'cred-1' }]),
		]);

		const promise = integration.onBeforeConnect(makeContext());
		await expect(promise).rejects.toThrow(ConflictError);
		await expect(promise).rejects.toThrow(
			'Telegram credential is already connected to agent "Agent Other"',
		);
		expect(requestMock).not.toHaveBeenCalled();
	});

	it('names the first conflicting agent when multiple agents share the credential', async () => {
		agentRepository.findByIntegrationCredential.mockResolvedValue([
			makeAgent('agent-a', 'Alpha', [{ type: 'telegram', credentialId: 'cred-1' }]),
			makeAgent('agent-b', 'Beta', [{ type: 'telegram', credentialId: 'cred-1' }]),
		]);

		const promise = integration.onBeforeConnect(makeContext());
		await expect(promise).rejects.toThrow(ConflictError);
		await expect(promise).rejects.toThrow(
			'Telegram credential is already connected to agent "Alpha"',
		);
	});
});

describe('TelegramIntegration.requiresLeader', () => {
	it('requires the leader in polling mode (localhost / non-public webhook URL)', () => {
		const urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('http://localhost:5678/');

		const { integration } = makeIntegration({ urlService });

		expect(integration.requiresLeader()).toBe(true);
	});

	it('does not require the leader in webhook mode (public HTTPS webhook URL)', () => {
		const urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('https://n8n.example.com/');

		const { integration } = makeIntegration({ urlService });

		expect(integration.requiresLeader()).toBe(false);
	});
});

describe('TelegramIntegration N8N_AGENTS_TELEGRAM_MODE', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedLoadTelegramAdapter.mockResolvedValue({
			createTelegramAdapter: vi.fn(),
		} as unknown as Awaited<ReturnType<typeof loadTelegramAdapter>>);
	});

	it('polls when forced, even with a public HTTPS webhook URL', async () => {
		const { integration, requestMock } = makeIntegration({ telegramMode: 'polling' });

		await integration.createAdapter(makeContext());
		await integration.onAfterConnect(makeContext());

		const { createTelegramAdapter } = await loadTelegramAdapter();
		expect(createTelegramAdapter).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'polling' }),
		);
		expect(integration.requiresLeader()).toBe(true);
		expect(requestMock).not.toHaveBeenCalled();
	});

	it('uses a webhook when forced, even with a localhost webhook URL', async () => {
		const urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('http://localhost:5678/');
		const { integration } = makeIntegration({ urlService, telegramMode: 'webhook' });

		await integration.createAdapter(makeContext());

		const { createTelegramAdapter } = await loadTelegramAdapter();
		expect(createTelegramAdapter).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'webhook' }),
		);
		expect(integration.requiresLeader()).toBe(false);
	});
});
describe('TelegramIntegration.isUserAllowed', () => {
	const { integration } = makeIntegration();
	const author = { userId: '999', userName: 'someuser' } as Author;
	const privateSettings = (allowedUsers: string[]) => ({
		type: 'telegram' as const,
		credentialId: 'cred-1',
		settings: { accessMode: 'private' as const, allowedUsers },
	});

	it('allows everyone in public mode', () => {
		expect(
			integration.isUserAllowed(author, {
				type: 'telegram',
				credentialId: 'cred-1',
				settings: {
					accessMode: 'public',
					allowedUsers: [],
				},
			}),
		).toBe(true);
	});

	it('allows everyone for legacy connections without saved settings', () => {
		expect(integration.isUserAllowed(author, undefined)).toBe(true);
	});

	it('accepts a whitelisted user by numeric ID in private mode', () => {
		expect(
			integration.isUserAllowed(author, privateSettings(['123', '456']), {
				userId: '123',
				userName: 'someuser',
			}),
		).toBe(true);
	});

	it.each(['john_doe123', '@john_doe123', 'John_Doe123'])(
		'accepts a whitelisted user by username in private mode (%s)',
		(entry) => {
			expect(
				integration.isUserAllowed(author, privateSettings([entry, '456']), {
					userId: '999',
					userName: 'john_doe123',
				}),
			).toBe(true);
		},
	);

	it('rejects a user whose ID and username are both absent from the allowlist', () => {
		expect(
			integration.isUserAllowed(author, privateSettings(['123', 'john_doe123']), {
				userId: '999',
				userName: 'stranger',
			}),
		).toBe(false);
	});

	it('matches numeric entries only against the user ID', () => {
		expect(
			integration.isUserAllowed(author, privateSettings(['123']), {
				userId: '999',
				userName: '123',
			}),
		).toBe(false);
	});

	it('rejects a sender without a verified identity in private mode', () => {
		expect(
			integration.isUserAllowed(
				{ userId: '999', userName: 'john_doe123' } as Author,
				privateSettings(['john_doe123', '999']),
			),
		).toBe(false);
	});

	it('throws UnexpectedError when settings type does not match telegram', () => {
		expect(() =>
			integration.isUserAllowed(
				{ userId: '123', userName: 'user' } as Author,
				{
					type: 'slack',
					accessMode: 'private',
					allowedUsers: ['123'],
				} as never,
			),
		).toThrow();
	});
});

describe('TelegramIntegration.isUserAllowed for queued turns', () => {
	const { integration } = makeIntegration();
	const settings = {
		type: 'telegram' as const,
		credentialId: 'cred-1',
		settings: { accessMode: 'private' as const, allowedUsers: ['123', 'john_doe123'] },
	};
	const sender = (userId: string, userName: string) =>
		({ userId, userName, fullName: userName, isBot: false, isMe: false }) as Author;
	const allowed = (payload: Parameters<typeof queuedAccessSender>[0]) =>
		integration.isUserAllowed(payload.sender, settings, queuedAccessSender(payload));

	it('uses the stored sender identity', () => {
		expect(
			allowed({
				sender: sender('999', 'other'),
				verifiedSender: { userId: '999', userName: 'john_doe123' },
			}),
		).toBe(true);
		expect(allowed({ sender: sender('123', 'john_doe123'), verifiedSender: null })).toBe(false);
	});

	it('accepts an older queue item by numeric user ID', () => {
		expect(allowed({ sender: sender('123', 'someone') })).toBe(true);
	});

	it('rejects an older queue item listed only by username', () => {
		expect(allowed({ sender: sender('999', 'john_doe123') })).toBe(false);
	});

	it('rejects an older queue item from a chat sender', () => {
		expect(allowed({ sender: sender('chat:123', '123') })).toBe(false);
	});
});

describe('TelegramIntegration.verifiedSender', () => {
	const { integration } = makeIntegration();

	it('reads the user ID and username from a message', () => {
		expect(
			integration.verifiedSender({
				message_id: 1,
				chat: { id: 5, type: 'private' },
				from: { id: 123, is_bot: false, first_name: 'Ada', username: 'ada_l' },
			}),
		).toEqual({ userId: '123', userName: 'ada_l' });
	});

	it('leaves the username unset when the user has none', () => {
		expect(
			integration.verifiedSender({ from: { id: 123, is_bot: false, first_name: 'ada_l' } }),
		).toEqual({ userId: '123', userName: undefined });
	});

	it('reads the user from a callback query', () => {
		expect(
			integration.verifiedSender({
				id: 'cb-1',
				chat_instance: 'x',
				data: 'a',
				from: { id: 7, is_bot: false, first_name: 'Bo', username: 'bo' },
			}),
		).toEqual({ userId: '7', userName: 'bo' });
	});

	it.each([
		[
			'a message sent on behalf of a chat',
			{
				from: { id: 136817688, is_bot: true, first_name: 'Channel', username: 'Channel_Bot' },
				sender_chat: { id: -100, type: 'channel', title: 'ada_l' },
			},
		],
		['a message without a user', { sender_chat: { id: -100, type: 'channel', title: 'ada_l' } }],
		['a non-object value', undefined],
		['a user without a numeric ID', { from: { id: '123' } }],
	])('returns undefined for %s', (_label, raw) => {
		expect(integration.verifiedSender(raw)).toBeUndefined();
	});
});

describe('TelegramIntegration.normalizeComponents', () => {
	const { integration } = makeIntegration();

	it('converts select and radio select options to individual buttons', () => {
		expect(
			integration.normalizeComponents([
				{
					type: 'select',
					options: [
						{ label: 'Approve', value: 'approve' },
						{ label: 'Reject', value: 'reject' },
					],
				},
				{
					type: 'radio_select',
					options: [{ label: 'Escalate', value: 'escalate' }],
				},
			]),
		).toEqual([
			{ type: 'button', label: 'Approve', value: 'approve' },
			{ type: 'button', label: 'Reject', value: 'reject' },
			{ type: 'button', label: 'Escalate', value: 'escalate' },
		]);
	});

	it('converts image components to markdown link sections', () => {
		expect(
			integration.normalizeComponents([
				{
					type: 'image',
					url: 'https://example.com/chart.png',
					altText: 'Workflow chart',
				},
			]),
		).toEqual([
			{
				type: 'section',
				text: '[Workflow chart](https://example.com/chart.png)',
			},
		]);
	});

	it('passes supported Telegram components through unchanged', () => {
		const components = [
			{ type: 'section', text: 'Review this change' },
			{ type: 'button', label: 'Approve', value: 'approve', style: 'primary' },
			{ type: 'divider' },
			{ type: 'fields', fields: [{ label: 'Risk', value: 'Low' }] },
		];

		expect(integration.normalizeComponents(components)).toEqual(components);
	});
});

describe('TelegramIntegration secret token', () => {
	const createTelegramAdapter = vi.fn();

	beforeEach(() => {
		createTelegramAdapter.mockReset();
		createTelegramAdapter.mockReturnValue({ marker: 'adapter' });
		mockedLoadTelegramAdapter.mockReset();
		mockedLoadTelegramAdapter.mockResolvedValue({
			createTelegramAdapter,
		} as unknown as Awaited<ReturnType<typeof loadTelegramAdapter>>);
	});

	it('createAdapter passes a deterministic secretToken derived from encryptionKey + agentId + credentialId', async () => {
		const { integration } = makeIntegration({ encryptionKey: 'super-secret-key' });

		await integration.createAdapter(makeContext({ agentId: 'A', credentialId: 'C' }));

		const expected = expectedSecret('super-secret-key', 'A', 'C');
		expect(createTelegramAdapter).toHaveBeenCalledWith({
			botToken: 'bot-token',
			mode: 'webhook',
			secretToken: expected,
			longPolling: { allowedUpdates: expect.arrayContaining(['message', 'callback_query']) },
		});
	});

	it('createAdapter uses polling for ingress-enabled local connections', async () => {
		const urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('http://localhost:5678/');
		const { integration } = makeIntegration({ urlService });

		await integration.createAdapter(makeContext());

		expect(createTelegramAdapter).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'polling' }),
		);
	});

	it('createAdapter polls for button clicks, not only messages', async () => {
		const urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('http://localhost:5678/');
		const { integration } = makeIntegration({ urlService });

		await integration.createAdapter(makeContext());

		expect(createTelegramAdapter).toHaveBeenCalledWith(
			expect.objectContaining({
				longPolling: { allowedUpdates: expect.arrayContaining(['message', 'callback_query']) },
			}),
		);
	});

	it('createAdapter forces webhook mode for ingress-disabled local connections', async () => {
		const urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('http://localhost:5678/');
		const { integration } = makeIntegration({ urlService });

		await integration.createAdapter(makeContext({ ingressEnabled: false }));

		expect(createTelegramAdapter).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'webhook' }),
		);
	});

	it('two service instances configured with the same encryption key produce identical secrets — the multi-main invariant', async () => {
		const a = makeIntegration({ encryptionKey: 'shared-cluster-key' });
		const b = makeIntegration({ encryptionKey: 'shared-cluster-key' });

		await a.integration.createAdapter(makeContext({ agentId: 'agent-X', credentialId: 'cred-Y' }));
		await b.integration.createAdapter(makeContext({ agentId: 'agent-X', credentialId: 'cred-Y' }));

		const firstSecret = createTelegramAdapter.mock.calls[0][0].secretToken;
		const secondSecret = createTelegramAdapter.mock.calls[1][0].secretToken;
		expect(firstSecret).toBe(secondSecret);
	});

	it('different (agentId, credentialId) pairs produce different secrets', async () => {
		const { integration } = makeIntegration({ encryptionKey: 'k' });

		await integration.createAdapter(makeContext({ agentId: 'A', credentialId: 'C1' }));
		await integration.createAdapter(makeContext({ agentId: 'A', credentialId: 'C2' }));

		expect(createTelegramAdapter.mock.calls[0][0].secretToken).not.toBe(
			createTelegramAdapter.mock.calls[1][0].secretToken,
		);
	});

	it('onAfterConnect sends secret_token to Telegram matching the secret used by the adapter', async () => {
		const { integration, requestMock } = makeIntegration({ encryptionKey: 'cluster-key' });
		requestMock.mockResolvedValue({ statusCode: 200, body: {} });

		await integration.onAfterConnect(makeContext({ agentId: 'agent-Z', credentialId: 'cred-Z' }));

		expect(requestMock).toHaveBeenCalledTimes(1);
		const request = requestMock.mock.calls[0][0] as {
			url: string;
			body: { url: string; secret_token: string };
		};
		expect(request.url).toBe('https://api.telegram.org/botbot-token/setWebhook');
		expect(request.body.url).toBe(
			'https://n8n.example.com/rest/projects/proj-1/agents/v2/agent-1/webhooks/telegram',
		);
		expect(request.body.secret_token).toBe(expectedSecret('cluster-key', 'agent-Z', 'cred-Z'));
	});

	it('onAfterConnect uses the default safe client (user-configurable Bot API host)', async () => {
		const { integration, requestMock, outboundHttp } = makeIntegration();
		requestMock.mockResolvedValue({ statusCode: 200, body: {} });

		await integration.onAfterConnect(makeContext());

		expect(outboundHttp.requests).toHaveBeenCalledWith();
	});

	it('onAfterConnect subscribes the webhook to button clicks, not only messages', async () => {
		const { integration, requestMock } = makeIntegration();
		requestMock.mockResolvedValue({ statusCode: 200, body: {} });

		await integration.onAfterConnect(makeContext());

		const request = requestMock.mock.calls[0][0] as { body: { allowed_updates?: string[] } };
		expect(request.body.allowed_updates).toEqual(
			expect.arrayContaining(['message', 'callback_query']),
		);
	});

	it('onAfterConnect throws when Telegram rejects setWebhook', async () => {
		const { integration, requestMock } = makeIntegration();
		requestMock.mockResolvedValue({ statusCode: 400, body: 'bad request' });

		await expect(integration.onAfterConnect(makeContext())).rejects.toThrow(
			'Failed to register Telegram webhook: bad request',
		);
	});

	it('onAfterConnect honors a custom baseUrl from the credential (self-hosted Bot API)', async () => {
		const { integration, requestMock } = makeIntegration();
		requestMock.mockResolvedValue({ statusCode: 200, body: {} });

		await integration.onAfterConnect(
			makeContext({
				credential: {
					accessToken: 'bot-token',
					baseUrl: 'https://bot-api.self-hosted.example.com/',
				},
			}),
		);

		const request = requestMock.mock.calls[0][0] as { url: string };
		expect(request.url).toBe('https://bot-api.self-hosted.example.com/botbot-token/setWebhook');
	});
});

describe('TelegramIntegration.onBeforeDisconnect', () => {
	it('calls deleteWebhook on Telegram with the bot token in webhook mode', async () => {
		const urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('https://n8n.example.com/');
		const { integration, requestMock } = makeIntegration({ urlService });
		requestMock.mockResolvedValue({ statusCode: 200, body: {} });

		await integration.onBeforeDisconnect(makeContext());

		expect(requestMock).toHaveBeenCalledTimes(1);
		const request = requestMock.mock.calls[0][0] as { url: string; method: string };
		expect(request.url).toBe('https://api.telegram.org/botbot-token/deleteWebhook');
		expect(request.method).toBe('POST');
	});

	it('skips the API call entirely in polling mode (localhost / non-public URL)', async () => {
		const urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('http://localhost:5678/');
		const { integration, requestMock } = makeIntegration({ urlService });

		await integration.onBeforeDisconnect(makeContext());

		expect(requestMock).not.toHaveBeenCalled();
	});

	it('throws when Telegram rejects deleteWebhook so the caller can log it', async () => {
		const urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('https://n8n.example.com/');
		const { integration, requestMock } = makeIntegration({ urlService });
		requestMock.mockResolvedValue({ statusCode: 401, body: 'invalid token' });

		await expect(integration.onBeforeDisconnect(makeContext())).rejects.toThrow(
			'Failed to deregister Telegram webhook: invalid token',
		);
	});

	it('honors a custom baseUrl from the credential (self-hosted Bot API)', async () => {
		const urlService = mock<UrlService>();
		urlService.getWebhookBaseUrl.mockReturnValue('https://n8n.example.com/');
		const { integration, requestMock } = makeIntegration({ urlService });
		requestMock.mockResolvedValue({ statusCode: 200, body: {} });

		await integration.onBeforeDisconnect(
			makeContext({
				credential: {
					accessToken: 'bot-token',
					baseUrl: 'https://bot-api.self-hosted.example.com',
				},
			}),
		);

		const request = requestMock.mock.calls[0][0] as { url: string };
		expect(request.url).toBe('https://bot-api.self-hosted.example.com/botbot-token/deleteWebhook');
	});
});
