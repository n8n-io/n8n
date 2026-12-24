import { publishDecisions, type Activation, type TriedComparison } from '../publish-decisions';

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

const activation = (
	modelKey: string | null,
	minute: number,
	userId: string | null = 'u1',
): Activation => ({ userId, author: `author-${userId}`, at: at(minute), modelKey });

/** Each tried model started its first run at `startedMinute`, by default when the comparison started. */
const comparison = (
	id: string,
	minute: number,
	modelKeys: string[],
	startedMinute = minute,
): TriedComparison => ({
	id,
	createdAt: at(minute),
	candidates: modelKeys.map((modelKey) => ({ modelKey, startedAt: at(startedMinute) })),
});

describe('publishDecisions', () => {
	it('returns no decision for the first publish', () => {
		expect(publishDecisions([activation('X', 10)], [comparison('c1', 1, ['X'])])).toEqual([]);
	});

	it('marks a model as published when a comparison tried it before the publish', () => {
		const result = publishDecisions(
			[activation('X', 10), activation('Y', 20, 'u2')],
			[
				comparison('old', 1, ['Y']),
				comparison('new', 15, ['X', 'Y']),
				comparison('other', 16, ['X']),
			],
		);

		expect(result).toEqual([
			{
				modelKey: 'Y',
				decision: 'published',
				userId: 'u2',
				userName: 'author-u2',
				at: at(20),
				comparisonId: 'new',
				publishedAt: at(20),
			},
		]);
	});

	it('ignores a comparison created after the publish', () => {
		const result = publishDecisions(
			[activation('X', 10), activation('Y', 20)],
			[comparison('late', 25, ['Y'])],
		);

		expect(result).toEqual([]);
	});

	it('ignores a comparison whose run of the model started after the publish', () => {
		const result = publishDecisions(
			[activation('X', 10), activation('Y', 20)],
			[comparison('slow', 15, ['Y'], 25)],
		);

		expect(result).toEqual([]);
	});

	it('ignores a comparison that has no started run of the model', () => {
		const result = publishDecisions(
			[activation('X', 10), activation('Y', 20)],
			[{ id: 'never-ran', createdAt: at(15), candidates: [] }],
		);

		expect(result).toEqual([]);
	});

	it('marks a model as undone when the previous model returns', () => {
		const result = publishDecisions(
			[activation('X', 10), activation('Y', 20, 'u2'), activation('X', 30, 'u3')],
			[comparison('c1', 5, ['Y'])],
		);

		expect(result).toEqual([
			{
				modelKey: 'Y',
				decision: 'undone',
				userId: 'u3',
				userName: 'author-u3',
				at: at(30),
				comparisonId: 'c1',
				publishedAt: at(20),
			},
		]);
	});

	it('marks the middle model as undone and the last one as published', () => {
		const result = publishDecisions(
			[activation('X', 10), activation('Y', 20), activation('Z', 30)],
			[comparison('cy', 5, ['Y']), comparison('cz', 6, ['Z'])],
		);

		expect(result.map((r) => [r.modelKey, r.decision])).toEqual([
			['Y', 'undone'],
			['Z', 'published'],
		]);
	});

	it('replaces an older decision when the model is published again', () => {
		const result = publishDecisions(
			[activation('X', 10), activation('Y', 20), activation('X', 30), activation('Y', 40, 'u4')],
			[comparison('c1', 5, ['Y'])],
		);

		expect(result).toEqual([
			expect.objectContaining({
				modelKey: 'Y',
				decision: 'published',
				userId: 'u4',
				at: at(40),
				publishedAt: at(40),
			}),
		]);
	});

	it('does not count a publish with the same model as a decision', () => {
		const result = publishDecisions(
			[activation('X', 10), activation('X', 20), activation('Y', 30)],
			[comparison('c1', 5, ['Y'])],
		);

		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({ modelKey: 'Y', decision: 'published', at: at(30) });
	});

	it('skips an activation without a model key', () => {
		const result = publishDecisions(
			[activation('X', 10), activation(null, 15), activation('Y', 20)],
			[comparison('c1', 5, ['Y'])],
		);

		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({ modelKey: 'Y', decision: 'published' });
	});

	it('keeps a model key with slashes and an at sign unchanged', () => {
		const key = 'openrouter/amazon/nova@c1';
		const result = publishDecisions(
			[activation('X', 10), activation(key, 20)],
			[comparison('c1', 5, [key])],
		);

		expect(result[0].modelKey).toBe(key);
	});
});
