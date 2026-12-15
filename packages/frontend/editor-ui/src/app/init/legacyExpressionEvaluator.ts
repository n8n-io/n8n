import { Expression } from 'n8n-workflow';

/**
 * Loads the legacy expression evaluator and registers it on `Expression`.
 *
 * The root entry point of `@n8n/tournament` holds the function evaluator
 * (`new Function`). No other frontend file imports it, and this import is
 * dynamic, so the browser downloads that chunk only for this call.
 */
export async function loadLegacyExpressionEvaluator(): Promise<void> {
	const { Tournament } = await import('@n8n/tournament');
	Expression.registerLegacyEvaluator(Tournament);
}
