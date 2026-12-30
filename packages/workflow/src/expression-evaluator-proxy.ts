import type { Tournament } from '@n8n/tournament';

import { ExpressionEngineError } from './errors/expression-engine.error';
import { expressionSandboxHooks } from './expression-sandboxing';

type Evaluator = (expr: string, data: unknown) => string | null | (() => unknown);
type ErrorHandler = (error: Error) => void;

/** The `Tournament` class of `@n8n/tournament`. */
export type LegacyEvaluatorClass = typeof Tournament;

let errorHandler: ErrorHandler = () => {};
let legacyEvaluator: Tournament | undefined;

export const setErrorHandler = (handler: ErrorHandler) => {
	errorHandler = handler;
};

/** Builds the legacy evaluator with the expression sandbox hooks. It replaces a registered one. */
export const registerLegacyEvaluator = (TournamentClass: LegacyEvaluatorClass) => {
	legacyEvaluator = new TournamentClass(
		(error) => errorHandler(error),
		undefined,
		undefined,
		expressionSandboxHooks,
	);
};

/** @throws {ExpressionEngineError} when no legacy evaluator is registered */
const getLegacyEvaluator = (): Tournament => {
	if (!legacyEvaluator) {
		throw new ExpressionEngineError(
			'The legacy expression evaluator is not registered. Call Expression.registerLegacyEvaluator() during application startup.',
			{
				level: 'error',
				extra: { engine: 'legacy' },
				reason: 'not_started',
			},
		);
	}
	return legacyEvaluator;
};

/** @throws {ExpressionEngineError} when no legacy evaluator is registered */
export const assertLegacyEvaluatorRegistered = () => {
	getLegacyEvaluator();
};

/** @throws {ExpressionEngineError} when no legacy evaluator is registered */
export const evaluateExpression: Evaluator = (expr, data) => {
	return getLegacyEvaluator().execute(expr, data);
};
