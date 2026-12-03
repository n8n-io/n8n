import { describe, expect, it } from 'vitest';
import type { InstanceAiWorkflowEditPreview } from '@n8n/api-types';
import type { INode } from 'n8n-workflow';

import { createTestNode, createTestWorkflow } from '@/__tests__/mocks';
import {
	buildEditDiffWorkflows,
	EDIT_DIFF_CURRENT_VERSION_ID,
	EDIT_DIFF_PROPOSED_VERSION_ID,
} from '../workflowEditPreview';

const identity = (nodes: INode[]) => nodes;

const current = createTestWorkflow({
	id: 'wf-1',
	name: 'Saved name',
	nodes: [createTestNode({ id: 'node-1', name: 'Webhook' })],
	connections: { Webhook: { main: [[]] } },
	settings: { executionOrder: 'v1' },
});

function makeProposal(
	overrides: Partial<InstanceAiWorkflowEditPreview> = {},
): InstanceAiWorkflowEditPreview {
	return {
		name: 'Proposed name',
		nodes: [
			{
				id: 'node-1',
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 1,
				position: [0, 0],
			},
			{ id: 'node-2', name: 'Set', type: 'n8n-nodes-base.set', typeVersion: 3, position: [200, 0] },
		],
		connections: { Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
		...overrides,
	};
}

describe('buildEditDiffWorkflows', () => {
	it('gives each side its own document identity, so neither collides with the live canvas', () => {
		const workflows = buildEditDiffWorkflows(current, makeProposal(), identity);

		expect(workflows.current.id).toBe('wf-1');
		expect(workflows.proposed.id).toBe('wf-1');
		expect(workflows.current.versionId).toBe(EDIT_DIFF_CURRENT_VERSION_ID);
		expect(workflows.proposed.versionId).toBe(EDIT_DIFF_PROPOSED_VERSION_ID);
	});

	it('takes name, nodes and connections of the proposed side from the proposal', () => {
		const { proposed } = buildEditDiffWorkflows(current, makeProposal(), identity);

		expect(proposed.name).toBe('Proposed name');
		expect(proposed.nodes.map((node) => node.id)).toEqual(['node-1', 'node-2']);
		expect(proposed.connections).toEqual(makeProposal().connections);
	});

	it('keeps the saved name when the proposal has none', () => {
		const { proposed } = buildEditDiffWorkflows(
			current,
			makeProposal({ name: undefined }),
			identity,
		);

		expect(proposed.name).toBe('Saved name');
	});

	it('keeps the saved settings on both sides, so settings show no change', () => {
		const workflows = buildEditDiffWorkflows(current, makeProposal(), identity);

		expect(workflows.current.settings).toEqual(workflows.proposed.settings);
		expect(workflows.proposed.settings?.executionOrder).toBe('v1');
	});

	it('fills in missing node parameters and drops entries that are not nodes', () => {
		const { proposed } = buildEditDiffWorkflows(
			current,
			makeProposal({
				nodes: [
					{
						id: 'node-1',
						name: 'Webhook',
						type: 'n8n-nodes-base.webhook',
						typeVersion: 1,
						position: [0, 0],
					},
					{ nothing: 'useful' },
				],
			}),
			identity,
		);

		expect(proposed.nodes).toHaveLength(1);
		expect(proposed.nodes[0].parameters).toEqual({});
	});

	it('runs the default resolver on the nodes of both sides', () => {
		const resolve = (nodes: INode[]) =>
			nodes.map((node) => ({ ...node, parameters: { resolved: true } }));

		const workflows = buildEditDiffWorkflows(current, makeProposal(), resolve);

		expect(workflows.current.nodes.every((node) => node.parameters.resolved === true)).toBe(true);
		expect(workflows.proposed.nodes.every((node) => node.parameters.resolved === true)).toBe(true);
	});

	it('keeps the saved node groups when the proposal has none', () => {
		const withGroups = createTestWorkflow({
			...current,
			nodeGroups: [{ id: 'group-1', name: 'Group', nodeIds: ['node-1'] }],
		});

		const { proposed } = buildEditDiffWorkflows(withGroups, makeProposal(), identity);

		expect(proposed.nodeGroups).toEqual(withGroups.nodeGroups);
	});

	it('takes node groups from the proposal when it has them', () => {
		const nodeGroups = [{ id: 'group-2', name: 'New group', nodeIds: ['node-1', 'node-2'] }];

		const { proposed } = buildEditDiffWorkflows(current, makeProposal({ nodeGroups }), identity);

		expect(proposed.nodeGroups).toEqual(nodeGroups);
	});
});
