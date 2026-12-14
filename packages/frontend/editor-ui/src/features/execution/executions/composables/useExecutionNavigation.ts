import { inject, provide, toValue, type MaybeRefOrGetter } from 'vue';
import type { ExecutionSummary } from 'n8n-workflow';
import {
	ExecutionNavigationKey,
	type ExecutionNavigation,
	type ExecutionNavigationDirection,
	type ExecutionNavigationOptions,
} from '@/app/constants/injectionKeys';

export interface ProvideExecutionNavigationOptions {
	/** The filtered executions list, newest first. */
	executions: MaybeRefOrGetter<ExecutionSummary[]>;
	currentExecutionId: MaybeRefOrGetter<string | undefined>;
	/** True if the server has older executions that the list did not load yet. */
	hasMore: MaybeRefOrGetter<boolean>;
	/** Resolves when the next page is in the list, also if a load was already in progress. */
	loadMore: () => Promise<void>;
	openExecution: (executionId: string, nodeId?: string) => Promise<void>;
}

export function getAdjacentExecution(
	executions: ExecutionSummary[],
	currentExecutionId: string | undefined,
	direction: ExecutionNavigationDirection,
): ExecutionSummary | undefined {
	const index = executions.findIndex((execution) => execution.id === currentExecutionId);
	if (index === -1) {
		return undefined;
	}

	return executions[direction === 'newer' ? index - 1 : index + 1];
}

export function provideExecutionNavigation(
	options: ProvideExecutionNavigationOptions,
): ExecutionNavigation {
	function findAdjacentExecution(direction: ExecutionNavigationDirection) {
		return getAdjacentExecution(
			toValue(options.executions),
			toValue(options.currentExecutionId),
			direction,
		);
	}

	// The current execution is the last loaded one, but the next page has older ones.
	function canLoadOlder() {
		const executions = toValue(options.executions);
		return (
			toValue(options.hasMore) &&
			executions.length > 0 &&
			executions[executions.length - 1].id === toValue(options.currentExecutionId)
		);
	}

	async function navigate(
		direction: ExecutionNavigationDirection,
		navigationOptions: ExecutionNavigationOptions = {},
	) {
		let execution = findAdjacentExecution(direction);

		if (execution === undefined && direction === 'older' && canLoadOlder()) {
			const startExecutionId = toValue(options.currentExecutionId);
			await options.loadMore();
			// The user can open a different execution or close the NDV while the page loads.
			if (
				toValue(options.currentExecutionId) !== startExecutionId ||
				navigationOptions.isCancelled?.()
			) {
				return;
			}
			execution = findAdjacentExecution(direction);
		}

		if (execution !== undefined) {
			await options.openExecution(execution.id, navigationOptions.nodeId);
		}
	}

	const navigation: ExecutionNavigation = {
		getAdjacentExecution: findAdjacentExecution,
		canLoadOlder,
		navigate,
	};
	provide(ExecutionNavigationKey, navigation);

	return navigation;
}

/** Returns `undefined` outside the workflow executions view. */
export function injectExecutionNavigation(): ExecutionNavigation | undefined {
	return inject(ExecutionNavigationKey, undefined);
}
