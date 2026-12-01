import {
	getLegacyBuilderToolNames,
	instanceAiApprovalDetailsSchema,
	instanceAiApprovalResumeSchema,
	instanceAiConfirmationSeveritySchema,
} from '@n8n/api-types';
import { createAbortError, isAbortError, throwIfAborted, Tool } from '@n8n/agents';
import { hasPlaceholderDeep } from '@n8n/utils/placeholder';
import { SDK_IMPORTABLE_FUNCTIONS, type WorkflowJSON } from '@n8n/workflow-sdk';
import { nanoid } from 'nanoid';
import { z } from 'zod';

import { computeChatModelValidationWarnings } from './chat-model-validation';
import { detectCodeNodeSecrets } from './detect-code-node-secrets.service';
import { planVerificationSimulation } from './plan-verification-simulation';
import { prepareWorkflowForSave } from './prepare-workflow-for-save';
import {
	buildCredentialMap,
	buildCredentialResolutionNote,
	isN8nCreditsWalletDepleted,
	resolveCredentials,
} from './resolve-credentials';
import { resolvedCredentialSchema } from './resolved-credential.schema';
import { describeSavedPublishState, savedWorkflowStateSchema } from './saved-workflow-state';
import { isSetupPanelEnabled } from './setup-items';
import {
	applyPendingSetupCredentialSelections,
	markSetupCredentialSelectionsApplied,
} from './setup-credential-selections';
import { recordWorkflowSetupState } from './setup-panel-state';
import { getSkippedSetupSubjects, partitionSkippedSetupRequests } from './setup-skip-state';
import { analyzeWorkflow, stripStaleCredentialsFromWorkflow } from './setup-workflow.service';
import {
	combineWarnings,
	formatWarning,
	getBuildFailureTrackingKey,
	grantSessionWorkflowUpdate,
	canSkipWorkflowUpdateHitl,
	markSourceBuildFailed,
	recordSessionOwnedWorkflow,
	resolveBuildIdentifiers,
	resolveWorkflowName,
	sourceResponseBase,
} from './workflow-build-context';
import {
	createCodeFixableRemediation,
	createSaveFailureRemediation,
	createSourceCompileRemediation,
	createWorkflowModifiedExternallyRemediation,
} from './workflow-build-remediation';
import {
	promoteMainWorkflow,
	reportFailedWorkflowBuildOutcome,
	reportWorkflowBuildOutcome,
} from './workflow-build-reporting';
import {
	resolveFallbackEngine,
	resolveTargetEngine,
	shouldReportTargetEngine,
	targetEngineSchema,
	type TargetEngine,
} from './target-engine';
import { withDeterministicRouting } from './workflow-build-routing';
import {
	trackWaitGateVerificationPlan,
	trackWorkflowSourceBuild,
	type BuildTelemetryStage,
} from './workflow-build-telemetry';
import {
	bindSourceFileToExistingWorkflow,
	getWorkflowSourceFileBinding,
	hashWorkflowSource,
	normalizeWorkflowSourceFilePath,
	readWorkflowSourceFile,
	saveWorkflowSourceFileBinding,
	type WorkflowSourceFileBinding,
} from './workflow-file-bindings';
import {
	getReferencedWorkflowIds,
	hasLostAllSavedNodeIds,
	isTriggerNodeType,
} from './workflow-json-utils';
import {
	computeChangedNodeNames,
	downgradeUnchangedNodeBlockers,
	restoreAutoAttachedCredentials,
	findChangedNodeSettings,
	nodeSettingsChangedWarning,
} from './workflow-node-diff';
import { compileWorkflowSource } from './workflow-source-compiler';
import { appendWorkflowSourceDiagnostics } from './workflow-source-diagnostics';
import {
	GROUP_DROPPED_OVER_CEILING_CODE,
	groupingDecisionBlocker,
	NODE_GROUP_DROPPED_CODE,
	partitionWarnings,
	summarizeWorkflowTopLevelItems,
	topLevelItemsWarning,
	type ValidationWarning,
} from './workflow-validation-warnings';
import { FolderResolutionError } from '../../errors/folder-resolution.error';
import { isOutsideThreadProjectError } from '../../errors/outside-thread-project.error';
import { WorkflowSaveConflictError } from '../../errors/workflow-save-conflict.error';
import { emitTraceOnlyChildRun } from '../../tracing/langsmith-tracing';
import type { FolderResolutionFailure, InstanceAiContext, WorkflowFolderRef } from '../../types';
import { BuildFailureTracker } from '../../workflow-builder/build-failure-tracker';
import { createRemediation } from '../../workflow-loop/remediation';
import {
	groupingOutcomeSchema,
	remediationMetadataSchema,
	workflowVerificationReadinessSchema,
	type GroupingOutcome,
	type WorkflowBuildOutcome,
} from '../../workflow-loop/workflow-loop-state';
import { writeWorkspaceFile } from '../../workspace/workspace-files';
import { approvalSummarySchema, formatApprovalMessage } from '../approval-copy';
import { buildChatModelProviderMismatchWarnings } from '../nodes/preferred-chat-model';
import { COMPILED_WORKFLOW_TRACE_RUN_NAME, DOMAIN_TOOL_IDS } from '../tool-ids';

/** Over this serialized length only a `truncated` marker is emitted; the seed
 *  consumer falls back to source replay. */
const MAX_COMPILED_WORKFLOW_TRACE_CHARS = 1_000_000;

const confirmationSuspendSchema = z.object({
	requestId: z.string(),
	message: z.string(),
	approvalDetails: instanceAiApprovalDetailsSchema.optional(),
	/** Workflow name shown in the approval card title. */
	resourceName: z.string().optional(),
	severity: instanceAiConfirmationSeveritySchema,
	/** Resolved target workflow — used by the UI for per-workflow always-allow keys. */
	workflowId: z.string(),
});

const confirmationResumeSchema = instanceAiApprovalResumeSchema;

interface BuildCtx {
	toolCallId?: string;
	resumeData?: z.infer<typeof confirmationResumeSchema>;
	suspend?: (payload: z.infer<typeof confirmationSuspendSchema>) => Promise<never>;
	abortSignal?: AbortSignal;
}

/**
 * Structural (schema-level) filePath check. Absolute paths are accepted here
 * even though only paths under the workspace root are valid: the root is only
 * known at handler time, and a schema rejection surfaces as a hard
 * AI_InvalidToolInputError instead of a recoverable tool result. The handler
 * does the authoritative normalization against the workspace root.
 */
function isStructurallyValidWorkflowSourceFilePath(value: string): boolean {
	try {
		normalizeWorkflowSourceFilePath(value);
		return true;
	} catch {
		const trimmed = value.trim();
		return (
			trimmed.startsWith('/') &&
			trimmed.length > 1 &&
			!trimmed.includes('\\') &&
			!trimmed.includes('\0') &&
			!trimmed.split('/').some((segment) => segment === '..')
		);
	}
}

export const buildWorkflowInputSchema = z
	.object({
		filePath: z
			.string()
			.min(1)
			.refine(isStructurallyValidWorkflowSourceFilePath, {
				message:
					'Workflow source file path must stay within the workspace ' +
					'(no "..", "~", backslashes, or null bytes). ' +
					'Pass a workspace-relative path like src/workflows/my-workflow.workflow.ts.',
			})
			.describe(
				'Workspace-relative path to the TypeScript SDK workflow source file to build, e.g. src/workflows/my-workflow.workflow.ts.',
			),
		sourceCode: z
			.string()
			.optional()
			.describe(
				'Full source to write to filePath before building — use this instead of a separate workspace_write_file call when creating or fully rewriting the source. Omit to build the existing file content (preferred for targeted edits made with file tools).',
			),
		workflowId: z
			.string()
			.optional()
			.describe(
				'Real n8n workflow id from a prior workflow_builder_build_workflow or list_workflows tool result, used to bind this file on the first update. ' +
					'Never pass the first argument of workflow(slug, name). Once bound, omit this on retries. ' +
					'Omit to create a new workflow. Missing and inaccessible ids look the same — confirm by running list_workflows through call_tool before inventing one.',
			),
		name: z.string().optional().describe('Workflow name (required for new workflows)'),
		approvalSummary: approvalSummarySchema,
		workItemId: z
			.string()
			.optional()
			.describe('Optional workflow-loop work item ID when repairing a workflow.'),
		isSupportingWorkflow: z
			.boolean()
			.optional()
			.describe(
				'Set true when saving a supporting sub-workflow that will be referenced by the main workflow. ' +
					'Save the main workflow later.',
			),
		preferNewCredentials: z
			.array(z.string())
			.optional()
			.describe(
				'Credential types (e.g. ["slackApi"]) to route to fresh credential creation — pass when the user ' +
					'explicitly asked ("create a new Slack credential") or needs to enter a replacement for a ' +
					'credential whose secret is invalid or rotated, never as a default. Those slots are ' +
					'left unresolved instead of being filled from an existing credential or Gateway credits, so ' +
					'credential setup can offer to create one. Pass the same list to setup_workflow.',
			),
		executionIntent: z
			.enum(['one-off', 'reusable'])
			.optional()
			.describe(
				'How the user intends to use this workflow. Pass `one-off` when the user wants a concrete ' +
					'effect once (an export, migration, backfill, or cleanup) and the workflow is only the ' +
					'vehicle — verification becomes an optional pre-flight and completion is a live run whose ' +
					'output was read back (see the one-off-operations skill). Omit or pass `reusable` for ' +
					'anything the user may run again.',
			),
		groupingDecision: z
			.enum(['grouped', 'not_warranted'])
			.optional()
			.describe(
				'Only for a canvas that will exceed the top-level ceiling with no node group: pass `not_warranted` ' +
					'together with `groupingReason` to say why no valid group can hold the remaining nodes. ' +
					'Never pass it to skip the grouping decision.',
			),
		groupingReason: z
			.string()
			.optional()
			.describe(
				'Required with `groupingDecision: not_warranted`: why these nodes cannot form a valid group.',
			),
	})
	.strict();

