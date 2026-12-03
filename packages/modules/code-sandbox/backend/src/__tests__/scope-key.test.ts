import { buildRunScopeKey, buildSingleUseScopeKey, executionScopePrefix } from '../scope-key';

describe('buildRunScopeKey', () => {
	it('builds the key from the execution id and the run id', () => {
		expect(buildRunScopeKey('42', 'webhook', 'run-1')).toEqual({
			value: 'e:42:run:run-1',
			singleUse: false,
		});
	});

	it('adds a suffix for manual executions', () => {
		expect(buildRunScopeKey('42', 'manual', 'run-1')).toEqual({
			value: 'e:42:manual:run:run-1',
			singleUse: false,
		});
	});

	it('starts the key with the prefix of the execution, which a manual execution does not share', () => {
		const { value } = buildRunScopeKey('42', 'webhook', 'run-1');

		expect(value.startsWith(executionScopePrefix('42', 'webhook'))).toBe(true);
		expect(value.startsWith(executionScopePrefix('42', 'manual'))).toBe(false);
		expect(value.startsWith(executionScopePrefix('4', 'webhook'))).toBe(false);
	});
});

describe('buildSingleUseScopeKey', () => {
	it('builds a new single-use key on each call', () => {
		const first = buildSingleUseScopeKey();

		expect(first).toEqual({ value: expect.stringMatching(/^r:[0-9a-f-]{36}$/), singleUse: true });
		expect(buildSingleUseScopeKey().value).not.toBe(first.value);
	});
});
