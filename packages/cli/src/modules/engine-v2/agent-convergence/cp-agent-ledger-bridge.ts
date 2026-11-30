import {
	agentStepRoundStateSchema,
	executionSecurityContextSchema,
	type AgentStepRoundState,
	type BoundedPayload,
	type ExecutionSecurityContext,
	type JsonValue,
} from '@n8n/engine';

/**
 * Canonical durable event envelope matching the Stage 1/2 locked contract
 * shared across Hooks SDK (`ExecutionCursorFeedV2`) and Flags & Telemetry.
 */
export interface AgentExecutionEventEnvelope {
	readonly eventId: string;
	readonly cursor: string;
	readonly executionId: string;
	readonly executionKind: 'agent_run';
	readonly stepKind: 'graph' | 'spawned' | 'recorded';
	readonly round: number;
	readonly status: AgentStepRoundState['status'];
	readonly timestamp: string;
	readonly securityContext: ExecutionSecurityContext;
	readonly payload: BoundedPayload<JsonValue>;
}

/**
 * G&O execution ledger record emitted for agent runs on the same durable
 * plane as workflow executions (policy-driven by `executionKind`, no schema fork).
 */
export interface AgentExecutionLedgerEntry {
	readonly executionId: string;
	readonly entityType: 'agent';
	readonly executionKind: 'agent_run';
	readonly projectId: string;
	readonly actorId: string;
	readonly status: 'running' | 'completed' | 'failed';
	readonly roundCount: number;
	readonly latestSnapshotUri: string;
	readonly recordedAt: string;
}

export interface AgentLedgerSink {
	recordEnvelope(envelope: AgentExecutionEventEnvelope): void;
	recordLedgerEntry(entry: AgentExecutionLedgerEntry): void;
}

/**
 * Durable checkpoint store for the agent ledger cursor sequence so monotonic
 * cursor progression survives Control Plane restarts without resetting to 0.
 */
export interface AgentLedgerCursorStore {
	loadCursorSeq(): number;
	saveCursorSeq(seq: number): void;
}

/**
 * Control-plane bridge converting durable `AgentStepRoundState` transitions
 * into canonical `ExecutionEventEnvelope` and G&O `execution_ledger` entries.
 */
export class ControlPlaneAgentLedgerBridge {
	private cursorSeq: number;
	private readonly recordedByEventKey = new Map<
		string,
		{
			readonly envelope: AgentExecutionEventEnvelope;
			readonly ledgerEntry: AgentExecutionLedgerEntry;
		}
	>();

	constructor(
		private readonly sink: AgentLedgerSink,
		private readonly cursorStore?: AgentLedgerCursorStore,
	) {
		const loaded = this.cursorStore?.loadCursorSeq() ?? 0;
		this.cursorSeq = Number.isFinite(loaded) && loaded > 0 ? Math.floor(loaded) : 0;
	}

	getCursorSeq(): number {
		return this.cursorSeq;
	}

	onRoundPersisted(
		roundState: AgentStepRoundState,
		securityContext: ExecutionSecurityContext,
		stepKind: 'graph' | 'spawned' | 'recorded' = 'graph',
	): {
		readonly envelope: AgentExecutionEventEnvelope;
		readonly ledgerEntry: AgentExecutionLedgerEntry;
	} {
		const validatedRound = agentStepRoundStateSchema.parse(roundState);
		const validatedContext = executionSecurityContextSchema.parse(securityContext);

		const dedupKey = JSON.stringify([
			validatedRound.executionId,
			validatedRound.stepId,
			validatedRound.round,
		]);
		const existing = this.recordedByEventKey.get(dedupKey);
		if (existing) {
			return existing;
		}

		this.cursorSeq += 1;
		const cursor = `agent:${String(this.cursorSeq).padStart(12, '0')}`;
		const envelope: AgentExecutionEventEnvelope = {
			eventId: `${validatedRound.executionId}:${validatedRound.stepId}:r${validatedRound.round}`,
			cursor,
			executionId: validatedRound.executionId,
			executionKind: 'agent_run',
			stepKind,
			round: validatedRound.round,
			status: validatedRound.status,
			timestamp: validatedRound.recordedAt,
			securityContext: validatedContext,
			payload: validatedRound.turnDelta,
		};

		const ledgerStatus: AgentExecutionLedgerEntry['status'] =
			validatedRound.status === 'completed'
				? 'completed'
				: validatedRound.status === 'failed'
					? 'failed'
					: 'running';

		const ledgerEntry: AgentExecutionLedgerEntry = {
			executionId: validatedRound.executionId,
			entityType: 'agent',
			executionKind: 'agent_run',
			projectId: validatedContext.projectId,
			actorId: validatedContext.actor.id,
			status: ledgerStatus,
			roundCount: validatedRound.round + 1,
			latestSnapshotUri: validatedRound.snapshotRef.uri,
			recordedAt: validatedRound.recordedAt,
		};

		this.sink.recordEnvelope(envelope);
		this.sink.recordLedgerEntry(ledgerEntry);
		this.cursorStore?.saveCursorSeq(this.cursorSeq);
		const recorded = { envelope, ledgerEntry };
		this.recordedByEventKey.set(dedupKey, recorded);
		return recorded;
	}
}
