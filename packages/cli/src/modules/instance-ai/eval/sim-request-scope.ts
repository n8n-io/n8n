import { AsyncLocalStorage } from 'node:async_hooks';
import { OperationalError } from '@n8n/errors';
import { setDefaultNodeRequestGuard } from 'n8n-core';
import type { NodeRequestGuard } from 'n8n-core';

import { targetOf } from './sim-request-guard';

const scope = new AsyncLocalStorage<true>();

/**
 * Runs work whose node requests the eval harness has decided on: they go to the simulated
 * services of the thread, or to the network for a thread that has none.
 */
export async function inNodeRequestScope<T>(work: () => Promise<T>): Promise<T> {
	return await scope.run(true, work);
}

/** Refuses a node request of an execution that has no guard and runs outside a scope. */
export const refuseOutsideScope: NodeRequestGuard = async (_options, _node, sent) => {
	if (scope.getStore()) return undefined;
	let host = 'a service';
	try {
		host = targetOf(sent).host;
	} catch {
		// A request with no absolute URL is refused too.
	}
	throw new OperationalError(
		`This eval instance uses simulated services. The request to ${host} came from a path outside of them, so it was not sent`,
	);
};

/**
 * While a thread uses simulated services, no node request leaves the instance by a path
 * that the harness did not put in a scope. A new tool that runs nodes is then refused
 * until it is in a scope. Before, its requests went to the network without a sign.
 */
export function refuseNodeRequestsOutsideScope(active: boolean): void {
	setDefaultNodeRequestGuard(active ? refuseOutsideScope : undefined);
}
