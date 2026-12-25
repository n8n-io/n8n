import { OperationalError, UnexpectedError } from '@n8n/errors';

import type { LeaseEndReason } from './types';

/** The abort reason of a lease's signal. */
export class LeaseEndedError extends OperationalError {
	constructor(readonly reason: LeaseEndReason) {
		super('The lease ended', { extra: { reason } });
	}
}

export class InvalidLeaseKindError extends UnexpectedError {
	constructor(readonly kind: string) {
		super('Invalid lease kind name', { extra: { kind } });
	}
}

export class InvalidLeaseKindOptionsError extends UnexpectedError {
	constructor(
		readonly kind: string,
		readonly option: string,
		readonly value: unknown,
		options?: ErrorOptions,
	) {
		super('Invalid lease kind option', { ...options, extra: { kind, option, value } });
	}
}

export class DuplicateLeaseKindError extends UnexpectedError {
	constructor(readonly kind: string) {
		super('Lease kind already registered', { extra: { kind } });
	}
}

export class UnknownLeaseKindError extends UnexpectedError {
	constructor(readonly kind: string) {
		super('Unknown lease kind', { extra: { kind } });
	}
}
