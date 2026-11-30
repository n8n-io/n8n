import type {
	AgentRoundCheckpoint,
	AgentRoundInput,
	AgentRoundMessage,
	AgentRoundOutcome,
	AgentTurnDelta,
	DurableAgentHost,
	HostExecutionSecurityContext,
	HostExecutionSignal,
	HostSpawnedAction,
	HostStreamChunkType,
	RoundModelDriver,
} from './durable-agent-host.types';

function isSignalAuthorized(
	signal: HostExecutionSignal,
	executionContext: HostExecutionSecurityContext,
): boolean {
	const ctx = signal.securityContext;
	if (!ctx || !ctx.actor || !ctx.actor.id || !ctx.projectId) {
		return false;
	}
	if (ctx.actor.kind === 'anonymous' || ctx.authMethod === 'none') {
		return false;
	}
	if (ctx.projectId !== executionContext.projectId) {
		return false;
	}
	if (
		executionContext.actor.tenantId !== undefined &&
		ctx.actor.tenantId !== executionContext.actor.tenantId
	) {
		return false;
	}
	return true;
}

async function resolveSignalPayloadValue(
	signal: HostExecutionSignal,
	host: DurableAgentHost,
): Promise<unknown> {
	if (signal.payload.kind === 'inline') {
		return signal.payload.value;
	}
	if (host.readBlob) {
		const raw = await host.readBlob(signal.payload.ref);
		return JSON.parse(raw) as unknown;
	}
	return undefined;
}

/**
 * Executes a single bounded agent round against any `DurableAgentHost`.
 *
 * Design invariants:
 * - Append-only `turnDelta` contains ONLY messages added during this round,
 *   while full history is stored out-of-band behind a redacted `snapshotRef`
 *   (`O(R)` Postgres storage instead of `O(R^2)`).
 * - External signals (`abort`, `pause`, `approval`, `prompt`) are peeked before
 *   model invocation, authorized against the execution's `securityContext`, and
 *   acknowledged only after durable round persistence succeeds.
 * - `settledActions` are validated against `priorCheckpoint.pendingActionIds`
 *   so forged tool results cannot be injected.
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
				pendingActionIds: [],
			};

	const priorPendingActions = new Set(priorCheckpoint.pendingActionIds ?? []);
	const priorPendingApprovals = new Set(priorCheckpoint.pendingApprovalActionIds);

	const addedMessages: AgentRoundMessage[] = [];
	if (input.incomingPrompt) {
		addedMessages.push({ role: 'user', content: input.incomingPrompt });
	}
	if (input.settledActions) {
		for (const settled of input.settledActions) {
			if (!priorPendingActions.has(settled.actionId)) {
				throw new Error(
					`Settled action "${settled.actionId}" does not match any pending spawned action`,
				);
			}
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

	const signals = host.peekSignals
		? await host.peekSignals(input.executionId, input.stepId)
		: await host.drainSignals(input.executionId, input.stepId);
	const consumedSignalIds: string[] = [];
	let aborted = false;
	let paused = false;
	const approvedActionIds = new Set<string>();
	const deniedActionIds = new Set<string>();

	for (const signal of signals) {
		if (!isSignalAuthorized(signal, input.securityContext)) {
			continue;
		}
		if (signal.kind === 'abort') {
			aborted = true;
			consumedSignalIds.push(signal.signalId);
		} else if (signal.kind === 'pause') {
			paused = true;
			consumedSignalIds.push(signal.signalId);
		} else if (signal.kind === 'prompt') {
			const val = (await resolveSignalPayloadValue(signal, host)) as
				| { text?: string }
				| string
				| undefined;
			const text = typeof val === 'string' ? val : val?.text;
			if (text) {
				addedMessages.push({ role: 'user', content: text });
			}
			consumedSignalIds.push(signal.signalId);
		} else if (signal.kind === 'approval') {
			const val = (await resolveSignalPayloadValue(signal, host)) as
				| { actionId?: string; approved?: boolean }
				| undefined;
			if (val?.actionId && priorPendingApprovals.has(val.actionId)) {
				if (val.approved === true) {
					approvedActionIds.add(val.actionId);
				} else if (val.approved === false) {
					deniedActionIds.add(val.actionId);
					addedMessages.push({
						role: 'user',
						content: `Action "${val.actionId}" was rejected by approver.`,
					});
				}
				consumedSignalIds.push(signal.signalId);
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
			pendingActionIds: priorCheckpoint.pendingActionIds ?? [],
		});
		const turnDelta = await host.redactAndBound<AgentTurnDelta>({
			round: input.round,
			addedMessages,
			consumedSignalIds,
			finishReason,
		});
		if (
			!input.deferSignalAck &&
			host.peekSignals &&
			host.ackSignals &&
			consumedSignalIds.length > 0
		) {
			await host.ackSignals(input.executionId, input.stepId, consumedSignalIds);
		}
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
			consumedSignalIds,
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
	const pendingActionIds: string[] = [];

	for (const planned of modelOutput.plannedActions) {
		if (deniedActionIds.has(planned.actionId)) {
			continue;
		}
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
			pendingActionIds.push(planned.actionId);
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
		pendingActionIds,
	});

	const turnDelta = await host.redactAndBound<AgentTurnDelta>({
		round: input.round,
		addedMessages,
		consumedSignalIds,
		finishReason,
	});

	if (
		!input.deferSignalAck &&
		host.peekSignals &&
		host.ackSignals &&
		consumedSignalIds.length > 0
	) {
		await host.ackSignals(input.executionId, input.stepId, consumedSignalIds);
	}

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
		consumedSignalIds,
		finalText: status === 'completed' ? assistantText : undefined,
	};
}
