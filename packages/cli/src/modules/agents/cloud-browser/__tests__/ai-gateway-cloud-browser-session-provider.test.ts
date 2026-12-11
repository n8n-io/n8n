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

	it('releases a session for the user with the attribution of the scope', async () => {
		await provider.releaseSession(scope, 'session-1');

		expect(aiGateway.releaseSession).toHaveBeenCalledWith({
			userId: 'user-1',
			attribution: { instanceAiThreadId: 'conversation-1', instanceAiTaskId: 'thread-1' },
			sessionId: 'session-1',
		});
	});
});
