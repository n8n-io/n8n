import type { Logger } from '@n8n/backend-common';
import { EventService, type Publisher } from '@n8n/backend-services';
import type { AuthSession } from '@n8n/db';
import { PubSubMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';
import type WebSocket from 'ws';

import type { AuthService } from '@/auth/auth.service';
import { PushSessionService } from '@/push/push-session.service';
import type { PushConfig } from '@/push/push.config';
import { WebSocketPush } from '@/push/websocket.push';

vi.useFakeTimers();

const createSession = (token = 'session-token'): AuthSession => ({
	token,
	expiresAt: new Date('2099-01-01'),
});

describe('PushSessionService', () => {
	const PUSH_REF = 'push-ref';
	const USER_A = 'user-a';
	const USER_B = 'user-b';
	const PING_INTERVAL_MS = 60_000;

	const logger = mock<Logger>();
	const publisher = mock<Publisher>();
	const eventService = new EventService();
	const authService = mock<AuthService>();
	let backend: WebSocketPush;

	const createPushSessionService = (flags: { isMultiMain: boolean }) =>
		new PushSessionService(
			mock<PushConfig>({ backend: 'websocket' }),
			mock<InstanceSettings>(flags),
			logger,
			authService,
			publisher,
			eventService,
		);

	beforeEach(() => {
		vi.resetAllMocks();
		eventService.removeAllListeners();
		logger.scoped.mockReturnValue(logger);
		backend = new WebSocketPush(mock(), mock());
		Container.set(WebSocketPush, backend);
	});

	it('tells the other mains to close the connections when a user logs out', () => {
		publisher.publishCommand.mockResolvedValueOnce();
		createPushSessionService({ isMultiMain: true });

		eventService.emit('user-logged-out', { user: { id: USER_A } });

		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'close-push-connections',
			payload: { userId: USER_A },
		});
	});

	it('logs a warning when it cannot tell the other mains to close the connections', async () => {
		createPushSessionService({ isMultiMain: true });
		publisher.publishCommand.mockRejectedValueOnce(new Error('Connection is closed.'));

		eventService.emit('user-logged-out', { user: { id: USER_A } });

		await vi.waitFor(() =>
			expect(logger.warn).toHaveBeenCalledWith(expect.any(String), {
				error: 'Connection is closed.',
			}),
		);
	});

	it('closes only the connections of the same user when another main reports a logout', () => {
		const firstSocket = mock<WebSocket>();
		const secondSocket = mock<WebSocket>();
		const otherUserSocket = mock<WebSocket>();
		backend.add('ref-1', USER_A, firstSocket, createSession());
		backend.add('ref-2', USER_A, secondSocket, createSession());
		backend.add('ref-3', USER_B, otherUserSocket, createSession());
		const pushSessionService = createPushSessionService({ isMultiMain: true });

		pushSessionService.handleClosePushConnections({ userId: USER_A });

		expect(firstSocket.close).toHaveBeenCalledTimes(1);
		expect(secondSocket.close).toHaveBeenCalledTimes(1);
		expect(otherUserSocket.close).not.toHaveBeenCalled();
		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});

	it('does not recheck the open connections on a single main', async () => {
		backend.add(PUSH_REF, USER_A, mock<WebSocket>(), createSession('session-token'));
		const pushSessionService = createPushSessionService({ isMultiMain: false });

		await pushSessionService.closeConnectionsOfSessionsEndedWhileDisconnected();

		expect(authService.findEndedSessions).not.toHaveBeenCalled();
	});

	it('repeats a failed recheck at the next ping until it succeeds', async () => {
		const endedSocket = mock<WebSocket>();
		const activeSocket = mock<WebSocket>();
		backend.add('ref-1', USER_A, endedSocket, createSession('ended-session'));
		backend.add('ref-2', USER_A, activeSocket, createSession('active-session'));
		authService.findEndedSessions
			.mockRejectedValueOnce(new Error('Database is not available'))
			.mockResolvedValueOnce(['ended-session']);
		const pushSessionService = createPushSessionService({ isMultiMain: true });

		await pushSessionService.closeConnectionsOfSessionsEndedWhileDisconnected();

		expect(endedSocket.close).not.toHaveBeenCalled();
		expect(activeSocket.close).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);

		expect(endedSocket.close).toHaveBeenCalledTimes(1);
		expect(activeSocket.close).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);

		expect(authService.findEndedSessions).toHaveBeenCalledTimes(2);
	});

	it('repeats the recheck at the next ping when another one starts during a running recheck', async () => {
		const socket = mock<WebSocket>();
		backend.add(PUSH_REF, USER_A, socket, createSession('ended-session'));
		let finishFirstLookup!: (endedSessions: string[]) => void;
		authService.findEndedSessions
			.mockReturnValueOnce(new Promise((resolve) => (finishFirstLookup = resolve)))
			.mockResolvedValueOnce(['ended-session']);
		const pushSessionService = createPushSessionService({ isMultiMain: true });

		const firstRecheck = pushSessionService.closeConnectionsOfSessionsEndedWhileDisconnected();
		const secondRecheck = pushSessionService.closeConnectionsOfSessionsEndedWhileDisconnected();

		expect(authService.findEndedSessions).toHaveBeenCalledTimes(1);

		finishFirstLookup([]);
		await Promise.all([firstRecheck, secondRecheck]);
		expect(socket.close).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);

		expect(socket.close).toHaveBeenCalledTimes(1);
		expect(authService.findEndedSessions).toHaveBeenCalledTimes(2);
	});

	it.each([
		['close-push-connections', 'handleClosePushConnections'],
		['pubsub-reconnected', 'closeConnectionsOfSessionsEndedWhileDisconnected'],
	])('handles %s with %s', (eventName, methodName) => {
		const handlers = Container.get(PubSubMetadata)
			.getHandlers()
			.filter(
				(handler) =>
					handler.eventName === eventName &&
					handler.eventHandlerClass.name === 'PushSessionService',
			);

		expect(handlers.map((handler) => handler.methodName)).toEqual([methodName]);
	});
});
