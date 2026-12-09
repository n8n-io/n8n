import { createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import { WorkflowRepository } from '@n8n/db';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { createMember } from '../../../../test/integration/shared/db/users';
import { SecurityRuleAffectedWorkflow } from '../database/entities/security-rule-affected-workflow.entity';
import { SecurityRuleState } from '../database/entities/security-rule-state.entity';
import { SecurityRuleStateRepository } from '../database/repositories/security-rule-state.repository';

// Runs against the real database: the composite key, the insert-or-ignore and the
// cascading foreign keys live in the schema, so a mocked manager would not exercise them.

const ranAt = new Date('2026-01-01T00:00:00.000Z');

let repository: SecurityRuleStateRepository;
let user: User;

beforeAll(async () => {
	await testModules.loadModules(['security-center']);
	await testDb.init();
	repository = Container.get(SecurityRuleStateRepository);
});

beforeEach(async () => {
	const { manager } = Container.get(DataSource);
	await manager.createQueryBuilder().delete().from(SecurityRuleAffectedWorkflow).execute();
	await manager.createQueryBuilder().delete().from(SecurityRuleState).execute();
	await testDb.truncate(['WorkflowEntity', 'User']);
	user = await createMember();
});

afterAll(async () => {
	await testDb.terminate();
});

describe('SecurityRuleStateRepository', () => {
	test('stores a run with its affected workflows, and counts them per rule', async () => {
		const [first, second] = await Promise.all([createWorkflow(), createWorkflow()]);

		await repository.insertResults([
			{ ruleId: 'kept-rule', ranAt, decision: 'kept', affectedWorkflowIds: [first.id, second.id] },
			{ ruleId: 'resolved-rule', ranAt, decision: 'resolved', affectedWorkflowIds: [] },
		]);

		const rows = await repository.findAll();
		expect(rows.map(({ ruleId, decision }) => ({ ruleId, decision }))).toEqual(
			expect.arrayContaining([
				{ ruleId: 'kept-rule', decision: 'kept' },
				{ ruleId: 'resolved-rule', decision: 'resolved' },
			]),
		);
		expect(await repository.countAffectedWorkflows()).toEqual(new Map([['kept-rule', 2]]));
	});

	test('keeps the row that another instance wrote first', async () => {
		await repository.insertResults([
			{ ruleId: 'rule', ranAt, decision: 'resolved', affectedWorkflowIds: [] },
		]);
		await repository.insertResults([
			{ ruleId: 'rule', ranAt, decision: 'kept', affectedWorkflowIds: [] },
		]);

		expect((await repository.findByRuleId('rule'))?.decision).toBe('resolved');
	});

	test('adds and removes one affected workflow, and ignores a repeated add', async () => {
		const workflow = await createWorkflow();
		await repository.insertResults([
			{ ruleId: 'rule', ranAt, decision: 'kept', affectedWorkflowIds: [] },
		]);

		await repository.setWorkflowAffected('rule', workflow.id, true);
		await repository.setWorkflowAffected('rule', workflow.id, true);
		expect(await repository.countAffectedWorkflows()).toEqual(new Map([['rule', 1]]));

		await repository.setWorkflowAffected('rule', workflow.id, false);
		expect(await repository.countAffectedWorkflows()).toEqual(new Map());
	});

	test('drops the affected row when its workflow is deleted', async () => {
		const workflow = await createWorkflow();
		await repository.insertResults([
			{ ruleId: 'rule', ranAt, decision: 'kept', affectedWorkflowIds: [workflow.id] },
		]);

		await Container.get(WorkflowRepository).delete({ id: workflow.id });

		expect(await repository.countAffectedWorkflows()).toEqual(new Map());
		expect(await repository.findByRuleId('rule')).not.toBeNull();
	});

	test('replaces the affected workflows of a rescan and keeps the decision', async () => {
		const [first, second] = await Promise.all([createWorkflow(), createWorkflow()]);
		await repository.insertResults([
			{ ruleId: 'rule', ranAt, decision: 'kept', affectedWorkflowIds: [first.id] },
			{ ruleId: 'other-rule', ranAt, decision: 'kept', affectedWorkflowIds: [first.id] },
		]);
		const scannedAt = new Date('2026-02-01T00:00:00.000Z');

		await repository.replaceAffectedWorkflows(
			[{ ruleId: 'rule', affectedWorkflowIds: [second.id] }],
			scannedAt,
		);

		expect(await repository.countAffectedWorkflows()).toEqual(
			new Map([
				['rule', 1],
				['other-rule', 1],
			]),
		);
		const row = await repository.findByRuleId('rule');
		expect(row).toEqual(expect.objectContaining({ decision: 'kept', ranAt, scannedAt }));
		expect((await repository.findByRuleId('other-rule'))?.scannedAt).toEqual(ranAt);
	});

	test('records who ran the fix', async () => {
		await repository.insertResults([
			{ ruleId: 'rule', ranAt, decision: 'kept', affectedWorkflowIds: [] },
		]);

		await repository.markResolvedByOwner('rule', user.id);

		const row = await repository.findByRuleId('rule');
		expect(row).toEqual(expect.objectContaining({ override: 'resolved', overriddenById: user.id }));
		expect(row?.overriddenAt).toBeInstanceOf(Date);
	});
});
