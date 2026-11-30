import type {
	AgentStepRoundState,
	BoundedPayload,
	ExecutionSecurityContext,
	JsonValue,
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
 * Control-plane bridge converting durable `AgentStepRoundState` transitions
 * into canonical `ExecutionEventEnvelope` and G&O `execution_ledger` entries.
 */
export class ControlPlaneAgentLedgerBridge {
	private cursorSeq = 0;

	constructor(private readonly sink: AgentLedgerSink) {}

	onRoundPersisted(
		roundState: AgentStepRoundState,
		securityContext: ExecutionSecurityContext,
		stepKind: 'graph' | 'spawned' | 'recorded' = 'graph',
	): {
		readonly envelope: AgentExecutionEventEnvelope;
		readonly ledgerEntry: AgentExecutionLedgerEntry;
	} {
		this.cursorSeq += 1;
		const cursor = `agent:${String(this.cursorSeq).padStart(12, '0')}`;
		const envelope: AgentExecutionEventEnvelope = {
			eventId: `${roundState.executionId}:${roundState.stepId}:r${roundState.round}`,
			cursor,
			executionId: roundState.executionId,
			executionKind: 'agent_run',
			stepKind,
			round: roundState.round,
			status: roundState.status,
			timestamp: roundState.recordedAt,
			securityContext,
			payload: roundState.turnDelta,
		};

		const ledgerStatus: AgentExecutionLedgerEntry['status'] =
			roundState.status === 'completed'
				? 'completed'
				: roundState.status === 'failed'
					? 'failed'
					: 'running';

		const ledgerEntry: AgentExecutionLedgerEntry = {
			executionId: roundState.executionId,
			entityType: 'agent',
			executionKind: 'agent_run',
			projectId: securityContext.projectId,
			actorId: securityContext.actor.id,
			status: ledgerStatus,
			roundCount: roundState.round + 1,
			latestSnapshotUri: roundState.snapshotRef.uri,
			recordedAt: roundState.recordedAt,
		};

		this.sink.recordEnvelope(envelope);
		this.sink.recordLedgerEntry(ledgerEntry);
		return { envelope, ledgerEntry };
	}
}
