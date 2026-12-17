import { mockLogger } from '@n8n/backend-test-utils';
import { CODE_TASK_CONTRACT_VERSION } from '@n8n/code-task-contract';
import { SandboxServiceError } from '@n8n/sandbox-client';
import type { InstanceSettings } from 'n8n-core';
import { setTimeout as sleep } from 'node:timers/promises';
import { mock } from 'vitest-mock-extended';

import type { CodeSandboxClient } from '../code-sandbox-client';
import type { GroupDeleteSender } from '../group-delete-sender';
import { CodeSandboxesFullError, ScopeClient, type SandboxOptions } from '../scope-client';
import type { ScopeKey } from '../scope-key';
import type { CodeTaskDone } from '../task-outcome';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => (resolve = r));
	return { promise, resolve };
}

describe('ScopeClient', () => {
	const scopeKey: ScopeKey = { value: 'e:42', singleUse: false };
	const globallyUniqueScopeKey: ScopeKey = {
		value: 'e:019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12',
		singleUse: false,
		executionId: '019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12',
		hasGloballyUniqueExecutionId: true,
	};
	const options: SandboxOptions = {
		runtime: 'n8n-js',
		runtimeVersion: '2.42.0',
		maxConcurrency: 2,
		memoryMb: 512,
	};
	const task = { taskId: 't1', taskInput: Buffer.from('{}') };
	const done: CodeTaskDone = {
		type: 'done',
		result: {
			version: CODE_TASK_CONTRACT_VERSION,
			status: 'success',
			result: [],
			console: { entries: [] },
		},
	};
	const full = new SandboxServiceError('sandbox is full', 429);
	const limits = { maxConcurrency: 2, memoryMb: 512, idleTimeoutMs: 60_000 };

	let client: ReturnType<typeof mock<CodeSandboxClient>>;
	let groupDeleteSender: ReturnType<typeof mock<GroupDeleteSender>>;
	let scopeClient: ScopeClient;
	let logger: ReturnType<typeof mockLogger>;

	beforeEach(() => {
		client = mock<CodeSandboxClient>();
		client.getOrCreateSandbox.mockImplementation(async ({ name }) => ({
			id: `sbx-${name}`,
			name,
			created: true,
			state: 'ready',
			limits,
		}));
		logger = mockLogger();
		groupDeleteSender = mock<GroupDeleteSender>();
		scopeClient = new ScopeClient(
			client,
			mock<InstanceSettings>({ instanceId: 'instance-1' }),
			logger,
			groupDeleteSender,
		);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.mocked(sleep).mockReset();
	});

	it('deletes the sandboxes of all shards of a single-use scope after the task', async () => {
		client.runTask.mockResolvedValue(done);

		await scopeClient.runTask({ value: 'r:1', singleUse: true }, options, task);

		const deletedNames = client.deleteSandboxesByName.mock.calls.map(([name]) => name);
		expect(new Set(deletedNames).size).toBe(4);
		expect(deletedNames).toContain(client.getOrCreateSandbox.mock.calls[0][0].name);
	});

	it('deletes the sandboxes of a single-use scope when the task fails', async () => {
		client.runTask.mockRejectedValue(new Error('boom'));

		await expect(
			scopeClient.runTask({ value: 'r:1', singleUse: true }, options, task),
		).rejects.toThrow('boom');

		expect(client.deleteSandboxesByName).toHaveBeenCalledTimes(4);
	});

	it('deletes the sandboxes of a single-use scope when the create gets no response', async () => {
		client.getOrCreateSandbox.mockRejectedValue(new SandboxServiceError('socket hang up', 0));

		await expect(
			scopeClient.runTask({ value: 'r:1', singleUse: true }, options, task),
		).rejects.toThrow('socket hang up');

		expect(client.deleteSandboxesByName).toHaveBeenCalledWith(
			client.getOrCreateSandbox.mock.calls[0][0].name,
		);
	});

	it('passes on the task outcome when a delete of a single-use scope fails', async () => {
		client.runTask.mockResolvedValue(done);
		client.deleteSandboxesByName.mockRejectedValue(new SandboxServiceError('bad gateway', 502));

		await expect(
			scopeClient.runTask({ value: 'r:1', singleUse: true }, options, task),
		).resolves.toBe(done);
	});

	it('logs one warning when deletes of a single-use scope fail', async () => {
		const badGateway = new SandboxServiceError('bad gateway', 502);
		client.runTask.mockResolvedValue(done);
		client.deleteSandboxesByName.mockRejectedValue(badGateway);

		await scopeClient.runTask({ value: 'r:1', singleUse: true }, options, task);

		await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledTimes(1));
		expect(logger.warn).toHaveBeenCalledWith(
			'Failed to delete code sandboxes of a single-use scope',
			{ scope: 'r:1', failedDeletes: 4, error: badGateway },
		);
	});

	it('logs no warning when the deletes of a single-use scope succeed', async () => {
		client.runTask.mockResolvedValue(done);

		await scopeClient.runTask({ value: 'r:1', singleUse: true }, options, task);

		await vi.waitFor(() => expect(client.deleteSandboxesByName).toHaveBeenCalledTimes(4));
		await Promise.resolve();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('passes on the task outcome while a delete of a single-use scope gets no response', async () => {
		client.runTask.mockResolvedValue(done);
		client.deleteSandboxesByName.mockReturnValue(new Promise(() => {}));

		await expect(
			scopeClient.runTask({ value: 'r:1', singleUse: true }, options, task),
		).resolves.toBe(done);
	});

	it('creates the sandbox again after the delete of a single-use scope', async () => {
		const singleUse: ScopeKey = { value: 'r:1', singleUse: true };
		client.runTask.mockResolvedValue(done);

		await scopeClient.runTask(singleUse, options, task);
		await scopeClient.runTask(singleUse, options, task);

		expect(client.getOrCreateSandbox).toHaveBeenCalledTimes(2);
	});

	it('keeps the sandbox of a reusable scope', async () => {
		client.runTask.mockResolvedValue(done);

		await scopeClient.runTask(scopeKey, options, task);

		expect(client.deleteSandboxesByName).not.toHaveBeenCalled();
	});

	it('gives the same sandbox names in all processes of an instance', async () => {
		const otherProcess = mock<CodeSandboxClient>();
		otherProcess.getOrCreateSandbox.mockResolvedValue({
			id: 'sbx',
			name: 'n',
			created: false,
			state: 'ready',
			limits,
		});
		otherProcess.runTask.mockResolvedValue(done);
		client.runTask.mockResolvedValue(done);

		await scopeClient.runTask(scopeKey, options, task);
		await new ScopeClient(
			otherProcess,
			mock<InstanceSettings>({ instanceId: 'instance-1' }),
			logger,
			groupDeleteSender,
		).runTask(scopeKey, options, task);

		expect(otherProcess.getOrCreateSandbox.mock.calls[0][0].name).toBe(
			client.getOrCreateSandbox.mock.calls[0][0].name,
		);
	});

	it('keeps the sandbox name of an execution id that is unique only in its instance', async () => {
		client.runTask.mockResolvedValue(done);

		await scopeClient.runTask(scopeKey, options, task);

		expect(client.getOrCreateSandbox.mock.calls[0][0].name).toBe(
			'fa7dc300f9360970fc0b66b15c1ff481ed09308135c85d33ed1577b5368e4ab0',
		);
	});

	it('gives the same sandbox names in all instances for a globally unique execution id', async () => {
		const otherInstance = mock<CodeSandboxClient>();
		otherInstance.getOrCreateSandbox.mockResolvedValue({
			id: 'sbx',
			name: 'n',
			created: false,
			state: 'ready',
			limits,
		});
		otherInstance.runTask.mockResolvedValue(done);
		client.runTask.mockResolvedValue(done);

		await scopeClient.runTask(globallyUniqueScopeKey, options, task);
		await new ScopeClient(
			otherInstance,
			mock<InstanceSettings>({ instanceId: 'instance-2' }),
			logger,
			groupDeleteSender,
		).runTask(globallyUniqueScopeKey, options, task);

		expect(otherInstance.getOrCreateSandbox.mock.calls[0][0].name).toBe(
			client.getOrCreateSandbox.mock.calls[0][0].name,
		);
	});

	describe('group', () => {
		const executionScope: ScopeKey = { value: 'e:42', singleUse: false, executionId: '42' };

		/** Runs a task in the scope on a new instance, and returns the group that the create sent. */
		async function createdGroup(scope: ScopeKey, instanceId = 'instance-1') {
			const sandboxClient = mock<CodeSandboxClient>();
			sandboxClient.getOrCreateSandbox.mockResolvedValue({
				id: 'sbx',
				name: 'n',
				created: true,
				state: 'ready',
				limits,
			});
			sandboxClient.runTask.mockResolvedValue(done);

			await new ScopeClient(
				sandboxClient,
				mock<InstanceSettings>({ instanceId }),
				logger,
				groupDeleteSender,
			).runTask(scope, options, task);

			return sandboxClient.getOrCreateSandbox.mock.calls[0][0].group;
		}

		it('sends the same group for both scopes of an execution', async () => {
			const group = await createdGroup(executionScope);
			const manualGroup = await createdGroup({ ...executionScope, value: 'e:42:manual' });

			expect(group).toMatch(/^[0-9a-f]{64}:e:42$/);
			expect(manualGroup).toBe(group);
		});

		it('sends another group for the same execution id on another instance', async () => {
			expect(await createdGroup(executionScope, 'instance-2')).not.toBe(
				await createdGroup(executionScope, 'instance-1'),
			);
		});

		it.each([
			['has characters that a group cannot have', 'my instance/1 ü'],
			['is longer than a group', 'i'.repeat(200)],
		])('sends a group that follows the group rule when the instance id %s', async (_, id) => {
			const uuidScope = { ...executionScope, executionId: '019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12' };

			expect(await createdGroup(uuidScope, id)).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
		});

		it('sends the execution alone as the group for a globally unique execution id', async () => {
			const group = 'e:019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12';

			expect(await createdGroup(globallyUniqueScopeKey, 'instance-1')).toBe(group);
			expect(await createdGroup(globallyUniqueScopeKey, 'instance-2')).toBe(group);
		});

		it('sends the group again when it creates the sandbox again', async () => {
			client.runTask
				.mockRejectedValueOnce(new SandboxServiceError('gone', 410))
				.mockResolvedValueOnce(done);

			await scopeClient.runTask(executionScope, options, task);

			const [first, second] = client.getOrCreateSandbox.mock.calls.map(([{ group }]) => group);
			expect(first).toMatch(/:e:42$/);
			expect(second).toBe(first);
		});

		it('sends no group for a single-use scope', async () => {
			expect(await createdGroup({ value: 'r:1', singleUse: true })).toBeUndefined();
		});
	});

	describe('closeExecutionGroup', () => {
		const executionScope: ScopeKey = { value: 'e:42', singleUse: false, executionId: '42' };

		/** Returns the group that the scope client sent at the first create. */
		const createdGroup = () => client.getOrCreateSandbox.mock.calls[0][0].group;

		beforeEach(() => client.runTask.mockResolvedValue(done));

		it.each(['ended', 'waiting'] as const)(
			'deletes the group of the sandboxes of an execution that %s',
			async (stop) => {
				await scopeClient.runTask(executionScope, options, task);

				scopeClient.closeExecutionGroup('42', stop);

				expect(groupDeleteSender.send).toHaveBeenCalledExactlyOnceWith(createdGroup(), stop);
			},
		);

		it('deletes one group for both scopes of an execution', async () => {
			await scopeClient.runTask(executionScope, options, task);
			await scopeClient.runTask({ ...executionScope, value: 'e:42:manual' }, options, task);

			scopeClient.closeExecutionGroup('42', 'ended');

			expect(groupDeleteSender.send).toHaveBeenCalledExactlyOnceWith(createdGroup(), 'ended');
		});

		it('deletes nothing for an execution that ran no task in this process', async () => {
			await scopeClient.runTask(executionScope, options, task);

			scopeClient.closeExecutionGroup('43', 'ended');

			expect(groupDeleteSender.send).not.toHaveBeenCalled();
		});

		it('deletes nothing for a task with no execution', async () => {
			await scopeClient.runTask({ value: 'r:1', singleUse: true }, options, task);

			scopeClient.closeExecutionGroup('1', 'ended');

			expect(groupDeleteSender.send).not.toHaveBeenCalled();
		});

		it('deletes the group one time when the execution stops two times', async () => {
			await scopeClient.runTask(executionScope, options, task);

			scopeClient.closeExecutionGroup('42', 'waiting');
			scopeClient.closeExecutionGroup('42', 'ended');

			expect(groupDeleteSender.send).toHaveBeenCalledExactlyOnceWith(createdGroup(), 'waiting');
		});

		it('deletes the group again when a task starts after the close', async () => {
			await scopeClient.runTask(executionScope, options, task);
			scopeClient.closeExecutionGroup('42', 'waiting');

			await scopeClient.runTask(executionScope, options, task);
			scopeClient.closeExecutionGroup('42', 'ended');

			expect(groupDeleteSender.send.mock.calls).toEqual([
				[createdGroup(), 'waiting'],
				[createdGroup(), 'ended'],
			]);
		});

		it('deletes the group of a task that still runs', async () => {
			const running = deferred<CodeTaskDone>();
			client.runTask.mockReturnValue(running.promise);
			const outcome = scopeClient.runTask(executionScope, options, task);
			await vi.waitFor(() => expect(client.runTask).toHaveBeenCalled());

			scopeClient.closeExecutionGroup('42', 'ended');
			running.resolve(done);
			await outcome;

			expect(groupDeleteSender.send).toHaveBeenCalledExactlyOnceWith(createdGroup(), 'ended');
		});

		it.each(['ended', 'waiting'] as const)(
			'deletes the group of an execution with a globally unique id that %s, also when it ran no task in this process',
			(stop) => {
				scopeClient.closeGloballyUniqueExecutionGroup('019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12', stop);

				expect(groupDeleteSender.send).toHaveBeenCalledExactlyOnceWith(
					'e:019b0b2c-7c3e-7f1a-9c5d-2f4b6a8c0e12',
					stop,
				);
			},
		);

		it('deletes the group that it sent for the sandboxes of an execution with a globally unique id', async () => {
			const globallyUniqueScope = { ...executionScope, hasGloballyUniqueExecutionId: true };
			await scopeClient.runTask(globallyUniqueScope, options, task);

			scopeClient.closeGloballyUniqueExecutionGroup('42', 'ended');

			expect(groupDeleteSender.send).toHaveBeenCalledExactlyOnceWith(createdGroup(), 'ended');
		});

		it('waits for the last group deletes of the sender', async () => {
			const lastDeletes = deferred<undefined>();
			groupDeleteSender.waitForUnfinishedDeletes.mockReturnValue(lastDeletes.promise);
			const finished = vi.fn();

			const wait = scopeClient.waitForLastGroupDeletes().then(finished);
			await Promise.resolve();
			expect(finished).not.toHaveBeenCalled();

			lastDeletes.resolve(undefined);
			await wait;
			expect(finished).toHaveBeenCalledOnce();
		});

		it('deletes the group of a task that failed before a sandbox existed', async () => {
			client.getOrCreateSandbox.mockRejectedValue(new SandboxServiceError('unavailable', 503));
			await expect(scopeClient.runTask(executionScope, options, task)).rejects.toThrow();

			scopeClient.closeExecutionGroup('42', 'ended');

			expect(groupDeleteSender.send).toHaveBeenCalledExactlyOnceWith(
				expect.stringMatching(/^[0-9a-f]{64}:e:42$/),
				'ended',
			);
		});
	});

	it('tries the next shard when a sandbox is full, and starts there for the next task', async () => {
		client.runTask.mockRejectedValueOnce(full).mockResolvedValue(done);

		await expect(scopeClient.runTask(scopeKey, options, task)).resolves.toBe(done);
		await scopeClient.runTask(scopeKey, options, task);

		const [first, second, third] = client.runTask.mock.calls.map(([sandboxId]) => sandboxId);
		expect(second).not.toBe(first);
		expect(third).toBe(second);
		expect(client.getOrCreateSandbox).toHaveBeenCalledTimes(2);
	});

	it('starts a task that arrives during a long run on the shard that took the long run', async () => {
		const longRun = deferred<CodeTaskDone>();
		client.runTask
			.mockRejectedValueOnce(full)
			.mockRejectedValueOnce(full)
			.mockReturnValueOnce(longRun.promise)
			.mockResolvedValue(done);

		const first = scopeClient.runTask(scopeKey, options, task);
		await vi.waitFor(() => expect(client.runTask).toHaveBeenCalledTimes(3));
		await scopeClient.runTask(scopeKey, options, task);
		longRun.resolve(done);
		await first;

		const [, , longRunShard, nextShard] = client.runTask.mock.calls.map(([sandboxId]) => sandboxId);
		expect(nextShard).toBe(longRunShard);
		expect(client.runTask).toHaveBeenCalledTimes(4);
	});

	it('waits longer after each pass over full sandboxes, up to one second', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		client.runTask.mockRejectedValue(full);
		vi.mocked(sleep).mockImplementation(async () => {
			if (vi.mocked(sleep).mock.calls.length === 5) vi.setSystemTime(Date.now() + 31_000);
		});

		await expect(scopeClient.runTask(scopeKey, options, task)).rejects.toBeInstanceOf(
			CodeSandboxesFullError,
		);
		expect(vi.mocked(sleep).mock.calls.map(([ms]) => ms)).toEqual([200, 400, 800, 1000, 1000]);
	});

	it.each([404, 410])('creates the sandbox again when it returns %i', async (status) => {
		client.runTask
			.mockRejectedValueOnce(new SandboxServiceError('gone', status))
			.mockResolvedValueOnce(done);

		await expect(scopeClient.runTask(scopeKey, options, task)).resolves.toBe(done);
		expect(client.getOrCreateSandbox).toHaveBeenCalledTimes(2);
	});

	it('lets a concurrent task create the sandbox again instead of reusing the dead id', async () => {
		const recreate = deferred<Awaited<ReturnType<CodeSandboxClient['getOrCreateSandbox']>>>();
		client.getOrCreateSandbox
			.mockResolvedValueOnce({ id: 'sbx-dead', name: 'n', created: true, state: 'ready', limits })
			.mockReturnValueOnce(recreate.promise)
			.mockResolvedValue({ id: 'sbx-new', name: 'n', created: false, state: 'ready', limits });
		client.runTask
			.mockRejectedValueOnce(new SandboxServiceError('gone', 404))
			.mockResolvedValue(done);

		const first = scopeClient.runTask(scopeKey, options, task);
		await vi.waitFor(() => expect(client.getOrCreateSandbox).toHaveBeenCalledTimes(2));
		const second = scopeClient.runTask(scopeKey, options, task);
		await vi.waitFor(() => expect(client.getOrCreateSandbox).toHaveBeenCalledTimes(3));

		expect(client.runTask).toHaveBeenCalledTimes(1);
		recreate.resolve({ id: 'sbx-new', name: 'n', created: true, state: 'ready', limits });
		await Promise.all([first, second]);
		expect(client.runTask.mock.calls.slice(1).map(([sandboxId]) => sandboxId)).toEqual([
			'sbx-new',
			'sbx-new',
		]);
	});

	it('does not try the next shard when the create is refused', async () => {
		const tenantLimit = new SandboxServiceError('too many sandboxes', 429);
		client.getOrCreateSandbox.mockRejectedValue(tenantLimit);

		await expect(scopeClient.runTask(scopeKey, options, task)).rejects.toBe(tenantLimit);
		expect(client.getOrCreateSandbox).toHaveBeenCalledTimes(1);
	});

	it('creates no sandbox for a cancelled task', async () => {
		const signal = AbortSignal.abort();

		await expect(scopeClient.runTask(scopeKey, options, { ...task, signal })).rejects.toThrow();
		expect(client.getOrCreateSandbox).not.toHaveBeenCalled();
	});

	it('fails when the sandboxes stay full until the deadline', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		client.runTask.mockRejectedValue(full);

		const result = scopeClient.runTask(scopeKey, options, task).catch((e: unknown) => e);
		vi.setSystemTime(Date.now() + 31_000);

		expect(await result).toBeInstanceOf(CodeSandboxesFullError);
	});
});
