import { mockLogger } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import {
	HIGHEST_SHUTDOWN_PRIORITY,
	LifecycleMetadata,
	ShutdownMetadata,
	type WorkflowExecuteAfterContext,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { createRunExecutionData, type IRun, type WorkflowExecuteMode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { ExecutionRuns } from '../execution-runs';
import type { ScopeClient } from '../scope-client';
import { ScopeLifecycle } from '../scope-lifecycle';

describe('ScopeLifecycle', () => {
	const never = new Promise<void>(() => {});

	let scopeClient: ReturnType<typeof mock<ScopeClient>>;
	let logger: ReturnType<typeof mockLogger>;
	let lifecycle: ScopeLifecycle;
	let executionRuns: ExecutionRuns;

	function newLifecycle(gracefulShutdownTimeout: number) {
		return new ScopeLifecycle(
			scopeClient,
			executionRuns,
			mock<GlobalConfig>({ generic: { gracefulShutdownTimeout } }),
			logger,
		);
	}

	function runEnd(
		executionId: string,
		mode: WorkflowExecuteMode,
		run: Partial<Pick<IRun, 'data' | 'waitTill' | 'status'>> = {},
	) {
		const runData = { data: createRunExecutionData(), ...run };
		// A plain object, because a mock wraps `data` and a run is identified by this object
		return { executionId, mode, runData } as WorkflowExecuteAfterContext;
	}

	beforeEach(() => {
		vi.useFakeTimers();
		scopeClient = mock<ScopeClient>();
		scopeClient.closeScope.mockResolvedValue();
		scopeClient.closeScopesWithPrefix.mockResolvedValue();
		scopeClient.closeOpenScopes.mockResolvedValue();
		scopeClient.closeForShutdown.mockResolvedValue();
		scopeClient.waitForRunningTasks.mockResolvedValue();
		logger = mockLogger();
		executionRuns = new ExecutionRuns();
		lifecycle = newLifecycle(30);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('registration', () => {
		it('listens to the end of an execution, which includes the move to waiting', () => {
			expect(Container.get(LifecycleMetadata).getHandlers()).toContainEqual({
				handlerClass: ScopeLifecycle,
				methodName: 'closeExecutionScope',
				eventName: 'workflowExecuteAfter',
			});
		});

		it.each([
			['workflowExecuteBefore', 'startExecutionRun'],
			['workflowExecuteResume', 'startResumedRun'],
		])('listens to %s, which starts a run', (eventName, methodName) => {
			expect(Container.get(LifecycleMetadata).getHandlers()).toContainEqual({
				handlerClass: ScopeLifecycle,
				methodName,
				eventName,
			});
		});

		it('starts the close of the open scopes before the other shutdown handlers', () => {
			const handlers = Container.get(ShutdownMetadata).getHandlersByPriority();

			expect(handlers[HIGHEST_SHUTDOWN_PRIORITY]).toContainEqual({
				serviceClass: ScopeLifecycle,
				methodName: 'startShutdownClose',
			});
			expect(handlers.flat()).toContainEqual({
				serviceClass: ScopeLifecycle,
				methodName: 'waitForShutdownClose',
			});
		});
	});

	describe('closeExecutionScope', () => {
		const waitTill = new Date();

		function startRun(start: 'startExecutionRun' | 'startResumedRun' = 'startExecutionRun') {
			const executionData = createRunExecutionData();
			lifecycle[start]({ executionId: '42', mode: 'webhook', executionData } as never);
			return {
				data: executionData,
				scopeKey: executionRuns.scopeKeyOfTask('42', 'webhook', executionData),
			};
		}

		it('closes only the scope of a run that went to waiting', () => {
			const { data, scopeKey } = startRun();

			void lifecycle.closeExecutionScope(runEnd('42', 'webhook', { data, waitTill }));

			expect(scopeClient.closeScope).toHaveBeenCalledExactlyOnceWith(scopeKey);
			expect(scopeClient.closeScopesWithPrefix).not.toHaveBeenCalled();
		});

		it('closes only the scope of a run with the waiting status', () => {
			const { data, scopeKey } = startRun();

			void lifecycle.closeExecutionScope(runEnd('42', 'webhook', { data, status: 'waiting' }));

			expect(scopeClient.closeScope).toHaveBeenCalledExactlyOnceWith(scopeKey);
			expect(scopeClient.closeScopesWithPrefix).not.toHaveBeenCalled();
		});

		it('does not close the scope of a resumed run when the end of the waiting run comes late', () => {
			const beforeWait = startRun();
			const resumed = startRun('startResumedRun');

			void lifecycle.closeExecutionScope(
				runEnd('42', 'webhook', { data: beforeWait.data, waitTill }),
			);

			expect(scopeClient.closeScope).toHaveBeenCalledExactlyOnceWith(beforeWait.scopeKey);
			expect(executionRuns.scopeKeyOfTask('42', 'webhook', createRunExecutionData())).toEqual(
				resumed.scopeKey,
			);
		});

		it('closes no scope for a waiting run that this process did not start', () => {
			void lifecycle.closeExecutionScope(runEnd('42', 'webhook', { waitTill }));

			expect(scopeClient.closeScope).not.toHaveBeenCalled();
			expect(scopeClient.closeScopesWithPrefix).not.toHaveBeenCalled();
		});

		it('closes all scopes of an execution that ended, also when the end carries other run data', () => {
			void lifecycle.closeExecutionScope(runEnd('42', 'webhook'));

			expect(scopeClient.closeScopesWithPrefix).toHaveBeenCalledExactlyOnceWith('e:42:run:');
			expect(scopeClient.closeScope).not.toHaveBeenCalled();
		});

		it('closes all scopes of a manual execution that ended', () => {
			void lifecycle.closeExecutionScope(runEnd('42', 'manual'));

			expect(scopeClient.closeScopesWithPrefix).toHaveBeenCalledExactlyOnceWith('e:42:manual:run:');
		});

		it('does not wait for the close', async () => {
			scopeClient.closeScope.mockReturnValue(never);
			scopeClient.closeScopesWithPrefix.mockReturnValue(never);
			const { data } = startRun();

			await expect(lifecycle.closeExecutionScope(runEnd('42', 'webhook'))).resolves.toBeUndefined();
			await expect(
				lifecycle.closeExecutionScope(runEnd('42', 'webhook', { data, waitTill })),
			).resolves.toBeUndefined();
		});

		it('waits for the close during the shutdown, because the process can exit after the end', async () => {
			let resolveClose!: () => void;
			scopeClient.closeScopesWithPrefix.mockReturnValue(
				new Promise<void>((resolve) => (resolveClose = resolve)),
			);
			lifecycle.startShutdownClose();
			const ended = vi.fn();

			const end = lifecycle.closeExecutionScope(runEnd('42', 'webhook')).then(ended);
			await vi.advanceTimersByTimeAsync(1_000);
			expect(ended).not.toHaveBeenCalled();

			resolveClose();
			await end;
			expect(ended).toHaveBeenCalledTimes(1);
		});

		it('stops the wait for the close during the shutdown after 2 seconds, and logs a warning', async () => {
			scopeClient.closeScopesWithPrefix.mockReturnValue(never);
			lifecycle.startShutdownClose();

			const end = lifecycle.closeExecutionScope(runEnd('42', 'webhook'));
			await vi.advanceTimersByTimeAsync(2_000);

			await expect(end).resolves.toBeUndefined();
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				'Failed to close the open code sandbox scopes within the time limit',
			);
		});
	});

	describe('shutdown close', () => {
		async function shutdown() {
			lifecycle.startShutdownClose();
			await lifecycle.waitForShutdownClose();
		}

		it('closes the open scopes after the running tasks end', async () => {
			await shutdown();

			expect(scopeClient.waitForRunningTasks.mock.invocationCallOrder[0]).toBeLessThan(
				scopeClient.closeOpenScopes.mock.invocationCallOrder[0],
			);
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('starts the close without a wait for the later shutdown handlers', async () => {
			lifecycle.startShutdownClose();
			await vi.advanceTimersByTimeAsync(0);

			expect(scopeClient.closeOpenScopes).toHaveBeenCalledTimes(1);
		});

		it('closes the open scopes again when the earlier shutdown handlers are done', async () => {
			lifecycle.startShutdownClose();
			await vi.advanceTimersByTimeAsync(0);
			expect(scopeClient.closeOpenScopes).toHaveBeenCalledTimes(1);

			await lifecycle.waitForShutdownClose();

			expect(scopeClient.closeOpenScopes).toHaveBeenCalledTimes(2);
		});

		it('gives a task that started after the first close the rest of the task wait time', async () => {
			lifecycle.startShutdownClose();
			await vi.advanceTimersByTimeAsync(10_000);
			scopeClient.waitForRunningTasks.mockReturnValue(never);

			const waited = lifecycle.waitForShutdownClose();
			await vi.advanceTimersByTimeAsync(13_999);
			expect(scopeClient.closeOpenScopes).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(1);
			await waited;
			expect(scopeClient.closeOpenScopes).toHaveBeenCalledTimes(2);
		});

		it('does not wait for the running tasks when their wait time is over', async () => {
			lifecycle.startShutdownClose();
			await vi.advanceTimersByTimeAsync(24_000);
			scopeClient.waitForRunningTasks.mockReturnValue(never);

			const waited = lifecycle.waitForShutdownClose();
			await vi.advanceTimersByTimeAsync(0);

			await expect(waited).resolves.toBeUndefined();
			expect(scopeClient.closeOpenScopes).toHaveBeenCalledTimes(2);
		});

		it('refuses new tasks and closes the open scopes when only the time for a close is left', async () => {
			lifecycle.startShutdownClose();
			await vi.advanceTimersByTimeAsync(27_999);
			expect(scopeClient.closeForShutdown).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);

			expect(scopeClient.closeForShutdown).toHaveBeenCalledTimes(1);
		});

		it('gives the running tasks 80% of the shutdown window', async () => {
			scopeClient.waitForRunningTasks.mockReturnValue(never);

			const closed = shutdown();
			await vi.advanceTimersByTimeAsync(23_999);
			expect(scopeClient.closeOpenScopes).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);
			expect(scopeClient.closeOpenScopes).toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(10);
			await closed;
		});

		it('stops the wait for a close after 2 seconds, and logs a warning', async () => {
			scopeClient.closeOpenScopes.mockReturnValue(never);

			lifecycle.startShutdownClose();
			await vi.advanceTimersByTimeAsync(1_999);
			expect(logger.warn).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				'Failed to close the open code sandbox scopes within the time limit',
			);
		});

		it('gives a close 10% of a short shutdown window', async () => {
			lifecycle = newLifecycle(5);
			scopeClient.closeOpenScopes.mockReturnValue(never);

			lifecycle.startShutdownClose();
			await vi.advanceTimersByTimeAsync(499);
			expect(logger.warn).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);
			expect(logger.warn).toHaveBeenCalledTimes(1);
		});

		it('ends the waits for the closes before the end of a short shutdown window', async () => {
			lifecycle = newLifecycle(5);
			scopeClient.waitForRunningTasks.mockReturnValue(never);
			scopeClient.closeOpenScopes.mockReturnValue(never);
			const waited = vi.fn();

			lifecycle.startShutdownClose();
			void lifecycle.waitForShutdownClose().then(waited);
			await vi.advanceTimersByTimeAsync(4_999);

			expect(waited).toHaveBeenCalledTimes(1);
		});

		it('does not wait for the close of an execution that ends after the last close', async () => {
			scopeClient.closeScopesWithPrefix.mockReturnValue(never);
			const ended = vi.fn();
			lifecycle.startShutdownClose();
			await vi.advanceTimersByTimeAsync(29_000);

			void lifecycle.closeExecutionScope(runEnd('42', 'webhook')).then(ended);
			await vi.advanceTimersByTimeAsync(10);

			expect(ended).toHaveBeenCalledTimes(1);
		});

		it('resolves the wait of the shutdown when the closes get no response', async () => {
			scopeClient.closeOpenScopes.mockReturnValue(never);

			const closed = shutdown();
			await vi.advanceTimersByTimeAsync(4_000);

			await expect(closed).resolves.toBeUndefined();
		});
	});
});
