import { Tournament } from '@n8n/tournament';

import { expressionSandboxHooks } from './expression-sandboxing';

type Evaluator = (expr: string, data: unknown) => string | null | (() => unknown);
type ErrorHandler = (error: Error) => void;

/** The `Tournament` class of `@n8n/tournament`. */
export type LegacyEvaluatorClass = typeof Tournament;

let errorHandler: ErrorHandler = () => {};
let legacyEvaluator: Tournament;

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

// The default evaluator, for a host that does not register one.
registerLegacyEvaluator(Tournament);

export const evaluateExpression: Evaluator = (expr, data) => {
	return legacyEvaluator.execute(expr, data);
};
