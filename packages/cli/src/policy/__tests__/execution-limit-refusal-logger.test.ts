import { POLICY_VIOLATION_KIND, type PolicyViolation } from '@n8n/api-types';
import { mockLogger } from '@n8n/backend-test-utils';

import {
	EXECUTION_LIMIT_REFUSAL_LOG_WINDOW_MS,
	ExecutionLimitRefusalLogger,
	MAX_EXECUTION_LIMIT_REFUSAL_GROUPS,
} from '../execution-limit-refusal-logger';
import { PolicyViolationError, type NonEmptyViolations } from '../policy-violation.error';

const RESETS_AT = '2026-12-01T00:00:00.000Z';

const limitViolation = (overrides: Partial<PolicyViolation> = {}): PolicyViolation => ({
	kind: POLICY_VIOLATION_KIND.executionLimit,
	checkId: 'execution-limit',
	message: 'The execution limit of this project is reached (10 of 10).',
	scope: 'project',
	projectId: 'proj-1',
	limit: 10,
	usage: 10,
	resetsAt: RESETS_AT,
	...overrides,
});

const refusalError = (violations: NonEmptyViolations = [limitViolation()]): PolicyViolationError =>
	new PolicyViolationError(violations);

describe('ExecutionLimitRefusalLogger', () => {
	let logger: ReturnType<typeof mockLogger>;
	let policyLogger: ReturnType<ReturnType<typeof mockLogger>['scoped']>;
	let refusalLogger: ExecutionLimitRefusalLogger;

	beforeEach(() => {
		vi.useFakeTimers();
		logger = mockLogger();
		policyLogger = logger.scoped('policy');
		refusalLogger = new ExecutionLimitRefusalLogger(logger);
	});

	afterEach(() => {
		refusalLogger.flush();
		vi.useRealTimers();
	});

	it('logs a refused schedule run at warn level with workflow, project, scope and reset time', () => {
		const handled = refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
			triggerKind: 'schedule',
			workflowId: 'wf-1',
			nodeId: 'node-1',
			nodeName: 'Schedule Trigger',
		});

		expect(handled).toBe(true);
		expect(policyLogger.warn).toHaveBeenCalledTimes(1);
		expect(policyLogger.warn).toHaveBeenCalledWith(
			`Execution limit skipped a schedule run (workflowId=wf-1, projectId=proj-1, scope=project, resetsAt=${RESETS_AT})`,
			{
				triggerKind: 'schedule',
				workflowId: 'wf-1',
				projectId: 'proj-1',
				scope: 'project',
				resetsAt: RESETS_AT,
				skippedCount: 1,
				nodeId: 'node-1',
				nodeName: 'Schedule Trigger',
			},
		);
	});

	it('logs a refused poll at warn level with workflow, project, scope and reset time', () => {
		const handled = refusalLogger.logIfExecutionLimitRefusal(
			refusalError([limitViolation({ scope: 'instance' })]),
			{
				triggerKind: 'poll',
				workflowId: 'wf-2',
				projectId: 'proj-2',
				nodeId: 'node-2',
				nodeName: 'RSS Feed Trigger',
				pollIsBounded: false,
			},
		);

		expect(handled).toBe(true);
		expect(policyLogger.warn).toHaveBeenCalledTimes(1);
		expect(policyLogger.warn).toHaveBeenCalledWith(
			`Execution limit refused a poll (workflowId=wf-2, projectId=proj-2, scope=instance, resetsAt=${RESETS_AT})`,
			{
				triggerKind: 'poll',
				workflowId: 'wf-2',
				projectId: 'proj-2',
				scope: 'instance',
				resetsAt: RESETS_AT,
				skippedCount: 1,
				nodeId: 'node-2',
				nodeName: 'RSS Feed Trigger',
				pollIsBounded: false,
			},
		);
	});

	it('combines both scopes and uses the latest reset time when project and instance limits are reached', () => {
		const laterReset = '2027-01-01T00:00:00.000Z';
		const error = refusalError([
			limitViolation({ scope: 'project', resetsAt: RESETS_AT }),
			limitViolation({ scope: 'instance', resetsAt: laterReset }),
		]);

		refusalLogger.logIfExecutionLimitRefusal(error, {
			triggerKind: 'schedule',
			workflowId: 'wf-1',
		});

		expect(policyLogger.warn).toHaveBeenCalledWith(
			`Execution limit skipped a schedule run (workflowId=wf-1, projectId=proj-1, scope=project, instance, resetsAt=${laterReset})`,
			{
				triggerKind: 'schedule',
				workflowId: 'wf-1',
				projectId: 'proj-1',
				scope: 'project, instance',
				resetsAt: laterReset,
				skippedCount: 1,
			},
		);
	});

	it('records unknown placeholders when projectId, scope or resetsAt are absent', () => {
		const error = refusalError([
			limitViolation({ projectId: undefined, scope: undefined, resetsAt: undefined }),
		]);

		refusalLogger.logIfExecutionLimitRefusal(error, {
			triggerKind: 'poll',
			workflowId: 'wf-1',
		});

		expect(policyLogger.warn).toHaveBeenCalledWith(
			'Execution limit refused a poll (workflowId=wf-1, projectId=unknown, scope=unknown, resetsAt=unknown)',
			{
				triggerKind: 'poll',
				workflowId: 'wf-1',
				projectId: null,
				scope: null,
				resetsAt: null,
				skippedCount: 1,
			},
		);
	});

	it('treats an empty context projectId as missing and falls back to the violation projectId', () => {
		refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
			triggerKind: 'poll',
			workflowId: 'wf-1',
			projectId: '',
		});

		expect(policyLogger.warn).toHaveBeenCalledWith(
			`Execution limit refused a poll (workflowId=wf-1, projectId=proj-1, scope=project, resetsAt=${RESETS_AT})`,
			{
				triggerKind: 'poll',
				workflowId: 'wf-1',
				projectId: 'proj-1',
				scope: 'project',
				resetsAt: RESETS_AT,
				skippedCount: 1,
			},
		);
	});

	it.each([
		['a plain error', new Error('boom')],
		[
			'a non-execution-limit policy violation',
			new PolicyViolationError([
				{
					kind: POLICY_VIOLATION_KIND.nodeTypeUnavailable,
					checkId: 'node-type-availability',
					message: 'Node blocked',
				},
			]),
		],
	])('returns false and logs nothing for %s', (_, error) => {
		const handled = refusalLogger.logIfExecutionLimitRefusal(error, {
			triggerKind: 'schedule',
			workflowId: 'wf-1',
		});

		expect(handled).toBe(false);
		expect(policyLogger.warn).not.toHaveBeenCalled();
	});

	describe('throttling', () => {
		it('logs the first refusal at once and summarizes repeats for the same workflow after one minute', () => {
			const laterReset = '2026-12-02T00:00:00.000Z';

			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'schedule',
				workflowId: 'wf-1',
			});
			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'schedule',
				workflowId: 'wf-1',
			});
			refusalLogger.logIfExecutionLimitRefusal(
				refusalError([limitViolation({ scope: 'instance', resetsAt: laterReset })]),
				{
					triggerKind: 'schedule',
					workflowId: 'wf-1',
				},
			);

			expect(policyLogger.warn).toHaveBeenCalledTimes(1);

			vi.advanceTimersByTime(EXECUTION_LIMIT_REFUSAL_LOG_WINDOW_MS - 1);
			expect(policyLogger.warn).toHaveBeenCalledTimes(1);

			vi.advanceTimersByTime(1);
			expect(policyLogger.warn).toHaveBeenCalledTimes(2);
			expect(policyLogger.warn).toHaveBeenLastCalledWith(
				`Execution limit skipped 2 more schedule runs in the last minute (workflowId=wf-1, projectId=proj-1, scope=instance, resetsAt=${laterReset})`,
				{
					triggerKind: 'schedule',
					workflowId: 'wf-1',
					projectId: 'proj-1',
					scope: 'instance',
					resetsAt: laterReset,
					skippedCount: 2,
				},
			);
		});

		it('writes no summary when no second refusal occurs in the window', () => {
			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'poll',
				workflowId: 'wf-1',
			});

			vi.advanceTimersByTime(EXECUTION_LIMIT_REFUSAL_LOG_WINDOW_MS);

			expect(policyLogger.warn).toHaveBeenCalledTimes(1);
		});

		it('starts a fresh window after the summary flushes', () => {
			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'poll',
				workflowId: 'wf-1',
			});
			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'poll',
				workflowId: 'wf-1',
			});

			vi.advanceTimersByTime(EXECUTION_LIMIT_REFUSAL_LOG_WINDOW_MS);
			expect(policyLogger.warn).toHaveBeenCalledTimes(2);
			expect(policyLogger.warn).toHaveBeenLastCalledWith(
				`Execution limit refused 1 more poll in the last minute (workflowId=wf-1, projectId=proj-1, scope=project, resetsAt=${RESETS_AT})`,
				expect.objectContaining({ skippedCount: 1 }),
			);

			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'poll',
				workflowId: 'wf-1',
			});
			expect(policyLogger.warn).toHaveBeenCalledTimes(3);
			expect(policyLogger.warn).toHaveBeenLastCalledWith(
				`Execution limit refused a poll (workflowId=wf-1, projectId=proj-1, scope=project, resetsAt=${RESETS_AT})`,
				expect.objectContaining({ skippedCount: 1 }),
			);
		});

		it('keeps different workflows and trigger kinds separate', () => {
			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'schedule',
				workflowId: 'wf-1',
			});
			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'schedule',
				workflowId: 'wf-2',
			});
			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'poll',
				workflowId: 'wf-1',
			});

			expect(policyLogger.warn).toHaveBeenCalledTimes(3);
		});

		it('flushes pending counts on shutdown and logs later refusals immediately', () => {
			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'schedule',
				workflowId: 'wf-1',
			});
			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'schedule',
				workflowId: 'wf-1',
			});

			refusalLogger.flush();

			expect(policyLogger.warn).toHaveBeenCalledTimes(2);
			expect(policyLogger.warn).toHaveBeenLastCalledWith(
				`Execution limit skipped 1 more schedule run in the last minute (workflowId=wf-1, projectId=proj-1, scope=project, resetsAt=${RESETS_AT})`,
				expect.objectContaining({ skippedCount: 1 }),
			);

			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'schedule',
				workflowId: 'wf-1',
			});
			expect(policyLogger.warn).toHaveBeenCalledTimes(3);

			vi.advanceTimersByTime(EXECUTION_LIMIT_REFUSAL_LOG_WINDOW_MS);
			expect(policyLogger.warn).toHaveBeenCalledTimes(3);
		});

		it('logs immediately without tracking once open groups reach the cap', () => {
			for (let i = 0; i <= MAX_EXECUTION_LIMIT_REFUSAL_GROUPS; i++) {
				refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
					triggerKind: 'schedule',
					workflowId: `wf-${i}`,
				});
			}

			expect(policyLogger.warn).toHaveBeenCalledTimes(MAX_EXECUTION_LIMIT_REFUSAL_GROUPS + 1);

			// The overflow key was not tracked, so a repeat logs immediately too.
			refusalLogger.logIfExecutionLimitRefusal(refusalError(), {
				triggerKind: 'schedule',
				workflowId: `wf-${MAX_EXECUTION_LIMIT_REFUSAL_GROUPS}`,
			});
			expect(policyLogger.warn).toHaveBeenCalledTimes(MAX_EXECUTION_LIMIT_REFUSAL_GROUPS + 2);
		});
	});
});
