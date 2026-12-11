import { testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { SecurityRuleState } from '../database/entities/security-rule-state.entity';
import { SecurityRuleStateRepository } from '../database/repositories/security-rule-state.repository';

// Runs against the real database: the insert-or-ignore lives in the schema's primary key, so a
// mocked manager would not exercise it.

const ranAt = new Date('2026-01-01T00:00:00.000Z');

let repository: SecurityRuleStateRepository;

beforeAll(async () => {
	await testModules.loadModules(['security-center']);
	await testDb.init();
	repository = Container.get(SecurityRuleStateRepository);
});

beforeEach(async () => {
	await Container.get(DataSource)
		.manager.createQueryBuilder()
		.delete()
		.from(SecurityRuleState)
		.execute();
});

afterAll(async () => {
	await testDb.terminate();
});

describe('SecurityRuleStateRepository', () => {
	test('stores the decisions of a run', async () => {
		await repository.insertResults([
			{ ruleId: 'kept-rule', ranAt, decision: 'kept' },
			{ ruleId: 'resolved-rule', ranAt, decision: 'resolved' },
		]);

		const rows = await repository.findAll();
		expect(rows.map(({ ruleId, decision }) => ({ ruleId, decision }))).toEqual(
			expect.arrayContaining([
				{ ruleId: 'kept-rule', decision: 'kept' },
				{ ruleId: 'resolved-rule', decision: 'resolved' },
			]),
		);
	});

	test('keeps the row that another instance wrote first', async () => {
		await repository.insertResults([{ ruleId: 'rule', ranAt, decision: 'resolved' }]);
		await repository.insertResults([{ ruleId: 'rule', ranAt, decision: 'kept' }]);

		expect((await repository.findAll()).map(({ decision }) => decision)).toEqual(['resolved']);
	});
});
