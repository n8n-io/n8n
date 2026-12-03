import {
	instanceAiWorkflowEditPreviewSchema,
	type InstanceAiWorkflowEditPreview,
} from '@n8n/api-types';

import { prepareWorkflowForSave } from './prepare-workflow-for-save';
import { buildCredentialMap, resolveCredentials } from './resolve-credentials';
import { stripStaleCredentialsFromWorkflow } from './setup-workflow.service';
import { readWorkflowSourceFile } from './workflow-file-bindings';
import { compileWorkflowSource } from './workflow-source-compiler';
import type { InstanceAiContext } from '../../types';
import { writeWorkspaceFile } from '../../workspace/workspace-files';

/** Over this serialized length the preview is left out, so the approval event stays small. */
const MAX_WORKFLOW_EDIT_PREVIEW_CHARS = 512_000;

interface WorkflowEditPreviewInput {
	context: InstanceAiContext;
	filePath: string;
	workflowId: string;
	/** The `name` input of the build call. It overrides the name in the source. */
	name?: string;
	/** The `sourceCode` input of the build call. The tool writes it to `filePath` before it builds. */
	inlineSource?: string;
	abortSignal?: AbortSignal;
}

/**
 * Computes the workflow that an approved edit would save, so the user can review
 * it before approving. Runs the build steps that come before the save, on a copy.
 * It saves nothing in n8n. Returns `undefined` when the preview is not available:
 * the approval card then works without it.
 */
export async function buildWorkflowEditPreview({
	context,
	filePath,
	workflowId,
	name,
	inlineSource,
	abortSignal,
}: WorkflowEditPreviewInput): Promise<InstanceAiWorkflowEditPreview | undefined> {
	try {
		// The compiler reads the file from the workspace, so inline source must be on disk first.
		if (inlineSource !== undefined && context.workspace) {
			await writeWorkspaceFile(context.workspace, filePath, inlineSource, {
				logger: context.logger,
				resourceLabel: 'Workflow source file',
				abortSignal,
			});
		}

		const { source } = await readWorkflowSourceFile(context, filePath, abortSignal);
		const compiled = await compileWorkflowSource(context, filePath, source, abortSignal);
		if (!compiled.success) return undefined;

		const json = compiled.workflow;
		if (name) json.name = name;

		const credentialMap = await buildCredentialMap(context.credentialService);
		await resolveCredentials(json, workflowId, context, credentialMap);
		await stripStaleCredentialsFromWorkflow(context, json);
		await prepareWorkflowForSave(json, workflowId, context);

		const serialized = JSON.stringify({
			name: json.name,
			nodes: json.nodes,
			connections: json.connections,
			nodeGroups: json.nodeGroups,
		});
		if (serialized.length > MAX_WORKFLOW_EDIT_PREVIEW_CHARS) return undefined;

		const parsed = instanceAiWorkflowEditPreviewSchema.safeParse(JSON.parse(serialized));
		return parsed.success ? parsed.data : undefined;
	} catch (error) {
		context.logger.debug('Workflow edit preview unavailable', {
			error: error instanceof Error ? error.message : String(error),
		});
		return undefined;
	}
}
