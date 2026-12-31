import { listUsedJudges, recordJudge, resetUsedJudges } from '../judges';

const judge = { name: 'judge-b', model: 'anthropic/a', effort: 'high', prompt: 'Judge it.' };

describe('used judges', () => {
	beforeEach(resetUsedJudges);

	it('lists a judge once, however often it is asked', () => {
		recordJudge(judge);
		recordJudge(judge);

		expect(listUsedJudges()).toEqual([
			{
				name: 'judge-b',
				model: 'anthropic/a',
				effort: 'high',
				promptHash: expect.stringMatching(/^[0-9a-f]{12}$/),
			},
		]);
	});

	it.each([
		['prompt', { prompt: 'Judge it well.' }],
		['model', { model: 'anthropic/b' }],
		['effort', { effort: 'low' }],
	])('lists a judge with another %s as a second judge', (_, change) => {
		recordJudge(judge);
		recordJudge({ ...judge, ...change });

		expect(listUsedJudges()).toHaveLength(2);
	});

	it('gives the same list in whichever order the judges are asked', () => {
		const other = { ...judge, name: 'judge-a', effort: undefined };
		recordJudge(judge);
		recordJudge(other);
		const first = listUsedJudges();
		resetUsedJudges();
		recordJudge(other);
		recordJudge(judge);

		expect(listUsedJudges()).toEqual(first);
		expect(first[0]).not.toHaveProperty('effort');
	});
});
