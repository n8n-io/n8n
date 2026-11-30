import { executeSingleRound, type RoundModelDriver, type SettledActionResult } from '@n8n/agents';
import {
	isAgentStepConfig,
	type AgentRoundLedger,
	type AgentStepConfig,
	type AgentStepRoundState,
	type BoundedPayload,
	type ExecutionSecurityContext,
	type ExecutionSignalInbox,
	type JsonValue,
	type LifecycleEvent,
	type SpawnedActionDeclaration,
} from '@n8n/engine';

import {
	EngineV2DurableAgentHost,
	type RedactionGuard,
	type SnapshotBlobStore,
} from './engine-v2-durable-agent-host';

export const DEFAULT_INLINE_PAYLOAD_LIMIT_BYTES = 16 * 1024;

export interface ExecuteAgentStepRoundRequest {
	readonly executionId: string;
	readonly stepId: string;
	readonly nodeId: string;
	readonly nodeName: string;
	readonly iteration: number;
	readonly config: AgentStepConfig;
	readonly securityContext: ExecutionSecurityContext;
	readonly initialSequence: number;
	readonly incomingPrompt?: string;
	readonly settledActions?: readonly SettledActionResult[];
	readonly modelDriver: RoundModelDriver;
}

export interface DataPlaneAgentStepResult {
	readonly status: 'completed' | 'waiting_actions' | 'waiting_signal' | 'failed';
	readonly roundState: AgentStepRoundState;
	readonly nextSequence: number;
	readonly spawnedActions: readonly SpawnedActionDeclaration[];
	readonly finalText?: string;
}

export interface DataPlaneAgentStepExecutorDeps {
	readonly roundLedger: AgentRoundLedger;
	readonly signalInbox: ExecutionSignalInbox;
	readonly blobStore: SnapshotBlobStore;
	readonly redactionGuard: RedactionGuard;
	readonly emitLifecycleEvent: (event: LifecycleEvent) => void;
	readonly clock?: () => string;
}

/**
 * Stateless Data-Plane executor for `type: 'agent'` steps on Engine v2.
 * Runs exactly one bounded agent round per invocation, persists O(R) round
 * state into `AgentRoundLedger`, and returns spawned actions or wait status.
 */
export class DataPlaneAgentStepExecutor {
	constructor(private readonly deps: DataPlaneAgentStepExecutorDeps) {}

	async executeRound(request: ExecuteAgentStepRoundRequest): Promise<DataPlaneAgentStepResult> {
		if (!isAgentStepConfig(request.config)) {
			throw new Error(`Invalid AgentStepConfig for step ${request.stepId}`);
		}

		const priorRound = this.deps.roundLedger.latest(request.executionId, request.stepId);
		const nextRound = priorRound ? priorRound.round + 1 : 0;

		if (nextRound >= request.config.maxRounds) {
			throw new Error(
				`Agent step ${request.stepId} exceeded maxRounds (${request.config.maxRounds})`,
			);
		}

		const host = new EngineV2DurableAgentHost({
			executionId: request.executionId,
			stepId: request.stepId,
			nodeId: request.nodeId,
			nodeName: request.nodeName,
			iteration: request.iteration,
			securityContext: request.securityContext,
			inlinePayloadLimitBytes:
				request.config.inlinePayloadLimitBytes ?? DEFAULT_INLINE_PAYLOAD_LIMIT_BYTES,
			blobStore: this.deps.blobStore,
			signalInbox: this.deps.signalInbox,
			redactionGuard: this.deps.redactionGuard,
			emitLifecycleEvent: this.deps.emitLifecycleEvent,
			clock: this.deps.clock,
		});

		const outcome = await executeSingleRound(host, request.modelDriver, {
			executionId: request.executionId,
			stepId: request.stepId,
			agentId: request.config.agentId,
			round: nextRound,
			initialSequence: request.initialSequence,
			securityContext: request.securityContext,
			priorSnapshotRef: priorRound?.snapshotRef,
			incomingPrompt: request.incomingPrompt,
			settledActions: request.settledActions,
		});

		const spawnedActions: SpawnedActionDeclaration[] = outcome.spawnedActions.map((action) => ({
			actionId: action.actionId,
			round: action.round,
			target: action.target,
			input: action.input as BoundedPayload<JsonValue>,
			requiresApproval: action.requiresApproval,
		}));

		const roundState: AgentStepRoundState = {
			executionId: request.executionId,
			stepId: request.stepId,
			round: outcome.round,
			status: outcome.status,
			snapshotRef: outcome.snapshotRef,
			turnDelta: outcome.turnDelta as unknown as BoundedPayload<JsonValue>,
			spawnedActionIds: spawnedActions.map((a) => a.actionId),
			recordedAt: host.nowIso(),
		};

		this.deps.roundLedger.append(roundState);

		return {
			status: outcome.status,
			roundState,
			nextSequence: outcome.nextSequence,
			spawnedActions,
			finalText: outcome.finalText,
		};
	}
}
