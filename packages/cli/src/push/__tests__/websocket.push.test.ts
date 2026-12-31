import { createHeartbeatMessage, type PushMessage } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { AuthSession, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { EventEmitter } from 'events';
import type { ErrorReporter } from 'n8n-core';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type WebSocket from 'ws';

import { WebSocketPush } from '@/push/websocket.push';

vi.useFakeTimers();

class MockWebSocket extends EventEmitter {
	isAlive = true;

	ping = vi.fn();

	send = vi.fn();

	terminate = vi.fn();

	close = vi.fn();
}

const createMockWebSocket = () => new MockWebSocket() as unknown as Mocked<WebSocket>;

describe('WebSocketPush', () => {
	const pushRef1 = 'test-session1';
	const pushRef2 = 'test-session2';
	const userId: User['id'] = 'test-user';
	const otherUserId: User['id'] = 'other-user';
	const session: AuthSession = { token: 'session-token', expiresAt: new Date('2099-01-01') };
	const pushMessage: PushMessage = {
		type: 'executionRecovered',
		data: {
			executionId: 'test-execution-id',
		},
	};
	const expectedMsg = JSON.stringify({
		type: 'executionRecovered',
		data: {
			executionId: 'test-execution-id',
		},
	});

	mockInstance(Logger);
	const webSocketPush = Container.get(WebSocketPush);
	const mockWebSocket1 = createMockWebSocket();
	const mockWebSocket2 = createMockWebSocket();

	beforeEach(() => {
		vi.resetAllMocks();
		mockWebSocket1.removeAllListeners();
		mockWebSocket2.removeAllListeners();
	});

	it('can add a connection', () => {
		webSocketPush.add(pushRef1, userId, mockWebSocket1, session);

		expect(mockWebSocket1.listenerCount('close')).toBe(1);
		expect(mockWebSocket1.listenerCount('pong')).toBe(1);
		expect(mockWebSocket1.listenerCount('message')).toBe(1);
	});

	describe('session expiry', () => {
		const inSeconds = (seconds: number) => new Date(Date.now() + seconds * 1000);

		it('closes the connection and stops using it at the first ping after its session expires', async () => {
			const push = new WebSocketPush(mock<Logger>(), mock<ErrorReporter>());
			const socket = createMockWebSocket();
			const onMessage = vi.fn();
			push.on('message', onMessage);
			push.add(pushRef1, userId, socket, { ...session, expiresAt: inSeconds(90) });

			await vi.advanceTimersByTimeAsync(60 * 1000);
			expect(socket.ping).toHaveBeenCalledTimes(1);
			expect(socket.close).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(60 * 1000);

			expect(socket.ping).toHaveBeenCalledTimes(1);
			expect(socket.close).toHaveBeenCalledTimes(1);

			push.sendToAll(pushMessage);
			socket.emit('message', Buffer.from(JSON.stringify({ type: 'test' })));
			await vi.advanceTimersByTimeAsync(0);
			expect(socket.send).not.toHaveBeenCalled();
			expect(onMessage).not.toHaveBeenCalled();
		});

		it('keeps a newer connection with the same push ref when the older session expires', () => {
			const push = new WebSocketPush(mock<Logger>(), mock<ErrorReporter>());
			const newSocket = createMockWebSocket();
			push.add(pushRef1, userId, createMockWebSocket(), { ...session, expiresAt: inSeconds(30) });
			push.add(pushRef1, userId, newSocket, { ...session, expiresAt: inSeconds(90) });

			vi.advanceTimersByTime(60 * 1000);

			expect(newSocket.close).not.toHaveBeenCalled();
			expect(push.hasPushRef(pushRef1)).toBe(true);
		});
	});

	it('closes a connection', () => {
		webSocketPush.add(pushRef1, userId, mockWebSocket1, session);

		mockWebSocket1.emit('close');

		expect(mockWebSocket1.listenerCount('message')).toBe(0);
		expect(mockWebSocket1.listenerCount('close')).toBe(0);
		expect(mockWebSocket1.listenerCount('pong')).toBe(0);
	});

	it('sends data to one connection', () => {
		webSocketPush.add(pushRef1, userId, mockWebSocket1, session);
		webSocketPush.add(pushRef2, userId, mockWebSocket2, session);
		webSocketPush.sendToOne(pushMessage, pushRef1, userId);

		expect(mockWebSocket1.send).toHaveBeenCalledWith(expectedMsg, { binary: false });
		expect(mockWebSocket2.send).not.toHaveBeenCalled();
	});

	it('sends to one connection only when the connection belongs to the given user', () => {
		const userSocket = createMockWebSocket();
		const otherUserSocket = createMockWebSocket();
		webSocketPush.add(pushRef1, userId, userSocket, session);
		webSocketPush.add(pushRef1, otherUserId, otherUserSocket, session);

		webSocketPush.sendToOne(pushMessage, pushRef1, userId);

		expect(otherUserSocket.send).not.toHaveBeenCalled();
	});

	it('sends data to all connections', () => {
		webSocketPush.add(pushRef1, userId, mockWebSocket1, session);
		webSocketPush.add(pushRef2, userId, mockWebSocket2, session);
		webSocketPush.sendToAll(pushMessage);

		expect(mockWebSocket1.send).toHaveBeenCalledWith(expectedMsg, { binary: false });
		expect(mockWebSocket2.send).toHaveBeenCalledWith(expectedMsg, { binary: false });
	});

	it('pings all connections', () => {
		webSocketPush.add(pushRef1, userId, mockWebSocket1, session);
		webSocketPush.add(pushRef2, userId, mockWebSocket2, session);

		vi.runOnlyPendingTimers();

		expect(mockWebSocket1.ping).toHaveBeenCalled();
		expect(mockWebSocket2.ping).toHaveBeenCalled();
	});

	it('sends data to all users connections', () => {
		webSocketPush.add(pushRef1, userId, mockWebSocket1, session);
		webSocketPush.add(pushRef2, userId, mockWebSocket2, session);
		webSocketPush.sendToUsers(pushMessage, [userId]);

		expect(mockWebSocket1.send).toHaveBeenCalledWith(expectedMsg, { binary: false });
		expect(mockWebSocket2.send).toHaveBeenCalledWith(expectedMsg, { binary: false });
	});

	it('excludes one connection when sending to a user', () => {
		webSocketPush.add(pushRef1, userId, mockWebSocket1, session);
		webSocketPush.add(pushRef2, userId, mockWebSocket2, session);
		webSocketPush.sendToUsers(pushMessage, [userId], { excludePushRef: pushRef1 });

		expect(mockWebSocket1.send).not.toHaveBeenCalled();
		expect(mockWebSocket2.send).toHaveBeenCalledWith(expectedMsg, { binary: false });
	});

	it('skips sending when user has no connections', () => {
		webSocketPush.add(pushRef1, userId, mockWebSocket1, session);
		webSocketPush.sendToUsers(pushMessage, ['nonexistent-user']);

		expect(mockWebSocket1.send).not.toHaveBeenCalled();
	});

	it('does not remove replaced connection when old connection closes', () => {
		const oldSocket = createMockWebSocket();
		const newSocket = createMockWebSocket();

		webSocketPush.add(pushRef1, userId, oldSocket, session);
		expect(webSocketPush.hasPushRef(pushRef1)).toBe(true);

		// Second add with same pushRef replaces the connection and closes old one
		webSocketPush.add(pushRef1, userId, newSocket, session);

		// Old connection's close event fires — should NOT remove the new connection
		oldSocket.emit('close');
		expect(webSocketPush.hasPushRef(pushRef1)).toBe(true);

		// New connection still works
		webSocketPush.sendToOne(pushMessage, pushRef1, userId);
		expect(newSocket.send).toHaveBeenCalledWith(expectedMsg, { binary: false });
		expect(oldSocket.send).not.toHaveBeenCalled();
	});

	it('closes the old connection when the same user connects again with the same push ref', () => {
		const push = new WebSocketPush(mock(), mock());
		const oldSocket = createMockWebSocket();
		push.add(pushRef1, userId, oldSocket, session);

		push.add(pushRef1, userId, createMockWebSocket(), session);

		expect(oldSocket.close).toHaveBeenCalled();
	});

	it('emits message event when connection receives data', async () => {
		vi.useRealTimers();
		const mockOnMessageReceived = vi.fn();
		webSocketPush.on('message', mockOnMessageReceived);
		webSocketPush.add(pushRef1, userId, mockWebSocket1, session);
		webSocketPush.add(pushRef2, userId, mockWebSocket2, session);

		const data = { test: 'data' };
		const buffer = Buffer.from(JSON.stringify(data));

		mockWebSocket1.emit('message', buffer);

		// Flush the event loop
		await new Promise(process.nextTick);

		expect(mockOnMessageReceived).toHaveBeenCalledWith({
			msg: data,
			pushRef: pushRef1,
			userId,
		});
	});

	it("emits doesn' emit message for client heartbeat", async () => {
		const mockOnMessageReceived = vi.fn();
		webSocketPush.on('message', mockOnMessageReceived);
		webSocketPush.add(pushRef1, userId, mockWebSocket1, session);
		webSocketPush.add(pushRef2, userId, mockWebSocket2, session);

		const data = createHeartbeatMessage();
		const buffer = Buffer.from(JSON.stringify(data));

		mockWebSocket1.emit('message', buffer);

		// Flush the event loop
		await new Promise(process.nextTick);

		expect(mockOnMessageReceived).not.toHaveBeenCalled();
	});

	describe('when another user connects with the same push ref', () => {
		let push: WebSocketPush;
		let userSocket: Mocked<WebSocket>;
		let otherUserSocket: Mocked<WebSocket>;

		beforeEach(() => {
			push = new WebSocketPush(mock(), mock());
			userSocket = createMockWebSocket();
			otherUserSocket = createMockWebSocket();
			push.add(pushRef1, userId, userSocket, session);
			push.add(pushRef1, otherUserId, otherUserSocket, session);
		});

		it('keeps the connection of the first user open', () => {
			expect(userSocket.close).not.toHaveBeenCalled();
		});

		it('delivers to the first user', () => {
			push.sendToOne(pushMessage, pushRef1, userId);

			expect(userSocket.send).toHaveBeenCalledWith(expectedMsg, { binary: false });
		});

		it("keeps the first user's connection when the other user's connection closes", () => {
			otherUserSocket.emit('close');

			push.sendToOne(pushMessage, pushRef1, userId);

			expect(userSocket.send).toHaveBeenCalledWith(expectedMsg, { binary: false });
		});

		it("reports the sender's user for a message", async () => {
			const data = { test: 'data' };
			const onMessageReceived = vi.fn();
			push.on('message', onMessageReceived);

			userSocket.emit('message', Buffer.from(JSON.stringify(data)));
			await new Promise(process.nextTick);

			expect(onMessageReceived).toHaveBeenCalledWith({ msg: data, pushRef: pushRef1, userId });
		});
	});

	describe('error reporting on message handling', () => {
		it('omits raw payload and userId from errorReporter extra and cause on malformed messages', async () => {
			vi.useRealTimers();
			const logger = mock<Logger>();
			const errorReporter = mock<ErrorReporter>();
			const push = new WebSocketPush(logger, errorReporter);
			const socket = createMockWebSocket();
			push.add(pushRef1, userId, socket, session);

			const rawPayload = Buffer.from('alice@example.com secret-token');
			socket.emit('message', rawPayload);
			await new Promise(process.nextTick);

			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			const reportedError = errorReporter.error.mock.calls[0][0] as UnexpectedError;
			expect(reportedError).toBeInstanceOf(UnexpectedError);
			expect(reportedError.message).toBe('Error parsing push message');
			expect(reportedError.cause).toBeInstanceOf(SyntaxError);
			expect((reportedError.cause as SyntaxError).message).toBe('Invalid JSON');
			expect(reportedError.extra).toEqual({
				byteLength: rawPayload.byteLength,
			});
			expect(reportedError.extra).not.toHaveProperty('data');
			expect(reportedError.extra).not.toHaveProperty('userId');

			const serializedReport = JSON.stringify({
				message: reportedError.message,
				extra: reportedError.extra,
				causeMessage: (reportedError.cause as Error).message,
			});
			expect(serializedReport).not.toContain('alice@example.com');
			expect(serializedReport).not.toContain('secret-token');
			expect(serializedReport).not.toContain(userId);
		});

		it('reports byteLength for chunked Buffer arrays without leaking raw payload', async () => {
			vi.useRealTimers();
			const errorReporter = mock<ErrorReporter>();
			const push = new WebSocketPush(mock<Logger>(), errorReporter);
			const socket = createMockWebSocket();
			push.add(pushRef1, userId, socket, session);

			const chunks = [Buffer.from('{"secret":"part1"'), Buffer.from(' invalid')];
			socket.emit('message', chunks);
			await new Promise(process.nextTick);

			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			const reportedError = errorReporter.error.mock.calls[0][0] as UnexpectedError;
			expect(reportedError.cause).toBeInstanceOf(SyntaxError);
			expect((reportedError.cause as SyntaxError).message).toBe('Invalid JSON');
			expect(reportedError.extra).toEqual({
				byteLength: chunks[0].byteLength + chunks[1].byteLength,
			});
		});

		it('reports byteLength for ArrayBuffer payloads without leaking raw payload', async () => {
			vi.useRealTimers();
			const errorReporter = mock<ErrorReporter>();
			const push = new WebSocketPush(mock<Logger>(), errorReporter);
			const socket = createMockWebSocket();
			push.add(pushRef1, userId, socket, session);

			const encoded = new TextEncoder().encode('secret-array-buffer');
			const arrayBuffer = encoded.buffer.slice(
				encoded.byteOffset,
				encoded.byteOffset + encoded.byteLength,
			);
			socket.emit('message', arrayBuffer);
			await new Promise(process.nextTick);

			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			const reportedError = errorReporter.error.mock.calls[0][0] as UnexpectedError;
			expect(reportedError.cause).toBeInstanceOf(SyntaxError);
			expect((reportedError.cause as SyntaxError).message).toBe('Invalid JSON');
			expect(reportedError.extra).toEqual({
				byteLength: arrayBuffer.byteLength,
			});
		});

		it('still reports genuine unexpected internal errors thrown while handling valid messages', async () => {
			vi.useRealTimers();
			const errorReporter = mock<ErrorReporter>();
			const push = new WebSocketPush(mock<Logger>(), errorReporter);
			const socket = createMockWebSocket();
			const internalError = new Error('Unexpected internal listener failure');
			push.on('message', () => {
				throw internalError;
			});
			push.add(pushRef1, userId, socket, session);

			const payload = Buffer.from(JSON.stringify({ type: 'workflowOpened', secret: 'pii' }));
			socket.emit('message', payload);
			await new Promise(process.nextTick);

			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			const reportedError = errorReporter.error.mock.calls[0][0] as UnexpectedError;
			expect(reportedError).toBeInstanceOf(UnexpectedError);
			expect(reportedError.cause).toBe(internalError);
			expect(reportedError.extra).toEqual({ byteLength: payload.byteLength });
			expect(reportedError.extra).not.toHaveProperty('data');
			expect(reportedError.extra).not.toHaveProperty('userId');
		});
	});
});
