import { mock } from 'vitest-mock-extended';

import type { AiGatewayBrowserUseService } from '@/services/ai-gateway-browser-use.service';

import { AiGatewayCloudBrowserSessionProvider } from '../ai-gateway-cloud-browser-session-provider';

describe('AiGatewayCloudBrowserSessionProvider', () => {
	const scope = {
		userId: 'user-1',
		agentId: 'agent-1',
		threadId: 'thread-1',
		attribution: { instanceAiThreadId: 'conversation-1', instanceAiTaskId: 'thread-1' },
	};
	const aiGateway = mock<AiGatewayBrowserUseService>();
	const provider = new AiGatewayCloudBrowserSessionProvider(aiGateway);

	beforeEach(() => {
		vi.resetAllMocks();
	});

	it.each([true, false])('is available when the gateway browser is on: %s', (isEnabled) => {
		aiGateway.isGatewayBrowserUseEnabled.mockReturnValue(isEnabled);

		expect(provider.isAvailable()).toBe(isEnabled);
	});

	it('creates a session for the user with the attribution of the scope', async () => {
		aiGateway.createSession.mockResolvedValue({
			id: 'session-1',
			connectUrl: 'wss://connect.test/session-1',
			region: 'eu-central-1',
			regionCountry: 'DE',
		});

		const session = await provider.createSession(scope, { proxyCountry: 'FR' });

		expect(aiGateway.createSession).toHaveBeenCalledWith({
			userId: 'user-1',
			attribution: { instanceAiThreadId: 'conversation-1', instanceAiTaskId: 'thread-1' },
			proxyCountry: 'FR',
		});
		expect(session).toEqual({
			session: {
				id: 'session-1',
				regionId: 'eu-central-1',
				regionCountry: 'DE',
				proxyCountry: 'FR',
			},
			connectUrl: 'wss://connect.test/session-1',
		});
	});

	it('opens a session where a saved login was made, with its login profile', async () => {
		aiGateway.createSession.mockResolvedValue({
			id: 'session-1',
			connectUrl: 'wss://connect.test/session-1',
			region: 'us-east-1',
			regionCountry: 'US',
		});

		const session = await provider.createSession(scope, {
			regionId: 'us-east-1',
			proxyCountry: 'US',
			proxyCity: 'NEW_YORK',
			loginProfileId: 'profile-1',
		});

		expect(aiGateway.createSession).toHaveBeenCalledWith({
			userId: 'user-1',
			attribution: { instanceAiThreadId: 'conversation-1', instanceAiTaskId: 'thread-1' },
			region: 'us-east-1',
			proxyCountry: 'US',
			proxyCity: 'NEW_YORK',
			contextId: 'profile-1',
		});
		expect(session.session).toEqual({
			id: 'session-1',
			regionId: 'us-east-1',
			regionCountry: 'US',
			proxyCountry: 'US',
			proxyCity: 'NEW_YORK',
		});
	});

	it('sends no proxy city without a proxy country', async () => {
		aiGateway.createSession.mockResolvedValue({
			id: 'session-1',
			connectUrl: 'wss://connect.test/session-1',
			region: 'eu-central-1',
		});

		const { session } = await provider.createSession(scope, { proxyCity: 'BERLIN' });

		expect(aiGateway.createSession.mock.calls[0][0].proxyCity).toBeUndefined();
		expect(session).toEqual({ id: 'session-1', regionId: 'eu-central-1' });
	});

	it('gives no country when the gateway gives none', async () => {
		aiGateway.createSession.mockResolvedValue({
			id: 'session-1',
			connectUrl: 'wss://connect.test/session-1',
			region: 'eu-central-1',
		});

		expect(await provider.createSession(scope)).toEqual({
			session: { id: 'session-1', regionId: 'eu-central-1' },
			connectUrl: 'wss://connect.test/session-1',
		});
	});

	it('gives the live view link of the whole session', async () => {
		aiGateway.getLiveView.mockResolvedValue({
			debuggerFullscreenUrl: 'https://live.test/session-1',
			pages: [{ id: 'page-1', debuggerFullscreenUrl: 'https://live.test/page-1' }],
		});

		expect(await provider.getLiveViewUrl(scope, 'session-1')).toBe('https://live.test/session-1');
		expect(aiGateway.getLiveView).toHaveBeenCalledWith({
			userId: 'user-1',
			attribution: { instanceAiThreadId: 'conversation-1', instanceAiTaskId: 'thread-1' },
			sessionId: 'session-1',
		});
	});

	it.each([
		['the window of the target', 'page-1', 'https://live.test/page-1'],
		['the whole session for a target it does not know', 'page-9', 'https://live.test/session-1'],
	])('gives the live view link of %s', async (_, targetId, link) => {
		aiGateway.getLiveView.mockResolvedValue({
			debuggerFullscreenUrl: 'https://live.test/session-1',
			pages: [{ id: 'page-1', debuggerFullscreenUrl: 'https://live.test/page-1' }],
		});

		expect(await provider.getLiveViewUrl(scope, 'session-1', targetId)).toBe(link);
	});

	it('gives the live view link of the whole session when the gateway lists no windows', async () => {
		// The type lists `pages`, but the response of the gateway can leave it out.
		aiGateway.getLiveView.mockResolvedValue({
			debuggerFullscreenUrl: 'https://live.test/session-1',
		} as Awaited<ReturnType<typeof aiGateway.getLiveView>>);

		expect(await provider.getLiveViewUrl(scope, 'session-1', 'page-1')).toBe(
			'https://live.test/session-1',
		);
	});

	it('releases a session for the user with the attribution of the scope', async () => {
		await provider.releaseSession(scope, 'session-1');

		expect(aiGateway.releaseSession).toHaveBeenCalledWith({
			userId: 'user-1',
			attribution: { instanceAiThreadId: 'conversation-1', instanceAiTaskId: 'thread-1' },
			sessionId: 'session-1',
		});
	});

	describe('login profiles', () => {
		it('creates a login profile billed like the session, and gives its id', async () => {
			aiGateway.createContext.mockResolvedValue({ id: 'profile-1' });

			expect(await provider.createLoginProfile(scope)).toBe('profile-1');
			expect(aiGateway.createContext).toHaveBeenCalledWith({
				userId: 'user-1',
				attribution: { instanceAiThreadId: 'conversation-1', instanceAiTaskId: 'thread-1' },
			});
		});

		it('saves a login profile for its site, where its session ran', async () => {
			await provider.saveLoginProfile(scope, {
				id: 'profile-1',
				domain: 'github.com',
				location: { regionId: 'us-east-1', proxyCountry: 'US', proxyCity: 'NEW_YORK' },
			});

			expect(aiGateway.saveContext).toHaveBeenCalledWith({
				userId: 'user-1',
				attribution: { instanceAiThreadId: 'conversation-1', instanceAiTaskId: 'thread-1' },
				contextId: 'profile-1',
				domain: 'github.com',
				region: 'us-east-1',
				proxyCountry: 'US',
				proxyCity: 'NEW_YORK',
			});
		});

		it('deletes a login profile of the user', async () => {
			await provider.deleteLoginProfile({ userId: 'user-1' }, 'profile-1');

			expect(aiGateway.deleteContext).toHaveBeenCalledWith({
				userId: 'user-1',
				contextId: 'profile-1',
			});
		});

		it('lists the saved logins of the user for a site, with where each was saved', async () => {
			const savedAt = new Date('2026-12-01T10:00:00.000Z');
			const lastUsedAt = new Date('2026-12-10T10:00:00.000Z');
			aiGateway.listSavedContexts.mockResolvedValue([
				{
					id: 'profile-2',
					domain: 'github.com',
					region: 'us-east-1',
					proxyCountry: 'US',
					proxyCity: 'NEW_YORK',
					savedAt,
					lastUsedAt,
				},
				{ id: 'profile-1', domain: 'github.com', region: 'eu-central-1', savedAt, lastUsedAt },
			]);

			const profiles = await provider.listSavedLoginProfiles({ userId: 'user-1' }, 'github.com');

			expect(aiGateway.listSavedContexts).toHaveBeenCalledWith({
				userId: 'user-1',
				domain: 'github.com',
			});
			expect(profiles).toEqual([
				{
					id: 'profile-2',
					domain: 'github.com',
					savedAt,
					savedLocation: { regionId: 'us-east-1', proxyCountry: 'US', proxyCity: 'NEW_YORK' },
				},
				{
					id: 'profile-1',
					domain: 'github.com',
					savedAt,
					savedLocation: { regionId: 'eu-central-1' },
				},
			]);
		});
	});
});
