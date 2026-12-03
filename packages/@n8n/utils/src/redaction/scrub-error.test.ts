import { scrubErrorCopy } from './scrub-error';

describe('scrubErrorCopy', () => {
	it('scrubs secrets from the message and the stack', () => {
		const error = new Error(
			'call to https://api.example.com/hook?token=abc used Bearer abcdefghijklmnop',
		);

		const copy = scrubErrorCopy(error);

		expect(copy).not.toBe(error);
		expect(copy.message).not.toContain('abcdefghijklmnop');
		expect(copy.message).not.toContain('token=abc');
		expect(copy.stack).not.toContain('abcdefghijklmnop');
		expect(copy.stack).not.toContain('token=abc');
	});

	it('keeps the error name and the stack frames', () => {
		const error = new TypeError('bad');

		const copy = scrubErrorCopy(error);

		expect(copy.name).toBe('TypeError');
		expect(copy.stack).toContain('scrub-error.test');
	});

	it('scrubs the whole cause chain', () => {
		const root = new Error('db password=hunter2hunter2 rejected');
		const error = new Error('outer', { cause: new Error('middle', { cause: root }) });

		const copy = scrubErrorCopy(error);

		const middle = copy.cause as Error;
		const scrubbedRoot = middle.cause as Error;
		expect(middle.message).toBe('middle');
		expect(scrubbedRoot.message).not.toContain('hunter2hunter2');
		expect(scrubbedRoot.stack).not.toContain('hunter2hunter2');
	});

	it('scrubs a cause that is not an error', () => {
		const copy = scrubErrorCopy(new Error('outer', { cause: 'token=abcdefghijklmnop' }));

		expect(copy.cause).toBe('[REDACTED]');
	});

	it('scrubs an object cause', () => {
		const copy = scrubErrorCopy(new Error('outer', { cause: { password: 'hunter2hunter2' } }));

		expect(copy.cause).toEqual(expect.any(String));
		expect(copy.cause).not.toContain('hunter2hunter2');
	});

	it.each([
		['a number', 42, '42'],
		['a boolean', true, 'true'],
		['a bigint', BigInt(7), '7'],
		['a symbol', Symbol('x'), 'symbol'],
		['a function', () => 'x', 'function'],
		['an object whose toJSON returns undefined', { toJSON: () => undefined }, 'object'],
	])('turns %s cause into text', (_, cause, expected) => {
		expect(scrubErrorCopy(new Error('outer', { cause })).cause).toBe(expected);
	});

	it('keeps only the type of an object cause that cannot be serialized', () => {
		const cause: Record<string, unknown> = { password: 'hunter2hunter2' };
		cause.self = cause;

		expect(scrubErrorCopy(new Error('outer', { cause })).cause).toBe('object');
	});

	it('keeps a missing stack missing', () => {
		const error = new Error('bad');
		error.stack = undefined;

		expect(scrubErrorCopy(error).stack).toBeUndefined();
	});

	it('drops properties other than name, message, stack and cause', () => {
		const error = Object.assign(new Error('bad'), {
			extra: { apiKey: 'sk-secret' },
			config: { headers: { Authorization: 'Bearer abcdefghijklmnop' } },
		});

		const copy = scrubErrorCopy(error);

		expect(copy).not.toHaveProperty('extra');
		expect(copy).not.toHaveProperty('config');
	});

	it('stops at a cyclic cause chain', () => {
		const a = new Error('a');
		const b = new Error('b', { cause: a });
		a.cause = b;

		expect(() => scrubErrorCopy(a)).not.toThrow();
	});
});
