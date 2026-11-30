import { z } from 'zod';

import type { JsonValue } from '../common';
import {
	boundedPayloadSchema,
	executionSecurityContextSchema,
	type BoundedPayload,
	type ExecutionSecurityContext,
} from './contracts';

export type ExecutionSignalKind = 'approval' | 'prompt' | 'abort' | 'pause';

/**
 * Durable external signal queued in `workflow_execution_signal` for an active
 * or waiting execution step (HITL approvals, mid-run prompts, pause, abort).
 */
export interface ExecutionSignal {
	readonly signalId: string;
	readonly executionId: string;
	readonly stepId: string;
	readonly signalSeq: number;
	readonly kind: ExecutionSignalKind;
	readonly idempotencyKey: string;
	readonly securityContext: ExecutionSecurityContext;
	readonly payload: BoundedPayload<JsonValue>;
	readonly createdAt: string;
	readonly consumedAt?: string;
}

export const executionSignalSchema = z.object({
	signalId: z.string().min(1),
	executionId: z.string().min(1),
	stepId: z.string().min(1),
	signalSeq: z.number().int().nonnegative(),
	kind: z.enum(['approval', 'prompt', 'abort', 'pause']),
	idempotencyKey: z.string().min(1),
	securityContext: executionSecurityContextSchema,
	payload: boundedPayloadSchema(z.custom<JsonValue>()),
	createdAt: z.string().datetime(),
	consumedAt: z.string().datetime().optional(),
});

export interface EnqueueSignalInput {
	readonly signalId: string;
	readonly executionId: string;
	readonly stepId: string;
	readonly kind: ExecutionSignalKind;
	readonly idempotencyKey: string;
	readonly securityContext: ExecutionSecurityContext;
	readonly payload: BoundedPayload<JsonValue>;
	readonly createdAt: string;
}

export interface ExecutionSignalInbox {
	enqueue(input: EnqueueSignalInput): ExecutionSignal;
	drainPending(executionId: string, stepId: string, consumedAt: string): readonly ExecutionSignal[];
	peekPending(executionId: string, stepId: string): readonly ExecutionSignal[];
	ackSignals?(
		executionId: string,
		stepId: string,
		signalIds: readonly string[],
		consumedAt: string,
	): void;
}

/**
 * Pure, deterministic in-memory signal inbox that enforces per-step monotonic
 * `signalSeq` ordering, collision-free keys, two-phase `peekPending` + `ackSignals`,
 * and idempotent deduplication by `idempotencyKey`.
 */
export class InMemoryExecutionSignalInbox implements ExecutionSignalInbox {
	private readonly queues = new Map<string, ExecutionSignal[]>();
	private readonly byIdempotency = new Map<string, ExecutionSignal>();

	private key(executionId: string, stepId: string): string {
		return JSON.stringify([executionId, stepId]);
	}

	private dedupKey(executionId: string, stepId: string, idempotencyKey: string): string {
		return JSON.stringify([executionId, stepId, idempotencyKey]);
	}

	enqueue(input: EnqueueSignalInput): ExecutionSignal {
		const k = this.key(input.executionId, input.stepId);
		const dk = this.dedupKey(input.executionId, input.stepId, input.idempotencyKey);
		const existing = this.byIdempotency.get(dk);
		if (existing) {
			return existing;
		}

		const queue = this.queues.get(k) ?? [];
		const signal: ExecutionSignal = executionSignalSchema.parse({
			...input,
			signalSeq: queue.length,
		});
		queue.push(signal);
		this.queues.set(k, queue);
		this.byIdempotency.set(dk, signal);
		return signal;
	}

	peekPending(executionId: string, stepId: string): readonly ExecutionSignal[] {
		const queue = this.queues.get(this.key(executionId, stepId)) ?? [];
		return queue.filter((s) => s.consumedAt === undefined);
	}

	ackSignals(
		executionId: string,
		stepId: string,
		signalIds: readonly string[],
		consumedAt: string,
	): void {
		if (signalIds.length === 0) return;
		const idSet = new Set(signalIds);
		const k = this.key(executionId, stepId);
		const queue = this.queues.get(k) ?? [];
		const updated = queue.map((signal) => {
			if (signal.consumedAt !== undefined || !idSet.has(signal.signalId)) return signal;
			const consumed: ExecutionSignal = { ...signal, consumedAt };
			this.byIdempotency.set(this.dedupKey(executionId, stepId, signal.idempotencyKey), consumed);
			return consumed;
		});
		this.queues.set(k, updated);
	}

	drainPending(
		executionId: string,
		stepId: string,
		consumedAt: string,
	): readonly ExecutionSignal[] {
		const k = this.key(executionId, stepId);
		const queue = this.queues.get(k) ?? [];
		const drained: ExecutionSignal[] = [];
		const updated = queue.map((signal) => {
			if (signal.consumedAt !== undefined) return signal;
			const consumed: ExecutionSignal = { ...signal, consumedAt };
			drained.push(consumed);
			this.byIdempotency.set(this.dedupKey(executionId, stepId, signal.idempotencyKey), consumed);
			return consumed;
		});
		this.queues.set(k, updated);
		return drained;
	}
}
