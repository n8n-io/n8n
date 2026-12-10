import { Expression } from 'n8n-workflow';

/**
 * Loads `@n8n/tournament` (and with it the legacy function evaluator) on demand
 * and registers it on `Expression`.
 *
 * Kept in its own file as the sole frontend import of the `@n8n/tournament`
 * root entry point, so the browser downloads the chunk only when the instance
 * selects the `legacy` editor engine.
 */
export async function loadLegacyExpressionEvaluator(): Promise<void> {
	if (Expression.hasLegacyEvaluator()) return;

	const { Tournament } = await import('@n8n/tournament');
	Expression.registerLegacyEvaluator(Tournament);
}
