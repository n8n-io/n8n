/**
 * Verify Built Workflow Tool
 *
 * Runs a built workflow using sidecar verification pin data from the build outcome.
 * The verification pin data is never persisted to the workflow; it only exists
 * for this execution.
 */

import { Tool } from '@n8n/agents';
import { getLegacyBuilderToolNames } from '@n8n/api-types';
import { isTriggerNodeType } from 'n8n-workflow';
import { z } from 'zod';

import type { OrchestrationContext } from '../../types';
import {
	TRIGGER_INPUT_DATA_DESCRIPTION,
	TRIGGER_NODE_NAME_DESCRIPTION,
} from '../shared/trigger-input-descriptions';
import { buildEmptyOutputNote, buildNodePreviews } from './verification/analyze-result';
import { deriveVerificationClaim } from './verification/claim';
import {
	handleMissingSimulationPlan,
	handleBlockedVerification,
	persistVerificationOutcome,
} from './verification/finalize-result';
import { prepareVerificationRun } from './verification/prepare-run';
import { resolvePublishState } from './verification/publish-state';
import { reconcileStaleCredentialPlan } from './verification/reconcile-plan';
import {
	collectRequestNodes,
	gateRequestHosts,
	verificationHostGateSuspendSchema,
	withSimulatedRequestNodes,
} from './verification/request-host-gate';
import { resolveVerificationTarget } from './verification/resolve-target';
import {
	buildResolvedParameterNote,
	collectResolvedParameterWarnings,
	resolvedParameterWarningSchema,
	skippedParameterCheckSchema,
} from './verification/resolved-parameter-warnings';
import { runWorkflowVerification } from './verification/run-workflow-verification';
import { checkToolSimulationSupport } from './verification/tool-simulation-preflight';
import { createVerificationGraph, getTriggerMainFlowScope } from '../workflows/verification-graph';
import { domainGatingResumeSchema } from '../../domain-access';
import { describeClaimLiveState } from '../../workflow-loop/render-claim';
import type { VerificationClaim } from '../../workflow-loop/workflow-loop-state';
import {
	executionNodeErrorSchema,
	verificationClaimSchema,
} from '../../workflow-loop/workflow-loop-state';
import { collectChatModelRecoveryContext } from '../workflows/chat-model-validation';
import { ORCHESTRATION_TOOL_IDS } from '../tool-ids';

const DEFAULT_NODE_PREVIEW_CHARS = 600;

/**
 * The publish sentence for the tool result. A passing run on a stale published
 * workflow is the case a model reports as "live and working" — say what is
 * live before it does.
 */
function formatLiveStateNote(claim: VerificationClaim | undefined): string | undefined {
	// A scoped multi-trigger pass can settle without a workflow-level claim.
	if (claim === undefined) return undefined;

	const liveState = describeClaimLiveState(claim);
	if (liveState === undefined) return undefined;

	const fact =
		`${liveState} Do NOT describe the workflow as live, running, or working in production ` +
		'until it is published.';

	// Only a verified draft is worth publishing. Below `verified` the coverage
	// rules already refuse a publish offer, so the prompt would contradict them.
	return claim.level === 'verified'
		? `${fact} Publishing is what makes this change live — ask the user whether to do it.`
		: fact;
}

export const verifyBuiltWorkflowInputSchema = z.object({
	workItemId: z
		.string()
		.optional()
		.describe(
			'The work item ID from the build (wi_XXXXXXXX). Optional for follow-up verification; when omitted, the latest build outcome for workflowId in this thread is used.',
		),
	workflowId: z.string().describe('The workflow ID to verify'),
	inputData: z.record(z.unknown()).optional().describe(TRIGGER_INPUT_DATA_DESCRIPTION),
	triggerNodeName: z.string().min(1).optional().describe(TRIGGER_NODE_NAME_DESCRIPTION),
	timeout: z
		.number()
		.int()
		.min(1000)
		.max(600_000)
		.optional()
		.describe('Max wait time in milliseconds (default 300000)'),
	includeData: z
		.boolean()
		.optional()
		.describe('Set true only when you need the full execution data payload. Default false.'),
	maxDataChars: z
		.number()
		.int()
		.min(0)
		.max(20_000)
		.optional()
		.describe('Max characters per node preview in the compact response (default 600).'),
	fixtureOverrides: z
		.record(z.array(z.record(z.unknown())))
		.optional()
		.describe(
			'Optional per-run output fixtures keyed by node name. Only nodes already classified as simulated in the build outcome may be overridden. Use this for alternate deterministic scenarios, not raw trigger input. ' +
				'An empty array is rejected unless the node is also listed in `allowZeroItemFixtures`.',
		),
	fixTargetNodeNames: z
		.array(z.string())
		.optional()
		.describe(
			'Node names this change is about — the node the user reported as failing, or the node ' +
				'you just repaired. The verdict shown to the user is downgraded to "changed but ' +
				'unverified" when any of these was never reached or had simulated output, so a green ' +
				'run elsewhere cannot pass as proof for them. Pass these whenever you are fixing a ' +
				'specific node rather than building from scratch.',
		),
	allowZeroItemFixtures: z
		.array(z.string())
		.optional()
		.describe(
			'Node names whose `fixtureOverrides` entry may be an empty array. Zero items stop every node below, so the run reports success while verifying nothing. ' +
				'List a node here only when the empty branch is what you are verifying, and say so in your report.',
		),
});

