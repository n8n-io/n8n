import type { Logger } from '@n8n/backend-common';
import type { Cluster, Redis } from 'ioredis';
import { EventEmitter } from 'node:events';
import { mock } from 'vitest-mock-extended';

import { RedisConnectionMonitor } from '../redis-connection-monitor';

type Ping = () => Promise<'PONG'>;

const never: Ping = async () => await new Promise(() => {});
const failed: Ping = async () => await Promise.reject(new Error('Connection is closed.'));
const answerAfter =
	(ms: number): Ping =>
	async () =>
		await new Promise((resolve) => setTimeout(() => resolve('PONG'), ms));

/** A client with `commandTimeout` rejects the command, but a late reply still arrives on the socket. */
const createConnection = (reply: Ping, probePing: Ping, commandTimeout?: number) => {
	const stream = new EventEmitter();
	const ping: Ping = async () => {
		const answered = reply().then((pong) => {
			stream.emit('data', pong);
			return pong;
		});
		if (commandTimeout === undefined) return await answered;

		return await new Promise((resolve, reject) => {
			setTimeout(() => reject(new Error('Command timed out')), commandTimeout);
			void answered.then(resolve);
		});
	};

	const probe = mock<Redis>({ ping: vi.fn(probePing) });
	const connection = mock<Redis>({
		status: 'ready',
		ping: vi.fn(ping),
		duplicate: vi.fn(() => probe),
	});
	// Set it here, because `mock()` adds listeners to the emitters that it receives
	connection.stream = stream as Redis['stream'];
	return { connection, probe, stream };
};

describe('RedisConnectionMonitor', () => {
	const logger = mock<Logger>();

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('should reconnect when Redis answers only on a second connection', async () => {
		const { connection, probe } = createConnection(never, answerAfter(1));
		new RedisConnectionMonitor(connection, logger).start();

		await vi.advanceTimersByTimeAsync(50_000);

		expect(connection.disconnect).toHaveBeenCalledExactlyOnceWith(true);
		expect(probe.disconnect).toHaveBeenCalledTimes(1);
	});

	it('should reconnect a dead client whose commands time out', async () => {
		const { connection } = createConnection(never, answerAfter(1), 500);
		new RedisConnectionMonitor(connection, logger).start();

		await vi.advanceTimersByTimeAsync(50_000);

		expect(connection.disconnect).toHaveBeenCalledExactlyOnceWith(true);
		// With the options of the client, the second connection could fail although Redis answers
		expect(connection.duplicate).toHaveBeenCalledWith(
			expect.objectContaining({ commandTimeout: undefined, enableOfflineQueue: true }),
		);
	});

	it('should not reconnect when the connection closes during the check', async () => {
		const { connection, stream } = createConnection(never, answerAfter(1));
		new RedisConnectionMonitor(connection, logger).start();

		await vi.advanceTimersByTimeAsync(35_000);
		stream.emit('close');
		await vi.advanceTimersByTimeAsync(20_000);

		expect(connection.disconnect).not.toHaveBeenCalled();
	});

	it('should log an unexpected error and check again later', async () => {
		const { connection, probe } = createConnection(never, answerAfter(1));
		connection.duplicate.mockImplementationOnce(() => {
			throw new Error('Unexpected');
		});
		connection.duplicate.mockImplementationOnce(() => probe);
		new RedisConnectionMonitor(connection, logger).start();

		await vi.advanceTimersByTimeAsync(50_000);

		expect(logger.warn).toHaveBeenCalledWith('Failed to check Redis connection', {
			error: new Error('Unexpected'),
		});
		expect(connection.disconnect).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(30_000);

		expect(connection.disconnect).toHaveBeenCalledExactlyOnceWith(true);
	});

	it('should remove its listeners after each check while Redis is unreachable', async () => {
		const { connection, stream } = createConnection(never, never);
		new RedisConnectionMonitor(connection, logger).start();

		await vi.advanceTimersByTimeAsync(119_000);

		expect(connection.ping).toHaveBeenCalledTimes(3);
		expect(stream.listenerCount('data')).toBe(0);
		expect(stream.listenerCount('close')).toBe(0);
	});

	it.each([
		['Redis answers in time', answerAfter(100), answerAfter(100), undefined],
		[
			'a slow Redis answers both connections late',
			answerAfter(15_000),
			answerAfter(4_500),
			undefined,
		],
		['Redis answers after the command timeout', answerAfter(800), answerAfter(1), 500],
		['Redis answers on no connection', never, never, undefined],
		['the second connection fails', never, failed, undefined],
	])('should not reconnect when %s', async (_, reply, probePing, commandTimeout) => {
		const { connection } = createConnection(reply, probePing, commandTimeout);
		new RedisConnectionMonitor(connection, logger).start();

		await vi.advanceTimersByTimeAsync(59_000);

		expect(connection.ping).toHaveBeenCalledTimes(1);
		expect(connection.disconnect).not.toHaveBeenCalled();
	});

	it('should reconnect only the dead node of a cluster', async () => {
		const dead = createConnection(never, answerAfter(1)).connection;
		const healthy = createConnection(answerAfter(1), answerAfter(1)).connection;
		const cluster = mock<Cluster>({ nodes: vi.fn(() => [dead, healthy]) });
		new RedisConnectionMonitor(cluster, logger).start();

		await vi.advanceTimersByTimeAsync(50_000);

		expect(dead.disconnect).toHaveBeenCalledExactlyOnceWith(true);
		expect(healthy.disconnect).not.toHaveBeenCalled();
	});

	it('should stop the checks when the client is closed', async () => {
		const { connection } = createConnection(answerAfter(1), answerAfter(1));
		new RedisConnectionMonitor(connection, logger).start();

		const [, onEnd] = connection.on.mock.calls.find(([event]) => event === 'end')!;
		onEnd();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(connection.ping).not.toHaveBeenCalled();
	});
});
