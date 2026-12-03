import { pick, shapeOutput } from '../output';

describe('pick', () => {
	const issue = {
		num: 1,
		title: 'Bug',
		body: 'long text',
		user: { login: 'octocat', id: 1 },
		labels: [
			{ name: 'bug', color: 'red' },
			{ name: 'p1', color: 'blue' },
		],
	};

	it('keeps only listed paths', () => {
		expect(pick(issue, ['num', 'user.login', 'labels.name'])).toEqual({
			num: 1,
			user: { login: 'octocat' },
			labels: [{ name: 'bug' }, { name: 'p1' }],
		});
	});

	it('applies to every item of a top-level array', () => {
		expect(pick([issue, issue], ['num'])).toEqual([{ num: 1 }, { num: 1 }]);
	});

	it('keeps the whole value when a shorter path is listed', () => {
		expect(pick(issue, ['user', 'user.login'])).toEqual({ user: { login: 'octocat', id: 1 } });
	});

	it('skips missing keys', () => {
		expect(pick(issue, ['missing'])).toEqual({});
	});
});

describe('shapeOutput', () => {
	it('applies root before pick', () => {
		const body = { total_count: 1, items: [{ id: 1, name: 'x' }] };
		expect(shapeOutput({ output: { root: 'items', pick: ['name'] } }, body)).toEqual([
			{ name: 'x' },
		]);
	});

	it('returns the body when no output rules exist', () => {
		expect(shapeOutput({}, { a: 1 })).toEqual({ a: 1 });
	});
});
