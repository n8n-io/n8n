import type {
	AgentRoundCheckpoint,
	AgentRoundInput,
	AgentRoundMessage,
	AgentRoundOutcome,
	AgentTurnDelta,
	DurableAgentHost,
	HostSpawnedAction,
	HostStreamChunkType,
	RoundModelDriver,
} from './durable-agent-host.types';

/**
 * Executes a single bounded agent round against any `DurableAgentHost`.
 *
 * Design invariants:
 * - Append-only `turnDelta` contains ONLY messages added during this round,
 *   while full history is stored out-of-band behind a redacted `snapshotRef`
 *   (`O(R)` Postgres storage instead of `O(R^2)`).
 * - External signals (`abort`, `pause`, `approval`, `prompt`) are drained
 *   deterministically before model invocation.
 * - Live tokens and tool progress flow over the ephemeral stream channel via
 *   `host.emitStreamChunk(...)` with strictly monotonic per-step `sequence`.
 */
export async function executeSingleRound(
	host: DurableAgentHost,
	modelDriver: RoundModelDriver,
	input: AgentRoundInput,
): Promise<AgentRoundOutcome> {
	let sequence = input.initialSequence;
	const emit = async (chunkType: HostStreamChunkType, payload: unknown): Promise<void> => {
		await host.emitStreamChunk({
			round: input.round,
			sequence,
			chunkType,
			payload,
			at: host.nowIso(),
		});
		sequence += 1;
	};

	const priorCheckpoint: AgentRoundCheckpoint = input.priorSnapshotRef
		? await host.readSnapshot(input.priorSnapshotRef)
		: {
				executionId: input.executionId,
				stepId: input.stepId,
				round: -1,
				messages: [],
				pendingApprovalActionIds: [],
			};

	const addedMessages: AgentRoundMessage[] = [];
	if (input.incomingPrompt) {
		addedMessages.push({ role: 'user', content: input.incomingPrompt });
	}
	if (input.settledActions) {
		for (const settled of input.settledActions) {
			addedMessages.push({
				role: 'tool',
				content: settled.output,
				toolCallId: settled.toolCallId,
				toolName: settled.toolName,
			});
			await emit('tool-result', {
				actionId: settled.actionId,
				toolCallId: settled.toolCallId,
				toolName: settled.toolName,
			});
		}
	}

	const signals = await host.drainSignals(input.executionId, input.stepId);
	const consumedSignalIds = signals.map((s) => s.signalId);
	let aborted = false;
	let paused = false;
	const approvedActionIds = new Set<string>();

	for (const signal of signals) {
		if (signal.kind === 'abort') {
			aborted = true;
		} else if (signal.kind === 'pause') {
			paused = true;
		} else if (signal.kind === 'prompt' && signal.payload.kind === 'inline') {
			const val = signal.payload.value as { text?: string } | string;
			const text = typeof val === 'string' ? val : val?.text;
			if (text) {
				addedMessages.push({ role: 'user', content: text });
			}
		} else if (signal.kind === 'approval' && signal.payload.kind === 'inline') {
			const val = signal.payload.value as { actionId?: string; approved?: boolean };
			if (val?.approved && val.actionId) {
				approvedActionIds.add(val.actionId);
			}
		}
	}

	await emit('round-started', { agentId: input.agentId, round: input.round });

	if (aborted || paused) {
		const finishReason = aborted ? 'aborted' : 'paused';
		const allMessages = [...priorCheckpoint.messages, ...addedMessages];
		const snapshotRef = await host.writeSnapshot({
			executionId: input.executionId,
			stepId: input.stepId,
			round: input.round,
			messages: allMessages,
			pendingApprovalActionIds: priorCheckpoint.pendingApprovalActionIds,
		});
		const turnDelta = await host.redactAndBound<AgentTurnDelta>({
			round: input.round,
			addedMessages,
			consumedSignalIds,
			finishReason,
		});
		await emit('round-completed', { round: input.round, finishReason });
		return {
			executionId: input.executionId,
			stepId: input.stepId,
			round: input.round,
			nextSequence: sequence,
			status: aborted ? 'failed' : 'waiting_signal',
			snapshotRef,
			turnDelta,
			spawnedActions: [],
		};
	}

	const allMessagesForModel = [...priorCheckpoint.messages, ...addedMessages];
	const modelOutput = await modelDriver.generateRound({
		round: input.round,
		messages: allMessagesForModel,
		securityContext: input.securityContext,
	});

	for (const reasoning of modelOutput.reasoningChunks ?? []) {
		await emit('reasoning-delta', { text: reasoning });
	}
	for (const textChunk of modelOutput.textChunks) {
		await emit('text-delta', { text: textChunk });
	}

	const assistantText = modelOutput.textChunks.join('');
	if (assistantText.length > 0) {
		addedMessages.push({ role: 'assistant', content: assistantText });
	}

	const spawnedActions: HostSpawnedAction[] = [];
	const pendingApprovalActionIds: string[] = [];

	for (const planned of modelOutput.plannedActions) {
		const needsApproval =
			Boolean(planned.requiresApproval) && !approvedActionIds.has(planned.actionId);
		const boundedInput = await host.redactAndBound(planned.input);
		spawnedActions.push({
			actionId: planned.actionId,
			round: input.round,
			target: planned.target,
			input: boundedInput,
			requiresApproval: needsApproval,
		});
		if (needsApproval) {
			pendingApprovalActionIds.push(planned.actionId);
			await emit('approval-requested', {
				actionId: planned.actionId,
				target: planned.target,
			});
		} else {
			await emit('tool-call', {
				actionId: planned.actionId,
				target: planned.target,
			});
		}
	}

	const status: AgentRoundOutcome['status'] =
		pendingApprovalActionIds.length > 0
			? 'waiting_signal'
			: spawnedActions.length > 0
				? 'waiting_actions'
				: 'completed';

	const finishReason: AgentTurnDelta['finishReason'] =
		pendingApprovalActionIds.length > 0
			? 'waiting-approval'
			: spawnedActions.length > 0
				? 'tool-calls'
				: 'stop';

	const snapshotRef = await host.writeSnapshot({
		executionId: input.executionId,
		stepId: input.stepId,
		round: input.round,
		messages: [...priorCheckpoint.messages, ...addedMessages],
		pendingApprovalActionIds,
	});

	const turnDelta = await host.redactAndBound<AgentTurnDelta>({
		round: input.round,
		addedMessages,
		consumedSignalIds,
		finishReason,
	});

	await emit('round-completed', { round: input.round, finishReason });

	return {
		executionId: input.executionId,
		stepId: input.stepId,
		round: input.round,
		nextSequence: sequence,
		status,
		snapshotRef,
		turnDelta,
		spawnedActions,
		finalText: status === 'completed' ? assistantText : undefined,
	};
}
