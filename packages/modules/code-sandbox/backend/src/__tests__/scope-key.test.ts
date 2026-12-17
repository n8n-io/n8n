import { buildExecutionScopeKey } from '../scope-key';

describe('buildExecutionScopeKey', () => {
	it('builds the key from the execution id', () => {
		expect(buildExecutionScopeKey('42', 'webhook')).toEqual({
			value: 'e:42',
			singleUse: false,
			executionId: '42',
		});
	});

	it('adds a suffix for manual executions', () => {
		expect(buildExecutionScopeKey('42', 'manual')).toEqual({
			value: 'e:42:manual',
			singleUse: false,
			executionId: '42',
		});
	});

	it('marks the key of a globally unique execution id', () => {
		expect(buildExecutionScopeKey('42', 'webhook', true)).toEqual({
			value: 'e:42',
			singleUse: false,
			executionId: '42',
			hasGloballyUniqueExecutionId: true,
		});
	});

	it('builds a new single-use key when the execution has no id', () => {
		const first = buildExecutionScopeKey(undefined, 'manual');
		const second = buildExecutionScopeKey(undefined, 'manual');

		expect(first).toEqual({ value: expect.stringMatching(/^r:[0-9a-f-]{36}$/), singleUse: true });
		expect(second.value).not.toBe(first.value);
	});
});
