import type { WorkflowIdsQuery } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';

/**
 * Joins workflow id subqueries into one, so the list matches a workflow that any of them
 * matches. The result only feeds `workflow.id IN (...)`, so `UNION ALL` keeps the duplicates
 * and skips the sort that `UNION` needs. All subqueries bind their parameters in one namespace,
 * so a parameter name that two of them use is an error: one value would silently replace the
 * other.
 */
export function unionWorkflowIdsQueries(
	queries: readonly WorkflowIdsQuery[],
): WorkflowIdsQuery | null {
	if (queries.length === 0) return null;
	if (queries.length === 1) return queries[0];

	const parameters: Record<string, unknown> = {};
	for (const query of queries) {
		for (const [name, value] of Object.entries(query.parameters)) {
			if (name in parameters) {
				throw new UnexpectedError('Two workflow id queries bind the same parameter', {
					extra: { parameter: name },
				});
			}
			parameters[name] = value;
		}
	}

	return { query: queries.map(({ query }) => query).join(' UNION ALL '), parameters };
}
