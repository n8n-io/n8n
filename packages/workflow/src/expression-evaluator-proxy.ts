import type { TournamentHooks } from '@n8n/tournament/transform';

import { ExpressionEngineError } from './errors/expression-engine.error';
import { expressionSandboxHooks } from './expression-sandboxing';

export type LegacyEvaluatorReturnValue = string | null | (() => unknown);
type Evaluator = (expr: string, data: unknown) => LegacyEvaluatorReturnValue;
type ErrorHandler = (error: Error) => void;

export interface LegacyEvaluatorInstance {
	errorHandler: ErrorHandler;
	execute(expr: string, data: unknown): LegacyEvaluatorReturnValue;
}

export interface LegacyEvaluatorConstructor {
	new (
		errorHandler: ErrorHandler,
		dataNodeName: string | undefined,
		evaluator: undefined,
		astHooks: TournamentHooks,
	): LegacyEvaluatorInstance;
}

let errorHandler: ErrorHandler = () => {};
let registeredConstructor: LegacyEvaluatorConstructor | undefined;
let tournamentEvaluator: LegacyEvaluatorInstance | undefined;

export const setErrorHandler = (handler: ErrorHandler) => {
	errorHandler = handler;
	if (tournamentEvaluator) {
		tournamentEvaluator.errorHandler = handler;
	}
};

export const registerLegacyEvaluator = (
	Evaluator: LegacyEvaluatorConstructor | undefined,
): void => {
	if (Evaluator === undefined) {
		registeredConstructor = undefined;
		tournamentEvaluator = undefined;
		return;
	}

	if (Evaluator === registeredConstructor && tournamentEvaluator) {
		return;
	}

	registeredConstructor = Evaluator;
	tournamentEvaluator = new Evaluator(errorHandler, undefined, undefined, expressionSandboxHooks);
};

export const hasLegacyEvaluator = (): boolean => tournamentEvaluator !== undefined;

export const evaluateExpression: Evaluator = (expr, data) => {
	if (!tournamentEvaluator) {
		throw new ExpressionEngineError(
			'The legacy expression evaluator has not been registered. Call Expression.registerLegacyEvaluator() during application startup.',
			{
				level: 'error',
				extra: { engine: 'legacy' },
				reason: 'not_started',
			},
		);
	}

	return tournamentEvaluator.execute(expr, data);
};
