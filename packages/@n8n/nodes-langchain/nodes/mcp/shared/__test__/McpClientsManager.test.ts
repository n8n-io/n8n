import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { McpClientsManager } from '../McpClientsManager';

type FakeClient = Client & {
	close: ReturnType<typeof vi.fn>;
	onclose?: (() => void) | null;
	onerror?: ((error: Error) => void) | null;
};

function fakeClient(): FakeClient {
	return {
		close: vi.fn().mockResolvedValue(undefined),
		onclose: null,
		onerror: null,
	} as unknown as FakeClient;
}

function makeManager(
	overrides: Partial<{ cacheTtl: number; cacheMaxSize: number }> = {},
): McpClientsManager {
	const config = { cacheTtl: 300_000, cacheMaxSize: 500, ...overrides };
	return new McpClientsManager(config as never);
}

describe('McpClientsManager', () => {
	let manager: McpClientsManager;

	afterEach(() => {
		manager?.shutdown();
	});

	it('runs the factory once and caches the client', async () => {
		manager = makeManager();
		const client = fakeClient();
		const factory = vi.fn().mockResolvedValue(client);

		const a = await manager.getOrConnect('k', factory);
		const b = await manager.getOrConnect('k', factory);

		expect(factory).toHaveBeenCalledTimes(1);
		expect(a).toBe(client);
		expect(b).toBe(client);
		expect(manager.size).toBe(1);
	});

	it('dedups concurrent cache misses', async () => {
		manager = makeManager();
		const client = fakeClient();
		let resolveFactory: (value: FakeClient) => void = () => {};
		const factory = vi.fn().mockReturnValue(
			new Promise((resolve) => {
				resolveFactory = resolve;
			}),
		);

		const p1 = manager.getOrConnect('k', factory);
		const p2 = manager.getOrConnect('k', factory);
		resolveFactory(client);
		await Promise.all([p1, p2]);

		expect(factory).toHaveBeenCalledTimes(1);
		expect(manager.size).toBe(1);
	});

	describe.each(['onExecutionCancellation', 'onExecutionFinish'] as const)('%s', (optName) => {
		const captureHandler = (capture: (h: () => void) => void) =>
			optName === 'onExecutionCancellation'
				? { onExecutionCancellation: capture }
				: { onExecutionFinish: capture };

		it('registers a handler that closes and evicts the client', async () => {
			manager = makeManager();
			const client = fakeClient();
			let handler: () => void = () => {};

			await manager.getOrConnect(
				'k',
				async () => client,
				captureHandler((h) => {
					handler = h;
				}),
			);

			handler();
			expect(client.close).toHaveBeenCalledTimes(1);
			expect(manager.size).toBe(0);
		});

		it('registers a handler on cache hit that closes and evicts the client', async () => {
			manager = makeManager();
			const client = fakeClient();
			let handler: () => void = () => {};

			// Run that connects and later transitions to waiting — its finish handler never fires.
			await manager.getOrConnect('k', async () => client);

			// The resumed run gets a cache hit and registers on its fresh lifecycle hooks.
			await manager.getOrConnect(
				'k',
				async () => fakeClient(),
				captureHandler((h) => {
					handler = h;
				}),
			);

			handler();
			expect(client.close).toHaveBeenCalledTimes(1);
			expect(manager.size).toBe(0);
		});

		it('does not let a cache-hit handler close a client that replaced its entry', async () => {
			manager = makeManager();
			const client1 = fakeClient();
			const client2 = fakeClient();
			let hitHandler: () => void = () => {};

			await manager.getOrConnect('k', async () => client1);
			await manager.getOrConnect(
				'k',
				async () => fakeClient(),
				captureHandler((h) => {
					hitHandler = h;
				}),
			);

			// Transport drop evicts client1's entry, then a reconnect stores client2.
			client1.onclose?.();
			await manager.getOrConnect('k', async () => client2);
			expect(manager.size).toBe(1);

			hitHandler();
			expect(client2.close).not.toHaveBeenCalled();
			expect(manager.size).toBe(1);
		});

		it('does not let a stale handler close a client that replaced it under the same key', async () => {
			manager = makeManager();
			const client1 = fakeClient();
			const client2 = fakeClient();
			let handler1: () => void = () => {};
			let handler2: () => void = () => {};

			await manager.getOrConnect(
				'k',
				async () => client1,
				captureHandler((h) => {
					handler1 = h;
				}),
			);

			// Transport drop evicts client1's entry, then a reconnect stores client2.
			client1.onclose?.();
			expect(manager.size).toBe(0);

			await manager.getOrConnect(
				'k',
				async () => client2,
				captureHandler((h) => {
					handler2 = h;
				}),
			);
			expect(manager.size).toBe(1);

			handler1();
			expect(client2.close).not.toHaveBeenCalled();
			expect(manager.size).toBe(1);

			handler2();
			expect(client2.close).toHaveBeenCalledTimes(1);
			expect(manager.size).toBe(0);
		});
	});

	it.each(['onExecutionCancellation', 'onExecutionFinish'] as const)(
		'closes a client that finishes connecting after %s fired',
		async (hookName) => {
			manager = makeManager();
			const client = fakeClient();
			let resolveFactory: (value: FakeClient) => void = () => {};
			let endExecution: () => void = () => {};

			const pending = manager.getOrConnect(
				'k',
				async () =>
					await new Promise<FakeClient>((resolve) => {
						resolveFactory = resolve;
					}),
				{ [hookName]: (handler: () => void) => (endExecution = handler) },
			);
			endExecution();
			resolveFactory(client);

			await expect(pending).rejects.toThrow(
				'The execution ended before the MCP connection was ready',
			);
			expect(client.close).toHaveBeenCalledTimes(1);
			expect(manager.size).toBe(0);
		},
	);

	it('remove() closes the client and is idempotent', async () => {
		manager = makeManager();
		const client = fakeClient();
		await manager.getOrConnect('k', async () => client);

		manager.remove('k');
		manager.remove('k');

		expect(client.close).toHaveBeenCalledTimes(1);
		expect(manager.size).toBe(0);
	});

	it('remove() detaches transport lifecycle handlers before closing', async () => {
		manager = makeManager();
		const client = fakeClient();
		let handlersAtClose: { onclose: unknown; onerror: unknown } | undefined;
		client.close.mockImplementation(async () => {
			handlersAtClose = { onclose: client.onclose, onerror: client.onerror };
		});
		await manager.getOrConnect('k', async () => client);
		expect(client.onclose).toBeInstanceOf(Function);
		expect(client.onerror).toBeInstanceOf(Function);

		manager.remove('k');

		// Closing aborts the listener stream, which the SDK reports via onerror —
		// the manager's handlers must already be gone when close runs.
		expect(handlersAtClose).toEqual({ onclose: null, onerror: null });
		expect(client.close).toHaveBeenCalledTimes(1);
	});

	it('evicts idle entries past the TTL', async () => {
		manager = makeManager({ cacheTtl: 50 });
		const client = fakeClient();
		await manager.getOrConnect('k', async () => client);

		// Backdate last use so the entry is considered idle.
		manager.getEntry('k')!.lastUsedAt = Date.now() - 10_000;
		manager.evictStale();

		expect(manager.size).toBe(0);
		expect(client.close).toHaveBeenCalled();
	});

	it('keeps recently-used entries during eviction', async () => {
		manager = makeManager({ cacheTtl: 10_000 });
		const client = fakeClient();
		await manager.getOrConnect('k', async () => client);

		manager.evictStale();

		expect(manager.size).toBe(1);
		expect(client.close).not.toHaveBeenCalled();
	});

	it('enforces the max cache size on insert, evicting the oldest entries', async () => {
		manager = makeManager({ cacheTtl: 10_000_000, cacheMaxSize: 2 });
		const clients = [fakeClient(), fakeClient(), fakeClient()];
		await manager.getOrConnect('a', async () => clients[0]);
		await manager.getOrConnect('b', async () => clients[1]);
		// Cap enforced on insert — no periodic sweep needed.
		await manager.getOrConnect('c', async () => clients[2]);

		expect(manager.size).toBe(2);
		expect(clients[0].close).toHaveBeenCalled(); // oldest evicted
		expect(manager.getEntry('a')).toBeUndefined();
		expect(manager.getEntry('c')).toBeDefined();
	});

	it('evicts the entry and detaches handlers when the transport closes', async () => {
		manager = makeManager();
		const client = fakeClient();
		await manager.getOrConnect('k', async () => client);
		expect(manager.size).toBe(1);

		client.onclose?.();

		expect(manager.size).toBe(0);
		// Detached, so later events from the dead client cannot re-enter the manager.
		expect(client.onclose).toBeNull();
		expect(client.onerror).toBeNull();
	});

	it('transport close handler does not evict a client that replaced it under the same key', async () => {
		manager = makeManager();
		const client1 = fakeClient();
		const client2 = fakeClient();

		await manager.getOrConnect('k', async () => client1);
		const attachedOnClose = client1.onclose;
		client1.onclose?.();
		expect(manager.size).toBe(0);

		await manager.getOrConnect('k', async () => client2);
		expect(manager.size).toBe(1);

		// A duplicate close already dispatched to the old handler must not drop client2.
		attachedOnClose?.();
		expect(manager.size).toBe(1);
		expect(manager.getEntry('k')?.client).toBe(client2);

		client2.onclose?.();
		expect(manager.size).toBe(0);
	});

	it('evicts and closes the client when the transport errors', async () => {
		manager = makeManager();
		const client = fakeClient();
		await manager.getOrConnect('k', async () => client);
		expect(manager.size).toBe(1);

		client.onerror?.(new Error('boom'));

		expect(manager.size).toBe(0);
		// The SDK does not close the transport on error, so the cache must.
		expect(client.close).toHaveBeenCalledTimes(1);
	});

	it('transport error closes only the errored client, not a replacement under the same key', async () => {
		manager = makeManager();
		const client1 = fakeClient();
		const client2 = fakeClient();

		await manager.getOrConnect('k', async () => client1);
		const attachedOnError = client1.onerror;
		client1.onclose?.();
		expect(manager.size).toBe(0);

		await manager.getOrConnect('k', async () => client2);
		expect(manager.size).toBe(1);

		// An error already dispatched to the old handler closes the orphan but leaves client2 live.
		attachedOnError?.(new Error('boom'));
		expect(client1.close).toHaveBeenCalledTimes(1);
		expect(client2.close).not.toHaveBeenCalled();
		expect(manager.size).toBe(1);
		expect(manager.getEntry('k')?.client).toBe(client2);
	});

	it('never evicts the just-inserted entry, even with a zero max size', async () => {
		manager = makeManager({ cacheMaxSize: 0 });
		const client = fakeClient();

		await manager.getOrConnect('k', async () => client);

		expect(manager.size).toBe(1);
		expect(client.close).not.toHaveBeenCalled();
	});

	it('refresh() updates lastUsedAt', async () => {
		manager = makeManager();
		const client = fakeClient();
		await manager.getOrConnect('k', async () => client);
		const before = manager.getEntry('k')!.lastUsedAt;

		await new Promise((resolve) => setTimeout(resolve, 5));
		manager.refresh('k');

		expect(manager.getEntry('k')!.lastUsedAt).toBeGreaterThan(before);
	});
});
