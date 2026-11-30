import { executeSingleRound, type RoundModelDriver, type SettledActionResult } from '@n8n/agents';
import {
	executionSecurityContextSchema,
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
	readonly admitRound?: (request: ExecuteAgentStepRoundRequest) => Promise<void> | void;
	readonly clock?: () => string;
}

interface FrozenStepBounds {
	readonly maxRounds: number;
	lastNextSequence: number;
}

/**
 * Stateless Data-Plane executor for `type: 'agent'` steps on Engine v2.
 * Runs exactly one bounded agent round per invocation, enforces per-step CAS
 * serialization, immutable round/sequence bounds, terminal-state guards, and
 * transactional signal acknowledgement after O(R) ledger persistence.
 */
export class DataPlaneAgentStepExecutor {
	private readonly inFlightSteps = new Set<string>();
	private readonly stepBounds = new Map<string, FrozenStepBounds>();

	constructor(private readonly deps: DataPlaneAgentStepExecutorDeps) {}

	private stepKey(executionId: string, stepId: string): string {
		return JSON.stringify([executionId, stepId]);
	}

	async executeRound(request: ExecuteAgentStepRoundRequest): Promise<DataPlaneAgentStepResult> {
		if (!isAgentStepConfig(request.config)) {
			throw new Error(`Invalid AgentStepConfig for step ${request.stepId}`);
		}

		// Fail-closed security context validation before admission or model invocation.
		const validatedSecurityContext = executionSecurityContextSchema.parse(request.securityContext);
		if (
			validatedSecurityContext.actor.kind === 'anonymous' ||
			validatedSecurityContext.authMethod === 'none'
		) {
			throw new Error(`Unauthenticated securityContext rejected for step ${request.stepId}`);
		}

		if (this.deps.admitRound) {
			await this.deps.admitRound(request);
		}

		const key = this.stepKey(request.executionId, request.stepId);
		if (this.inFlightSteps.has(key)) {
			throw new Error(
				`Concurrent agent round already in flight for ${request.executionId}/${request.stepId}`,
			);
		}

		this.inFlightSteps.add(key);
		try {
			const priorRound = this.deps.roundLedger.latest(request.executionId, request.stepId);
			if (priorRound && (priorRound.status === 'completed' || priorRound.status === 'failed')) {
				throw new Error(
					`Cannot resume terminal agent step ${request.stepId} (status: ${priorRound.status})`,
				);
			}

			const nextRound = priorRound ? priorRound.round + 1 : 0;

			let bounds = this.stepBounds.get(key);
			if (!bounds) {
				bounds = {
					maxRounds: request.config.maxRounds,
					lastNextSequence: request.initialSequence,
				};
				this.stepBounds.set(key, bounds);
			} else {
				if (request.config.maxRounds > bounds.maxRounds) {
					throw new Error(
						`Agent step ${request.stepId} cannot raise maxRounds from ${bounds.maxRounds} to ${request.config.maxRounds}`,
					);
				}
				if (request.initialSequence < bounds.lastNextSequence) {
					throw new Error(
						`Agent step ${request.stepId} cannot reset initialSequence from ${bounds.lastNextSequence} to ${request.initialSequence}`,
					);
				}
			}

			const effectiveMaxRounds = Math.min(bounds.maxRounds, request.config.maxRounds);
			if (nextRound >= effectiveMaxRounds) {
				throw new Error(`Agent step ${request.stepId} exceeded maxRounds (${effectiveMaxRounds})`);
			}

			const host = new EngineV2DurableAgentHost({
				executionId: request.executionId,
				stepId: request.stepId,
				nodeId: request.nodeId,
				nodeName: request.nodeName,
				iteration: request.iteration,
				securityContext: validatedSecurityContext,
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
				securityContext: validatedSecurityContext,
				priorSnapshotRef: priorRound?.snapshotRef,
				incomingPrompt: request.incomingPrompt,
				settledActions: request.settledActions,
				deferSignalAck: true,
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
			bounds.lastNextSequence = outcome.nextSequence;
			await host.ackSignals(request.executionId, request.stepId, outcome.consumedSignalIds ?? []);

			return {
				status: outcome.status,
				roundState,
				nextSequence: outcome.nextSequence,
				spawnedActions,
				finalText: outcome.finalText,
			};
		} finally {
			this.inFlightSteps.delete(key);
		}
	}
}
