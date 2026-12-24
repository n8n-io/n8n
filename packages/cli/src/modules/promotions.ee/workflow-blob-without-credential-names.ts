import { jsonParse, type INode } from 'n8n-workflow';

import { visitWorkflowCredentials } from '@/modules/n8n-packages/entities/credential/workflow-credential-references';
import { gitBlobSha } from '@/modules/n8n-packages/io/hashing-package-writer';
import { PACKAGE_ENTITY_LAYOUT } from '@/modules/n8n-packages/io/manifest-entry';

const WORKFLOW_FILE_SUFFIX = `/${PACKAGE_ENTITY_LAYOUT.workflows.fileName}`;

export function isWorkflowFile(path: string): boolean {
	return path.endsWith(WORKFLOW_FILE_SUFFIX);
}

/**
 * The SHA of a workflow file without the credential names in its nodes, inline sub-workflows
 * included. The Apply preview compares workflows by this SHA. On save, each instance writes its
 * own current credential name into the nodes, so the names on the two sides can differ although
 * Apply would not change the workflow. A file that is not valid JSON keeps its Git blob SHA.
 */
export function blobShaWithoutCredentialNames(content: string | Buffer): string {
	let workflow: { nodes?: unknown };
	try {
		workflow = jsonParse<{ nodes?: unknown }>(String(content));
	} catch {
		return gitBlobSha(content);
	}
	if (!Array.isArray(workflow?.nodes)) return gitBlobSha(content);

	visitWorkflowCredentials(workflow.nodes as INode[], (_type, details) => {
		const mutable: { name?: string } = details;
		delete mutable.name;
		// Always true, so both sides write an inline sub-workflow back in the same format.
		return true;
	});
	return gitBlobSha(JSON.stringify(workflow));
}

/** The SHA that the Apply preview and its details compare for a package file. */
export function applyComparisonSha(path: string, content: string | Buffer): string {
	return isWorkflowFile(path) ? blobShaWithoutCredentialNames(content) : gitBlobSha(content);
}
