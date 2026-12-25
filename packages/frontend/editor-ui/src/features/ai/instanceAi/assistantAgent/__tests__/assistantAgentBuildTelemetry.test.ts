// Experiment cleanup (137_instance_ai_draft_workflow_preview)
import { ASSISTANT_RUN_EVENT } from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref, type EffectScope } from 'vue';

import type { ArtifactToolCall, ArtifactTurn } from '@/features/ai/instanceAi/artifactTurns';
import { useBuiltWorkflowViewedTelemetry } from '@/features/ai/instanceAi/useBuiltWorkflowViewedTelemetry';
import { useAssistantAgentDraftPreviewTelemetry } from '@/features/ai/instanceAi/assistantAgent/useAssistantAgentDraftPreviewTelemetry';

const track = vi.fn();

vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: vi.fn(() => ({ getVariant: () => 'variant' })),
}));
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ instanceId: 'instance-1' }),
}));

const buildCall = (
	toolCallId: string,
	extra: Partial<ArtifactToolCall> = {},
): ArtifactToolCall => ({
	toolCallId,
	toolName: 'workflow_builder_build_workflow',
	args: {},
	isLoading: true,
	...extra,
});

const assistantTurn = (toolCalls: ArtifactToolCall[]): ArtifactTurn => ({
	id: 'msg-1',
	role: 'assistant',
	isLive: true,
	toolCalls,
});

const tracked = (entry: { name: string }) => track.mock.calls.filter(([event]) => event === entry);

const scopes: EffectScope[] = [];

function inScope<T>(run: () => T): T {
	const scope = effectScope();
	scopes.push(scope);
	return scope.run(run)!;
}

describe('Assistant agent build telemetry', () => {
	beforeEach(() => track.mockReset());

	afterEach(() => {
		for (const scope of scopes.splice(0)) scope.stop();
	});

	describe('useAssistantAgentDraftPreviewTelemetry', () => {
		function setup(turns: ArtifactTurn[] = []) {
			const artifactTurns = ref(turns);
			const telemetry = inScope(() =>
				useAssistantAgentDraftPreviewTelemetry({
					threadId: 'thread-1',
					artifactTurns: () => artifactTurns.value,
					isSubmitting: () => false,
				}),
			);
			const startRun = (runId: string) =>
				telemetry.handleStreamEvent({
					type: 'transient-host-event',
					name: ASSISTANT_RUN_EVENT,
					payload: { runId },
				});
			return { artifactTurns, telemetry, startRun };
		}

		it('reports the exposure and the canvas of a build, with the Agents runtime', async () => {
			const { artifactTurns, telemetry, startRun } = setup();
			startRun('run-1');

			artifactTurns.value = [assistantTurn([buildCall('tc-1')])];
			await nextTick();
			telemetry.trackCanvasRendered('draft');

			const run = { thread_id: 'thread-1', run_id: 'run-1', runtime: 'agents' };
			expect(track.mock.calls).toEqual([
				[
					TELEMETRY_EVENT.INSTANCE_AI.DRAFT_WORKFLOW_PREVIEW_EXPOSED,
					expect.objectContaining({ ...run, is_new_workflow: true }),
				],
				[
					TELEMETRY_EVENT.INSTANCE_AI.WORKFLOW_CANVAS_FIRST_RENDERED,
					expect.objectContaining({ ...run, canvas_kind: 'draft' }),
				],
			]);
		});

		it('does not count the build of an earlier run', async () => {
			const { startRun } = setup([assistantTurn([buildCall('tc-1')])]);

			startRun('run-2');
			await nextTick();

			expect(track).not.toHaveBeenCalled();
		});

		it('reports a user who leaves a run that waits on a card', async () => {
			const { artifactTurns, telemetry, startRun } = setup();
			startRun('run-1');
			artifactTurns.value = [assistantTurn([buildCall('tc-1')])];
			await nextTick();
			telemetry.handleStreamEvent({ type: 'finish', finishReason: 'paused' });

			for (const scope of scopes.splice(0)) scope.stop();

			expect(track).toHaveBeenLastCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.RUN_ABANDONED,
				expect.objectContaining({ run_id: 'run-1', reason: 'left' }),
			);
		});

		it('keeps the run of a turn that resumes a card', async () => {
			const { artifactTurns, telemetry, startRun } = setup();
			startRun('run-1');
			artifactTurns.value = [assistantTurn([buildCall('tc-1')])];
			await nextTick();
			telemetry.handleStreamEvent({ type: 'finish', finishReason: 'paused' });

			startRun('run-1');
			await nextTick();
			telemetry.trackCanvasRendered('saved');

			expect(tracked(TELEMETRY_EVENT.INSTANCE_AI.DRAFT_WORKFLOW_PREVIEW_EXPOSED)).toHaveLength(1);
			expect(track).toHaveBeenLastCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.WORKFLOW_CANVAS_FIRST_RENDERED,
				expect.objectContaining({ run_id: 'run-1', canvas_kind: 'saved' }),
			);
		});
	});

	describe('useBuiltWorkflowViewedTelemetry', () => {
		const built = buildCall('tc-1', {
			isLoading: false,
			result: { success: true, workflowId: 'wf-1' },
		});

		function setup(turns: ArtifactTurn[], isHydrating: boolean) {
			const artifactTurns = ref(turns);
			const isHydratingThread = ref(isHydrating);
			inScope(() =>
				useBuiltWorkflowViewedTelemetry({
					threadId: 'thread-1',
					artifactTurns: () => artifactTurns.value,
					isHydratingThread: () => isHydratingThread.value,
					runtime: 'agents',
				}),
			);
			return { artifactTurns, isHydratingThread };
		}

		it('reports a workflow that a live build produced, once', () => {
			const { artifactTurns } = setup([], false);

			artifactTurns.value = [assistantTurn([built])];
			artifactTurns.value = [assistantTurn([built, { ...built, toolCallId: 'tc-2' }])];

			expect(track.mock.calls).toEqual([
				[
					'User viewed new builder workflow',
					{
						thread_id: 'thread-1',
						instance_id: 'instance-1',
						workflow_id: 'wf-1',
						runtime: 'agents',
					},
				],
			]);
		});

		it('does not report the build of a thread that loads its history', () => {
			const { artifactTurns, isHydratingThread } = setup([], true);

			artifactTurns.value = [assistantTurn([built])];
			isHydratingThread.value = false;

			expect(track).not.toHaveBeenCalled();
		});
	});
});
