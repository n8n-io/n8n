import { describe, expect, it } from 'vitest';

import { resolveActionTargetPath } from '../action-target';
import type { GraphAttachment } from '../workflow-graph';
import { agentGraph, tool, withAttachments } from './agent-graph';

const attachment = (from: string, to: string, kind = 'ai_tool'): GraphAttachment =>
	agentGraph().attachments!.find((a) => a.from === from && a.to === to && a.kind === kind)!;

describe('resolveActionTargetPath', () => {
	it('returns the direct attachment for a tool of the declaring node', () => {
		expect(resolveActionTargetPath(agentGraph(), 'agent', 'calc')).toEqual({
			hops: [attachment('calc', 'agent')],
		});
	});

	it('returns the direct attachment for an approval node as the target', () => {
		expect(resolveActionTargetPath(agentGraph(), 'agent', 'approval')).toEqual({
			hops: [attachment('approval', 'agent')],
		});
	});

	it('returns every hop from the declaring node down for a tool behind an approval', () => {
		expect(resolveActionTargetPath(agentGraph(), 'agent', 'search', ['approval'])).toEqual({
			hops: [attachment('approval', 'agent'), attachment('search', 'approval')],
		});
	});

	it('lets the approval node target its own tool', () => {
		expect(resolveActionTargetPath(agentGraph(), 'approval', 'search')).toEqual({
			hops: [attachment('search', 'approval')],
		});
	});

	it('rejects a tool behind an approval when the action does not name the approval', () => {
		expect(resolveActionTargetPath(agentGraph(), 'agent', 'search')).toBeNull();
	});

	it.each([
		{ name: 'is not attached there', via: ['calc'] },
		{ name: 'is not in the graph', via: ['ghost'] },
		{ name: 'is the declaring node', via: ['agent'] },
	])('rejects a path through a node that $name', ({ via }) => {
		expect(resolveActionTargetPath(agentGraph(), 'agent', 'search', via)).toBeNull();
	});

	it('rejects a target attached through a kind the declaring node does not allow', () => {
		expect(resolveActionTargetPath(agentGraph(), 'agent', 'model')).toBeNull();
	});

	it('rejects a path with a hop of a kind that its node does not allow', () => {
		const nodes = agentGraph().nodes.map((node) =>
			node.id === 'approval' ? { ...node, actionTargetKinds: undefined } : node,
		);

		expect(
			resolveActionTargetPath(agentGraph({ nodes }), 'agent', 'search', ['approval']),
		).toBeNull();
	});

	it('rejects a declaring node that allows no kinds', () => {
		const nodes = agentGraph().nodes.map((node) =>
			node.id === 'agent' ? { ...node, actionTargetKinds: undefined } : node,
		);

		expect(resolveActionTargetPath(agentGraph({ nodes }), 'agent', 'calc')).toBeNull();
	});

	it('takes the first allowed kind when an attached node attaches to one node through two', () => {
		const graph = withAttachments([
			{ from: 'calc', to: 'agent', kind: 'ai_languageModel', inputIndex: 0 },
			{ from: 'calc', to: 'agent', kind: 'ai_tool', inputIndex: 1 },
			{ from: 'calc', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
		]);

		expect(resolveActionTargetPath(graph, 'agent', 'calc')?.hops).toEqual([
			{ from: 'calc', to: 'agent', kind: 'ai_tool', inputIndex: 1 },
		]);
	});

	it.each([
		{ name: 'a node that is not attached', target: 'respond' },
		{ name: 'the declaring node itself', target: 'agent' },
		{ name: 'a node that is not in the graph', target: 'ghost' },
	])('rejects $name as a target', ({ target }) => {
		expect(resolveActionTargetPath(agentGraph(), 'agent', target)).toBeNull();
	});

	it('rejects a node that is not attached as a target, even when it has an attachment', () => {
		const graph = withAttachments([
			...agentGraph().attachments!,
			{ from: 'respond', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
		]);

		expect(resolveActionTargetPath(graph, 'agent', 'respond')).toBeNull();
	});

	it('rejects a tool that attaches to another node', () => {
		expect(resolveActionTargetPath(agentGraph(), 'approval', 'calc')).toBeNull();
	});

	it('accepts a path through a nested agent, the documented limit of the check', () => {
		const graph = withAttachments(
			[
				...agentGraph().attachments!,
				{ from: 'agent-tool', to: 'agent', kind: 'ai_tool', inputIndex: 0 },
				{ from: 'delete', to: 'agent-tool', kind: 'ai_tool', inputIndex: 0 },
			],
			[
				{ id: 'agent-tool', name: 'Agent tool', type: 'attached', actionTargetKinds: ['ai_tool'] },
				tool('delete', 'Delete record'),
			],
		);

		expect(resolveActionTargetPath(graph, 'agent', 'delete', ['agent-tool'])).not.toBeNull();
	});

	it('finds nothing in a graph without attachments', () => {
		const { attachments: _, ...graph } = agentGraph();

		expect(resolveActionTargetPath(graph, 'agent', 'calc')).toBeNull();
	});
});
