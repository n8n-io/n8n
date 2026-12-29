import type { ArtifactToolCall, ArtifactTurn } from '../artifactTurns';
import { getWorkflowPublishedInCurrentTurn } from '../postPublishOffer';

function call(
	toolName: string,
	args: Record<string, unknown>,
	overrides: Partial<ArtifactToolCall> = {},
): ArtifactToolCall {
	return {
		toolCallId: `tc-${toolName}-${String(args.workflowId)}`,
		toolName,
		args,
		result: { success: true },
		isLoading: false,
		...overrides,
	};
}

const publish = (workflowId: string, overrides: Partial<ArtifactToolCall> = {}) =>
	call('publish_workflow', { workflowId }, overrides);
const unpublish = (workflowId: string) => call('unpublish_workflow', { workflowId });

function userTurn(id: string): ArtifactTurn {
	return { id, role: 'user', isLive: false, toolCalls: [] };
}

function assistantTurn(id: string, toolCalls: ArtifactToolCall[]): ArtifactTurn {
	return { id, role: 'assistant', isLive: false, toolCalls };
}

describe('getWorkflowPublishedInCurrentTurn', () => {
	it('returns the workflow that the agent published after the latest user message', () => {
		const turns = [userTurn('u1'), assistantTurn('a1', [publish('wf-1')])];

		expect(getWorkflowPublishedInCurrentTurn(turns)).toBe('wf-1');
	});

	it('reads a publish through the former multi-action workflows tool', () => {
		const turns = [
			userTurn('u1'),
			assistantTurn('a1', [call('workflows', { action: 'publish', workflowId: 'wf-1' })]),
		];

		expect(getWorkflowPublishedInCurrentTurn(turns)).toBe('wf-1');
	});

	it('returns the latest of two published workflows', () => {
		const turns = [userTurn('u1'), assistantTurn('a1', [publish('wf-1'), publish('wf-2')])];

		expect(getWorkflowPublishedInCurrentTurn(turns)).toBe('wf-2');
	});

	it('ignores a publish from before the latest user message', () => {
		const turns = [
			userTurn('u1'),
			assistantTurn('a1', [publish('wf-1')]),
			userTurn('u2'),
			assistantTurn('a2', []),
		];

		expect(getWorkflowPublishedInCurrentTurn(turns)).toBeUndefined();
	});

	it.each([
		['still runs', publish('wf-1', { isLoading: true, result: undefined })],
		['was denied', publish('wf-1', { result: { success: false, denied: true } })],
		['failed', publish('wf-1', { result: undefined, error: 'Activation failed' })],
	])('ignores a publish that %s', (_, publishCall) => {
		const turns = [userTurn('u1'), assistantTurn('a1', [publishCall])];

		expect(getWorkflowPublishedInCurrentTurn(turns)).toBeUndefined();
	});

	it('ignores a workflow that the same turn unpublished again', () => {
		const turns = [userTurn('u1'), assistantTurn('a1', [publish('wf-1'), unpublish('wf-1')])];

		expect(getWorkflowPublishedInCurrentTurn(turns)).toBeUndefined();
	});

	it('keeps a published workflow when the turn unpublished a different one', () => {
		const turns = [userTurn('u1'), assistantTurn('a1', [publish('wf-1'), unpublish('wf-2')])];

		expect(getWorkflowPublishedInCurrentTurn(turns)).toBe('wf-1');
	});
});
