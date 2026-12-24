import { describe, expect, it } from 'vitest';

import { shardConfig } from './shard.js';

describe('shardConfig', () => {
	it('runs the shard from VITEST_SHARD and accepts an empty shard', () => {
		expect(shardConfig({ VITEST_SHARD: '2/4' })).toEqual({ shard: '2/4', passWithNoTests: true });
	});

	it.each([{}, { VITEST_SHARD: '' }])('does not shard for %j', (env) => {
		expect(shardConfig(env)).toEqual({});
	});
});
