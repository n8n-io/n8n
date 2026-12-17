import { mockLogger } from '@n8n/backend-test-utils';
import type { CodeSandboxConfig } from '@n8n/config';
import { SandboxServiceError } from '@n8n/sandbox-client';
import { mock } from 'vitest-mock-extended';

import type { CodeSandboxClient } from '../code-sandbox-client';
import { GroupDeleteSender } from '../group-delete-sender';

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => (resolve = r));
	return { promise, resolve };
}

function groupsNamed(count: number) {
	return Array.from({ length: count }, (_, index) => `g${index}`);
}

describe('GroupDeleteSender', () => {
	let client: ReturnType<typeof mock<CodeSandboxClient>>;
	let logger: ReturnType<typeof mockLogger>;

	const senderWithTaskTimeout = (taskTimeoutSeconds: number) =>
		new GroupDeleteSender(client, { taskTimeoutSeconds } as CodeSandboxConfig, logger);

	/** Returns the group of each delete request, in the order of the requests. */
	const sentGroups = () => client.deleteGroup.mock.calls.map(([group]) => group);

	/** Returns the group and the grace period of each delete request, in the order of the requests. */
	const sentDeletes = () =>
		client.deleteGroup.mock.calls.map(([group, gracePeriodSeconds]) => [group, gracePeriodSeconds]);

	/** Lets the requests that ended start the deletes that wait. */
	const settleRequests = async () => await new Promise((resolve) => setImmediate(resolve));

	beforeEach(() => {
		client = mock<CodeSandboxClient>();
		client.deleteGroup.mockResolvedValue();
		logger = mockLogger();
	});

	afterEach(() => vi.restoreAllMocks());

	it('deletes the group of an execution that ended with no grace period', () => {
		senderWithTaskTimeout(60).send('a', 'ended');

		expect(sentDeletes()).toEqual([['a', 0]]);
	});

	it('gives the tasks of an execution that waits the task timeout and 90 seconds', () => {
		senderWithTaskTimeout(60).send('a', 'waiting');

		expect(sentDeletes()).toEqual([['a', 150]]);
	});

	it('gives no grace period over 30 minutes', () => {
		senderWithTaskTimeout(1_711).send('a', 'waiting');
		senderWithTaskTimeout(3_600).send('b', 'waiting');

		expect(sentDeletes()).toEqual([
			['a', 1_800],
			['b', 1_800],
		]);
	});

	it('sends a grace period in whole seconds', () => {
		senderWithTaskTimeout(0.5).send('a', 'waiting');

		expect(sentDeletes()).toEqual([['a', 91]]);
	});

	it('sends one request for each group, also when a group comes two times', () => {
		const sender = senderWithTaskTimeout(60);

		sender.send('a', 'waiting');
		sender.send('b', 'ended');
		sender.send('a', 'ended');

		expect(sentDeletes()).toEqual([
			['a', 150],
			['b', 0],
			['a', 0],
		]);
	});

	it('returns before the request ends', () => {
		client.deleteGroup.mockReturnValue(deferred().promise);

		senderWithTaskTimeout(60).send('a', 'ended');

		expect(sentGroups()).toEqual(['a']);
	});

	it('gives each request 30 seconds', () => {
		const timeout = vi.spyOn(AbortSignal, 'timeout');

		senderWithTaskTimeout(60).send('a', 'ended');

		expect(timeout).toHaveBeenCalledExactlyOnceWith(30_000);
		expect(client.deleteGroup).toHaveBeenCalledExactlyOnceWith(
			'a',
			0,
			timeout.mock.results[0].value,
		);
	});

	it('runs 20 requests at the same time, and the next ones when a request ends', async () => {
		const requests = groupsNamed(22).map(() => deferred());
		requests.forEach(({ promise }) => client.deleteGroup.mockReturnValueOnce(promise));
		const sender = senderWithTaskTimeout(60);

		groupsNamed(22).forEach((group) => sender.send(group, 'ended'));
		expect(sentGroups()).toEqual(groupsNamed(20));

		requests[3].resolve();
		await settleRequests();
		expect(sentGroups()).toEqual(groupsNamed(21));

		requests[0].resolve();
		await settleRequests();
		expect(sentGroups()).toEqual(groupsNamed(22));
	});

	it('logs a request that fails, and sends the next groups', async () => {
		const unavailable = new SandboxServiceError('service unavailable', 503);
		client.deleteGroup.mockRejectedValueOnce(unavailable);
		const sender = senderWithTaskTimeout(60);

		sender.send('a', 'waiting');
		await settleRequests();
		sender.send('b', 'ended');

		expect(logger.warn).toHaveBeenCalledExactlyOnceWith('Failed to delete a code sandbox group', {
			group: 'a',
			gracePeriodSeconds: 150,
			error: unavailable,
		});
		expect(sentGroups()).toEqual(['a', 'b']);
	});

	it('starts the deletes that wait after a request that fails', async () => {
		const requests = groupsNamed(20).map(() => deferred());
		client.deleteGroup.mockRejectedValueOnce(new SandboxServiceError('bad gateway', 502));
		requests.forEach(({ promise }) => client.deleteGroup.mockReturnValueOnce(promise));
		const sender = senderWithTaskTimeout(60);

		groupsNamed(21).forEach((group) => sender.send(group, 'ended'));
		await settleRequests();

		expect(sentGroups()).toEqual(groupsNamed(21));
	});

	it('drops the deletes that wait when 10 000 of them wait, and logs it one time', async () => {
		const requests = groupsNamed(20).map(() => deferred());
		requests.forEach(({ promise }) => client.deleteGroup.mockReturnValueOnce(promise));
		const sender = senderWithTaskTimeout(60);
		groupsNamed(20 + 10_000).forEach((group) => sender.send(group, 'ended'));
		expect(logger.warn).not.toHaveBeenCalled();

		sender.send('last', 'ended');
		requests.forEach(({ resolve }) => resolve());
		await settleRequests();

		expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
			'Dropped the code sandbox group deletes that waited for a request',
			{ deletes: 10_000 },
		);
		expect(sentGroups()).toEqual([...groupsNamed(20), 'last']);
	});
});