const FOLDER_PATH_PLACEMENT_DESCRIPTION =
	'Folder to create the NEW workflow in, named the way the user named it — "Clients/Acme", "Acme". ' +
	'Pass it whenever the workflow has a clear home: the user named a folder, or the related workflows you read live there. ' +
	'Resolved strictly (exact path, then folder name, then path suffix), never fuzzy: an unresolved folder fails the build before anything is saved and lists the real folders, so retry with one of those or ask the user. ' +
	'New workflows only — to move an existing workflow use `move_workflow_to_folder`.';

/** Same contract plus a folder target; advertised only while folder exploration is on for the run. */
export const buildWorkflowInputSchemaWithFolderPlacement = buildWorkflowInputSchema
	.extend({
		folderPath: z.string().optional().describe(FOLDER_PATH_PLACEMENT_DESCRIPTION),
	})
	.strict();

function pickBuildWorkflowInputSchema(context: InstanceAiContext) {
	return context.folderExplorationEnabled === true
		? buildWorkflowInputSchemaWithFolderPlacement
		: buildWorkflowInputSchema;
}

/**
 * An unresolved folder must read as "nothing was created", before any other
 * note: a workflow quietly left at the root when the user named a folder is
 * the failure `folderPath` exists to remove.
 */
function formatFolderPlacementFailure(failure: FolderResolutionFailure): string {
	const candidates =
		failure.candidates.length > 0
			? ` Folders in this project: ${failure.candidates.map((path) => `"${path}"`).join(', ')}.`
			: '';
	const retry =
		' Run `workflow_builder_build_workflow` through `call_tool` again with one of those paths as `folderPath`, or ask the user which folder they mean. Do NOT guess a folder from workflow names, and do NOT drop `folderPath` to save at the project root unless the user agrees.';
	switch (failure.reason) {
		case 'ambiguous':
			return `Folder "${failure.requested}" matches more than one folder, so the workflow was NOT created.${candidates}${retry}`;
		case 'unsupported':
			return `Folders are not available on this instance, so the workflow was NOT created in "${failure.requested}". Tell the user, and re-run without \`folderPath\` only if they agree to a root-level workflow.`;
		default:
			return `No folder matches "${failure.requested}", so the workflow was NOT created.${candidates}${retry}`;
	}
}

const triggerNodeOutputSchema = z.object({
	nodeName: z.string(),
	nodeType: z.string(),
});

// Reuse the workflow-loop schema — the tool output mirrors the persisted
// readiness verdict, and a second hand-maintained copy drifts.
const verificationReadinessOutputSchema = workflowVerificationReadinessSchema;

const setupRequirementOutputSchema = z.discriminatedUnion('status', [
	z.object({
		status: z.literal('not_required'),
		reason: z.literal('skipped-by-user').optional(),
		guidance: z.string().optional(),
	}),
	z.object({
		status: z.literal('required'),
		reason: z.enum(['mocked-credentials', 'unresolved-placeholders', 'workflow-needs-setup']),
		guidance: z.string(),
	}),
]);

/** User-facing @n8n/workflow-sdk factories; used to auto-recover missing-import compile failures. */
const SDK_IMPORTABLE_SYMBOLS = new Set<string>(SDK_IMPORTABLE_FUNCTIONS);

