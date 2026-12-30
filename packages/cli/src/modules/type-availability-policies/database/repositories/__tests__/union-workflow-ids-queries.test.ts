import { UnexpectedError } from '@n8n/errors';

import { unionWorkflowIdsQueries } from '../union-workflow-ids-queries';

describe('unionWorkflowIdsQueries', () => {
	it('returns null when there is no query', () => {
		expect(unionWorkflowIdsQueries([])).toBeNull();
	});

	it('returns a single query unchanged', () => {
		const query = { query: 'SELECT a', parameters: { a: 1 } };

		expect(unionWorkflowIdsQueries([query])).toBe(query);
	});

	it('joins several queries with UNION ALL and keeps the parameters of each', () => {
		expect(
			unionWorkflowIdsQueries([
				{ query: 'SELECT a', parameters: { a: 1 } },
				{ query: 'SELECT b', parameters: { b: 2 } },
			]),
		).toEqual({ query: 'SELECT a UNION ALL SELECT b', parameters: { a: 1, b: 2 } });
	});

	it('refuses two queries that bind the same parameter', () => {
		expect(() =>
			unionWorkflowIdsQueries([
				{ query: 'SELECT a', parameters: { shared: 1 } },
				{ query: 'SELECT b', parameters: { shared: 2 } },
			]),
		).toThrow(UnexpectedError);
	});
});
