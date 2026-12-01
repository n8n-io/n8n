import type { WorkflowSuggestionBaseline, WorkflowSuggestionSnapshot } from '@n8n/api-types';
import { BadRequestError } from '@n8n/errors';
import {
	buildCredentialMap,
	compileWorkflowSource,
	computeChangedNodeNames,
	computeChatModelValidationWarnings,
	downgradeUnchangedNodeBlockers,
	partitionWarnings,
	prepareWorkflowForSave,
	readWorkspaceFile,
	resolveCredentials,
	restoreAutoAttachedCredentials,
	stripStaleCredentialsFromWorkflow,
	type CredentialResolutionResult,
	type InstanceAiContext,
	type ValidationWarning,
} from '@n8n/instance-ai';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { hasPlaceholderDeep } from '@n8n/utils/placeholder';
import type { WorkflowJSON } from '@n8n/workflow-sdk';
import isEqual from 'lodash/isEqual';
import { INodeSchema } from 'n8n-workflow';

import { validateWorkflowStructure } from '@/workflow-helpers';

import { toWorkflowJSON } from '../workflow-json';

type CandidateWorkflowInput = {
	baseline: WorkflowSuggestionBaseline;
	context: InstanceAiContext;
	filePath: string;
	abortSignal?: AbortSignal;
};

export type CandidateWorkflowResult =
	| {
			success: true;
			workflow: WorkflowSuggestionSnapshot;
			warnings: ValidationWarning[];
			credentialResolution: CredentialResolutionResult;
			declaredOutputFixtures?: WorkflowJSON['pinData'];
	  }
	| { success: false; reason: string; errors: string[] };

/** Compile each call from the workspace. Verification never saves or publishes this workflow. */
export async function compileCandidateWorkflow({
	baseline,
	context,
	filePath,
	abortSignal,
}: CandidateWorkflowInput): Promise<CandidateWorkflowResult> {
	abortSignal?.throwIfAborted();

	if (context.allowSendingParameterValues === false) {
		return {
			success: false,
			reason: 'parameter_sharing_disabled',
			errors: ['Candidate verification requires parameter sharing to be enabled.'],
		};
	}

	if (!context.workspace) {
		return {
			success: false,
			reason: 'workspace_unavailable',
			errors: ['The workspace is unavailable.'],
		};
	}

	const source = await readWorkspaceFile(context.workspace, filePath, {
		logger: context.logger,
		abortSignal,
	});
	abortSignal?.throwIfAborted();

	if (source === null) {
		return {
			success: false,
			reason: 'candidate_not_found',
			errors: ['The candidate file was not found in this workspace.'],
		};
	}

	try {
		const original = toWorkflowJSON({ ...baseline.original, id: baseline.workflowId });
		// The candidate keeps the baseline settings, so it runs on the engine of the baseline
		// whatever the code sets. Validate for that engine.
		const engine = original.settings?.engineType === 'v2' ? 'v2' : 'v1';
		const compiled = await compileWorkflowSource(context, filePath, source, abortSignal, {
			engine,
		});
		if (!compiled.success) return compiled;
		const codeEngine = compiled.workflow.settings?.engineType;
		if (codeEngine !== undefined && codeEngine !== engine) {
			return {
				success: false,
				reason: 'candidate_engine_changed',
				errors: [
					`A repair cannot change the workflow engine. Set \`engineType: '${engine}'\` in the workflow settings, or remove \`engineType\`.`,
				],
			};
		}
		if (compiled.workflow.id !== baseline.workflowId) {
			return {
				success: false,
				reason: 'candidate_workflow_mismatch',
				errors: [
					`The file does not declare workflow ${baseline.workflowId}. ` +
						'Verify the file that get_workflow_as_code returned for this workflow.',
				],
			};
		}

		const warnings = downgradeUnchangedNodeBlockers(compiled.warnings, compiled.workflow, original);
		const { blocking } = partitionWarnings(warnings);
		if (blocking.length > 0) {
			return {
				success: false,
				reason: 'candidate_invalid',
				errors: blocking.map(({ message }) => message),
			};
		}

		// Builder helpers must read the captured baseline, not a newer saved version.
		const preparationContext: InstanceAiContext = {
			...context,
			workflowService: {
				...context.workflowService,
				getAsWorkflowJSON: async () => structuredClone(original),
			},
		};

		// The unchanged-node check reads the credentials that the candidate wrote.
		const authoredWorkflow = structuredClone(compiled.workflow);
		const credentialResolution = await resolveCredentials(
			compiled.workflow,
			baseline.workflowId,
			preparationContext,
			await buildCredentialMap(context.credentialService),
		);
		// Save preparation changes parameters, so keep the state right after resolution.
		const resolvedWorkflow = structuredClone(compiled.workflow);
		await prepareWorkflowForSave(compiled.workflow, baseline.workflowId, preparationContext);
		const modelWarnings: ValidationWarning[] = [];
		for (const node of compiled.workflow.nodes) {
			modelWarnings.push(...(await computeChatModelValidationWarnings(context, node)));
		}
		const downgradedModelWarnings = downgradeUnchangedNodeBlockers(
			modelWarnings,
			compiled.workflow,
			original,
			authoredWorkflow,
		);
		for (const nodeName of restoreAutoAttachedCredentials({
			workflow: compiled.workflow,
			authoredWorkflow,
			resolvedWorkflow,
			savedWorkflow: original,
			findings: modelWarnings,
			downgraded: downgradedModelWarnings,
		})) {
			delete credentialResolution.resolvedCredentialsByNode[nodeName];
		}
		warnings.push(...downgradedModelWarnings);
		const { blocking: modelErrors } = partitionWarnings(warnings);
		if (modelErrors.length > 0) {
			return {
				success: false,
				reason: 'chat_model_validation_failed',
				errors: modelErrors.map(({ message }) => message),
			};
		}
		await stripStaleCredentialsFromWorkflow(preparationContext, compiled.workflow);

		const changedNodes = new Set(computeChangedNodeNames(compiled.workflow, original));
		for (const node of compiled.workflow.nodes) {
			if (!node.name || node.disabled || !changedNodes.has(node.name)) continue;
			if (hasPlaceholderDeep(node.parameters)) {
				warnings.push({
					code: 'unresolved_placeholders',
					message: `Fill in the placeholder values in "${node.name}" before using this repair.`,
					nodeName: node.name,
					severity: 'informational',
				});
			}
		}

		const { toEngineConnections } = await import('@n8n/workflow-sdk');
		const connections = toEngineConnections(compiled.workflow.connections);
		if (!isEqual(connections, compiled.workflow.connections)) {
			throw new BadRequestError('The candidate contains unsupported connection types.');
		}

		const workflow: WorkflowSuggestionSnapshot = {
			...structuredClone(baseline.original),
			nodes: compiled.workflow.nodes.map((node) => INodeSchema.parse(node)),
			connections,
		};
		validateWorkflowStructure(workflow);

		return {
			success: true,
			workflow,
			warnings,
			credentialResolution,
			declaredOutputFixtures: compiled.declaredOutputFixtures,
		};
	} catch (error) {
		abortSignal?.throwIfAborted();

		return { success: false, reason: 'candidate_invalid', errors: [getErrorMessage(error)] };
	}
}
