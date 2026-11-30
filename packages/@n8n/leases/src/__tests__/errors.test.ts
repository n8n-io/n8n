import { OperationalError, UnexpectedError } from '@n8n/errors';

import {
	DuplicateLeaseKindError,
	InvalidLeaseKindError,
	InvalidLeaseKindOptionsError,
	LeaseEndedError,
	UnknownLeaseKindError,
} from '../errors';

describe('LeaseEndedError', () => {
	it('extends OperationalError', () => {
		const error = new LeaseEndedError('lost');

		expect(error).toBeInstanceOf(OperationalError);
		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe('LeaseEndedError');
	});

	it('exposes the reason', () => {
		expect(new LeaseEndedError('shutdown').reason).toBe('shutdown');
	});

	it('has a warning level', () => {
		expect(new LeaseEndedError('lost').level).toBe('warning');
	});

	it('is not reported', () => {
		expect(new LeaseEndedError('lost').shouldReport).toBe(false);
	});

	it('carries the reason in extra', () => {
		expect(new LeaseEndedError('start-timeout').extra).toStrictEqual({ reason: 'start-timeout' });
	});

	it('has a fixed message', () => {
		expect(new LeaseEndedError('lost').message).toBe('The lease ended');
		expect(new LeaseEndedError('shutdown').message).toBe('The lease ended');
	});
});

describe.each([
	['InvalidLeaseKindError', InvalidLeaseKindError, 'Invalid lease kind name'],
	['DuplicateLeaseKindError', DuplicateLeaseKindError, 'Lease kind already registered'],
	['UnknownLeaseKindError', UnknownLeaseKindError, 'Unknown lease kind'],
])('%s', (className, ErrorClass, message) => {
	it('extends UnexpectedError', () => {
		const error = new ErrorClass('some kind');

		expect(error).toBeInstanceOf(UnexpectedError);
		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe(className);
	});

	it('exposes the kind', () => {
		expect(new ErrorClass('some kind').kind).toBe('some kind');
	});

	it('has an error level', () => {
		expect(new ErrorClass('some kind').level).toBe('error');
	});

	it('is reported', () => {
		expect(new ErrorClass('some kind').shouldReport).toBe(true);
	});

	it('carries the kind in extra', () => {
		expect(new ErrorClass('some kind').extra).toStrictEqual({ kind: 'some kind' });
	});

	it('keeps an empty kind as is', () => {
		const error = new ErrorClass('');

		expect(error.kind).toBe('');
		expect(error.extra).toStrictEqual({ kind: '' });
	});

	it('has a fixed message that does not contain the kind', () => {
		const first = new ErrorClass('bad kind: a/b!');
		const second = new ErrorClass('other, kind?');

		expect(first.message).toBe(message);
		expect(second.message).toBe(message);
		expect(first.message).not.toContain('bad kind');
	});
});

describe('InvalidLeaseKindOptionsError', () => {
	it('extends UnexpectedError', () => {
		const error = new InvalidLeaseKindOptionsError('kind', 'ttl', 1);

		expect(error).toBeInstanceOf(UnexpectedError);
		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe('InvalidLeaseKindOptionsError');
	});

	it('has an error level', () => {
		expect(new InvalidLeaseKindOptionsError('kind', 'ttl', 1).level).toBe('error');
	});

	it.each([
		['null', null],
		['a string', '5'],
		['Infinity', Infinity],
		['an object', { nested: true }],
		['undefined', undefined],
		['zero', 0],
		['false', false],
		['NaN', NaN],
		['an array', [1, 2]],
	])('exposes the kind, option and value for %s', (_label, value) => {
		const error = new InvalidLeaseKindOptionsError('my kind', 'ttlMs', value);

		expect(error.kind).toBe('my kind');
		expect(error.option).toBe('ttlMs');
		expect(error.value).toBe(value);
		expect(error.extra).toStrictEqual({ kind: 'my kind', option: 'ttlMs', value });
	});

	it('has a fixed message that does not contain the values', () => {
		const first = new InvalidLeaseKindOptionsError('first kind', 'ttlMs', 12345);
		const second = new InvalidLeaseKindOptionsError('second kind', 'renewMs', 'abc');

		expect(first.message).toBe('Invalid lease kind option');
		expect(second.message).toBe('Invalid lease kind option');
		expect(first.message).not.toContain('first kind');
		expect(first.message).not.toContain('ttlMs');
		expect(first.message).not.toContain('12345');
	});

	it('keeps the value by reference in the property and in extra', () => {
		const value = { nested: true };

		const error = new InvalidLeaseKindOptionsError('kind', 'ttlMs', value);

		expect(error.value).toBe(value);
		expect(error.extra?.value).toBe(value);
	});

	it('is reported', () => {
		expect(new InvalidLeaseKindOptionsError('kind', 'ttlMs', 1).shouldReport).toBe(true);
	});

	it('keeps the cause', () => {
		const cause = new Error('root');

		const error = new InvalidLeaseKindOptionsError('kind', 'ttlMs', 1, { cause });

		expect(error.cause).toBe(cause);
		expect(error.extra).toStrictEqual({ kind: 'kind', option: 'ttlMs', value: 1 });
	});

	it('has no cause when no options are passed', () => {
		expect(new InvalidLeaseKindOptionsError('kind', 'ttlMs', 1).cause).toBeUndefined();
	});
});
