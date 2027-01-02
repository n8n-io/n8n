import { testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { HardeningRuleState } from '../database/entities/hardening-rule-state.entity';
import { HardeningRuleStateRepository } from '../database/repositories/hardening-rule-state.repository';

// Runs against the real database: the insert-or-ignore lives in the schema's primary key, so a
// mocked manager would not exercise it.

const ranAt = new Date('2026-01-01T00:00:00.000Z');

let repository: HardeningRuleStateRepository;

beforeAll(async () => {
	await testModules.loadModules(['hardening-rules']);
	await testDb.init();
	repository = Container.get(HardeningRuleStateRepository);
});

beforeEach(async () => {
	await Container.get(DataSource)
		.manager.createQueryBuilder()
		.delete()
		.from(HardeningRuleState)
		.execute();
});

afterAll(async () => {
	await testDb.terminate();
});

describe('HardeningRuleStateRepository', () => {
	test('stores the scan results of a run', async () => {
		await repository.insertResults([
			{ ruleId: 'kept-rule', ranAt, scanResult: { decision: 'kept' } },
			{ ruleId: 'resolved-rule', ranAt, scanResult: { decision: 'resolved' } },
		]);

		const rows = await repository.findAll();
		expect(rows.map(({ ruleId, scanResult }) => ({ ruleId, scanResult }))).toEqual(
			expect.arrayContaining([
				{ ruleId: 'kept-rule', scanResult: { decision: 'kept' } },
				{ ruleId: 'resolved-rule', scanResult: { decision: 'resolved' } },
			]),
		);
	});

	test('keeps the row that another instance wrote first', async () => {
		await repository.insertResults([
			{ ruleId: 'rule', ranAt, scanResult: { decision: 'resolved' } },
		]);
		await repository.insertResults([{ ruleId: 'rule', ranAt, scanResult: { decision: 'kept' } }]);

		expect((await repository.findAll()).map(({ scanResult }) => scanResult)).toEqual([
			{ decision: 'resolved' },
		]);
	});
});
