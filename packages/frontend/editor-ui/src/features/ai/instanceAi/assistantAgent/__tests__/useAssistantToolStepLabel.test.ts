import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, shallowRef } from 'vue';

import { mockedStore } from '@/__tests__/utils';
import { INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT } from '@/app/constants/experiments';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { usePostHog } from '@/app/stores/posthog.store';

import type { ArtifactToolCall, ArtifactTurn } from '../../artifactTurns';
import { useAssistantToolStepLabel } from '../useAssistantToolStepLabel';

const DISPLAY_NAMES: Record<string, string> = {
	'n8n-nodes-base.gmail': 'Gmail',
	'n8n-nodes-base.slack': 'Slack',
};
const SOURCE_PATH = 'src/workflows/daily-digest.workflow.ts';

function toolCall(overrides: Partial<ArtifactToolCall> & { toolName: string }): ArtifactToolCall {
	return { toolCallId: overrides.toolName, args: {}, isLoading: false, ...overrides };
}

const readCall = (nodeTypes: unknown[]) =>
	toolCall({ toolCallId: 'call-read', toolName: 'get_node_types', args: { nodeTypes } });

function assistantTurn(toolCalls: ArtifactToolCall[], isLive = true): ArtifactTurn {
	return { id: 'turn-1', role: 'assistant', isLive, toolCalls };
}

function setVariant(variant: string) {
	mockedStore(usePostHog).getVariant.mockImplementation((name) =>
		name === INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.name ? variant : undefined,
	);
}

function setup(turns: ArtifactTurn[]) {
	const source = shallowRef(turns);
	const scope = effectScope();
	const label = scope.run(() => useAssistantToolStepLabel(() => source.value))!;
	return { label, source, scope };
}

describe('useAssistantToolStepLabel', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		setActivePinia(createTestingPinia());
		setVariant(INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.variant);
		mockedStore(useNodeTypesStore).getNodeType = vi.fn((nodeType: string) =>
			Object.hasOwn(DISPLAY_NAMES, nodeType) ? { displayName: DISPLAY_NAMES[nodeType] } : null,
		) as unknown as ReturnType<typeof useNodeTypesStore>['getNodeType'];
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('a running workflow source write', () => {
		const write = toolCall({
			toolCallId: 'call-write',
			toolName: 'workspace_write_file',
			args: { path: SOURCE_PATH },
			isLoading: true,
		});

		it('names a node type that the turn read', () => {
			const { label } = setup([assistantTurn([readCall(['n8n-nodes-base.gmail']), write])]);

			expect(
				label('workspace_write_file', write.args, { toolCallId: 'call-write', running: true }),
			).toContain('Gmail');
		});

		it('names a different node type every few seconds', () => {
			const { label } = setup([
				assistantTurn([readCall(['n8n-nodes-base.gmail', 'n8n-nodes-base.slack']), write]),
			]);
			const step = { toolCallId: 'call-write', running: true };

			const names = new Set<string | undefined>();
			for (let tick = 0; tick < 4; tick++) {
				names.add(label('workspace_write_file', write.args, step));
				vi.advanceTimersByTime(3000);
			}

			expect([...names].some((name) => name?.includes('Gmail'))).toBe(true);
			expect([...names].some((name) => name?.includes('Slack'))).toBe(true);
		});

		it('reads node types that the turn requested as objects', () => {
			const { label } = setup([
				assistantTurn([readCall([{ nodeType: 'n8n-nodes-base.slack' }]), write]),
			]);

			expect(
				label('workspace_write_file', write.args, { toolCallId: 'call-write', running: true }),
			).toContain('Slack');
		});

		it('names a node type while the input of the call still streams', () => {
			const pending = toolCall({
				toolCallId: 'call-write',
				toolName: 'workspace_write_file',
				isLoading: true,
			});
			const { label } = setup([assistantTurn([readCall(['n8n-nodes-base.gmail']), pending])]);

			expect(
				label('workspace_write_file', undefined, { toolCallId: 'call-write', running: true }),
			).toContain('Gmail');
		});

		it('names a node type for a source edit', () => {
			const edit = toolCall({
				toolCallId: 'call-edit',
				toolName: 'workspace_str_replace_file',
				args: { path: SOURCE_PATH },
				isLoading: true,
			});
			const { label } = setup([assistantTurn([readCall(['n8n-nodes-base.gmail']), edit])]);

			expect(
				label('workspace_str_replace_file', edit.args, { toolCallId: 'call-edit', running: true }),
			).toContain('Gmail');
		});
	});

	it('names no node type for a write to another file', () => {
		const args = { path: 'notes/plan.md' };
		const write = toolCall({
			toolCallId: 'call-write',
			toolName: 'workspace_write_file',
			args,
			isLoading: true,
		});
		const { label } = setup([assistantTurn([readCall(['n8n-nodes-base.gmail']), write])]);

		expect(
			label('workspace_write_file', args, { toolCallId: 'call-write', running: true }) ?? '',
		).not.toContain('Gmail');
	});

	it('names no node type once the write is done', () => {
		const args = { path: SOURCE_PATH };
		const write = toolCall({ toolCallId: 'call-write', toolName: 'workspace_write_file', args });
		const { label } = setup([assistantTurn([readCall(['n8n-nodes-base.gmail']), write])]);

		expect(
			label('workspace_write_file', args, { toolCallId: 'call-write', running: false }) ?? '',
		).not.toContain('Gmail');
	});

	it('names no node type when the turn of the write is not live', () => {
		const args = { path: SOURCE_PATH };
		const write = toolCall({
			toolCallId: 'call-write',
			toolName: 'workspace_write_file',
			args,
			isLoading: true,
		});
		const { label } = setup([assistantTurn([readCall(['n8n-nodes-base.gmail']), write], false)]);

		expect(
			label('workspace_write_file', args, { toolCallId: 'call-write', running: true }) ?? '',
		).not.toContain('Gmail');
	});

	it('names no node type that an earlier turn read', () => {
		const args = { path: SOURCE_PATH };
		const write = toolCall({
			toolCallId: 'call-write',
			toolName: 'workspace_write_file',
			args,
			isLoading: true,
		});
		const { label } = setup([
			{ ...assistantTurn([readCall(['n8n-nodes-base.gmail'])], false), id: 'turn-0' },
			{ id: 'user-1', role: 'user', isLive: false, toolCalls: [] },
			assistantTurn([write]),
		]);

		expect(
			label('workspace_write_file', args, { toolCallId: 'call-write', running: true }) ?? '',
		).not.toContain('Gmail');
	});

	it('gives the specific label of other tools', () => {
		const { label } = setup([]);

		expect(
			label('search_nodes', { queries: ['gmail'] }, { toolCallId: 'call-search', running: true }),
		).toContain('gmail');
	});

	it('gives no label in the control arm', () => {
		setVariant(INSTANCE_AI_DRAFT_WORKFLOW_PREVIEW_EXPERIMENT.control);
		const args = { path: SOURCE_PATH };
		const write = toolCall({
			toolCallId: 'call-write',
			toolName: 'workspace_write_file',
			args,
			isLoading: true,
		});
		const { label } = setup([assistantTurn([readCall(['n8n-nodes-base.gmail']), write])]);

		expect(
			label('workspace_write_file', args, { toolCallId: 'call-write', running: true }),
		).toBeUndefined();
	});
});
