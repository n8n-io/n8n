import { UnexpectedError } from '@n8n/errors';
import type { IRunData } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { trackSubNodeRuns } from '../sub-node-journal';

describe('trackSubNodeRuns', () => {
	it('throws an UnexpectedError for a new chat model run whose source names no parent node', () => {
		const runData: IRunData = {};
		const config = { nodeType: 'model', typeVersion: 1, parameters: {}, continueOnFail: false };
		const model = { id: 'model', name: 'Model', connectionIndex: 0, config };
		const newRuns = trackSubNodeRuns(runData, [{ ...model, connectionType: 'ai_languageModel' }]);
		runData.Model = [{ startTime: 1, executionTime: 0, executionIndex: 0, source: [] }];

		expect(newRuns).toThrow(UnexpectedError);
	});
});