const SDK_IMPORT_REGEX = /import\s*\{([^}]*)\}\s*from\s*['"]@n8n\/workflow-sdk['"]/;

/** Adds missing known SDK symbols to the import for "X is not defined" errors; undefined when not applicable. */
export function autoImportMissingSdkSymbols(
	source: string,
	errors: string[],
): { source: string; symbols: string[] } | undefined {
	const missing = new Set<string>();
	for (const error of errors) {
		for (const match of error.matchAll(/\b([A-Za-z_$][\w$]*) is not defined\b/g)) {
			if (SDK_IMPORTABLE_SYMBOLS.has(match[1])) missing.add(match[1]);
		}
	}
	if (missing.size === 0) return undefined;

	const symbols = Array.from(missing);
	const existing = SDK_IMPORT_REGEX.exec(source);
	if (existing) {
		const names = new Set(
			existing[1]
				.split(',')
				.map((name) => name.trim())
				.filter(Boolean),
		);
		for (const symbol of symbols) names.add(symbol);
		return {
			source: source.replace(
				SDK_IMPORT_REGEX,
				`import {\n  ${Array.from(names).join(',\n  ')},\n} from '@n8n/workflow-sdk'`,
			),
			symbols,
		};
	}
	return {
		source: `import { ${symbols.join(', ')} } from '@n8n/workflow-sdk';\n\n${source}`,
		symbols,
	};
}

const POST_BUILD_FLOW_SKILL_ID = 'post-build-flow';
const ONE_OFF_OPERATIONS_SKILL_ID = 'one-off-operations';

function followInstructionsClause(skillId: string): string {
	return `Load the ${skillId} skill with load_skill now and follow it`;
}

function oneOffOperationsGuidance(): string {
	return `This one-off build is not complete yet. ${followInstructionsClause(ONE_OFF_OPERATIONS_SKILL_ID)}. Simulated verification is NOT required and NOT the completion criterion: route setup if needed, then run the workflow live with the user’s approval, read back the actual node output, and report only what you read. Offer to keep or delete the workflow when the operation is done.`;
}

function postBuildFlowGuidance(): string {
	return `This direct build is not complete yet. ${followInstructionsClause(POST_BUILD_FLOW_SKILL_ID)} before verification, setup, error-workflow follow-up, publishing, testing, or any final user-visible summary. Follow-up order is verification/setup first, then mocked/no-mock live-test when latest verification used mocks or simulations, then generic testing prompts. Until a non-simulated execution succeeds, never offer publishing as an alternative to the live test. A user-run execution counts only after \`list_executions\` and \`get_execution\` confirm that it succeeded and ran the required path; the user's statement alone is not execution evidence. Honor an explicit publish request before live execution only after warning that the live path remains untested. Offer the explicit error-workflow opt-in for direct new primary workflows only after the primary workflow is successfully published. Do not replace the error-workflow opt-in with a generic add-anything, publish, or test question.`;
}

function followUpInstructions(skillId: string): string {
	return `Load the ${skillId} skill with load_skill.`;
}

// Discriminated on skillId so a mismatched skillId/reason pair cannot validate.
const postBuildFlowOutputSchema = z.discriminatedUnion('skillId', [
	z.object({
		required: z.literal(true),
		skillId: z.literal(POST_BUILD_FLOW_SKILL_ID),
		reason: z.literal('direct-build-succeeded'),
		guidance: z.string(),
		/** Tells the agent where the follow-up skill instructions are. */
		instructions: z.string(),
	}),
	z.object({
		required: z.literal(true),
		skillId: z.literal(ONE_OFF_OPERATIONS_SKILL_ID),
		reason: z.literal('direct-one-off-build-succeeded'),
		guidance: z.string(),
		instructions: z.string(),
	}),
]);

function directPostBuildFlowHandoff(
	isAuxiliarySupportingWorkflow: boolean,
	outcome: WorkflowBuildOutcome,
): z.infer<typeof postBuildFlowOutputSchema> | undefined {
	if (isAuxiliarySupportingWorkflow) return undefined;

	// One-off instructions only apply when the workflow can actually run — their
	// completion criterion is a live run. A triggerless or otherwise unrunnable
	// build falls back to the standard post-build flow, which handles
	// not_verifiable outcomes.
	if (outcome.executionIntent === 'one-off' && outcome.verificationReadiness?.status === 'ready') {
		return {
			required: true,
			skillId: ONE_OFF_OPERATIONS_SKILL_ID,
			reason: 'direct-one-off-build-succeeded',
			guidance: oneOffOperationsGuidance(),
			instructions: followUpInstructions(ONE_OFF_OPERATIONS_SKILL_ID),
		};
	}

	return {
		required: true,
		skillId: POST_BUILD_FLOW_SKILL_ID,
		reason: 'direct-build-succeeded',
		guidance: postBuildFlowGuidance(),
		instructions: followUpInstructions(POST_BUILD_FLOW_SKILL_ID),
	};
}

interface ValidationFailureArgs {
	abortSignal?: AbortSignal;
	context: InstanceAiContext;
	blocking: ValidationWarning[];
	informational: ValidationWarning[];
	reason: string;
	guidance: string;
	summary: string;
	binding: WorkflowSourceFileBinding;
	sourceHash: string;
	targetWorkflowId?: string;
	filePath: string;
	resolvedWorkItemId: string;
	resolvedTaskId: string;
	isSupportingWorkflow?: boolean;
	isAuxiliarySupportingWorkflow?: boolean;
	withEscalation: (errors: string[], options?: { trackingErrors?: string[] }) => string[];
	stage?: BuildTelemetryStage;
	grouping?: GroupingOutcome;
	targetEngine?: TargetEngine;
}

/**
 * The grouping decision this build ends with, for the result and telemetry.
 *
 * - `grouped`: the agent made groups, even if the save dropped all of them.
 * - `not_warranted`: the agent made no groups and gave a reason.
 * - `under_ceiling`: the canvas has `TOP_LEVEL_ITEM_CEILING` boxes or fewer, so
 *   groups are not needed.
 * - `missing`: the canvas has more than `TOP_LEVEL_ITEM_CEILING` boxes, and the
 *   agent made no groups and gave no reason. It skipped the decision. The build
 *   is refused.
 */
function resolveGroupingDecision(input: {
	groupCount: number;
	overCeiling: boolean;
	groupingDecision: 'grouped' | 'not_warranted' | undefined;
}): GroupingOutcome['decision'] {
	if (input.groupCount > 0) {
		return 'grouped';
	}

	if (input.groupingDecision !== undefined) {
		return input.groupingDecision;
	}

	// No groups and no reason given. With more than `TOP_LEVEL_ITEM_CEILING` boxes on
	// the canvas, the agent had to make groups or give a reason. It did neither.
	if (input.overCeiling) {
		return 'missing';
	}

	return 'under_ceiling';
}

async function handleValidationFailure(args: ValidationFailureArgs) {
	const {
		context,
		blocking,
		informational,
		reason,
		guidance,
		summary,
		binding: initialBinding,
		sourceHash,
		targetWorkflowId,
		filePath,
		resolvedWorkItemId,
		resolvedTaskId,
		isSupportingWorkflow = false,
		isAuxiliarySupportingWorkflow = false,
		withEscalation,
		stage = 'validation',
		grouping,
		targetEngine,
	} = args;

	// Mark the blocked nodes on the draft the user is watching.
	context.workflowDraftPublisher?.publishIssues({
		filePath,
		issues: blocking.map(({ code, message, nodeName }) => ({
			code,
			message,
			...(nodeName ? { nodeName } : {}),
		})),
	});
	const validationErrors = blocking.map(
		(e) => `[${e.code}]${e.nodeName ? ` (${e.nodeName})` : ''}: ${e.message}`,
	);
	const formattedErrors = withEscalation(
		reason === 'workflow_source_validation_failed'
			? await appendWorkflowSourceDiagnostics(context, filePath, validationErrors, args.abortSignal)
			: validationErrors,
		{ trackingErrors: validationErrors },
	);
	const remediation = createCodeFixableRemediation({ reason, guidance });
	const binding = await markSourceBuildFailed(context, initialBinding, sourceHash);
	await reportFailedWorkflowBuildOutcome(context, {
		targetWorkflowId,
		sourceFilePath: filePath,
		workItemId: resolvedWorkItemId,
		taskId: resolvedTaskId,
		remediation,
		errors: formattedErrors,
		summary,
		storeOnRunContext: !isAuxiliarySupportingWorkflow,
		grouping,
	});
	trackWorkflowSourceBuild(context, {
		result: 'failure',
		stage,
		binding,
		targetWorkflowId,
		isSupportingWorkflow,
		isAuxiliarySupportingWorkflow,
		remediation,
		errorCount: formattedErrors.length,
		warningCount: informational.length,
		...(grouping
			? {
					topLevelItemCount: grouping.topLevelItemCount,
					groupCount: grouping.groupCount,
					droppedGroupCount: grouping.droppedGroupCount,
					groupingDecision: grouping.decision,
					groupingReasonProvided: grouping.reason !== undefined,
				}
			: {}),
	});
	return {
		success: false as const,
		...sourceResponseBase(binding),
		workflowId: targetWorkflowId,
		workItemId: resolvedWorkItemId,
		errors: formattedErrors,
		remediation,
		warnings: combineWarnings(informational.map((w) => formatWarning(w.code, w.message))),
		...(grouping ? { grouping } : {}),
		...(targetEngine ? { targetEngine } : {}),
	};
}

const buildWorkflowOutputSchema = z.object({
	success: z.boolean(),
	filePath: z.string(),
	sourceHash: z.string().optional(),
	workflowId: z.string().optional(),
	workflowName: z.string().optional(),
	workItemId: z.string().optional(),
	triggerNodes: z.array(triggerNodeOutputSchema).optional(),
	verificationReadiness: verificationReadinessOutputSchema.optional(),
	/** Effective intent after merging with the prior outcome for this work
	 *  item — a repair rebuild that omits the input keeps the stored value. */
	executionIntent: z.enum(['one-off', 'reusable']).optional(),
	setupRequirement: setupRequirementOutputSchema.optional(),
	postBuildFlow: postBuildFlowOutputSchema.optional(),
	isSupportingWorkflow: z.boolean().optional(),
	mockedNodeNames: z.array(z.string()).optional(),
	mockedCredentialTypes: z.array(z.string()).optional(),
	mockedCredentialsByNode: z.record(z.array(z.string())).optional(),
	resolvedCredentialsByNode: z.record(z.array(resolvedCredentialSchema)).optional(),
	credentialResolutionNote: z.string().optional(),
	referencedWorkflowIds: z.array(z.string()).optional(),
	hasUnresolvedPlaceholders: z.boolean().optional(),
	...savedWorkflowStateSchema.shape,
	grouping: groupingOutcomeSchema.optional(),
	targetEngine: targetEngineSchema.optional(),
	denied: z.boolean().optional(),
	reason: z.string().optional(),
	remediation: remediationMetadataSchema.optional(),
	errors: z.array(z.string()).optional(),
	warnings: z.array(z.string()).optional(),
});

/** The output mirrors the input gate: `folder` is advertised only while folder exploration is on. */
function pickBuildWorkflowOutputSchema(context: InstanceAiContext) {
	return context.folderExplorationEnabled === true
		? buildWorkflowOutputSchema.extend({
				/** Folder the workflow was created in, when a `folderPath` was given. */
				folder: z.object({ id: z.string(), name: z.string(), path: z.string() }).optional(),
			})
		: buildWorkflowOutputSchema;
}

export function createBuildWorkflowTool(context: InstanceAiContext) {
	const failureTracker = new BuildFailureTracker();

	return new Tool(DOMAIN_TOOL_IDS.BUILD_WORKFLOW)
		.legacyNames(...getLegacyBuilderToolNames(DOMAIN_TOOL_IDS.BUILD_WORKFLOW))
		.requiresWorkspace()
		.description(
			'Build and save a workflow from workflow source. ' +
				'Load `workflow-builder` via `load_skill` before calling this tool. ' +
				'When the workflow creates or writes Data Tables, also load `data-table-manager` first. ' +
				'Use TypeScript SDK .workflow.ts source for new and existing workflows. ' +
				'Prefer writing the file with `workspace_write_file` / `workspace_str_replace_file` (`workspace_edit_files` for several files in one call) then call this tool with filePath. This tool validates the source and returns the findings. ' +
				'For a one-shot create/rewrite you may pass `sourceCode` instead (the tool writes filePath and builds).',
		)
		.input(pickBuildWorkflowInputSchema(context))
		.output(pickBuildWorkflowOutputSchema(context))
		.suspend(confirmationSuspendSchema)
		.resume(confirmationResumeSchema)
		.handler(async (input, ctx: BuildCtx) => {
			// Limited mode: reads omit parameter values, so a save would erase them.
			if (context.allowSendingParameterValues === false) {
				return {
					success: false,
					filePath: input.filePath,
					errors: [
						'n8n Assistant cannot create or edit workflows while data sharing is turned off. Nothing was saved.',
					],
					remediation: createRemediation({
						category: 'blocked',
						shouldEdit: false,
						reason: 'parameter_values_hidden',
						guidance:
							'Do not retry or rewrite the workflow code. Tell the user that an instance owner or admin can turn on "Send actual data values" in Settings > AI usage.',
					}),
				};
			}

			const { groupingDecision, groupingReason } = input;
			if (groupingDecision === 'not_warranted' && !groupingReason?.trim()) {
				const guidance =
					"Pass `groupingReason` with `groupingDecision: 'not_warranted'`: say why no valid node group can hold the remaining nodes.";
				return {
					success: false,
					filePath: input.filePath,
					errors: ['groupingDecision is not_warranted but groupingReason is missing.'],
					remediation: createRemediation({
						category: 'code_fixable',
						shouldEdit: false,
						reason: 'grouping_reason_missing',
						guidance,
					}),
				};
			}

			let filePath: string;
			try {
				// Accepts absolute paths under the workspace root (models often echo
				// them from prompts/shell output) and converts them to relative.
				filePath = normalizeWorkflowSourceFilePath(input.filePath, {
					workspaceRoot: context.workspaceRoot,
					fallbackWorkspaceRoot: context.fallbackWorkspaceRoot,
				});
			} catch (error) {
				const guidance =
					'Run workflow_builder_build_workflow through call_tool again with a workspace-relative filePath like src/workflows/my-workflow.workflow.ts.';
				return {
					success: false,
					filePath: input.filePath,
					errors: [error instanceof Error ? error.message : String(error)],
					remediation: createRemediation({
						category: 'code_fixable',
						shouldEdit: false,
						reason: 'invalid_file_path',
						guidance,
					}),
				};
			}
			let binding = (await getWorkflowSourceFileBinding(context, filePath)) ?? { filePath };

			if (input.workflowId && binding.workflowId && input.workflowId !== binding.workflowId) {
				const remediation = createRemediation({
					category: 'blocked',
					shouldEdit: false,
					reason: 'source_file_workflow_mismatch',
					guidance:
						'This source file is already bound to a different workflow. Use the bound workflow or start from a different filePath.',
				});
				trackWorkflowSourceBuild(context, {
					result: 'blocked',
					stage: 'permission',
					binding,
					targetWorkflowId: binding.workflowId,
					remediation,
					errorCount: 1,
				});
				return {
					success: false,
					...sourceResponseBase(binding),
					workflowId: binding.workflowId,
					errors: [
						`Source file ${filePath} is already bound to workflow ${binding.workflowId}; cannot bind it to ${input.workflowId}.`,
					],
					remediation,
				};
			}

			// Fail before compile, approval, and save when this conversation cannot save the workflow.
			const existingWorkflowId = binding.workflowId ?? input.workflowId;
			if (existingWorkflowId) {
				try {
					await context.assertInThreadProject?.({ kind: 'workflow', id: existingWorkflowId });
				} catch (error) {
					if (!isOutsideThreadProjectError(error)) throw error;
					const remediation = createSaveFailureRemediation(error, !!binding.workflowId);
					trackWorkflowSourceBuild(context, {
						result: 'blocked',
						stage: 'permission',
						binding,
						targetWorkflowId: existingWorkflowId,
						isSupportingWorkflow: input.isSupportingWorkflow,
						remediation,
						errorCount: 1,
					});
					return {
						success: false,
						...sourceResponseBase(binding),
						workflowId: existingWorkflowId,
						errors: [error instanceof Error ? error.message : String(error)],
						remediation,
					};
				}
			}

			// The source was read while parameter values were hidden. Saving it would erase them.
			if (binding.workflowId && binding.parameterValuesIncluded === false) {
				const remediation = createRemediation({
					category: 'code_fixable',
					shouldEdit: false,
					reason: 'workflow_source_refresh_required',
					guidance:
						'Run get_workflow_as_code through call_tool for this workflow before rebuilding. ' +
						'If it reports a conflict, preserve your edits separately, remove the stale file, and read the workflow again. Then reapply your edits.',
				});
				trackWorkflowSourceBuild(context, {
					result: 'blocked',
					stage: 'source_read',
					binding,
					targetWorkflowId: binding.workflowId,
					remediation,
					errorCount: 1,
				});
				return {
					success: false,
					...sourceResponseBase(binding),
					workflowId: binding.workflowId,
					errors: ['This workflow source may omit saved parameter values. Nothing was saved.'],
					remediation,
				};
			}

			if (input.workflowId && !binding.workflowId) {
				try {
					binding = await bindSourceFileToExistingWorkflow(context, binding, input.workflowId);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					// File is not bound yet, so not-found maps to workflow_id_not_found (not bound_*).
					const remediation = createSaveFailureRemediation(error, false);

					trackWorkflowSourceBuild(context, {
						result: 'blocked',
						stage: 'save',
						binding,
						targetWorkflowId: input.workflowId,
						remediation,
						errorCount: 1,
					});

					return {
						success: false,
						...sourceResponseBase(binding),
						errors: [`Failed to bind source file to workflow ${input.workflowId}: ${message}`],
						remediation,
					};
				}
			}

			const targetWorkflowId = binding.workflowId;
			// Only the folder-enabled schema carries the field; the narrowing keeps the
			// handler valid for both shapes without a cast.
			// Blank or "/" names no folder: OpenAI's strict tool schemas make models fill every field.
			const folderPath =
				'folderPath' in input &&
				typeof input.folderPath === 'string' &&
				/[^\s/]/.test(input.folderPath)
					? input.folderPath
					: undefined;
			if (folderPath !== undefined && targetWorkflowId) {
				// Placement is a create-time decision. Moving on update would silently
				// relocate a workflow the user did not ask to move.
				const remediation = createRemediation({
					category: 'blocked',
					shouldEdit: false,
					reason: 'folder_placement_on_update',
					guidance:
						'`folderPath` only applies when creating a new workflow. Nothing was saved. Re-run without `folderPath` to update the workflow, and move it with `move_workflow_to_folder` if the user asked for that.',
				});
				trackWorkflowSourceBuild(context, {
					result: 'blocked',
					stage: 'folder',
					binding,
					targetWorkflowId,
					isSupportingWorkflow: input.isSupportingWorkflow,
					remediation,
					errorCount: 1,
				});
				return {
					success: false,
					...sourceResponseBase(binding),
					workflowId: targetWorkflowId,
					errors: [remediation.guidance],
					remediation,
				};
			}
			const permKey = targetWorkflowId ? 'updateWorkflow' : 'createWorkflow';
			if (context.permissions?.[permKey] === 'blocked') {
				const remediation = createRemediation({
					category: 'blocked',
					shouldEdit: false,
					reason: 'permission_blocked',
					guidance: 'The requested workflow save action is blocked by admin policy.',
				});
				trackWorkflowSourceBuild(context, {
					result: 'blocked',
					stage: 'permission',
					binding,
					targetWorkflowId,
					isSupportingWorkflow: input.isSupportingWorkflow,
					remediation,
					errorCount: 1,
				});
				return {
					success: false,
					...sourceResponseBase(binding),
					workflowId: targetWorkflowId,
					errors: ['Action blocked by admin'],
					remediation,
				};
			}

			const canSkipUpdateHitl =
				targetWorkflowId !== undefined && canSkipWorkflowUpdateHitl(context, targetWorkflowId);

			if (
				targetWorkflowId &&
				!canSkipUpdateHitl &&
				context.permissions?.updateWorkflow !== 'always_allow'
			) {
				if (ctx.resumeData && !ctx.resumeData.approved) {
					const remediation = createRemediation({
						category: 'blocked',
						shouldEdit: false,
						reason: 'user_denied',
						guidance:
							'The user declined the save approval card — nothing was saved. Do not re-issue ' +
							'the same save unprompted: acknowledge the denial, tell the user what remains ' +
							'unsaved, and ask how they want to proceed.',
					});
					trackWorkflowSourceBuild(context, {
						result: 'denied',
						stage: 'hitl',
						binding,
						targetWorkflowId,
						isSupportingWorkflow: input.isSupportingWorkflow,
						remediation,
						errorCount: 1,
					});
					return {
						success: false,
						...sourceResponseBase(binding),
						workflowId: targetWorkflowId,
						denied: true,
						reason: 'User denied the action',
						errors: ['User denied the action'],
						remediation,
					};
				}
				if (!ctx.resumeData) {
					if (!ctx.suspend) {
						const remediation = createRemediation({
							category: 'blocked',
							shouldEdit: false,
							reason: 'approval_required',
							guidance: 'Workflow edit approval is required before saving this source file.',
						});
						trackWorkflowSourceBuild(context, {
							result: 'blocked',
							stage: 'hitl',
							binding,
							targetWorkflowId,
							isSupportingWorkflow: input.isSupportingWorkflow,
							remediation,
							errorCount: 1,
						});
						return {
							success: false,
							...sourceResponseBase(binding),
							workflowId: targetWorkflowId,
							errors: ['Workflow edit approval is required.'],
							remediation,
						};
					}
					const workflowName = await resolveWorkflowName(context, targetWorkflowId);
					trackWorkflowSourceBuild(context, {
						result: 'suspended',
						stage: 'hitl',
						binding,
						targetWorkflowId,
						isSupportingWorkflow: input.isSupportingWorkflow,
					});
					return await ctx.suspend({
						requestId: nanoid(),
						message: formatApprovalMessage(
							'Save the changes to this workflow',
							input.approvalSummary,
						),
						resourceName: workflowName,
						approvalDetails: { action: 'edit-workflow', summary: input.approvalSummary },
						severity: 'warning',
						workflowId: targetWorkflowId,
					});
				}
				// "Always allow" — persist so later edits of this workflow skip HITL.
				if (ctx.resumeData.approved && ctx.resumeData.scope === 'session') {
					await grantSessionWorkflowUpdate(context, targetWorkflowId);
				}
			}

			// Persist inline source first so the workspace file stays canonical for later repairs.
			// Blank source means "build the file as it is": OpenAI strict tool calls cannot
			// omit optional fields and send "" instead, which must not empty the file.
			const inlineSource = input.sourceCode?.trim() ? input.sourceCode : undefined;
			if (inlineSource !== undefined && context.workspace) {
				try {
					await writeWorkspaceFile(context.workspace, filePath, inlineSource, {
						logger: context.logger,
						resourceLabel: 'Workflow source file',
						abortSignal: ctx.abortSignal,
					});
				} catch (error) {
					const remediation = createCodeFixableRemediation({
						reason: 'workflow_source_write_failed',
						guidance:
							'The inline sourceCode could not be written to filePath. Write the file with workspace file tools, then run workflow_builder_build_workflow through call_tool again with the same filePath.',
					});
					trackWorkflowSourceBuild(context, {
						result: 'failure',
						stage: 'source_read',
						binding,
						targetWorkflowId,
						isSupportingWorkflow: input.isSupportingWorkflow,
						remediation,
						errorCount: 1,
					});
					return {
						success: false,
						...sourceResponseBase(binding),
						workflowId: targetWorkflowId,
						errors: [error instanceof Error ? error.message : String(error)],
						remediation,
					};
				}
			}

			let sourceCode: string;
			let sourceHash: string;
			try {
				({ source: sourceCode, sourceHash } = await readWorkflowSourceFile(
					context,
					filePath,
					ctx.abortSignal,
				));
			} catch (error) {
				const remediation = createCodeFixableRemediation({
					reason: 'workflow_source_read_failed',
					guidance:
						'The workflow source file could not be read. Write it with `workspace_write_file`, then run workflow_builder_build_workflow through call_tool again with the same filePath.',
				});
				trackWorkflowSourceBuild(context, {
					result: 'failure',
					stage: 'source_read',
					binding,
					targetWorkflowId,
					isSupportingWorkflow: input.isSupportingWorkflow,
					remediation,
					errorCount: 1,
				});
				return {
					success: false,
					...sourceResponseBase(binding),
					workflowId: targetWorkflowId,
					errors: [error instanceof Error ? error.message : String(error)],
					remediation,
				};
			}

			if (sourceHash !== binding.sourceHash) {
				binding = await saveWorkflowSourceFileBinding(context, { ...binding, sourceHash });
			}

			const { name } = input;
			const isSupportingWorkflow = input.isSupportingWorkflow === true;
			const buildContext = context.workflowBuildContext;
			const { isAuxiliarySupportingWorkflow, resolvedWorkItemId, resolvedTaskId } =
				resolveBuildIdentifiers({
					context,
					filePath,
					inputWorkItemId: input.workItemId,
					isSupportingWorkflow,
				});
			const workItemKey = getBuildFailureTrackingKey({
				workItemId: resolvedWorkItemId,
				workflowId: targetWorkflowId,
				workflowName: name,
				filePath,
				isAuxiliarySupportingWorkflow,
				buildContext,
				runId: context.runId,
			});
			// One-off intent is sticky per work item: a repair rebuild that omits the
			// flag must not silently flip the stored outcome back to the verify-first
			// flow (which would re-arm verification follow-ups mid-repair).
			let executionIntent = input.executionIntent;
			if (executionIntent === undefined) {
				try {
					executionIntent = (
						await buildContext?.workflowTaskService?.getBuildOutcome(resolvedWorkItemId)
					)?.executionIntent;
				} catch {
					// Best-effort: no prior outcome just means the default flow.
				}
			}
			const withEscalation = (
				errors: string[],
				options: { includeSdkLanguageGuidance?: boolean; trackingErrors?: string[] } = {},
			): string[] => {
				// Supplemental diagnostics can time out. Keep the original failure signature stable.
				const escalation = failureTracker.record(
					workItemKey,
					options.trackingErrors ?? errors,
					options,
				);
				return escalation ? [...errors, escalation] : errors;
			};

			let informational: ValidationWarning[] = [];

			// Snapshot of the previously saved workflow. It gives the engine of an edit, and it
			// tells nodes this build actually touched apart from pre-existing ones it round-tripped.
			let savedWorkflowSnapshot: WorkflowJSON | undefined;
			if (targetWorkflowId) {
				try {
					savedWorkflowSnapshot = await context.workflowService.getAsWorkflowJSON(targetWorkflowId);
				} catch {
					// Prior state unreadable — treat every node as changed (unscoped).
				}
			}

			// The engine for code without `settings.engineType`, so validation checks the
			// engine that runs the saved workflow.
			const fallbackEngine = resolveFallbackEngine({
				engineSetup: context.engineSetup,
				isEdit: targetWorkflowId !== undefined,
				savedWorkflow: savedWorkflowSnapshot,
			});
			const compileOptions = { engine: fallbackEngine.engine };

			let compiled = await compileWorkflowSource(
				context,
				filePath,
				sourceCode,
				ctx.abortSignal,
				compileOptions,
			);
			if (
				!compiled.success &&
				compiled.reason === 'workflow_source_build_failed' &&
				context.workspace
			) {
				// Recover missing-import errors server-side; persist so later edits see the fix.
				const recovery = autoImportMissingSdkSymbols(sourceCode, compiled.errors);
				if (recovery) {
					try {
						await writeWorkspaceFile(context.workspace, filePath, recovery.source, {
							logger: context.logger,
							resourceLabel: 'Workflow source file',
							abortSignal: ctx.abortSignal,
						});
						const retried = await compileWorkflowSource(
							context,
							filePath,
							recovery.source,
							ctx.abortSignal,
							compileOptions,
						);
						// The corrected source is on disk; keep reported errors/hash in sync with it.
						sourceCode = recovery.source;
						sourceHash = hashWorkflowSource(recovery.source);
						compiled = retried.success
							? {
									...retried,
									warnings: [
										...retried.warnings,
										{
											code: 'auto_imported_sdk_symbols',
											message: `Auto-added missing @n8n/workflow-sdk import(s): ${recovery.symbols.join(', ')}. Include them in future source.`,
											severity: 'informational',
										},
									],
								}
							: retried;
					} catch (error) {
						context.logger.debug('Auto-import recovery failed; returning original errors', {
							error: error instanceof Error ? error.message : String(error),
						});
					}
				}
			}
			if (!compiled.success) {
				const buildErrors =
					compiled.reason === 'workflow_source_build_failed'
						? await appendWorkflowSourceDiagnostics(
								context,
								filePath,
								compiled.errors,
								ctx.abortSignal,
							)
						: compiled.errors;
				const errors = compiled.editable
					? withEscalation(buildErrors, { trackingErrors: compiled.errors })
					: buildErrors;
				const remediation = createSourceCompileRemediation({
					reason: compiled.reason,
					editable: compiled.editable,
				});
				binding = await markSourceBuildFailed(context, binding, sourceHash);
				await reportFailedWorkflowBuildOutcome(context, {
					targetWorkflowId,
					sourceFilePath: filePath,
					workItemId: resolvedWorkItemId,
					taskId: resolvedTaskId,
					remediation,
					errors,
					summary: compiled.summary,
					storeOnRunContext: !isAuxiliarySupportingWorkflow,
				});
				trackWorkflowSourceBuild(context, {
					result: remediation.category === 'blocked' ? 'blocked' : 'failure',
					stage: 'parse',
					binding,
					targetWorkflowId,
					isSupportingWorkflow,
					isAuxiliarySupportingWorkflow,
					remediation,
					errorCount: errors.length,
				});
				return {
					success: false,
					...sourceResponseBase(binding),
					workflowId: targetWorkflowId,
					workItemId: resolvedWorkItemId,
					errors,
					remediation,
				};
			}

			// Show the compiled workflow before validation, which can block the save
			// for several build attempts.
			await context.workflowDraftPublisher?.publish({
				filePath,
				workflowId: targetWorkflowId,
				// The save uses the name that the build passes, so the draft shows it too.
				workflow: name ? { ...compiled.workflow, name } : compiled.workflow,
			});

			const resolvedEngine = resolveTargetEngine(compiled.workflow, fallbackEngine);
			const targetEngine = shouldReportTargetEngine(context.engineSetup, resolvedEngine)
				? resolvedEngine
				: undefined;

			const partitionedWarnings = partitionWarnings(
				downgradeUnchangedNodeBlockers(compiled.warnings, compiled.workflow, savedWorkflowSnapshot),
			);
			informational = partitionedWarnings.informational;

			if (partitionedWarnings.blocking.length > 0) {
				return await handleValidationFailure({
					abortSignal: ctx.abortSignal,
					context,
					blocking: partitionedWarnings.blocking,
					informational,
					reason: 'workflow_source_validation_failed',
					guidance:
						'Edit the workspace source file using the validation diagnostics, then run workflow_builder_build_workflow through call_tool again with the same filePath.',
					summary: 'Workflow source failed validation.',
					binding,
					sourceHash,
					targetWorkflowId,
					filePath,
					resolvedWorkItemId,
					resolvedTaskId,
					isSupportingWorkflow,
					isAuxiliarySupportingWorkflow,
					withEscalation,
					targetEngine,
				});
			}

			const json = compiled.workflow;
			if (name) {
				json.name = name;
			} else if (!json.name && !targetWorkflowId) {
				const remediation = createCodeFixableRemediation({
					reason: 'workflow_name_missing',
					guidance:
						'Add a workflow name in the workspace source file or pass the name parameter, then run workflow_builder_build_workflow through call_tool again with the same filePath.',
				});
				binding = await markSourceBuildFailed(context, binding, sourceHash);
				await reportFailedWorkflowBuildOutcome(context, {
					targetWorkflowId,
					sourceFilePath: filePath,
					workItemId: resolvedWorkItemId,
					taskId: resolvedTaskId,
					remediation,
					errors: [
						'Workflow name is required for new workflows. Provide a name parameter or set it in the SDK code.',
					],
					summary: 'Workflow source is missing a workflow name.',
					storeOnRunContext: !isAuxiliarySupportingWorkflow,
				});
				trackWorkflowSourceBuild(context, {
					result: 'failure',
					stage: 'name',
					binding,
					targetWorkflowId,
					isSupportingWorkflow,
					isAuxiliarySupportingWorkflow,
					remediation,
					errorCount: 1,
				});
				return {
					success: false,
					...sourceResponseBase(binding),
					workflowId: targetWorkflowId,
					workItemId: resolvedWorkItemId,
					errors: [
						'Workflow name is required for new workflows. Provide a name parameter or set it in the SDK code.',
					],
					remediation,
					...(targetEngine ? { targetEngine } : {}),
				};
			}

			const credentialMap = await buildCredentialMap(context.credentialService);
			const setupSelections = await applyPendingSetupCredentialSelections(
				json,
				targetWorkflowId,
				context,
				credentialMap,
			);
			const setupPreferences =
				isSetupPanelEnabled(context) && binding.setupPreferences?.runId === context.runId
					? binding.setupPreferences
					: undefined;
			const selectedTypes = new Set(
				Object.values(setupSelections.resolvedCredentialsByNode)
					.flat()
					.map((credential) => credential.type),
			);
			// Keep a saved choice when the model repeats setup flags during a repair.
			const preferNewCredentialTypes = [
				...new Set([
					...(setupPreferences?.preferNewCredentialTypes ?? []),
					...(input.preferNewCredentials ?? []),
				]),
			].filter(
				(type) =>
					!selectedTypes.has(type) && !setupPreferences?.satisfiedCredentialTypes.includes(type),
			);
			// Credential resolution can attach credentials on its own. The unchanged-node
			// check reads the credentials that the builder wrote.
			const authoredWorkflow = structuredClone(json);
			const mockResult = await resolveCredentials(
				json,
				targetWorkflowId,
				context,
				credentialMap,
				[...preferNewCredentialTypes, ...setupSelections.unavailableCredentialTypes],
				setupSelections.resolvedCredentialsByNode,
				compiled.newCredentialNames,
			);
			for (const [nodeName, selections] of Object.entries(
				setupSelections.resolvedCredentialsByNode,
			)) {
				mockResult.resolvedCredentialsByNode[nodeName] = [
					...(mockResult.resolvedCredentialsByNode[nodeName] ?? []).filter(
						(credential) => !selections.some((selection) => selection.type === credential.type),
					),
					...selections,
				];
			}

			// Deterministic backstop for a builder that never checked credentials:
			// a chat-model node for a provider the user has no credential for gets
			// flagged with the LLM credentials they do have. Nodes the resolver
			// covered with n8n credits are exempt — they run as built.
			const chatModelWarnings: ValidationWarning[] = [];
			for (const message of buildChatModelProviderMismatchWarnings(
				(json.nodes ?? []).filter((node) => !node.disabled),
				[...credentialMap.values()].flat(),
				mockResult.resolvedCredentialsByNode,
			)) {
				informational.push({
					code: 'chat_model_provider_mismatch',
					message,
					severity: 'informational',
				});
			}

			for (const node of json.nodes ?? []) {
				chatModelWarnings.push(...(await computeChatModelValidationWarnings(context, node)));
			}

			const downgradedChatModelWarnings = downgradeUnchangedNodeBlockers(
				chatModelWarnings,
				json,
				savedWorkflowSnapshot,
				authoredWorkflow,
			);
			for (const nodeName of restoreAutoAttachedCredentials({
				workflow: json,
				authoredWorkflow,
				savedWorkflow: savedWorkflowSnapshot,
				findings: chatModelWarnings,
				downgraded: downgradedChatModelWarnings,
			})) {
				delete mockResult.resolvedCredentialsByNode[nodeName];
			}
			const partitionedChatModelWarnings = partitionWarnings(downgradedChatModelWarnings);
			informational.push(...partitionedChatModelWarnings.informational);

			if (partitionedChatModelWarnings.blocking.length > 0) {
				return await handleValidationFailure({
					abortSignal: ctx.abortSignal,
					context,
					blocking: partitionedChatModelWarnings.blocking,
					informational,
					reason: 'chat_model_validation_failed',
					guidance:
						'Fix the chat-model configuration by running get_node_parameter_options through call_tool to pick a model the connected credential supports, then run workflow_builder_build_workflow through call_tool again.',
					summary: 'Workflow uses a chat model or parameter the connected credential cannot run.',
					binding,
					sourceHash,
					targetWorkflowId,
					filePath,
					resolvedWorkItemId,
					resolvedTaskId,
					isSupportingWorkflow,
					isAuxiliarySupportingWorkflow,
					withEscalation,
					targetEngine,
				});
			}

			await stripStaleCredentialsFromWorkflow(context, json);

			try {
				const { groupCountBeforeDrop, droppedGroupCount, droppedGroupWarnings } =
					await prepareWorkflowForSave(json, targetWorkflowId, context);
				informational.push(...droppedGroupWarnings);

				const topLevel = summarizeWorkflowTopLevelItems(json);
				const grouping: GroupingOutcome = {
					topLevelItemCount: topLevel.total,
					ceiling: topLevel.ceiling,
					groupCount: topLevel.groupCount,
					droppedGroupCount,
					decision: resolveGroupingDecision({
						groupCount: groupCountBeforeDrop,
						overCeiling: topLevel.overCeiling,
						groupingDecision,
					}),
					...(groupingReason ? { reason: groupingReason } : {}),
				};

				// The check applies to canvases this run is responsible for: a new
				// workflow, a rebuild of one it created, or an edit that pushed a small
				// workflow over the ceiling. A small edit to a wide user workflow only warns.
				const snapshotWasUnderCeiling =
					savedWorkflowSnapshot !== undefined &&
					!summarizeWorkflowTopLevelItems(savedWorkflowSnapshot).overCeiling;

				// agentExceededCeiling is true when the agent's build made the canvas exceed TOP_LEVEL_ITEM_CEILING boxes;
				// false when the user's workflow already exceeded it. It gates only the "no groups" refusal.
				const agentExceededCeiling =
					!targetWorkflowId ||
					context.aiCreatedWorkflowIds?.has(targetWorkflowId) === true ||
					snapshotWasUnderCeiling;

				const refusalReason = groupingDecisionBlocker({
					summary: topLevel,
					declaredGroupCount: groupCountBeforeDrop,
					droppedGroupWarnings,
					groupingDecision,
				});

				// The one reason to refuse this build because of grouping, or undefined when the canvas is fine.
				// A dropped group is the agent's own declaration, so it is refused on any canvas. "No groups"
				// is refused only when the agent made the canvas exceed the ceiling; on the user's
				// pre-existing layout it stays a warning.
				const blocker =
					agentExceededCeiling || refusalReason?.code === GROUP_DROPPED_OVER_CEILING_CODE
						? refusalReason
						: undefined;

				if (blocker) {
					const groupWasDropped = blocker.code === GROUP_DROPPED_OVER_CEILING_CODE;

					const reason = groupWasDropped
						? 'workflow_group_dropped_over_ceiling'
						: 'workflow_grouping_decision_missing';

					const guidance =
						'Edit the workspace source file so the stages form valid node groups, then run workflow_builder_build_workflow through call_tool again with the same filePath. ' +
						(groupWasDropped
							? 'Fix the boundary each dropped-group message names; the opt-out does not apply here.'
							: "If no valid group can hold the remaining nodes, call it again with groupingDecision: 'not_warranted' and a groupingReason.");

					// The dropped-group error already carries each drop reason, so the matching
					// warnings would only repeat it.
					const informationalWithoutDrops = groupWasDropped
						? informational.filter((warning) => warning.code !== NODE_GROUP_DROPPED_CODE)
						: informational;

					return await handleValidationFailure({
						abortSignal: ctx.abortSignal,
						context,
						blocking: [blocker],
						informational: informationalWithoutDrops,
						reason,
						guidance,
						summary:
							'Workflow build stopped: the canvas is over the top-level ceiling and the node groups do not cover it.',
						binding,
						sourceHash,
						targetWorkflowId,
						filePath,
						resolvedWorkItemId,
						resolvedTaskId,
						isSupportingWorkflow,
						isAuxiliarySupportingWorkflow,
						withEscalation,
						stage: 'grouping',
						grouping,
						targetEngine,
					});
				}

				const codeSecretBlocking = await detectCodeNodeSecrets({
					workflow: json,
					savedWorkflow: savedWorkflowSnapshot,
					model: context.modelId,
					utilityModel: context.utilityModelId,
					modelFetch: context.modelFetch,
					onHelperUsage: context.onHelperUsage,
					abortSignal: ctx.abortSignal,
					logger: context.logger,
				});
				if (codeSecretBlocking.length > 0) {
					return await handleValidationFailure({
						abortSignal: ctx.abortSignal,
						context,
						blocking: codeSecretBlocking,
						informational,
						reason: 'workflow_source_validation_failed',
						guidance:
							'Edit the workspace source file using the validation diagnostics, then run workflow_builder_build_workflow through call_tool again with the same filePath.',
						summary: 'Workflow source failed validation.',
						binding,
						sourceHash,
						targetWorkflowId,
						filePath,
						resolvedWorkItemId,
						resolvedTaskId,
						isSupportingWorkflow,
						isAuxiliarySupportingWorkflow,
						withEscalation,
						targetEngine,
					});
				}

				const overCeiling = topLevelItemsWarning(json, topLevel);
				if (overCeiling) {
					const accepted = groupingDecision === 'not_warranted' && groupingReason;
					informational.push(
						accepted
							? { ...overCeiling, message: `${overCeiling.message} (accepted: ${groupingReason})` }
							: overCeiling,
					);
				}

				if (await hasLostAllSavedNodeIds(json, targetWorkflowId, context)) {
					context.logger.debug('Build kept none of the saved node ids', {
						workflowId: targetWorkflowId,
					});
					informational.push({
						code: 'node_ids_not_preserved',
						message:
							"None of this workflow's saved node IDs were kept, so every node is recorded as " +
							"deleted and re-added. Keep each node's `id` from get-as-code verbatim when " +
							'editing, and omit `id` only for nodes you add.',
						severity: 'informational',
					});
				}

				// Runs after the save preparation, so a webhookId that it restores is not reported.
				const settingsWarning =
					savedWorkflowSnapshot &&
					nodeSettingsChangedWarning(findChangedNodeSettings(json, savedWorkflowSnapshot));
				if (settingsWarning) informational.push(settingsWarning);

				const hasMockedCredentialNodes = mockResult.mockedNodeNames.length > 0;
				const hasResolvedCredentials = Object.keys(mockResult.resolvedCredentialsByNode).length > 0;
				// Reported by the resolver rather than inferred from the mocked types, so a
				// slot the source omitted entirely — held by the required-type pass, which
				// mocks nothing — still carries the request into the setup call.
				const heldForNewCredentialTypes = mockResult.heldForNewCredentialTypes;
				const referencedWorkflowIds = getReferencedWorkflowIds(json);
				const triggerNodes = (json.nodes ?? [])
					.filter((n) => !n.disabled && isTriggerNodeType(n.type))
					.map((n) => ({ nodeName: n.name, nodeType: n.type }))
					.filter(
						(t): t is { nodeName: string; nodeType: string } =>
							Boolean(t.nodeName) && Boolean(t.nodeType),
					);
				// Setup routing is scoped to nodes this work item's builds actually
				// changed: pre-existing nodes the build merely round-tripped must not
				// route the user into setup for an unrelated edit. Earlier builds of the
				// same work item (or the same run) stay in scope, so a fix that leaves a
				// new node alone keeps its pending setup. Undefined = unscoped (workflow
				// created by this work item, or prior state unreadable).
				const runId = buildContext?.runId ?? context.runId;
				// The file path is the fallback work item id. It stays the same across
				// work items, so only the run can match then.
				const scopeWorkItemId = resolvedWorkItemId === filePath ? undefined : resolvedWorkItemId;
				const priorScope = binding.setupScope;
				const sameWork =
					(scopeWorkItemId !== undefined && priorScope?.workItemId === scopeWorkItemId) ||
					(runId !== undefined && priorScope?.runId === runId);
				const buildChanges = savedWorkflowSnapshot
					? computeChangedNodeNames(json, savedWorkflowSnapshot)
					: undefined;
				const changedNodeNames = !sameWork
					? buildChanges
					: priorScope?.nodeNames && buildChanges
						? [...new Set([...priorScope.nodeNames, ...buildChanges])]
						: undefined;
				const isInSetupScope = (nodeName: string | undefined) =>
					changedNodeNames === undefined ||
					(nodeName !== undefined && changedNodeNames.includes(nodeName));
				const hasPlaceholders = (json.nodes ?? []).some(
					(n) => isInSetupScope(n.name) && hasPlaceholderDeep(n.parameters),
				);
				const createSuccessResponse = async (
					saved: {
						id: string;
						versionId: string;
						/** Published version, null while the workflow is unpublished. */
						activeVersionId: string | null;
						checksum?: string;
						folder?: WorkflowFolderRef;
					},
					operation: 'create' | 'update',
				) => {
					await markSetupCredentialSelectionsApplied(context, setupSelections.consumedSelections);
					// The setup panel lists bound slots too (rendered as done), so its
					// snapshot needs the settled requests the routing below must not see.
					const setupItemsEmitter = isSetupPanelEnabled(context)
						? context.setupItemsEmitter
						: undefined;
					const analyzedRequests = await analyzeWorkflow(context, saved.id, undefined, {
						...(preferNewCredentialTypes.length > 0 ? { preferNewCredentialTypes } : {}),
						...(setupItemsEmitter ? { includeSettled: true } : {}),
					});
					const setupRequests = analyzedRequests.filter((request) => !!request.needsAction);
					if (setupItemsEmitter) {
						// Every saved iteration re-announces the checklist; the emitter
						// drops unchanged snapshots. Best-effort: never fails a build.
						await recordWorkflowSetupState(context, saved.id, analyzedRequests);
					}
					// Two independent filters over the same list: `isInSetupScope` drops nodes this
					// build never touched, the skip partition drops cards the user declined. A node
					// only re-arms the setup follow-up when it survives both.
					const { pending: pendingSetupRequests, skippedByUser: skippedSetupRequests } =
						partitionSkippedSetupRequests(
							setupRequests,
							saved.id,
							getSkippedSetupSubjects(context),
						);
					const needsSetupInScope = (request: (typeof setupRequests)[number]) =>
						request.needsAction === true && isInSetupScope(request.node.name);
					const workflowNeedsSetup = pendingSetupRequests.some(needsSetupInScope);
					// Only the user's skip explains the silence — an out-of-scope node is not
					// something they declined, and has its own reporting on the setup path.
					const onlySkippedSetupRemains =
						!workflowNeedsSetup && skippedSetupRequests.some(needsSetupInScope);
					const { nodeSimulationPlan, simulationFixtures, waitGateScripts } =
						await planVerificationSimulation({
							workflow: json,
							mockedNodeNames: mockResult.mockedNodeNames,
							declaredOutputFixtures: compiled.declaredOutputFixtures,
							workflowId: saved.id,
							outputSchemaLookup: context.outputSchemaLookup,
							model: context.modelId,
							utilityModel: context.utilityModelId,
							modelFetch: context.modelFetch,
							onHelperUsage: context.onHelperUsage,
							logger: context.logger,
						});
					trackWaitGateVerificationPlan(context, {
						haltedGateCount: (nodeSimulationPlan ?? []).filter((verdict) => verdict.haltBranch)
							.length,
						scriptedGateCount: waitGateScripts?.length ?? 0,
						savedWorkflowId: saved.id,
					});
					const workflowName = json.name || 'workflow';
					const summary = `${operation === 'update' ? 'Updated' : 'Created'} ${isSupportingWorkflow ? 'supporting ' : ''}workflow "${workflowName}" (${saved.id}).`;
					binding = await saveWorkflowSourceFileBinding(context, {
						...binding,
						workflowId: saved.id,
						workflowVersionId: saved.versionId,
						...(saved.checksum ? { workflowChecksum: saved.checksum } : {}),
						sourceHash,
						setupPending: undefined,
						setupScope: { workItemId: scopeWorkItemId, runId, nodeNames: changedNodeNames },
						...(setupPreferences
							? {
									setupPreferences: {
										...setupPreferences,
										preferNewCredentialTypes,
										satisfiedCredentialTypes: [
											...new Set([...setupPreferences.satisfiedCredentialTypes, ...selectedTypes]),
										],
									},
								}
							: {}),
					});
					// Trace-only compiled-JSON event for eval seed reconstruction — never part
					// of the tool result, so it never enters the agent's context.
					try {
						const payload = { workflowId: saved.id, sourceHash, workflow: json };
						const withinSizeGate =
							JSON.stringify(payload).length <= MAX_COMPILED_WORKFLOW_TRACE_CHARS;
						const emittedVia = await emitTraceOnlyChildRun(
							context.tracing,
							{
								name: COMPILED_WORKFLOW_TRACE_RUN_NAME,
								// 'chain' like other bookkeeping spans (HITL) — a tool-typed run
								// reads as a real agent tool call in trace UIs.
								runType: 'chain',
								canonicalName: `instance-ai.${COMPILED_WORKFLOW_TRACE_RUN_NAME}`,
								tags: [COMPILED_WORKFLOW_TRACE_RUN_NAME],
								metadata: { workflow_id: saved.id, source_hash: sourceHash },
							},
							withinSizeGate
								? { outputs: payload, rawOutputs: true }
								: { outputs: { workflowId: saved.id, sourceHash, truncated: true } },
						);
						context.logger.debug(
							`[workflow_builder_build_workflow] compiled-workflow trace event: ${emittedVia}${withinSizeGate ? '' : ' (payload over size gate, emitted truncated marker)'}`,
						);
					} catch (error) {
						// Best-effort: tracing must never break a build.
						context.logger.debug(
							`[workflow_builder_build_workflow] compiled-workflow trace event failed: ${error instanceof Error ? error.message : String(error)}`,
						);
					}
					const outcome = withDeterministicRouting({
						workItemId: resolvedWorkItemId,
						...(runId ? { runId } : {}),
						taskId: resolvedTaskId,
						workflowId: saved.id,
						sourceFilePath: filePath,
						submitted: true,
						triggerType: 'manual_or_testable',
						triggerNodes,
						needsUserInput: false,
						mockedNodeNames: hasMockedCredentialNodes ? mockResult.mockedNodeNames : undefined,
						mockedCredentialTypes: hasMockedCredentialNodes
							? mockResult.mockedCredentialTypes
							: undefined,
						mockedCredentialsByNode: hasMockedCredentialNodes
							? mockResult.mockedCredentialsByNode
							: undefined,
						resolvedCredentialsByNode: hasResolvedCredentials
							? mockResult.resolvedCredentialsByNode
							: undefined,
						workflowNeedsSetup,
						onlySkippedSetupRemains,
						nodeSimulationPlan,
						simulationFixtures,
						waitGateScripts,
						verificationProgress:
							triggerNodes.length > 1 && executionIntent !== 'one-off' ? {} : undefined,
						supportingWorkflowIds:
							referencedWorkflowIds.length > 0 ? referencedWorkflowIds : undefined,
						hasUnresolvedPlaceholders: hasPlaceholders || undefined,
						changedNodeNames,
						executionIntent,
						grouping,
						summary,
					});
					const postBuildFlow = directPostBuildFlowHandoff(isAuxiliarySupportingWorkflow, outcome);

					await promoteMainWorkflow(context, saved.id);
					await reportWorkflowBuildOutcome(context, outcome, {
						storeOnRunContext: !isAuxiliarySupportingWorkflow,
					});

					failureTracker.clear(workItemKey);
					await context.onArtifactChanged?.({
						type: 'workflow',
						id: saved.id,
						...(json.name ? { name: json.name } : {}),
					});

					trackWorkflowSourceBuild(context, {
						result: 'success',
						stage: 'save',
						binding,
						targetWorkflowId,
						savedWorkflowId: saved.id,
						saveOperation: operation,
						isSupportingWorkflow,
						isAuxiliarySupportingWorkflow,
						warningCount: informational.length,
						droppedGroupCount,
						...(grouping
							? {
									topLevelItemCount: grouping.topLevelItemCount,
									groupCount: grouping.groupCount,
									groupingDecision: grouping.decision,
									groupingReasonProvided: grouping.reason !== undefined,
								}
							: {}),
					});

					return {
						success: true,
						...sourceResponseBase(binding),
						...describeSavedPublishState(saved),
						workflowId: saved.id,
						workflowName: json.name || undefined,
						workItemId: resolvedWorkItemId,
						...(saved.folder ? { folder: saved.folder } : {}),
						isSupportingWorkflow: isSupportingWorkflow || undefined,
						triggerNodes,
						verificationReadiness: outcome.verificationReadiness,
						executionIntent: outcome.executionIntent,
						setupRequirement: outcome.setupRequirement,
						...(postBuildFlow ? { postBuildFlow } : {}),
						mockedNodeNames: hasMockedCredentialNodes ? mockResult.mockedNodeNames : undefined,
						mockedCredentialTypes: hasMockedCredentialNodes
							? mockResult.mockedCredentialTypes
							: undefined,
						mockedCredentialsByNode: hasMockedCredentialNodes
							? mockResult.mockedCredentialsByNode
							: undefined,
						resolvedCredentialsByNode: hasResolvedCredentials
							? mockResult.resolvedCredentialsByNode
							: undefined,
						credentialResolutionNote: buildCredentialResolutionNote(
							mockResult.resolvedCredentialsByNode,
							heldForNewCredentialTypes,
							{
								n8nCreditsDepleted: await isN8nCreditsWalletDepleted(
									context,
									mockResult.resolvedCredentialsByNode,
								),
								gatewayRejectionsByNode: mockResult.gatewayRejectionsByNode,
							},
						),
						referencedWorkflowIds:
							referencedWorkflowIds.length > 0 ? referencedWorkflowIds : undefined,
						hasUnresolvedPlaceholders: hasPlaceholders || undefined,
						grouping,
						...(targetEngine ? { targetEngine } : {}),
						warnings: combineWarnings(informational.map((w) => formatWarning(w.code, w.message))),
					};
				};

				throwIfAborted(ctx.abortSignal);

				if (targetWorkflowId) {
					const updateOptions = binding.workflowChecksum
						? { expectedChecksum: binding.workflowChecksum }
						: undefined;
					const updated = await context.workflowService.updateFromWorkflowJSON(
						targetWorkflowId,
						json,
						updateOptions,
					);
					return await createSuccessResponse(updated, binding.setupPending ? 'create' : 'update');
				}

				const created = await context.workflowService.createFromWorkflowJSON(json, {
					markAsAiTemporary: true,
					...(folderPath !== undefined ? { folderPath } : {}),
				});
				await recordSessionOwnedWorkflow(context, created.id);
				return await createSuccessResponse(created, 'create');
			} catch (error) {
				if (isAbortError(error)) throw error;
				if (ctx.abortSignal?.aborted) throw createAbortError(ctx.abortSignal.reason);
				const message = error instanceof Error ? error.message : 'Unknown error';

				if (error instanceof FolderResolutionError) {
					// Nothing was written. The source is fine, so the binding is left as is:
					// the fix is a corrected `folderPath` or a question to the user, not an edit.
					const failureText = formatFolderPlacementFailure(error.folderResolution);
					const remediation = createRemediation({
						category: 'blocked',
						shouldEdit: false,
						reason: `folder_${error.folderResolution.reason.replace(/-/g, '_')}`,
						guidance: failureText,
					});
					trackWorkflowSourceBuild(context, {
						result: 'failure',
						stage: 'folder',
						binding,
						targetWorkflowId,
						saveOperation: 'create',
						isSupportingWorkflow,
						isAuxiliarySupportingWorkflow,
						remediation,
						errorCount: 1,
					});
					return {
						success: false,
						...sourceResponseBase(binding),
						workflowName: json.name || undefined,
						workItemId: resolvedWorkItemId,
						errors: [failureText],
						remediation,
						...(targetEngine ? { targetEngine } : {}),
					};
				}

				if (error instanceof WorkflowSaveConflictError) {
					const remediation = createWorkflowModifiedExternallyRemediation();
					binding = await markSourceBuildFailed(context, binding, sourceHash);
					await reportFailedWorkflowBuildOutcome(context, {
						targetWorkflowId,
						sourceFilePath: filePath,
						workItemId: resolvedWorkItemId,
						taskId: resolvedTaskId,
						remediation,
						errors: [message],
						summary: 'Workflow save conflict — the workflow changed outside this conversation.',
						storeOnRunContext: !isAuxiliarySupportingWorkflow,
					});
					trackWorkflowSourceBuild(context, {
						result: 'failure',
						stage: 'conflict',
						binding,
						targetWorkflowId,
						saveOperation: 'update',
						isSupportingWorkflow,
						isAuxiliarySupportingWorkflow,
						remediation,
						errorCount: 1,
					});
					return {
						success: false,
						...sourceResponseBase(binding),
						workflowId: targetWorkflowId,
						workflowName: json.name || undefined,
						workItemId: resolvedWorkItemId,
						errors: [message],
						remediation,
						...(targetEngine ? { targetEngine } : {}),
					};
				}

				const remediation = createSaveFailureRemediation(error, Boolean(binding.workflowId));
				binding = await markSourceBuildFailed(context, binding, sourceHash);
				await reportFailedWorkflowBuildOutcome(context, {
					targetWorkflowId,
					sourceFilePath: filePath,
					workItemId: resolvedWorkItemId,
					taskId: resolvedTaskId,
					remediation,
					errors: [`Workflow save failed: ${message}`],
					summary: 'Workflow source parsed but did not save.',
					storeOnRunContext: !isAuxiliarySupportingWorkflow,
				});
				trackWorkflowSourceBuild(context, {
					result: remediation.category === 'blocked' ? 'blocked' : 'failure',
					stage: 'save',
					binding,
					targetWorkflowId,
					saveOperation: targetWorkflowId ? 'update' : 'create',
					isSupportingWorkflow,
					isAuxiliarySupportingWorkflow,
					remediation,
					errorCount: 1,
				});
				return {
					success: false,
					...sourceResponseBase(binding),
					workflowId: targetWorkflowId,
					workflowName: json.name || undefined,
					workItemId: resolvedWorkItemId,
					errors: [`Workflow save failed: ${message}`],
					remediation,
					...(targetEngine ? { targetEngine } : {}),
				};
			}
		})
		.build();
}
