import type { Logger } from '@n8n/backend-common';
import type { Cluster, Redis } from 'ioredis';
import { mock } from 'vitest-mock-extended';

import { RedisConnectionMonitor } from '../redis-connection-monitor';

type Ping = () => Promise<'PONG'>;

const never: Ping = async () => await new Promise(() => {});
const failed: Ping = async () => await Promise.reject(new Error('Connection is closed.'));
const answerAfter =
	(ms: number): Ping =>
	async () =>
		await new Promise((resolve) => setTimeout(() => resolve('PONG'), ms));

const createConnection = (ping: Ping, probePing: Ping) => {
	const probe = mock<Redis>({ ping: vi.fn(probePing) });
	const connection = mock<Redis>({
		status: 'ready',
		ping: vi.fn(ping),
		duplicate: vi.fn(() => probe),
	});
	return { connection, probe };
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

	it.each([
		['Redis answers in time', answerAfter(100), answerAfter(100)],
		['a slow Redis answers both connections late', answerAfter(15_000), answerAfter(4_500)],
		['Redis answers on no connection', never, never],
		['the second connection fails', never, failed],
	])('should not reconnect when %s', async (_, ping, probePing) => {
		const { connection } = createConnection(ping, probePing);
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
