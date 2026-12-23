import { z } from 'zod/v3';

import type { JsonValue } from '../common';

/** Cap on one batch, so a sender can never build a body the receiver rejects. */
export const MAX_LIFECYCLE_EVENTS_PER_BATCH = 500;

const executionFields = {
	executionId: z.string().min(1),
	/** Lets a consumer route the event without a round trip. */
	workflowId: z.string().min(1),
	/** When the transition was recorded, ISO-8601. */
	at: z.string().datetime(),
};

const stepFields = {
	executionId: z.string().min(1),
	stepId: z.string().min(1),
	nodeId: z.string().min(1),
	/** Saves a consumer a graph lookup. */
	nodeName: z.string().min(1),
	/** Loop iteration this step ran at; `0` for a node outside a loop. */
	iteration: z.number().int().nonnegative(),
	at: z.string().datetime(),
	/**
	 * Only on the events of a spawned step: the step that declared its action.
	 * Absent for a graph step.
	 */
	spawnedBy: z.object({ stepId: z.string().min(1) }).optional(),
};

/**
 * Set when this run of the step wrote entries to the step journal. The entries
 * of this attempt and round are final. A consumer that shows them reads them
 * from the data plane (`GET /:id/steps/:stepId/journal`). Absent when the run
 * wrote none.
 */
const journalRef = z
	.object({ attempt: z.number().int().positive(), round: z.number().int().nonnegative() })
	.optional();

/**
 * The attempt that failed. The engine always sets it. The orchestrator does not
 * know if the run wrote entries to the step journal, or in which rounds, so a
 * consumer reads all entries of the attempt.
 */
const failedJournalRef = z.object({ attempt: z.number().int().positive() }).optional();

/**
 * The error a failed step recorded, as persisted. `details` is opaque to the
 * engine, like a step's outputs, so only its presence is validated.
 */
const stepErrorSchema = z.object({
	name: z.string(),
	message: z.string(),
	stack: z.string().optional(),
	details: z.custom<JsonValue>().optional(),
});

/** The one definition of an event's shape. `LifecycleEvent` is inferred from it. */
export const lifecycleEventSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('execution:started'),
		...executionFields,
		// Must match `ExecutionMode`.
		mode: z.enum(['production', 'manual']),
		/** The host's finer execution mode. */
		hostMode: z.string().min(1),
	}),
	z.object({ type: z.literal('execution:completed'), ...executionFields }),
	z.object({ type: z.literal('execution:failed'), ...executionFields }),
	z.object({ type: z.literal('execution:cancelled'), ...executionFields }),
	z.object({
		type: z.literal('execution:waiting'),
		...executionFields,
		/** A waiting step accepts a resume request: a webhook, a form, an approval. */
		awaitsRequest: z.boolean(),
		/** The latest deadline among the waiting steps that only a deadline can end, ISO-8601. */
		lastDeadline: z.string().datetime().optional(),
	}),
	z.object({
		type: z.literal('step:started'),
		...stepFields,
		/**
		 * Only on the start of a spawned step: the context of its action, as the
		 * declaring step wrote it. Opaque to the engine.
		 *
		 * Absent when the step resumes from a wait, and when the serialized event
		 * was over the execution channel's frame limit.
		 */
		actionContext: z.custom<JsonValue>().optional(),
	}),
	z.object({
		type: z.literal('step:completed'),
		...stepFields,
		/**
		 * The slots the step produced, exactly as persisted. The one payload that
		 * carries data rather than identifiers, because it saves the host a read
		 * where freshness matters most. A slot's contents are opaque and can be
		 * large, so only the list is validated: walking every value cost the host
		 * more CPU than running the step did.
		 *
		 * Absent when the serialized event was over the execution channel's frame
		 * limit. The step still completed; a consumer that needs the outputs reads
		 * them from the data plane.
		 */
		outputs: z.array(z.custom<JsonValue>()).optional(),
		journalRef,
	}),
	z.object({
		type: z.literal('step:failed'),
		...stepFields,
		/**
		 * Rides along for the same reason outputs do: the host renders the failure
		 * at once, with no read. A sender over its size limit may drop `details`,
		 * then `stack`; the message always arrives.
		 */
		error: stepErrorSchema,
		journalRef: failedJournalRef,
	}),
	/** The step paused until a deadline or a resume request. It has no outcome yet. */
	z.object({ type: z.literal('step:waiting'), ...stepFields, journalRef }),
	/**
	 * The step declared actions, and the engine recorded them as round `round`.
	 * The step continues when the spawned steps of the round settle. It has no
	 * outcome yet. The events of the spawned steps follow this event.
	 */
	z.object({
		type: z.literal('step:round-recorded'),
		...stepFields,
		round: z.number().int().nonnegative(),
		journalRef,
	}),
]);

/** Body of the host's lifecycle event endpoint. */
export const lifecycleEventBatchSchema = z.object({
	events: z.array(lifecycleEventSchema).min(1).max(MAX_LIFECYCLE_EVENTS_PER_BATCH),
});

export type LifecycleEventBatch = z.infer<typeof lifecycleEventBatchSchema>;
