/**
 * Live runs as verification evidence.
 *
 * `workflow_builder_verify_built_workflow` always simulates nodes with side effects, so the live
 * test it recommends runs through `run_workflow`. Without this, the
 * stored claim keeps the simulated verdict and the publish gate warns about a
 * path the user just saw succeed.
 */

import { analyzeVerificationResult, countProducedOutputRows } from './analyze-result';
import { deriveVerificationClaim } from './claim';
import type { ExecutionRunResult } from './types';
import { emitWorkflowVerificationMetric } from './verification-metric';
import type { InstanceAiContext } from '../../../types';
import { getMultiTriggerCoverage } from '../../../workflow-loop/verification-progress';
import type {
	VerificationClaim,
	WorkflowBuildOutcome,
} from '../../../workflow-loop/workflow-loop-state';

/**
 * Record a live run on the workflow's latest build outcome when it proves more
 * than the stored claim. Returns the stored claim, or undefined when nothing changed.
 *
 * A live run can raise the verdict but never lower it. A `verified` run is always
 * recorded. A `partial` or `unproven` run is recorded only when its gaps are fewer
 * than the stored gaps and are all in them: for example, a Webhook workflow whose writes
 * ran for real and whose only gap is the injected trigger input. A narrow or
 * failed ad hoc run (one branch, saved pins) says less than the claim it would replace.
 * A workflow with several triggers keeps a merged claim, so only a `verified` run replaces it.
 */
export async function recordLiveRunVerification(args: {
	context: InstanceAiContext;
	workflowId: string;
	triggerNodeName?: string;
	result: ExecutionRunResult;
}): Promise<VerificationClaim | undefined> {
	const { context, workflowId, triggerNodeName, result } = args;
	const buildContext = context.workflowBuildContext;
	const workflowTaskService = buildContext?.workflowTaskService;
	if (!buildContext || !workflowTaskService || result.status !== 'success') return undefined;

	try {
		const outcome = await workflowTaskService.getLatestBuildOutcomeForWorkflow(workflowId);
		const plan = outcome?.nodeSimulationPlan;
		if (!outcome || !plan) return undefined;

		// A save during the run moves the draft past the version that ran, and
		// this run proves nothing about the newer draft.
		const executedVersionId = result.workflowVersionId;
		const head = await context.workflowService.getWorkflowHead(workflowId);
		if (!executedVersionId || head.versionId !== executedVersionId) return undefined;

		// No planned simulations: this run used no verification pin data. Saved
		// pins and injected trigger input still count as simulated in the analysis.
		const analysis = analyzeVerificationResult({
			result,
			buildOutcome: outcome,
			simulatedNodes: [],
			stateBefore: undefined,
			runId: context.runId ?? buildContext.runId,
			triggerNodeName,
		});
		const claim = deriveVerificationClaim({
			analysis,
			plannedNodeCount: plan.length,
			// Keep the node the user asked about unproven until a run proves it.
			fixTargetNodeNames: outcome.verification?.claim?.unprovenTargets,
			publishState: { activeVersionId: head.activeVersionId, draftVersionId: executedVersionId },
		});
		// A verification in flight owns the record. Checked again in the same storage
		// update, because a verification can start or finish during the run.
		const shouldRecord = (current: WorkflowBuildOutcome) =>
			current.verification?.status !== 'running' &&
			(claim.level === 'verified' ||
				(!getMultiTriggerCoverage(current) && narrowsGaps(claim, current.verification?.claim)));
		if (!shouldRecord(outcome)) return undefined;

		const storedClaim = await workflowTaskService.recordVerification(
			outcome.workItemId,
			{
				attempted: true,
				success: true,
				executionId: result.executionId || undefined,
				status: result.status,
				claim,
				evidence: {
					nodesExecuted: analysis.nodesExecuted,
					// The verification obligation reads a missing list as full coverage.
					...(claim.nodesNotReached.length > 0 ? { nodesNotReached: claim.nodesNotReached } : {}),
					producedOutputRows: countProducedOutputRows(result.data),
				},
				verifiedAt: new Date().toISOString(),
			},
			undefined,
			shouldRecord,
		);
		if (!storedClaim) return undefined;
		await emitWorkflowVerificationMetric(context.tracing, {
			source: 'live_run',
			workflowId,
			workItemId: outcome.workItemId,
			executionId: result.executionId || undefined,
			claim: storedClaim,
		});
		return storedClaim;
	} catch (error) {
		// Advisory: the run itself succeeded, and the stored verdict stays as it was.
		context.logger.warn('Failed to record a live run as verification evidence', {
			workflowId,
			error: error instanceof Error ? error.message : String(error),
		});
		return undefined;
	}
}

function claimGaps(claim: VerificationClaim): Set<string> {
	return new Set([
		...claim.nodesNotReached,
		...claim.simulatedNodes.map((node) => node.nodeName),
		...claim.pinnedNodes,
	]);
}

function narrowsGaps(live: VerificationClaim, stored: VerificationClaim | undefined): boolean {
	if ((live.level !== 'partial' && live.level !== 'unproven') || !stored) return false;
	const liveGaps = claimGaps(live);
	const storedGaps = claimGaps(stored);
	return liveGaps.size < storedGaps.size && [...liveGaps].every((name) => storedGaps.has(name));
}
