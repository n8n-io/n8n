import { type PushMessage } from '@n8n/api-types';
import type { AuthSession } from '@n8n/db';
import EventEmitter from 'node:events';
import { mock } from 'vitest-mock-extended';

import { SSEPush } from '@/push/sse.push';
import type { PushRequest, PushResponse } from '@/push/types';

vi.useFakeTimers();

const createMockConnection = () => {
	const req = mock(new EventEmitter() as PushRequest);
	req.socket = mock();
	const res = mock(new EventEmitter() as PushResponse);
	return { req, res };
};

describe('SSEPush', () => {
	const userId = 'test-user';
	const executionId = 'test-execution-id';
	const session: AuthSession = { token: 'session-token', expiresAt: new Date('2099-01-01') };

	const pushRef = 'push-ref';
	const connection = createMockConnection();
	const { req, res } = connection;

	const pushRef2 = 'push-ref-2';
	const connection2 = createMockConnection();

	const pushMessage: PushMessage = { type: 'executionRecovered', data: { executionId } };
	const expectedMsg = JSON.stringify(pushMessage);

	let ssePush: SSEPush;

	beforeEach(() => {
		vi.resetAllMocks();
		ssePush = new SSEPush(mock(), mock());
		ssePush.add(pushRef, userId, connection, session);
		ssePush.add(pushRef2, userId, connection2, session);
	});

	describe('add', () => {
		it('adds a connection', () => {
			expect(req.socket.setTimeout).toHaveBeenCalledWith(0);
			expect(req.socket.setNoDelay).toHaveBeenCalledWith(true);
			expect(req.socket.setKeepAlive).toHaveBeenCalledWith(true);

			expect(res.setHeader).toHaveBeenCalledWith(
				'Content-Type',
				'text/event-stream; charset=UTF-8',
			);
			expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache');
			expect(res.setHeader).toHaveBeenCalledWith('Connection', 'keep-alive');
			expect(res.setHeader).toHaveBeenCalledWith('Incremental', '?1');
			expect(res.setHeader).toHaveBeenCalledWith('X-Accel-Buffering', 'no');
			expect(res.writeHead).toHaveBeenCalledWith(200);

			expect(res.write).toHaveBeenCalledWith(':ok\n\n');
			expect(res.flush).toHaveBeenCalled();
		});
	});

	describe('closes a connection', () => {
		test.each([
			['end', req],
			['close', req],
			['finish', res],
		])('on "%s" event', (event, emitter) => {
			expect(ssePush.hasPushRef(pushRef)).toBe(true);
			emitter.emit(event);
			expect(ssePush.hasPushRef(pushRef)).toBe(false);
		});
	});

	it('reports the current connection count after a client disconnects', () => {
		expect(ssePush.getDiagnosticCounts()).toEqual({ connections: 2 });

		req.emit('close');

		expect(ssePush.getDiagnosticCounts()).toEqual({ connections: 1 });
	});

	it('closes only the connections of ended sessions', async () => {
		const freshPush = new SSEPush(mock(), mock());
		const ended = createMockConnection();
		const active = createMockConnection();
		freshPush.add(pushRef, userId, ended, { ...session, token: 'ended-session' });
		freshPush.add(pushRef2, userId, active, { ...session, token: 'active-session' });

		await freshPush.closeConnectionsOfEndedSessions(async (sessionTokens) =>
			sessionTokens.filter((sessionToken) => sessionToken === 'ended-session'),
		);

		expect(ended.res.end).toHaveBeenCalledTimes(1);
		expect(freshPush.hasPushRef(pushRef)).toBe(false);
		expect(active.res.end).not.toHaveBeenCalled();
		expect(freshPush.hasPushRef(pushRef2)).toBe(true);
	});

	describe('does not remove replaced connection when old connection closes', () => {
		test.each([
			['end', 'req'],
			['close', 'req'],
			['finish', 'res'],
		])('on "%s" event from old connection', (event, emitterKey) => {
			const oldConn = createMockConnection();
			const newConn = createMockConnection();

			const freshPush = new SSEPush(mock(), mock());
			freshPush.add(pushRef, userId, oldConn, session);
			expect(freshPush.hasPushRef(pushRef)).toBe(true);

			// Replace with new connection
			freshPush.add(pushRef, userId, newConn, session);

			// Old connection's event fires — should NOT remove the new connection
			oldConn[emitterKey as 'req' | 'res'].emit(event);
			expect(freshPush.hasPushRef(pushRef)).toBe(true);

			// New connection still works
			freshPush.sendToOne(pushMessage, pushRef, userId);
			expect(newConn.res.write).toHaveBeenCalledWith(`data: ${expectedMsg}\n\n`);
		});
	});

	describe('sends data', () => {
		beforeEach(() => vi.clearAllMocks());

		it('to one connection', () => {
			ssePush.sendToOne(pushMessage, pushRef, userId);

			expect(connection.res.write).toHaveBeenCalledWith(`data: ${expectedMsg}\n\n`);
			expect(connection.res.flush).toHaveBeenCalled();
			expect(connection2.res.write).not.toHaveBeenCalled();
		});

		it('to all connections', () => {
			ssePush.sendToAll(pushMessage);

			expect(connection.res.write).toHaveBeenCalledWith(`data: ${expectedMsg}\n\n`);
			expect(connection.res.flush).toHaveBeenCalled();
			expect(connection2.res.write).toHaveBeenCalledWith(`data: ${expectedMsg}\n\n`);
			expect(connection2.res.flush).toHaveBeenCalled();
		});

		it('to a specific user', () => {
			ssePush.sendToUsers(pushMessage, [userId]);

			expect(connection.res.write).toHaveBeenCalledWith(`data: ${expectedMsg}\n\n`);
			expect(connection.res.flush).toHaveBeenCalled();
			expect(connection2.res.write).toHaveBeenCalledWith(`data: ${expectedMsg}\n\n`);
			expect(connection2.res.flush).toHaveBeenCalled();
		});
	});

	it('pings all connections', () => {
		vi.runOnlyPendingTimers();

		expect(connection.res.write).toHaveBeenCalledWith(':ping\n\n');
		expect(connection.res.flush).toHaveBeenCalled();
		expect(connection2.res.write).toHaveBeenCalledWith(':ping\n\n');
		expect(connection2.res.flush).toHaveBeenCalled();
	});

	it('closes all connections', () => {
		ssePush.closeAllConnections();

		expect(connection.res.end).toHaveBeenCalled();
		expect(connection2.res.end).toHaveBeenCalled();
	});

	describe('when another user connects with the same push ref', () => {
		const otherUserId = 'other-user';
		let sharedPush: SSEPush;
		let userConn: ReturnType<typeof createMockConnection>;
		let otherUserConn: ReturnType<typeof createMockConnection>;

		beforeEach(() => {
			sharedPush = new SSEPush(mock(), mock());
			userConn = createMockConnection();
			otherUserConn = createMockConnection();
			sharedPush.add(pushRef, userId, userConn, session);
			sharedPush.add(pushRef, otherUserId, otherUserConn, session);
		});

		it('keeps the connection of the first user open', () => {
			expect(userConn.res.end).not.toHaveBeenCalled();
		});

		test.each([
			['end', 'req'],
			['close', 'req'],
			['finish', 'res'],
		])(
			'keeps the first user\'s connection on "%s" event from the other user\'s connection',
			(event, emitterKey) => {
				otherUserConn[emitterKey as 'req' | 'res'].emit(event);

				sharedPush.sendToOne(pushMessage, pushRef, userId);

				expect(userConn.res.write).toHaveBeenCalledWith(`data: ${expectedMsg}\n\n`);
			},
		);
	});
});
