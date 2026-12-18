import { UUID_V7_PATTERN } from '@n8n/constants';
import { v7 as uuidv7 } from 'uuid';

/** Tagged so a v1 id cannot reach a function that only handles v2 executions. */
export type ExecutionIdV2 = string & { readonly __brand: 'ExecutionIdV2' };

/** Tagged so an HP Engine (`wfrt-rs`) execution id stays distinct from v1 and v2 ids. */
export type ExecutionIdHp = string & { readonly __brand: 'ExecutionIdHp' };

const HP_EXECUTION_ID_PATTERN =
	/^hp-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A v1 id is numeric and a v2 id is a UUID, so the shape alone picks the backend. */
export const isExecutionIdV2 = (id: string): id is ExecutionIdV2 => UUID_V7_PATTERN.test(id);

/** HP Engine execution ids carry the `hp-` prefix followed by a UUIDv7. */
export const isExecutionIdHp = (id: string): id is ExecutionIdHp =>
	HP_EXECUTION_ID_PATTERN.test(id);

/** The v1 execution id column is a 32-bit integer (`SERIAL` on Postgres). */
const MAX_EXECUTION_ID_V1 = 2 ** 31 - 1;

/** Only a number that fits the v1 id column can name a row, so a larger one is refused. */
export const isExecutionIdV1 = (id: string): boolean =>
	/^\d+$/.test(id) && Number(id) <= MAX_EXECUTION_ID_V1;

/**
 * Mints an id for a run the control plane hands to the engine.
 *
 * The engine validates this shape on the wire and rejects anything else, so the
 * format is a contract, not a reason to import the engine's generator here.
 */
export const createExecutionIdV2 = (): ExecutionIdV2 => uuidv7() as ExecutionIdV2;

/** Mints a unique execution id for a run dispatched to the HP Engine (`wfrt-rs`). */
export const createExecutionIdHp = (): ExecutionIdHp => `hp-${uuidv7()}` as ExecutionIdHp;
