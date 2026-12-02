import { CODE_TASK_CONTRACT_VERSION } from '@n8n/code-task-contract';

import type { IExecuteFunctions } from 'n8n-workflow';

import { writeConsoleEntries } from '../console-entries';

const entries = [["'hello'"], ["'count'", '2']];

const withNodeConsole = (logNodeOutput: (...args: unknown[]) => void) =>
	({ logNodeOutput }) as unknown as IExecuteFunctions;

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
			withNodeConsole(logNodeOutput),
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
			withNodeConsole(logNodeOutput),
		);

		expect(logNodeOutput.mock.calls).toEqual(entries);
	});

	it('writes nothing when the task has no result', () => {
		const logNodeOutput = vi.fn();

		writeConsoleEntries(
			{ type: 'error', taskId: 't1', code: 'crashed', message: 'out of memory' },
			withNodeConsole(logNodeOutput),
		);

		expect(logNodeOutput).not.toHaveBeenCalled();
	});

	it('writes nothing when the task result is not valid', () => {
		const logNodeOutput = vi.fn();

		writeConsoleEntries(
			{ type: 'done', taskId: 't1', outputs: [], result: { console: { entries } } },
			withNodeConsole(logNodeOutput),
		);

		expect(logNodeOutput).not.toHaveBeenCalled();
	});

	it('writes nothing when the execute functions have no node console', () => {
		expect(() =>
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
				{} as IExecuteFunctions,
			),
		).not.toThrow();
	});
});
