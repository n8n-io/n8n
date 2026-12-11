import type { WorkflowJSON } from '@n8n/workflow-sdk';

export async function generateWorkflowSource(workflow: WorkflowJSON): Promise<string> {
	const { generateWorkflowCode, buildImports } = await import('@n8n/workflow-sdk');
	// Keep node identity stable. The build restores the saved layout by node ID.
	// Every node keeps its version, so an edit never changes the version of a node.
	const body = generateWorkflowCode({
		workflow,
		includeNodeIds: true,
		includePositions: false,
		syntax: 'compact',
	});
	const imports = buildImports(body);
	return imports ? `${imports}\n\n${body}` : body;
}
