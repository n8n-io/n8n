import type { ModelComparisonReport } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import { exampleLastResult } from './example-result';

const BASE = 'openai/a';

function report(id: string, createdAt: string, verdicts: Array<'achieved' | 'not_achieved'>) {
	return {
		id,
		status: 'completed',
		createdAt,
		baselineModelKey: BASE,
		cases: [
			{
				originalThreadId: 't1',
				caseTitle: 'Case',
				byModel: {
					[BASE]: verdicts.map((verdict, index) => ({
						runId: `${id}-${index}`,
						repeatIndex: index,
						status: 'completed',
						verdict,
						sessionId: null,
					})),
				},
			},
		],
	} as unknown as ModelComparisonReport;
}

describe('exampleLastResult', () => {
	it('returns null when no check ran the example', () => {
		expect(exampleLastResult('t2', [report('r1', '2026-12-01', ['achieved'])])).toBeNull();
	});

	it('says the goal was reached when every run of the newest check reached it', () => {
		const result = exampleLastResult('t1', [
			report('old', '2026-12-01', ['not_achieved']),
			report('new', '2026-12-08', ['achieved', 'achieved']),
		]);
		expect(result).toEqual({ kind: 'reached', comparisonId: 'new' });
	});

	it('gives the first check of the current run of failures', () => {
		const result = exampleLastResult('t1', [
			report('a', '2026-11-20', ['achieved']),
			report('b', '2026-12-01', ['not_achieved']),
			report('c', '2026-12-08', ['achieved', 'not_achieved']),
		]);
		expect(result).toEqual({ kind: 'notReached', since: '2026-12-01', comparisonId: 'c' });
	});
});
