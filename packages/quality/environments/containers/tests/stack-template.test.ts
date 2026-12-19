import { describe, expect, test } from 'vitest';

import { canUseStackTemplate } from '../stack-template';
import type { StackConfig } from '../services/types';

describe('database templates', () => {
	test.each<StackConfig>([{}, { mains: 2, workers: 1 }, { env: { E2E_TESTS: 'true' } }])(
		'can initialize a fresh stack: %o',
		(config) => expect(canUseStackTemplate(config)).toBe(true),
	);

	test.each<StackConfig>([
		{ mains: 0, external: true },
		{ image: 'n8nio/n8n:old' },
		{ userHomeHostDir: '/data' },
		{ n8nContainer: { readOnlyRootfs: true } },
		{ files: [{ target: '/home/node/.n8n/database.sqlite', content: 'fixture' }] },
		{ env: { DB_TABLE_PREFIX: 'test_' } },
		{ env: { N8N_USER_FOLDER: '/data' } },
		{ env: { DB_POSTGRESDB_SCHEMA: 'other' } },
		{ unsetEnv: ['DB_TYPE'] },
		{ coverageHostDir: '/coverage' },
	])('leaves the database to the caller: %o', (config) => {
		expect(canUseStackTemplate(config)).toBe(false);
	});
});
