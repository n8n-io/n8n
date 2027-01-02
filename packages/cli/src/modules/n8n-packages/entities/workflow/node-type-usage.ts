import type { WorkflowEntity } from '@n8n/db';
import type { INode } from 'n8n-workflow';

import type {
	PackageNodeTypeRequirement,
	PackageRequirementConsumer,
} from '../../spec/requirements.schema';
import type { RequirementSource } from '../requirement-source';

type NodeType = Pick<INode, 'type' | 'typeVersion'>;

export type NodeTypeSource = RequirementSource & { nodes: NodeType[] };

/** A unique node type/version pair and its package consumers. */
export type NodeTypeUsage = PackageNodeTypeRequirement;

/** Release node parameters after serialization. The manifest needs each type and version once. */
export function workflowNodeTypes({
	id,
	nodes,
}: Pick<WorkflowEntity, 'id' | 'nodes'>): NodeTypeSource {
	const distinct = new Map<string, NodeType>();
	for (const { type, typeVersion } of nodes ?? []) {
		const key = `${type}@${typeVersion}`;
		if (!distinct.has(key)) distinct.set(key, { type, typeVersion });
	}
	return { workflowId: id, nodes: [...distinct.values()] };
}

/**
 * Include disabled nodes because they remain part of the authored definition.
 * Collect usage without node registry lookups.
 */
export function collectNodeTypeUsage(sources: NodeTypeSource[]): NodeTypeUsage[] {
	const usage = new Map<
		string,
		{
			type: string;
			typeVersion: number;
			workflowIds: Set<string>;
			agentIds: Set<string>;
		}
	>();

	for (const source of sources) {
		for (const node of source.nodes) {
			const key = `${node.type}@${node.typeVersion}`;
			const entry = usage.get(key) ?? {
				type: node.type,
				typeVersion: node.typeVersion,
				workflowIds: new Set<string>(),
				agentIds: new Set<string>(),
			};
			if ('workflowId' in source) entry.workflowIds.add(source.workflowId);
			else entry.agentIds.add(source.agentId);
			usage.set(key, entry);
		}
	}

	return [...usage.values()].map(({ type, typeVersion, workflowIds, agentIds }) => ({
		type,
		typeVersion,
		usedBy: [
			...[...workflowIds].map<PackageRequirementConsumer>((id) => ({ kind: 'workflow', id })),
			...[...agentIds].map<PackageRequirementConsumer>((id) => ({ kind: 'agent', id })),
		],
	}));
}
