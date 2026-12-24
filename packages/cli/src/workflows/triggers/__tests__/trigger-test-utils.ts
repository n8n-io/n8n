import type { Logger } from '@n8n/backend-common';
import type { WorkflowTriggerRegistrationRow } from '@n8n/db';
import { mock } from 'vitest-mock-extended';
import type { INode } from 'n8n-workflow';
import { Workflow } from 'n8n-workflow';

import type { NodeTypes } from '@/node-types';

export const logger = mock<Logger>();
logger.scoped.mockReturnValue(logger);

const description = { properties: [] };

export function node(id: string, type: string, overrides: Partial<INode> = {}): INode {
	return {
		id,
		name: id,
		type,
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		...overrides,
	};
}

export function createRegistrationRow(
	workflowId: string,
	nodeId: string,
	registrationId = `reg-${workflowId}-${nodeId}`,
): WorkflowTriggerRegistrationRow {
	return { workflowId, nodeId, registrationId, versionId: 'v1', replicaCount: 1 };
}

export function createNodeTypes() {
	const nodeTypes = mock<NodeTypes>();
	nodeTypes.getByNameAndVersion.mockImplementation((type: string) => {
		// Mirrors the real NodeTypes, which throws for a node type that is not
		// installed on this instance (e.g. an uninstalled community node).
		if (type === 'unrecognized') {
			throw new Error(`Unrecognized node type: ${type}`);
		}
		if (type === 'trigger') {
			return { description: { ...description, name: 'trigger' }, trigger: vi.fn() } as never;
		}
		if (type === 'manual') {
			return {
				description: { ...description, name: 'manualTrigger' },
				trigger: vi.fn(),
			} as never;
		}
		if (type === 'execute-workflow') {
			return {
				description: { ...description, name: 'executeWorkflowTrigger' },
				trigger: vi.fn(),
			} as never;
		}
		// The pseudo triggers under their real type names: they implement `trigger()`
		// like any in-memory trigger, but it is a no-op (fired externally by the
		// execution engine), so classification must tell them apart by node type.
		if (
			type === 'n8n-nodes-base.manualTrigger' ||
			type === 'n8n-nodes-base.executeWorkflowTrigger' ||
			type === 'n8n-nodes-base.errorTrigger'
		) {
			return { description: { ...description, name: type }, trigger: vi.fn() } as never;
		}
		if (type === 'poll') {
			return { description: { ...description, name: 'poll' }, poll: vi.fn() } as never;
		}
		if (type === 'webhook') {
			return { description: { ...description, name: 'webhook' }, webhook: vi.fn() } as never;
		}
		if (type === 'poll-webhook') {
			return {
				description: { ...description, name: 'poll-webhook' },
				poll: vi.fn(),
				webhook: vi.fn(),
			} as never;
		}
		if (type === 'trigger-webhook') {
			return {
				description: { ...description, name: 'trigger-webhook' },
				trigger: vi.fn(),
				webhook: vi.fn(),
			} as never;
		}

		return { description: { ...description, name: type } } as never;
	});
	return nodeTypes;
}

export function createWorkflow(nodes: INode[], nodeTypes = createNodeTypes()) {
	return new Workflow({
		id: 'wf-1',
		name: 'Test workflow',
		nodes,
		connections: {},
		active: true,
		nodeTypes,
		staticData: {},
		settings: {},
	});
}
