import { createRunExecutionData } from 'n8n-workflow';

import { ExecutionRuns } from '../execution-runs';

describe('ExecutionRuns', () => {
	// The run data of a task that no run started with, as on Engine v2
	const taskData = createRunExecutionData();

	let runs: ExecutionRuns;

	beforeEach(() => {
		runs = new ExecutionRuns();
	});

	it('gives all tasks of a run the same scope key, also when their run data objects differ', () => {
		runs.startRun('42', 'webhook', createRunExecutionData());

		const first = runs.scopeKeyOfTask('42', 'webhook', taskData);

		expect(first).toEqual({
			value: expect.stringMatching(/^e:42:run:[0-9a-f-]{36}$/),
			singleUse: false,
		});
		expect(runs.scopeKeyOfTask('42', 'webhook', createRunExecutionData())).toEqual(first);
	});

	it('gives the tasks of an execution that started no run the same scope key', () => {
		expect(runs.scopeKeyOfTask('42', 'webhook', taskData)).toEqual(
			runs.scopeKeyOfTask('42', 'webhook', createRunExecutionData()),
		);
	});

	it('gives a manual execution another scope key', () => {
		expect(runs.scopeKeyOfTask('42', 'manual', taskData).value).toMatch(/^e:42:manual:run:/);
	});

	it('gives a task without an execution a new single-use key', () => {
		const first = runs.scopeKeyOfTask(undefined, 'manual', taskData);

		expect(first.singleUse).toBe(true);
		expect(runs.scopeKeyOfTask(undefined, 'manual', taskData).value).not.toBe(first.value);
	});

	it('gives the tasks of a resumed run another scope key', () => {
		runs.startRun('42', 'webhook', createRunExecutionData());
		const beforeWait = runs.scopeKeyOfTask('42', 'webhook', taskData);

		runs.startRun('42', 'webhook', createRunExecutionData());

		expect(runs.scopeKeyOfTask('42', 'webhook', taskData).value).not.toBe(beforeWait.value);
	});

	it('returns the scope key of the run that ended', () => {
		const data = createRunExecutionData();
		runs.startRun('42', 'webhook', data);
		const scopeKey = runs.scopeKeyOfTask('42', 'webhook', taskData);

		expect(runs.endRun('42', 'webhook', data)).toEqual(scopeKey);
	});

	it('gives a task that comes after the end of the run another scope key', () => {
		const data = createRunExecutionData();
		runs.startRun('42', 'webhook', data);
		const ended = runs.endRun('42', 'webhook', data);

		expect(runs.scopeKeyOfTask('42', 'webhook', taskData).value).not.toBe(ended?.value);
	});

	it('keeps the resumed run when the run before it ends late', () => {
		const dataBeforeWait = createRunExecutionData();
		runs.startRun('42', 'webhook', dataBeforeWait);
		const beforeWait = runs.scopeKeyOfTask('42', 'webhook', taskData);
		runs.startRun('42', 'webhook', createRunExecutionData());
		const resumed = runs.scopeKeyOfTask('42', 'webhook', taskData);

		expect(runs.endRun('42', 'webhook', dataBeforeWait)).toEqual(beforeWait);
		expect(runs.scopeKeyOfTask('42', 'webhook', taskData)).toEqual(resumed);
	});

	it('keeps the scope key of a run for the tasks with its run data, when many other executions start', () => {
		const data = createRunExecutionData();
		runs.startRun('42', 'webhook', data);
		const scopeKey = runs.scopeKeyOfTask('42', 'webhook', data);
		Array.from({ length: 1_001 }, (_, i) => runs.startRun(`other-${i}`, 'webhook'));

		expect(runs.scopeKeyOfTask('42', 'webhook', data)).toEqual(scopeKey);
		expect(runs.endRun('42', 'webhook', data)).toEqual(scopeKey);
	});

	it('gives a task with the run data of the run before the wait the scope of that run', () => {
		const dataBeforeWait = createRunExecutionData();
		runs.startRun('42', 'webhook', dataBeforeWait);
		const beforeWait = runs.scopeKeyOfTask('42', 'webhook', dataBeforeWait);

		runs.startRun('42', 'webhook', createRunExecutionData());

		expect(runs.scopeKeyOfTask('42', 'webhook', dataBeforeWait)).toEqual(beforeWait);
	});

	it('returns no scope key for run data that started no run', () => {
		runs.startRun('42', 'webhook');

		expect(runs.endRun('42', 'webhook', createRunExecutionData())).toBeUndefined();
	});

	it('returns the start of the scope keys of an execution that ended, and forgets its run', () => {
		runs.startRun('42', 'webhook', createRunExecutionData());
		const scopeKey = runs.scopeKeyOfTask('42', 'webhook', taskData);

		expect(runs.endExecution('42', 'webhook')).toBe('e:42:run:');
		expect(runs.scopeKeyOfTask('42', 'webhook', taskData).value).not.toBe(scopeKey.value);
	});
});
