import { parseEnvironmentPermissions } from '../environment-permissions';

describe('parseEnvironmentPermissions', () => {
	it('reads each action=mode pair and ignores spaces and empty entries', () => {
		expect(parseEnvironmentPermissions(' fetchUrl = blocked ,, webSearch=always_allow, ')).toEqual({
			permissions: { fetchUrl: 'blocked', webSearch: 'always_allow' },
			invalidEntries: [],
		});
	});

	it('returns nothing for an empty value', () => {
		expect(parseEnvironmentPermissions('')).toEqual({ permissions: {}, invalidEntries: [] });
	});

	it.each([
		['an unknown action', 'fetchURL=blocked'],
		['an unknown mode', 'fetchUrl=deny'],
		['a missing mode', 'fetchUrl'],
		['an extra =', 'fetchUrl=blocked=yes'],
		['an inherited object key', 'toString=blocked'],
		['a mode the preference tool does not support', 'createPreference=require_approval'],
	])('ignores %s and reports it', (_case, entry) => {
		expect(parseEnvironmentPermissions(`${entry},webSearch=blocked`)).toEqual({
			permissions: { webSearch: 'blocked' },
			invalidEntries: [entry],
		});
	});

	it('keeps the first mode of a repeated action and reports the repeat', () => {
		expect(parseEnvironmentPermissions('fetchUrl=blocked,fetchUrl=always_allow')).toEqual({
			permissions: { fetchUrl: 'blocked' },
			invalidEntries: ['fetchUrl=always_allow'],
		});
	});

	it('accepts the modes that the preference tool supports', () => {
		expect(
			parseEnvironmentPermissions('createPreference=blocked').permissions.createPreference,
		).toBe('blocked');
	});

	it('blocks executeNode when runWorkflow is blocked and executeNode is not listed', () => {
		expect(parseEnvironmentPermissions('runWorkflow=blocked').permissions).toEqual({
			runWorkflow: 'blocked',
			executeNode: 'blocked',
		});
	});

	it('keeps a listed executeNode when runWorkflow is blocked', () => {
		expect(
			parseEnvironmentPermissions('runWorkflow=blocked,executeNode=require_approval').permissions,
		).toEqual({ runWorkflow: 'blocked', executeNode: 'require_approval' });
	});

	it('does not set executeNode when runWorkflow is not blocked', () => {
		expect(parseEnvironmentPermissions('runWorkflow=always_allow').permissions).toEqual({
			runWorkflow: 'always_allow',
		});
	});
});
