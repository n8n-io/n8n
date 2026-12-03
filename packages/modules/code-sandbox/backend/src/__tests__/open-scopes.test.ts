import { CodeSandboxScopeClosedError, CodeSandboxShutdownError, OpenScopes } from '../open-scopes';

describe('OpenScopes', () => {
	it('returns the names of a scope once', () => {
		const openScopes = new OpenScopes(10);
		openScopes.add('e:1', ['a', 'b']);
		openScopes.add('e:1', ['b', 'c']);

		expect(openScopes.take('e:1')).toEqual(['a', 'b', 'c']);
		expect(openScopes.take('e:1')).toEqual([]);
	});

	it('aborts the signal of a scope at the take, and gives a new signal after it', () => {
		const openScopes = new OpenScopes(10);
		const closed = openScopes.add('e:1', ['a']);

		expect(openScopes.add('e:1', ['b'])).toBe(closed);
		expect(closed.aborted).toBe(false);
		openScopes.take('e:1');
		expect(closed.reason).toBeInstanceOf(CodeSandboxScopeClosedError);
		expect(openScopes.add('e:1', ['a']).aborted).toBe(false);
	});

	it('refuses a scope that is not open after the refusal of new scopes, and keeps the open ones', () => {
		const openScopes = new OpenScopes(10);
		openScopes.add('e:1', ['a']);

		expect(openScopes.newScopesRefused.aborted).toBe(false);
		openScopes.refuseNewScopes();

		expect(openScopes.newScopesRefused.reason).toBeInstanceOf(CodeSandboxShutdownError);
		expect(() => openScopes.add('e:2', ['b'])).toThrow(CodeSandboxShutdownError);
		expect(openScopes.add('e:1', ['c']).aborted).toBe(false);
		expect(openScopes.scopes()).toEqual(['e:1']);
	});

	it('returns no names for an unknown scope', () => {
		expect(new OpenScopes(10).take('e:1')).toEqual([]);
	});

	it('lists the scopes that are not taken', () => {
		const openScopes = new OpenScopes(10);
		openScopes.add('e:1', ['a']);
		openScopes.add('e:2', ['b']);
		openScopes.take('e:1');

		expect(openScopes.scopes()).toEqual(['e:2']);
	});

	it('drops the oldest scope when a new scope goes over the max', () => {
		const openScopes = new OpenScopes(2);
		openScopes.add('e:1', ['a']);
		openScopes.add('e:2', ['b']);
		openScopes.add('e:2', ['c']);
		openScopes.add('e:3', ['d']);

		expect(openScopes.scopes()).toEqual(['e:2', 'e:3']);
	});
});