const remediationOutputSchema = z
	.object({
		category: z.enum(['code_fixable', 'needs_setup', 'blocked']),
		shouldEdit: z.boolean(),
		guidance: z.string(),
		reason: z.string().optional(),
		remainingSubmitFixes: z.number().int().min(0).optional(),
		attemptCount: z.number().int().min(0).optional(),
	})
	.optional();

const verifyBuiltWorkflowOutputSchema = z.object({
	resolvedWorkItemId: z.string().optional(),
	executionId: z.string().optional(),
	success: z.boolean(),
	status: z.enum(['running', 'success', 'error', 'waiting', 'unknown']).optional(),
	nodesExecuted: z.array(z.string()).optional(),
	nodePreviews: z
		.array(
			z.object({
				nodeName: z.string(),
				itemCount: z.number().optional(),
				outputs: z
					.array(
						z.object({
							index: z.number(),
							name: z.string().optional(),
							itemCount: z.number().optional(),
						}),
					)
					.optional(),
				preview: z.string(),
				truncated: z.boolean(),
				chars: z.number(),
				simulated: z.boolean().optional(),
			}),
		)
		.optional(),
	simulatedNodes: z.array(z.object({ nodeName: z.string(), reason: z.string() })).optional(),
	simulationNote: z.string().optional(),
	resolvedParameterWarnings: z.array(resolvedParameterWarningSchema).optional(),
	skippedParameterChecks: z.array(skippedParameterCheckSchema).optional(),
	skippedParameterCheckCount: z.number().int().nonnegative().optional(),
	lastNodeExecuted: z.string().optional(),
	nodeErrors: z.array(executionNodeErrorSchema).optional(),
	nodesNotReached: z.array(z.string()).optional(),
	coverageNote: z.string().optional(),
	/** Real nodes that returned only `{}` items. */
	emptyOutputNote: z.string().optional(),
	/** Set when n8n redacted the run's output for the user, so it was not inspected. */
	redactionNote: z.string().optional(),
	/**
	 * Present only while the published version is older than the verified
	 * draft. The claim carries the same fact as `liveState`; this is the
	 * sentence to relay, because a passing run reads as "production works".
	 */
	liveStateNote: z.string().optional(),
	claim: verificationClaimSchema.optional(),
	data: z.record(z.unknown()).optional(),
	error: z.string().optional(),
	remediation: remediationOutputSchema,
	guidance: z.string().optional(),
});

type VerifyInput = z.infer<typeof verifyBuiltWorkflowInputSchema>;

