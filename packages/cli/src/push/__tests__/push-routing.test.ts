import type { PushMessage } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import { EventService, type Publisher } from '@n8n/backend-services';
import type { AuthSession } from '@n8n/db';
import { PubSubMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { EventEmitter } from 'events';
import type { InstanceSettings } from 'n8n-core';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type WebSocket from 'ws';

import type { AuthService } from '@/auth/auth.service';
import { Push } from '@/push';
import type { PushConfig } from '@/push/push.config';
import { WebSocketPush } from '@/push/websocket.push';

vi.unmock('@/push');
vi.useFakeTimers();

class MockWebSocket extends EventEmitter {
	isAlive = true;

	ping = vi.fn();

	send = vi.fn();

	terminate = vi.fn();

	close = vi.fn();
}

const createMockWebSocket = () => new MockWebSocket() as unknown as Mocked<WebSocket>;

const createSession = (token = 'session-token'): AuthSession => ({
	token,
	expiresAt: new Date('2099-01-01'),
});

describe('Push routing', () => {
	const PUSH_REF = 'push-ref';
	const USER_A = 'user-a';
	const USER_B = 'user-b';
	const RELAY_COMMAND = 'relay-execution-lifecycle-event';
	const PING_INTERVAL_MS = 60_000;
	const pushMessage: PushMessage = { type: 'executionRecovered', data: { executionId: 'exec-1' } };
	const expectedFrame = JSON.stringify(pushMessage);

	const logger = mock<Logger>();
	const publisher = mock<Publisher>();
	const eventService = new EventService();
	const authService = mock<AuthService>();
	let backend: WebSocketPush;

	const createPush = (flags: { isWorker: boolean; isMultiMain: boolean }) =>
		new Push(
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

	it('relays a message for a pushRef that this main does not hold', () => {
		const push = createPush({ isWorker: false, isMultiMain: true });

		push.send(pushMessage, PUSH_REF, USER_A);

		expect(publisher.publishCommand).toHaveBeenCalledWith(
			expect.objectContaining({
				command: RELAY_COMMAND,
				payload: expect.objectContaining({ pushRef: PUSH_REF }),
			}),
		);
	});

	it('tells the other mains to close the connections when a user logs out', () => {
		publisher.publishCommand.mockResolvedValueOnce();
		createPush({ isWorker: false, isMultiMain: true });

		eventService.emit('user-logged-out', { user: { id: USER_A } });

		expect(publisher.publishCommand).toHaveBeenCalledWith({
			command: 'close-push-connections',
			payload: { userId: USER_A },
		});
	});

	it('logs a warning when it cannot tell the other mains to close the connections', async () => {
		createPush({ isWorker: false, isMultiMain: true });
		publisher.publishCommand.mockRejectedValueOnce(new Error('Connection is closed.'));

		eventService.emit('user-logged-out', { user: { id: USER_A } });

		await vi.waitFor(() =>
			expect(logger.warn).toHaveBeenCalledWith(expect.any(String), {
				error: 'Connection is closed.',
			}),
		);
	});

	it('closes only the connections of the same user when another main reports a logout', () => {
		const firstSocket = createMockWebSocket();
		const secondSocket = createMockWebSocket();
		const otherUserSocket = createMockWebSocket();
		backend.add('ref-1', USER_A, firstSocket, createSession());
		backend.add('ref-2', USER_A, secondSocket, createSession());
		backend.add('ref-3', USER_B, otherUserSocket, createSession());
		const push = createPush({ isWorker: false, isMultiMain: true });

		push.handleClosePushConnections({ userId: USER_A });

		expect(firstSocket.close).toHaveBeenCalledTimes(1);
		expect(secondSocket.close).toHaveBeenCalledTimes(1);
		expect(otherUserSocket.close).not.toHaveBeenCalled();
		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});

	it('does not recheck the open connections on a single main', async () => {
		backend.add(PUSH_REF, USER_A, createMockWebSocket(), createSession('session-token'));
		const push = createPush({ isWorker: false, isMultiMain: false });

		await push.closeConnectionsOfSessionsEndedWhileDisconnected();

		expect(authService.findEndedSessions).not.toHaveBeenCalled();
	});

	it('repeats a failed recheck at the next ping until it succeeds', async () => {
		const endedSocket = createMockWebSocket();
		const activeSocket = createMockWebSocket();
		backend.add('ref-1', USER_A, endedSocket, createSession('ended-session'));
		backend.add('ref-2', USER_A, activeSocket, createSession('active-session'));
		authService.findEndedSessions
			.mockRejectedValueOnce(new Error('Database is not available'))
			.mockResolvedValueOnce(['ended-session']);
		const push = createPush({ isWorker: false, isMultiMain: true });

		await push.closeConnectionsOfSessionsEndedWhileDisconnected();

		expect(endedSocket.close).not.toHaveBeenCalled();
		expect(activeSocket.close).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);

		expect(endedSocket.close).toHaveBeenCalledTimes(1);
		expect(activeSocket.close).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);

		expect(authService.findEndedSessions).toHaveBeenCalledTimes(2);
	});

	it('repeats the recheck at the next ping when another one starts during a running recheck', async () => {
		const socket = createMockWebSocket();
		backend.add(PUSH_REF, USER_A, socket, createSession('ended-session'));
		let finishFirstLookup!: (endedSessions: string[]) => void;
		authService.findEndedSessions
			.mockReturnValueOnce(new Promise((resolve) => (finishFirstLookup = resolve)))
			.mockResolvedValueOnce(['ended-session']);
		const push = createPush({ isWorker: false, isMultiMain: true });

		const firstRecheck = push.closeConnectionsOfSessionsEndedWhileDisconnected();
		const secondRecheck = push.closeConnectionsOfSessionsEndedWhileDisconnected();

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
				(handler) => handler.eventName === eventName && handler.eventHandlerClass.name === 'Push',
			);

		expect(handlers.map((handler) => handler.methodName)).toEqual([methodName]);
	});

	it('relays every message on a worker', () => {
		const socket = createMockWebSocket();
		backend.add(PUSH_REF, USER_A, socket, createSession());
		const push = createPush({ isWorker: true, isMultiMain: false });

		push.send(pushMessage, PUSH_REF, USER_A);

		expect(publisher.publishCommand).toHaveBeenCalledWith(
			expect.objectContaining({ command: RELAY_COMMAND }),
		);
		expect(socket.send).not.toHaveBeenCalled();
	});

	it('delivers a relayed message to the local socket of its user', () => {
		const socket = createMockWebSocket();
		backend.add(PUSH_REF, USER_A, socket, createSession());
		const push = createPush({ isWorker: false, isMultiMain: true });

		push.handleRelayExecutionLifecycleEvent({
			...pushMessage,
			pushRef: PUSH_REF,
			asBinary: false,
			userId: USER_A,
		});

		expect(socket.send).toHaveBeenCalledWith(expectedFrame, { binary: false });
	});

	it('relays when the local socket for the pushRef belongs to another user', () => {
		backend.add(PUSH_REF, USER_B, createMockWebSocket(), createSession());
		const push = createPush({ isWorker: false, isMultiMain: true });

		push.send(pushMessage, PUSH_REF, USER_A);

		expect(publisher.publishCommand).toHaveBeenCalledWith(
			expect.objectContaining({
				command: RELAY_COMMAND,
				payload: expect.objectContaining({ userId: USER_A }),
			}),
		);
	});

	it('drops a relayed message when the local socket for the pushRef belongs to another user', () => {
		const otherUserSocket = createMockWebSocket();
		backend.add(PUSH_REF, USER_B, otherUserSocket, createSession());
		const push = createPush({ isWorker: false, isMultiMain: true });

		push.handleRelayExecutionLifecycleEvent({
			...pushMessage,
			pushRef: PUSH_REF,
			asBinary: false,
			userId: USER_A,
		});

		expect(otherUserSocket.send).not.toHaveBeenCalled();
	});

	it('drops a relayed message without a user id', () => {
		const socket = createMockWebSocket();
		backend.add(PUSH_REF, USER_A, socket, createSession());
		const push = createPush({ isWorker: false, isMultiMain: true });

		push.handleRelayExecutionLifecycleEvent({ ...pushMessage, pushRef: PUSH_REF, asBinary: false });

		expect(socket.send).not.toHaveBeenCalled();
	});

	it('does not relay a message without a user id', () => {
		const push = createPush({ isWorker: false, isMultiMain: true });

		push.send(pushMessage, PUSH_REF, undefined);

		expect(publisher.publishCommand).not.toHaveBeenCalled();
	});
});
