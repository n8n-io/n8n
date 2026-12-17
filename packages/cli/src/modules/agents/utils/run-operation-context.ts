import type { Principal } from '@n8n/permissions';
import { principalFromUser, type OperationContext, type PersonRun, type User } from '@n8n/db';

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
 * The `ctx` of a published run: the run acts as the agent's account. The
 * person who asked stays in `requester` and is not the actor. Access checks
 * do not read this subject yet, so access does not change.
 *
 * No sub-identity: an internal run has no access token, so it has no token id.
 */
export function withAgentAccount(ctx: OperationContext, agentAccount: Principal): OperationContext {
	return { ...ctx, security: { subject: agentAccount, authMethod: 'agent-run' } };
}

/**
 * Read the `ctx` of the current run in a tool handler. The SDK passes the value
 * of `RunOptions.hostContext` unchanged and does not know its type.
 */
export function getRunOperationContext(hostContext: unknown): OperationContext {
	return hostContext !== null && typeof hostContext === 'object' ? hostContext : {};
}

/**
 * The `ctx` of a run that a person started: the person stays the authority, and
 * a node can use a credential shared with the agent's account if both can use it.
 */
export function withPersonRun(ctx: OperationContext, personRun: PersonRun): OperationContext {
	return { ...ctx, personRun };
}
