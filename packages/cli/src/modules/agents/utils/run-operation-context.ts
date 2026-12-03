import { principalFromUser, type OperationContext, type User } from '@n8n/db';

/**
 * The `ctx` of an agent run. `base` is the `ctx` that the entry point created.
 * `requester` is the person who asked, when the run knows them.
 */
export function createRunOperationContext(
	user?: User,
	base: OperationContext = {},
): OperationContext {
	return user ? { ...base, requester: principalFromUser(user) } : base;
}

/**
 * Read the `ctx` of the current run in a tool handler. The SDK passes the value
 * of `RunOptions.hostContext` unchanged and does not know its type.
 */
export function getRunOperationContext(hostContext: unknown): OperationContext {
	return hostContext !== null && typeof hostContext === 'object' ? hostContext : {};
}
