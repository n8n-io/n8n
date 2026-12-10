import { ANY_RESOURCE_ID } from '@n8n/api-types';
import { UnexpectedError } from '@n8n/errors';

import { brand } from './agent-access-brand';
import type { AgentConnectionResourceType } from '../entities/agent-connection.entity';

/**
 * What a run asks to use: the resources of one type for one config entry.
 * `resourceIds: 'any'` is a resource that an expression picks at run time; it
 * needs the wildcard connection that a builder opts into per tool. Without
 * `usageKey`, a connection through any config entry counts.
 */
export interface AgentAccessRequest {
	readonly resourceType: AgentConnectionResourceType;
	readonly resourceIds: readonly string[] | 'any';
	readonly usageKey?: string;
}

/**
 * Proof that the connection check cleared one request for one account. Only
 * `AgentConnectionService.clear` can mint one, so the operation that needs it
 * (a sub-workflow run, a delegation to a sub-agent) cannot run on a forgotten
 * check. It records what was cleared, so a clearance for another account,
 * resource or tool cannot stand in.
 *
 * `accountId` is null when the run acts as no agent account. Such a clearance
 * never clears an account run: see {@link assertAgentAccessClearedFor}.
 */
export type AgentAccessClearance = {
	readonly [brand]: 'Use AgentConnectionService.clear — an agent access clearance cannot be forged';
	readonly accountId: string | null;
	readonly resourceType: AgentConnectionResourceType | null;
	/** The cleared ids, or the wildcard. Empty when nothing was asked. */
	readonly resourceIds: readonly string[];
	/** Null when the clearance holds for any config entry. */
	readonly usageKey: string | null;
};

/**
 * The clearance of a run that acts as no agent account: a draft run, a test
 * chat, a builder preview. It is public because it unlocks nothing: a check
 * against an account refuses it.
 */
export function noAgentAccess(): AgentAccessClearance {
	return {
		[brand]: 'Use AgentConnectionService.clear — an agent access clearance cannot be forged',
		accountId: null,
		resourceType: null,
		resourceIds: [],
		usageKey: null,
	};
}

/**
 * Verifies, at the operation that needs it, that a clearance is present, was
 * minted, and binds to this account, resource and config entry.
 *
 * @throws UnexpectedError when the clearance is missing, unbranded, or bound to
 * another account, resource or tool. Each one means a call site did not run the
 * check for what it is about to do.
 */
export function assertAgentAccessClearedFor(
	cleared: AgentAccessClearance | undefined,
	expected: {
		/** The account the run acts as. Null or undefined when it acts as none. */
		accountId: string | null | undefined;
		resourceType: AgentConnectionResourceType;
		resourceId: string;
		usageKey?: string;
	},
): void {
	const what = `${expected.resourceType} ${expected.resourceId}`;
	if (!cleared) throw new UnexpectedError(`No agent access clearance for ${what}`);
	if (cleared[brand] === undefined) {
		throw new UnexpectedError(`Agent access clearance for ${what} was not minted`);
	}
	const accountId = expected.accountId ?? null;
	if (cleared.accountId !== accountId) {
		throw new UnexpectedError(
			`Agent access clearance is for account ${cleared.accountId ?? 'none'}, not ${accountId ?? 'none'}`,
		);
	}
	// No account, nothing to bind: the run uses the access of the person.
	if (accountId === null) return;
	if (cleared.resourceType !== expected.resourceType) {
		throw new UnexpectedError(
			`Agent access clearance is for ${cleared.resourceType}, not ${expected.resourceType}`,
		);
	}
	const covers =
		cleared.resourceIds.includes(expected.resourceId) ||
		cleared.resourceIds.includes(ANY_RESOURCE_ID);
	if (!covers) throw new UnexpectedError(`Agent access clearance does not cover ${what}`);
	if (cleared.usageKey !== null && expected.usageKey !== cleared.usageKey) {
		throw new UnexpectedError(
			`Agent access clearance is for "${cleared.usageKey}", not "${expected.usageKey ?? 'any'}"`,
		);
	}
}
