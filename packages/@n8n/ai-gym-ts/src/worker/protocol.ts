import type { GymLimits, GymRequest, GymResponse } from '../core/types';

/** The data that a worker gets when it starts. */
export interface WorkerStart {
	limits: Partial<GymLimits>;
	/** The IDs of the built-in providers to serve. All of them when undefined. */
	providers?: string[];
}

/**
 * A request body in a form that a message between threads can carry. A Buffer arrives as a
 * Uint8Array, an object as JSON text, and an object that is too deep for JSON text as a note.
 */
export type WireBody =
	| { kind: 'none' }
	| { kind: 'bytes'; value: Uint8Array }
	| { kind: 'text'; value: string }
	| { kind: 'object'; json: string }
	| { kind: 'too-deep' }
	| { kind: 'value'; value: unknown };

export interface WireRequest extends Omit<GymRequest, 'body'> {
	body: WireBody;
}

export type Command =
	| { op: 'createTenant'; handle: number; id: string }
	| { op: 'importTenant'; handle: number; id: string; snapshot: unknown }
	| { op: 'export'; handle: number }
	| { op: 'mintCredential'; handle: number; service: string }
	| { op: 'request'; handle: number; services: string[]; request: WireRequest }
	| { op: 'state'; handle: number; service: string }
	| { op: 'destroy'; handle: number }
	| { op: 'heapUsed' };

export type CommandMessage = Command & { seq: number };

export type ReplyMessage =
	| { seq: number; ok: true; value: unknown }
	| { seq: number; ok: false; error: string };

export type RequestReply = GymResponse | undefined;
