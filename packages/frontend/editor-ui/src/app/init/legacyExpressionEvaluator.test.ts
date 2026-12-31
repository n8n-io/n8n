import { Expression } from 'n8n-workflow';
import { loadLegacyExpressionEvaluator } from '@/app/init/legacyExpressionEvaluator';

type LegacyEvaluatorClass = Parameters<typeof Expression.registerLegacyEvaluator>[0];

describe('loadLegacyExpressionEvaluator', () => {
	it('registers the evaluator of `@n8n/tournament`', async () => {
		class FixedResultEvaluator {
			execute() {
				return 'result of another evaluator';
			}
		}
		// Replaces the evaluator that the test setup registered.
		Expression.registerLegacyEvaluator(FixedResultEvaluator as unknown as LegacyEvaluatorClass);

		await loadLegacyExpressionEvaluator();

		const result = await Expression.withStandaloneResolver(
			async (resolve) => await resolve('{{ 1 + 2 }}'),
		);
		expect(result).toBe(3);
	});
});
