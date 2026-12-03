import { cloneExecutionCaller } from '../src/execution-caller';

describe('cloneExecutionCaller', () => {
	it('returns a defensive copy of user and client fields', () => {
		const source = {
			user: {
				id: 'user-1',
				email: 'maya@example.com',
				firstName: 'Maya',
				lastName: 'Lind',
			},
			client: {
				id: 'claude-code-client',
				name: 'Claude Code',
			},
		};

		const result = cloneExecutionCaller(source);

		expect(result).toEqual(source);
		expect(result).not.toBe(source);
		expect(result?.user).not.toBe(source.user);
		expect(result?.client).not.toBe(source.client);

		result!.user.email = 'tampered@example.com';
		result!.client!.name = 'Other';
		expect(source.user.email).toBe('maya@example.com');
		expect(source.client.name).toBe('Claude Code');
	});

	it('omits client when not provided', () => {
		const result = cloneExecutionCaller({
			user: {
				id: 'user-1',
				email: null,
				firstName: null,
				lastName: null,
			},
		});

		expect(result).toEqual({
			user: {
				id: 'user-1',
				email: null,
				firstName: null,
				lastName: null,
			},
		});
		expect('client' in result!).toBe(false);
	});

	it('drops unexpected fields and coerces non-string scalar fields', () => {
		const result = cloneExecutionCaller({
			extraRoot: 'secret',
			user: {
				id: 123,
				email: 'maya@example.com',
				firstName: { nested: true },
				lastName: undefined,
				extraUser: 'secret',
			},
			client: {
				id: 'client-1',
				name: 456,
				extraClient: { leak: true },
			},
		});

		expect(result).toEqual({
			user: {
				id: '',
				email: 'maya@example.com',
				firstName: null,
				lastName: null,
			},
			client: {
				id: 'client-1',
				name: null,
			},
		});
	});

	it('omits client when client is not a record', () => {
		for (const invalidClient of [null, undefined, 'client', 42, ['client']]) {
			const result = cloneExecutionCaller({
				user: {
					id: 'user-1',
					email: 'maya@example.com',
					firstName: 'Maya',
					lastName: 'Lind',
				},
				client: invalidClient,
			});

			expect(result).toEqual({
				user: {
					id: 'user-1',
					email: 'maya@example.com',
					firstName: 'Maya',
					lastName: 'Lind',
				},
			});
			expect('client' in result!).toBe(false);
		}
	});

	it('returns undefined when caller or caller.user is missing or not a record', () => {
		for (const invalidCaller of [
			undefined,
			null,
			'caller',
			123,
			[],
			{},
			{ user: null },
			{ user: undefined },
			{ user: 'user-1' },
			{ user: [] },
		]) {
			expect(cloneExecutionCaller(invalidCaller)).toBeUndefined();
		}
	});
});
