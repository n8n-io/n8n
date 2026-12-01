import { CODE_TASK_CONTRACT_VERSION } from '@n8n/code-task-contract';

import { writeConsoleEntries } from '../console-entries';

const entries = [["'hello'"], ["'count'", '2']];

describe('writeConsoleEntries', () => {
	it('writes each console entry of a successful task to the node console', () => {
		const logNodeOutput = vi.fn();

		writeConsoleEntries(
			{
				type: 'done',
				taskId: 't1',
				outputs: [],
				result: {
					version: CODE_TASK_CONTRACT_VERSION,
					status: 'success',
					result: [],
					console: { entries },
				},
			},
			{ logNodeOutput },
		);

		expect(logNodeOutput.mock.calls).toEqual(entries);
	});

	it('writes each console entry of a failed task to the node console', () => {
		const logNodeOutput = vi.fn();

		writeConsoleEntries(
			{
				type: 'error',
				taskId: 't1',
				code: 'user_error',
				message: 'boom',
				result: {
					version: CODE_TASK_CONTRACT_VERSION,
					status: 'error',
					error: { message: 'boom' },
					console: { entries },
				},
			},
			{ logNodeOutput },
		);

		expect(logNodeOutput.mock.calls).toEqual(entries);
	});

	it('writes nothing when the task has no result', () => {
		const logNodeOutput = vi.fn();

		writeConsoleEntries(
			{ type: 'error', taskId: 't1', code: 'crashed', message: 'out of memory' },
			{ logNodeOutput },
		);

		expect(logNodeOutput).not.toHaveBeenCalled();
	});

	it('writes nothing when the task result is not valid', () => {
		const logNodeOutput = vi.fn();

		writeConsoleEntries(
			{ type: 'done', taskId: 't1', outputs: [], result: { console: { entries } } },
			{ logNodeOutput },
		);

		expect(logNodeOutput).not.toHaveBeenCalled();
	});
});
