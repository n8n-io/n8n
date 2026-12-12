import { describe, expect, it } from 'vitest';

import { configs, rules } from './plugin.js';

describe('n8nCommunityNodesPlugin (CE-4091)', () => {
	it('registers no-internal-instance-data as an error in both recommended configs', () => {
		expect(rules).toHaveProperty('no-internal-instance-data');
		expect(configs.recommended.rules).toMatchObject({
			'@n8n/community-nodes/no-internal-instance-data': 'error',
		});
		expect(configs.recommendedWithoutN8nCloudSupport.rules).toMatchObject({
			'@n8n/community-nodes/no-internal-instance-data': 'error',
		});
	});
});
