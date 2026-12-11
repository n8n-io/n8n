import { CODE_TASK_CONTRACT_VERSION } from '@n8n/code-task-contract';

import type { IExecuteFunctions } from 'n8n-workflow';

import { consoleEntriesOfFailedTask, writeConsoleEntries } from '../console-entries';

const entries = [["'hello'"], ["'count'", '2']];

const withNodeConsole = (logNodeOutput: (...args: unknown[]) => void) =>
	({ logNodeOutput }) as unknown as IExecuteFunctions;

describe('consoleEntriesOfFailedTask', () => {
	it('returns the console entries of the task result', () => {
		expect(
			consoleEntriesOfFailedTask({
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
			}),
		).toEqual(entries);
	});

	it('returns no entries when the task has no result', () => {
		expect(
			consoleEntriesOfFailedTask({
				type: 'error',
				taskId: 't1',
				code: 'crashed',
				message: 'out of memory',
			}),
		).toEqual([]);
	});

	it('returns no entries when the task result is not valid', () => {
		expect(
			consoleEntriesOfFailedTask({
				type: 'error',
				taskId: 't1',
				code: 'user_error',
				message: 'boom',
				result: { console: { entries } },
			}),
		).toEqual([]);
	});
});

describe('writeConsoleEntries', () => {
	it('writes each console entry to the node console', () => {
		const logNodeOutput = vi.fn();

		writeConsoleEntries(entries, withNodeConsole(logNodeOutput));

		expect(logNodeOutput.mock.calls).toEqual(entries);
	});

	it('writes nothing when the execute functions have no node console', () => {
		expect(() => writeConsoleEntries(entries, {} as IExecuteFunctions)).not.toThrow();
	});
});
