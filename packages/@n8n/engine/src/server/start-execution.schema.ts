import { z } from 'zod/v3';

import { jsonValueSchema } from '../common';
import { MAX_SLOT_INDEX } from '../graph';

export const MAX_TRIGGER_SLOTS = MAX_SLOT_INDEX + 1;

const stepTypeSchema = z.enum(['trigger', 'v1-node', 'wait', 'subworkflow', 'batch']);

// The bounds live in `validateExecutableGraph`, which names the node in its error.
const retryPolicySchema = z.object({
	retryOn: z.literal('any-error'),
	stopAfter: z.object({ attempts: z.number() }),
	initialDelayMs: z.number().optional(),
	onExhausted: z.enum(['fail', 'continue']).optional(),
});

// Non-empty: lifecycle events reship both as identifiers.
const graphNodeSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	type: stepTypeSchema,
	config: z.unknown().optional(),
	idempotent: z.boolean().optional(),
	retryPolicy: retryPolicySchema.optional(),
});

const graphEdgeSchema = z.object({
	from: z.string(),
	to: z.string(),
	// Defaulted rather than optional so callers can omit the common 0/0 case while
	// the engine always sees a fully-populated edge.
	outputIndex: z.number().int().nonnegative().default(0),
	inputIndex: z.number().int().nonnegative().default(0),
	isBackEdge: z.boolean().optional(),
});

/** The graph a start request carries. Exported so a host can validate one it relays. */
export const workflowGraphSchema = z.object({
	nodes: z.array(graphNodeSchema),
	edges: z.array(graphEdgeSchema),
});

/** Trigger output slots. Empty means "no payload": send `null` or omit instead. */
export const triggerOutputsSchema = z.array(jsonValueSchema).min(1).max(MAX_TRIGGER_SLOTS);
