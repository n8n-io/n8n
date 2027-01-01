import {
	TransactionRunner,
	WorkflowDependencies,
	WorkflowDependencyRepository,
	type WorkflowDependency,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { INode, IWorkflowBase } from 'n8n-workflow';

import { WorkflowIndexService } from '@/modules/workflow-index';
import { stripToolSuffix } from '@/utils';

/**
 * Indexes the draft of the workflow with the workflow index at the next version: `createWorkflow`
 * already indexes the node types at the current one. Returns the workflow at that version, so the
 * next call indexes after it.
 *
 * Only the index rows change, not the workflow row. The stored `versionCounter` stays behind the
 * rows, so a later `buildIndex()` does not index this workflow again.
 */
export async function indexDraft<T extends IWorkflowBase & { versionCounter: number }>(
	workflow: T,
	nodes: INode[] = workflow.nodes,
): Promise<T> {
	const nextVersion = { ...workflow, nodes, versionCounter: workflow.versionCounter + 1 };
	await Container.get(WorkflowIndexService).updateIndexForDraft(nextVersion);
	return nextVersion;
}

/** Insert the draft index as part of a batch of new workflows. */
export async function indexNewDraft(
	workflow: IWorkflowBase,
	dependencyType: 'nodeType' | 'credentialId',
	keys: string[],
) {
	const nodes = keys.map<INode>((key, index) => ({
		id: `node-${index}`,
		name: `Node ${index}`,
		type: dependencyType === 'nodeType' ? key : 'n8n-nodes-base.httpRequest',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: dependencyType === 'credentialId' ? { auth: { id: key, name: key } } : undefined,
	}));
	const indexed = await Container.get(TransactionRunner).run(
		{},
		async (ctx) =>
			await Container.get(WorkflowIndexService).indexNewWorkflows([{ ...workflow, nodes }], ctx),
	);
	expect(indexed).toBe(true);
}

/**
 * Replaces the draft rows (`publishedVersionId` null) or the published rows of the workflow in the
 * dependency index with one row for each key.
 */
export async function indexVersion(
	workflow: { id: string; versionCounter: number },
	publishedVersionId: string | null,
	dependencyType: WorkflowDependency['dependencyType'],
	keys: string[],
) {
	const dependencies = new WorkflowDependencies(
		workflow.id,
		workflow.versionCounter + 1,
		publishedVersionId,
	);
	for (const [index, dependencyKey] of keys.entries()) {
		dependencies.add({
			dependencyType,
			dependencyKey,
			dependencyInfo: { nodeId: `node-${index}`, nodeVersion: 1 },
		});
	}
	await Container.get(WorkflowDependencyRepository).updateDependenciesForWorkflow(
		workflow.id,
		dependencies,
		{},
	);
}

/**
 * Fake for `NodeTypes.resolveBaseName`: a name that ends in `Tool` is a generated variant of its
 * base type, unless it is one of `realNodes`.
 */
export function fakeResolveBaseName(realNodes: Iterable<string> = []) {
	const real = new Set(realNodes);
	return (name: string) =>
		name.endsWith('Tool') && !real.has(name)
			? { baseName: stripToolSuffix(name), isSyntheticTool: true }
			: { baseName: name, isSyntheticTool: false };
}
