import { UnexpectedError } from '@n8n/errors';
import type { ExecutionStatus, IRunData, ITaskData } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { collectSubNodeRuns } from '../sub-node-journal';
import type { SubNode } from '../types';

const config = { nodeType: 'model', typeVersion: 1, parameters: {}, continueOnFail: false };
const model: SubNode = {
	id: 'model',
	name: 'Model',
	connectionIndex: 0,
	connectionType: 'ai_languageModel',
	config,
};

const modelRun = (run: Partial<ITaskData>): IRunData => ({
	Model: [
		{
			startTime: 1,
			executionTime: 0,
			executionIndex: 0,
			source: [{ previousNode: 'Root' }],
			...run,
		},
	],
});

describe('collectSubNodeRuns', () => {
	it('throws an UnexpectedError for a chat model run whose source names no parent node', () => {
		expect(() => collectSubNodeRuns(modelRun({ source: [] }), [model])).toThrow(UnexpectedError);
	});

	it("writes an error entry named 'Unknown Error' for a call with status error and no error", () => {
		const entries = collectSubNodeRuns(modelRun({ executionStatus: 'error' }), [model]);

		expect(entries).toEqual([
			expect.objectContaining({
				status: 'error',
				error: { name: 'Unknown Error', message: 'Unknown Error', details: null },
			}),
		]);
	});

	it.each<ExecutionStatus | undefined>(['running', 'canceled', 'crashed', 'waiting', undefined])(
		'writes no entry for a call with status %s, which has no outcome',
		(executionStatus) => {
			expect(collectSubNodeRuns(modelRun({ executionStatus }), [model])).toEqual([]);
		},
	);
});
