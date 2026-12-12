import { mockLogger } from '@n8n/backend-test-utils';
import { SandboxServiceError } from '@n8n/sandbox-client';
import { mock } from 'vitest-mock-extended';

import type { CodeSandboxClient } from '../code-sandbox-client';
import { GroupDrainBatch } from '../group-drain-batch';

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => (resolve = r));
	return { promise, resolve };
}

function groupsNamed(count: number) {
	return Array.from({ length: count }, (_, index) => `g${index}`);
}

describe('GroupDrainBatch', () => {
	let client: ReturnType<typeof mock<CodeSandboxClient>>;
	let logger: ReturnType<typeof mockLogger>;
	let batch: GroupDrainBatch;

	/** Returns the groups of each drain request, in the order of the requests. */
	const sentGroups = () => client.drainGroups.mock.calls.map(([groups]) => groups);

	beforeEach(() => {
		vi.useFakeTimers();
		client = mock<CodeSandboxClient>();
		client.drainGroups.mockResolvedValue();
		logger = mockLogger();
		batch = new GroupDrainBatch(client, logger);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it('sends the groups that wait in one request, one second after the first group', async () => {
		batch.add('a');
		batch.add('b');

		await vi.advanceTimersByTimeAsync(999);
		expect(client.drainGroups).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(sentGroups()).toEqual([['a', 'b']]);
	});

	it('sends a group one time when it is added two times', async () => {
		batch.add('a');
		batch.add('a');

		await vi.advanceTimersByTimeAsync(1_000);

		expect(sentGroups()).toEqual([['a']]);
	});

	it('sends no more than 100 groups in one request', async () => {
		groupsNamed(250).forEach((group) => batch.add(group));

		await vi.advanceTimersByTimeAsync(1_000);

		expect(sentGroups().map((groups) => groups.length)).toEqual([100, 100, 50]);
		expect(sentGroups().flat()).toEqual(groupsNamed(250));
	});

	it('sends one request at a time, with the groups that arrive during a request in the next one', async () => {
		const firstRequest = deferred();
		client.drainGroups.mockReturnValueOnce(firstRequest.promise);
		batch.add('a');
		await vi.advanceTimersByTimeAsync(1_000);

		batch.add('b');
		await vi.advanceTimersByTimeAsync(5_000);
		expect(sentGroups()).toEqual([['a']]);

		firstRequest.resolve();
		await vi.advanceTimersByTimeAsync(0);
		expect(sentGroups()).toEqual([['a'], ['b']]);
	});

	it('waits one second again for a group that arrives after the last request', async () => {
		batch.add('a');
		await vi.advanceTimersByTimeAsync(1_000);

		batch.add('b');
		await vi.advanceTimersByTimeAsync(999);
		expect(sentGroups()).toEqual([['a']]);

		await vi.advanceTimersByTimeAsync(1);
		expect(sentGroups()).toEqual([['a'], ['b']]);
	});

	it('gives each request 10 seconds', async () => {
		const timeout = vi.spyOn(AbortSignal, 'timeout');
		batch.add('a');

		await vi.advanceTimersByTimeAsync(1_000);

		expect(timeout).toHaveBeenCalledExactlyOnceWith(10_000);
		expect(client.drainGroups).toHaveBeenCalledExactlyOnceWith(
			['a'],
			timeout.mock.results[0].value,
		);
	});

	it('logs a request that fails, and sends the next groups', async () => {
		const unavailable = new SandboxServiceError('service unavailable', 503);
		client.drainGroups.mockRejectedValueOnce(unavailable);
		groupsNamed(101).forEach((group) => batch.add(group));

		await vi.advanceTimersByTimeAsync(1_000);

		expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Failed to drain code sandbox groups', {
			groups: 100,
			error: unavailable,
		});
		expect(sentGroups().map((groups) => groups.length)).toEqual([100, 1]);
	});

	it('keeps the 10 000 groups that wait when one of them is added again', async () => {
		groupsNamed(10_000).forEach((group) => batch.add(group));
		batch.add('g0');

		await vi.advanceTimersByTimeAsync(1_000);

		expect(logger.warn).not.toHaveBeenCalled();
		expect(sentGroups().flat()).toHaveLength(10_000);
	});

	it('drops the groups that wait when 10 000 groups wait', async () => {
		groupsNamed(10_000).forEach((group) => batch.add(group));
		batch.add('last');

		await vi.advanceTimersByTimeAsync(1_000);

		expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
			'Dropped the code sandbox groups that waited for a drain',
			{ groups: 10_000 },
		);
		expect(sentGroups()).toEqual([['last']]);
	});
});
