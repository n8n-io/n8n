import { z } from 'zod';

import type { JsonValue } from '../common';
import {
	blobRefSchema,
	boundedPayloadSchema,
	type BlobRef,
	type BoundedPayload,
} from './contracts';

/**
 * Tagged-union action target extending Engine v2 Shape B spawned steps so a
 * single `workflow_step_execution` table handles workflow-attached AI tools,
 * standalone agent tools, and nested sub-agents without AI-SDK coupling.
 */
export type ActionTarget =
	| {
			readonly kind: 'attached';
			readonly nodeId: string;
			readonly connectionType: string;
	  }
	| {
			readonly kind: 'tool';
			readonly toolName: string;
			readonly backend: 'node' | 'workflow' | 'sandbox' | 'mcp' | 'code';
			readonly toolCallId: string;
	  }
	| {
			readonly kind: 'sub-agent';
			readonly agentId: string;
			readonly projectId: string;
			readonly toolCallId: string;
	  };

export const actionTargetSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('attached'),
		nodeId: z.string().min(1),
		connectionType: z.string().min(1),
	}),
	z.object({
		kind: z.literal('tool'),
		toolName: z.string().min(1),
		backend: z.enum(['node', 'workflow', 'sandbox', 'mcp', 'code']),
		toolCallId: z.string().min(1),
	}),
	z.object({
		kind: z.literal('sub-agent'),
		agentId: z.string().min(1),
		projectId: z.string().min(1),
		toolCallId: z.string().min(1),
	}),
]);

export interface SpawnedActionDeclaration {
	readonly actionId: string;
	readonly round: number;
	readonly target: ActionTarget;
	readonly input: BoundedPayload<JsonValue>;
	readonly requiresApproval?: boolean;
}

export const spawnedActionDeclarationSchema = z.object({
	actionId: z.string().min(1),
	round: z.number().int().nonnegative(),
	target: actionTargetSchema,
	input: boundedPayloadSchema(z.custom<JsonValue>()),
	requiresApproval: z.boolean().optional(),
});

export type AgentRoundStatus =
	| 'running'
	| 'waiting_actions'
	| 'waiting_signal'
	| 'completed'
	| 'failed';

/**
 * Per-round persisted state for an agent step. Stores ONLY the append-only
 * `turnDelta` for this round plus a redacted `snapshotRef` pointer to full
 * checkpoint state, guaranteeing O(R) total Postgres storage across R rounds.
 */
export interface AgentStepRoundState {
	readonly executionId: string;
	readonly stepId: string;
	readonly round: number;
	readonly status: AgentRoundStatus;
	readonly snapshotRef: BlobRef;
	readonly turnDelta: BoundedPayload<JsonValue>;
	readonly spawnedActionIds: readonly string[];
	readonly recordedAt: string;
}

export const agentStepRoundStateSchema = z.object({
	executionId: z.string().min(1),
	stepId: z.string().min(1),
	round: z.number().int().nonnegative(),
	status: z.enum(['running', 'waiting_actions', 'waiting_signal', 'completed', 'failed']),
	snapshotRef: blobRefSchema,
	turnDelta: boundedPayloadSchema(z.custom<JsonValue>()),
	spawnedActionIds: z.array(z.string().min(1)),
	recordedAt: z.string().datetime(),
});

const TERMINAL_AGENT_ROUND_STATUSES = new Set<AgentRoundStatus>(['completed', 'failed']);

/**
 * Pure in-memory O(R) round ledger enforcing strictly monotonic round indices,
 * terminal-state immutability, and collision-free `(executionId, stepId)` keys.
 */
export class AgentRoundLedger {
	private readonly rounds = new Map<string, AgentStepRoundState[]>();

	private key(executionId: string, stepId: string): string {
		return JSON.stringify([executionId, stepId]);
	}

	append(entry: AgentStepRoundState): void {
		const validated = agentStepRoundStateSchema.parse(entry);
		const k = this.key(validated.executionId, validated.stepId);
		const list = this.rounds.get(k) ?? [];
		const expectedRound = list.length;
		if (validated.round !== expectedRound) {
			throw new Error(
				`Non-monotonic agent round for ${k}: expected ${expectedRound}, received ${validated.round}`,
			);
		}
		const latest = list[list.length - 1];
		if (latest && TERMINAL_AGENT_ROUND_STATUSES.has(latest.status)) {
			throw new Error(
				`Cannot append round for terminal agent step ${k} (status: ${latest.status})`,
			);
		}
		list.push(validated);
		this.rounds.set(k, list);
	}

	list(executionId: string, stepId: string): readonly AgentStepRoundState[] {
		return [...(this.rounds.get(this.key(executionId, stepId)) ?? [])];
	}

	latest(executionId: string, stepId: string): AgentStepRoundState | undefined {
		const list = this.rounds.get(this.key(executionId, stepId));
		return list?.[list.length - 1];
	}
}