export function createVerifyBuiltWorkflowTool(context: OrchestrationContext) {
	return new Tool(ORCHESTRATION_TOOL_IDS.VERIFY_BUILT_WORKFLOW)
		.legacyNames(...getLegacyBuilderToolNames(ORCHESTRATION_TOOL_IDS.VERIFY_BUILT_WORKFLOW))
		.description(
			'Standard post-build verifier: runs a built workflow with sidecar verification context from the build outcome ' +
				'(pin data, mocked credentials, trigger-shaped inputData; all trigger types supported). ' +
				'Run `run_workflow` through `call_tool` only for ad hoc runs outside build verification. ' +
				'CRITICAL: `inputData` shape depends on the trigger type (see the field description) — a wrong shape produces ' +
				'null downstream values that look like an expression bug; re-run verify with the correct shape instead of patching the workflow.',
		)
		.input(verifyBuiltWorkflowInputSchema)
		.output(verifyBuiltWorkflowOutputSchema)
		.suspend(verificationHostGateSuspendSchema)
		.resume(domainGatingResumeSchema)
		.handler(async (input: VerifyInput, ctx) => {
			const targetResult = await resolveVerificationTarget(input, context);
			if (targetResult.kind === 'blocked') return targetResult.result;
			const { target } = targetResult;
			const { input: resolvedInput, workflowId, workflowTaskService } = target;

			// Verification executes the workflow, so it follows the same admin policy as
			// run_workflow. Plan approval does not lift a block.
			if (target.domainContext.permissions?.runWorkflow === 'blocked') {
				return await handleBlockedVerification({
					input: resolvedInput,
					context,
					workflowTaskService,
					workflowId,
					reason: 'permission_blocked',
					guidance:
						'Verification was not run because an admin blocked running workflows on this instance. ' +
						'Tell the user the workflow is saved but untested, and that an instance admin can change this permission.',
				});
			}

			// Credentials assigned after the build never rebuild the plan, so
			// refresh stale mocked-credential verdicts before pinning.
			const reconciledOutcome = await reconcileStaleCredentialPlan({
				buildOutcome: target.buildOutcome,
				workflowId,
				domainContext: target.domainContext,
				workflowTaskService,
				logger: context.logger,
				model: context.modelId,
				modelFetch: context.modelFetch,
			});

			if (reconciledOutcome.nodeSimulationPlan === undefined) {
				return await handleMissingSimulationPlan({
					input: resolvedInput,
					context,
					workflowTaskService,
					workflowId,
				});
			}

			const workflow = await target.domainContext.workflowService
				.getAsWorkflowJSON(workflowId)
				.catch(() => undefined);
			if (
				workflow &&
				Array.isArray(workflow.nodes) &&
				resolvedInput.triggerNodeName !== undefined &&
				!workflow.nodes.some(
					(node) => node.name === resolvedInput.triggerNodeName && isTriggerNodeType(node.type),
				)
			) {
				return {
					success: false,
					resolvedWorkItemId: resolvedInput.workItemId,
					error: `Could not find trigger "${resolvedInput.triggerNodeName}" in this workflow. Read the workflow. Select an existing trigger.`,
				};
			}
			// WorkflowJSON omits saved pins. The summary supplies names without their payloads.
			let workflowPinnedNodeNames: string[] | undefined;
			try {
				const workflowPins = workflow
					? await target.domainContext.workflowService.getPinnedDataSummary?.(workflowId)
					: undefined;
				workflowPinnedNodeNames = workflowPins?.map(({ nodeName }) => nodeName);
			} catch {
				return await handleBlockedVerification({
					input: resolvedInput,
					context,
					workflowTaskService,
					workflowId,
					reason: 'verification_pin_summary_unavailable',
					guidance:
						'Verification was not run because saved pinned data could not be inspected. Retry verification.',
				});
			}

			// Check the input and the plan before the host check, so that a call that
			// cannot run never shows a host card.
			const inputCheck = prepareVerificationRun(reconciledOutcome, resolvedInput);
			if (inputCheck.kind === 'blocked') {
				return { ...inputCheck.result, resolvedWorkItemId: resolvedInput.workItemId };
			}
			const planBlocker = checkToolSimulationSupport({
				workflow,
				workflowPinnedNodeNames,
				plan: reconciledOutcome.nodeSimulationPlan,
				prepared: inputCheck.prepared,
				triggerNodeName: resolvedInput.triggerNodeName,
			});
			if (planBlocker) {
				return await handleBlockedVerification({
					input: resolvedInput,
					context,
					workflowTaskService,
					workflowId,
					...planBlocker,
				});
			}

			// Nodes that send requests run for real only when the user allowed their
			// host. The others get simulated output for this call only.
			let requestScope: ReadonlySet<string> | undefined;
			if (workflow && resolvedInput.triggerNodeName !== undefined) {
				try {
					requestScope = createVerificationGraph(workflow).withTools(
						getTriggerMainFlowScope(workflow.connections, resolvedInput.triggerNodeName),
					);
				} catch {
					requestScope = undefined;
				}
			}
			const hostGate = await gateRequestHosts({
				requestNodes:
					workflow && Array.isArray(workflow.nodes)
						? collectRequestNodes({
								workflow,
								plan: reconciledOutcome.nodeSimulationPlan,
								pinnedNodeNames: new Set(workflowPinnedNodeNames),
								scope: requestScope,
								hasTriggerInput: resolvedInput.inputData !== undefined,
							})
						: [],
				permissionMode: target.domainContext.permissions?.fetchUrl,
				tracker: target.domainContext.domainAccessTracker,
				runId: context.runId,
				resumeData: ctx.resumeData,
				suspendPayload: ctx.suspendPayload,
				canAsk: typeof ctx.suspend === 'function',
			});

			// The plan passed both checks above, so a block from here on comes from
			// the nodes that the host check simulates.
			const basePlan = reconciledOutcome.nodeSimulationPlan;
			const gateRun = (simulatedNodes: Array<{ nodeName: string; reason: string }>) => {
				const outcome = withSimulatedRequestNodes(reconciledOutcome, basePlan, simulatedNodes);
				const preparedResult = prepareVerificationRun(outcome, resolvedInput);
				if (preparedResult.kind === 'blocked') {
					return { outcome, preparedResult, blocker: undefined };
				}
				const blocker = checkToolSimulationSupport({
					workflow,
					workflowPinnedNodeNames,
					plan: outcome.nodeSimulationPlan,
					prepared: preparedResult.prepared,
					triggerNodeName: resolvedInput.triggerNodeName,
				});
				return {
					outcome,
					preparedResult,
					blocker: blocker && {
						...blocker,
						reason: 'request_host_tool_simulation',
						guidance:
							`${blocker.guidance} The request host check simulated these nodes: ` +
							`${simulatedNodes.map(({ nodeName, reason }) => `${nodeName} (${reason})`).join('; ')}.`,
					},
				};
			};

			// Nodes that are simulated whatever the user answers can already block the
			// run. Then the card cannot help, so it does not show.
			const gated = gateRun(hostGate.simulatedNodes);
			if (gated.blocker) {
				return await handleBlockedVerification({
					input: resolvedInput,
					context,
					workflowTaskService,
					workflowId,
					...gated.blocker,
				});
			}
			if (hostGate.kind === 'suspend') return await ctx.suspend(hostGate.payload);
			const { outcome: buildOutcome, preparedResult } = gated;
			if (preparedResult.kind === 'blocked') {
				return {
					...preparedResult.result,
					resolvedWorkItemId: resolvedInput.workItemId,
				};
			}
			const { prepared } = preparedResult;
			const chatModelRecovery = workflow
				? await collectChatModelRecoveryContext(
						target.domainContext,
						workflow.nodes ?? [],
						workflow.connections,
					).catch(() => undefined)
				: undefined;
			const chatModelRelatedNodeNames = chatModelRecovery?.relatedNodeNames;
			const selectedTriggerNodeName = buildOutcome.triggerNodes?.some(
				(trigger) => trigger.nodeName === resolvedInput.triggerNodeName,
			)
				? resolvedInput.triggerNodeName
				: undefined;
			const verificationScope =
				buildOutcome.verificationProgress && selectedTriggerNodeName && workflow
					? createVerificationGraph(workflow).withTools(
							getTriggerMainFlowScope(workflow.connections, selectedTriggerNodeName),
						)
					: undefined;
			const previousProgress = await workflowTaskService.startVerification(
				resolvedInput.workItemId,
				verificationScope ? selectedTriggerNodeName : undefined,
			);

			let verification: Awaited<ReturnType<typeof runWorkflowVerification>>;
			try {
				verification = await runWorkflowVerification({
					prepared,
					executionService: target.domainContext.executionService,
					workflowId,
					inputData: resolvedInput.inputData,
					triggerNodeName: resolvedInput.triggerNodeName,
					timeout: resolvedInput.timeout,
					abortSignal: context.abortSignal,
					buildOutcome,
					stateBefore: target.stateBefore,
					runId: context.runId,
					chatModelRelatedNodeNames,
					chatModelRecovery,
					verificationScope,
				});
			} catch (error) {
				if (context.abortSignal?.aborted) {
					await workflowTaskService.updateBuildOutcome(resolvedInput.workItemId, {
						verification: {
							attempted: true,
							success: false,
							status: 'error',
							evidence: { errorMessage: 'Verification was canceled.' },
							verifiedAt: new Date().toISOString(),
						},
					});
				}
				throw error;
			}
			const { result, analysis, parameterCheckRuns } = verification;

			// The repair target from an earlier verdict counts even when the model
			// omits it here — that is exactly the turn where it stops mentioning it.
			const fixTargetNodeNames = [
				...new Set(
					[
						...(resolvedInput.fixTargetNodeNames ?? []),
						target.stateBefore?.lastFailedNodeName,
					].filter((name): name is string => name !== undefined),
				),
			];
			// Which version passed, and is that version the one production serves?
			// The executed version comes from the execution record, so a save
			// landing mid-run cannot make the claim name a version this run never
			// ran. The published version is read after the run, so a publish
			// landing mid-run is reflected rather than reported as stale.
			const publishState = await resolvePublishState({
				workflowService: target.domainContext.workflowService,
				workflowId,
				executedVersionId: result.workflowVersionId,
				logger: context.logger,
			});

			const runClaim = deriveVerificationClaim({
				analysis: {
					...analysis,
					nodesNotReached: buildOutcome.nodeSimulationPlan
						.map((node) => node.nodeName)
						.filter((name) => !analysis.reachedNames.has(name)),
				},
				plannedNodeCount: buildOutcome.nodeSimulationPlan?.length ?? 0,
				fixTargetNodeNames,
				publishState,
			});

			const claim = await persistVerificationOutcome({
				input: resolvedInput,
				context,
				workflowTaskService,
				workflowId,
				result,
				analysis,
				scopedTriggerNodeName: verificationScope ? selectedTriggerNodeName : undefined,
				previousProgress,
				claim: runClaim,
			});

			// A simulated node's preview is fixture data, so an expression that resolved
			// to empty (e.g. `$json.query.x` on a body-only input) leaves no trace in the
			// run. Replay the parameters of every reached simulated node and surface it.
			const {
				warnings: resolvedParameterWarnings,
				skipped: skippedParameterChecks,
				skippedCount: skippedParameterCheckCount,
			} = await collectResolvedParameterWarnings({
				executionService: target.domainContext.executionService,
				runs: parameterCheckRuns,
				logger: context.logger,
			});
			const simulationNote = [
				analysis.simulationNote,
				buildResolvedParameterNote(
					resolvedParameterWarnings,
					skippedParameterChecks,
					skippedParameterCheckCount,
				),
			]
				.filter((note): note is string => note !== undefined)
				.join(' ');

			const maxDataChars = resolvedInput.maxDataChars ?? DEFAULT_NODE_PREVIEW_CHARS;
			const simulatedNames = new Set(analysis.reachedSimulatedNodes.map((n) => n.nodeName));
			return {
				resolvedWorkItemId: resolvedInput.workItemId,
				executionId: result.executionId || undefined,
				success: analysis.success,
				claim,
				status: result.status,
				nodesExecuted: analysis.nodesExecuted,
				lastNodeExecuted: result.lastNodeExecuted,
				nodePreviews: buildNodePreviews(result.data, maxDataChars, simulatedNames),
				simulatedNodes:
					analysis.reachedSimulatedNodes.length > 0 ? analysis.reachedSimulatedNodes : undefined,
				simulationNote: simulationNote.length > 0 ? simulationNote : undefined,
				resolvedParameterWarnings:
					resolvedParameterWarnings.length > 0 ? resolvedParameterWarnings : undefined,
				skippedParameterChecks:
					skippedParameterChecks.length > 0 ? skippedParameterChecks : undefined,
				skippedParameterCheckCount:
					skippedParameterCheckCount > 0 ? skippedParameterCheckCount : undefined,
				nodeErrors: analysis.nodeErrors.length > 0 ? analysis.nodeErrors : undefined,
				nodesNotReached: analysis.nodesNotReached.length > 0 ? analysis.nodesNotReached : undefined,
				coverageNote: analysis.coverageNote,
				emptyOutputNote: buildEmptyOutputNote(
					result.data,
					workflow?.connections,
					simulatedNames,
					result.binaryOutputNodeNames,
				),
				redactionNote: analysis.redactionNote,
				liveStateNote: formatLiveStateNote(claim),
				...(resolvedInput.includeData ? { data: result.data } : {}),
				error: analysis.errorMessage,
				remediation: analysis.remediation,
				guidance: analysis.remediation?.guidance,
			};
		})
		.build();
}
