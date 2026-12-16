import type { WorkflowPublicationTriggerKind } from '@n8n/db';
import type { INode } from 'n8n-workflow';

import { formatFailedActivationError } from '@/workflows/publication/format-node-failures';
import type {
	PublicationResult,
	TriggerPublicationStatus,
} from '@/workflows/publication/publication-result';
import type {
	TriggerActivationFailure,
	TriggerActivationOutcome,
	TriggerTeardownFailure,
} from '@/workflows/triggers/workflow-trigger-activator';

type TriggerKinds = Map<INode['id'], WorkflowPublicationTriggerKind>;

/**
 * Builds per-trigger statuses for the full set of desired trigger nodes.
 * Nodes in `outcome.failures` are marked `failed`; all others are `activated`,
 * including unchanged-but-still-running triggers that were not in `toAdd`.
 */
export function buildTriggerStatuses(
	desiredTriggerNodes: INode[],
	triggerKinds: TriggerKinds,
	outcome: TriggerActivationOutcome,
): TriggerPublicationStatus[] {
	const failureByNodeId = new Map(outcome.failures.map((f) => [f.nodeId, f]));
	return desiredTriggerNodes.map((node): TriggerPublicationStatus => {
		// Every desired node is classified by `getTriggerKinds`; the fallback only
		// guards an unexpected miss, and 'persisted' is the safe one (the reconciler
		// ignores it) since a stray in-memory guess would re-enqueue forever.
		const triggerKind = triggerKinds.get(node.id) ?? 'persisted';
		const failure = failureByNodeId.get(node.id);
		return failure
			? {
					nodeId: node.id,
					nodeName: node.name,
					status: 'failed',
					triggerKind,
					errorMessage: failure.error.message,
				}
			: { nodeId: node.id, nodeName: node.name, status: 'activated', triggerKind };
	});
}

/** The statuses of `triggerNodes` with every trigger `failed` on `error`. */
export function failedTriggerStatuses(
	triggerNodes: INode[],
	triggerKinds: TriggerKinds,
	error: Error,
): TriggerPublicationStatus[] {
	return buildTriggerStatuses(triggerNodes, triggerKinds, {
		activated: [],
		failures: triggerNodes.map((node) => ({ nodeId: node.id, nodeName: node.name, error })),
	});
}

/**
 * Maps per-node activation outcomes to a combined publication result, attaching
 * the full desired trigger set's statuses to every version-advancing result.
 */
export function classifyActivationOutcome(
	outcome: TriggerActivationOutcome,
	desiredTriggerNodes: INode[],
	triggerKinds: TriggerKinds,
	versionId: string,
): PublicationResult {
	const triggerStatuses = buildTriggerStatuses(desiredTriggerNodes, triggerKinds, outcome);
	if (outcome.failures.length === 0) return { type: 'completed', triggerStatuses };

	// Check whether this is a partial or full failure: If at least one trigger
	// has been activated successfully, it's partial.
	const hasRunningTrigger = triggerStatuses.some((s) => s.status === 'activated');
	if (!hasRunningTrigger) {
		return {
			type: 'failed',
			error: toActivationError(outcome.failures),
			nodeId: outcome.failures.length === 1 ? outcome.failures[0].nodeId : undefined,
			triggerState: { versionId, triggerStatuses },
		};
	}

	return {
		type: 'partial',
		triggerStatuses,
		error: toActivationError(outcome.failures),
	};
}

/**
 * Combines multiple per trigger failures into a single error.
 */
function toActivationError(failures: TriggerActivationFailure[]): Error {
	// The lone error keeps its class: the reporter checks it for a policy refusal.
	if (failures.length === 1) return failures[0].error;

	return new AggregateError(
		failures.map(({ error }) => error),
		formatFailedActivationError(
			failures.map(({ nodeName, error }) => ({ nodeName, message: error.message })),
		),
	);
}

/**
 * Attaches abandoned external deregistrations from the remove phase to a
 * result that follows a teardown, so the reporter can surface them.
 */
export function withTeardownFailures(
	result: PublicationResult,
	teardownFailures: TriggerTeardownFailure[],
): PublicationResult {
	return (result.type === 'completed' || result.type === 'partial' || result.type === 'failed') &&
		teardownFailures.length > 0
		? { ...result, teardownFailures }
		: result;
}
