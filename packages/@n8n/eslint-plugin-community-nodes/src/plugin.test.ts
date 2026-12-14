import { describe, expect, it } from 'vitest';

import { configs, rules } from './plugin.js';

describe('n8nCommunityNodesPlugin (CE-4091)', () => {
	it('registers no-internal-instance-data as error and no-internal-workflow-data as warn in both recommended configs', () => {
		expect(rules).toHaveProperty('no-internal-instance-data');
		expect(rules).toHaveProperty('no-internal-workflow-data');
		expect(configs.recommended.rules).toMatchObject({
			'@n8n/community-nodes/no-internal-instance-data': 'error',
			'@n8n/community-nodes/no-internal-workflow-data': 'warn',
		});
		expect(configs.recommendedWithoutN8nCloudSupport.rules).toMatchObject({
			'@n8n/community-nodes/no-internal-instance-data': 'error',
			'@n8n/community-nodes/no-internal-workflow-data': 'warn',
		});
	});
});
