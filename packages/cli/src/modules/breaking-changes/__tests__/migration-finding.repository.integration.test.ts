import type { MigrationFindingStatus } from '@n8n/api-types';
import {
	createWorkflow,
	createWorkflowWithHistory,
	setActiveVersion,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { TransactionRunner, WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';

import { MigrationFindingSync } from '../database/entities/migration-finding-sync.entity';
import { MigrationFinding } from '../database/entities/migration-finding.entity';
import { MigrationFindingSyncRepository } from '../database/repositories/migration-finding-sync.repository';
import {
	MigrationFindingRepository,
	type NewMigrationFinding,
} from '../database/repositories/migration-finding.repository';

// Runs against the real database: the unique index, the check constraints and
// the cascade delete live in the schema, so a mocked manager would not exercise them.

const ctx = {};

let findingRepository: MigrationFindingRepository;
let findingTable: Repository<MigrationFinding>;
let syncRepository: MigrationFindingSyncRepository;
let syncTable: Repository<MigrationFindingSync>;

const finding = (
	workflowId: string,
	ruleId = 'removed-nodes-v3',
	targetVersion: NewMigrationFinding['targetVersion'] = 'v3',
): NewMigrationFinding => ({ targetVersion, ruleId, workflowId });

/** A fixed past timestamp, so a moved `statusChangedAt` is distinguishable from a kept one. */
const PAST = new Date('2026-01-01T00:00:00.000Z');

/** Inserts one open finding and pins its `statusChangedAt`; returns the id. */
async function insertWithStatusChangedAt(workflowId: string, statusChangedAt: Date) {
	await findingRepository.insertMany([finding(workflowId)], ctx);
	const [row] = await findingRepository.listForWorkflows('v3', [workflowId], ctx);
	await findingTable.update({ id: row.id }, { statusChangedAt });
	return row.id;
}

/** Moves the v3 finding of the rule on the workflow to `status`. */
async function setStatus(workflowId: string, ruleId: string, status: MigrationFindingStatus) {
	await findingTable.update({ targetVersion: 'v3', ruleId, workflowId }, { status });
}

beforeAll(async () => {
	await testModules.loadModules(['breaking-changes']);
	await testDb.init();
	findingRepository = Container.get(MigrationFindingRepository);
	findingTable = Container.get(DataSource).getRepository(MigrationFinding);
	syncRepository = Container.get(MigrationFindingSyncRepository);
	syncTable = Container.get(DataSource).getRepository(MigrationFindingSync);
});

beforeEach(async () => {
	await findingTable.delete({});
	await syncTable.delete({});
	await testDb.truncate(['WorkflowEntity']);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('MigrationFindingRepository', () => {
	describe('insertMany and listForWorkflows', () => {
		test('inserts findings as open and lists them for the given workflows only', async () => {
			const [first, second, other] = await Promise.all([
				createWorkflow(),
				createWorkflow(),
				createWorkflow(),
			]);
			await findingRepository.insertMany(
				[finding(first.id), finding(second.id), finding(other.id)],
				ctx,
			);

			const listed = await findingRepository.listForWorkflows('v3', [first.id, second.id], ctx);

			expect(listed.map((f) => f.workflowId).sort()).toEqual([first.id, second.id].sort());
			for (const row of listed) {
				expect(row.status).toBe('open');
				expect(row.note).toBeNull();
				expect(row.notifiedAt).toBeNull();
				expect(row.statusChangedAt).toBeInstanceOf(Date);
				expect(row.id).toEqual(expect.any(Number));
			}
		});

		test('inserts a finding with the status it is given', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany(
				[{ ...finding(workflow.id), status: 'fixed_unpublished' }],
				ctx,
			);

			const [row] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);

			expect(row.status).toBe('fixed_unpublished');
		});

		test('lists only findings for the requested target version', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany(
				[finding(workflow.id, 'rule-a', 'v2'), finding(workflow.id, 'rule-a', 'v3')],
				ctx,
			);

			const listed = await findingRepository.listForWorkflows('v2', [workflow.id], ctx);

			expect(listed).toHaveLength(1);
			expect(listed[0].targetVersion).toBe('v2');
		});

		test('returns an empty list for an empty id array', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany([finding(workflow.id)], ctx);

			expect(await findingRepository.listForWorkflows('v3', [], ctx)).toEqual([]);
		});

		test('does nothing for an empty finding array', async () => {
			await findingRepository.insertMany([], ctx);

			expect(await findingTable.count()).toBe(0);
		});

		test('keeps the existing row when the same finding is inserted again', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany([finding(workflow.id)], ctx);
			const [before] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			await findingRepository.markFixedForIds([before.id], ctx);

			await findingRepository.insertMany([finding(workflow.id)], ctx);

			const rows = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ id: before.id, status: 'fixed' });
		});

		test('inserts the new findings of a batch and ignores the ones that exist', async () => {
			const [first, second] = await Promise.all([createWorkflow(), createWorkflow()]);
			await findingRepository.insertMany([finding(first.id)], ctx);

			await findingRepository.insertMany([finding(first.id), finding(second.id)], ctx);

			const rows = await findingRepository.listForWorkflows('v3', [first.id, second.id], ctx);
			expect(rows.map((row) => row.workflowId).sort()).toEqual([first.id, second.id].sort());
		});

		test('accepts the same rule and workflow for another target version', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany([finding(workflow.id, 'rule-a', 'v2')], ctx);

			await findingRepository.insertMany([finding(workflow.id, 'rule-a', 'v3')], ctx);

			expect(await findingTable.count()).toBe(2);
		});

		test('rolls back the insert when the surrounding transaction fails', async () => {
			const workflow = await createWorkflow();

			await expect(
				Container.get(TransactionRunner).run(ctx, async (trxCtx) => {
					await findingRepository.insertMany([finding(workflow.id)], trxCtx);
					throw new Error('abort');
				}),
			).rejects.toThrow('abort');

			expect(await findingTable.count()).toBe(0);
		});
	});

	describe('updateStatusForIds', () => {
		test('updates status, note and statusChangedAt for the given ids only', async () => {
			const [target, untouched] = await Promise.all([createWorkflow(), createWorkflow()]);
			await findingRepository.insertMany([finding(target.id), finding(untouched.id)], ctx);
			const [before] = await findingRepository.listForWorkflows('v3', [target.id], ctx);

			await findingRepository.updateStatusForIds([before.id], 'wont_fix', 'Legacy flow', ctx);

			const [after] = await findingRepository.listForWorkflows('v3', [target.id], ctx);
			expect(after.status).toBe('wont_fix');
			expect(after.note).toBe('Legacy flow');
			expect(after.statusChangedAt.getTime()).toBeGreaterThanOrEqual(
				before.statusChangedAt.getTime(),
			);

			const [other] = await findingRepository.listForWorkflows('v3', [untouched.id], ctx);
			expect(other.status).toBe('open');
			expect(other.note).toBeNull();
		});

		test('keeps the existing note when note is undefined', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany([finding(workflow.id)], ctx);
			const [row] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			await findingRepository.updateStatusForIds([row.id], 'wont_fix', 'Keep me', ctx);

			await findingRepository.updateStatusForIds([row.id], 'notified', undefined, ctx);

			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('notified');
			expect(after.note).toBe('Keep me');
		});

		test('moves statusChangedAt on a real status transition', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);

			await findingRepository.updateStatusForIds([id], 'wont_fix', undefined, ctx);

			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.statusChangedAt.getTime()).toBeGreaterThan(PAST.getTime());
		});

		test('keeps statusChangedAt when the status does not change', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);

			await findingRepository.updateStatusForIds([id], 'open', undefined, ctx);

			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('open');
			expect(after.statusChangedAt.getTime()).toBe(PAST.getTime());
		});

		test('keeps statusChangedAt on a note-only edit', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);

			await findingRepository.updateStatusForIds([id], 'open', 'Edited note', ctx);

			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.note).toBe('Edited note');
			expect(after.statusChangedAt.getTime()).toBe(PAST.getTime());
		});

		test('does nothing for an empty id array', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany([finding(workflow.id)], ctx);

			await findingRepository.updateStatusForIds([], 'wont_fix', 'ignored', ctx);

			const [row] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(row.status).toBe('open');
		});
	});

	describe('markFixedForIds', () => {
		test('sets the status to fixed and keeps the note', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany([finding(workflow.id)], ctx);
			const [row] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			await findingRepository.updateStatusForIds([row.id], 'notified', 'Owner pinged', ctx);

			await findingRepository.markFixedForIds([row.id], ctx);

			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('fixed');
			expect(after.note).toBe('Owner pinged');
		});
	});

	describe('markNotifiedForIds', () => {
		test('sets the status to notified and records notifiedAt', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);

			await findingRepository.markNotifiedForIds([id], ctx);

			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('notified');
			expect(after.notifiedAt?.getTime()).toBeGreaterThan(PAST.getTime());
			expect(after.statusChangedAt.getTime()).toBeGreaterThan(PAST.getTime());
		});

		test('bumps notifiedAt on a reminder without moving statusChangedAt', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);
			await findingRepository.markNotifiedForIds([id], ctx);
			await findingTable.update({ id }, { statusChangedAt: PAST, notifiedAt: PAST });

			await findingRepository.markNotifiedForIds([id], ctx);

			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('notified');
			expect(after.notifiedAt?.getTime()).toBeGreaterThan(PAST.getTime());
			expect(after.statusChangedAt.getTime()).toBe(PAST.getTime());
		});

		test('leaves a finding that was resolved in the meantime as it is', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);
			await findingRepository.markFixedForIds([id], ctx);

			await findingRepository.markNotifiedForIds([id], ctx);

			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('fixed');
			expect(after.notifiedAt).toBeNull();
		});

		test('does nothing for an empty id array', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany([finding(workflow.id)], ctx);

			await findingRepository.markNotifiedForIds([], ctx);

			const [row] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(row.status).toBe('open');
			expect(row.notifiedAt).toBeNull();
		});
	});

	describe('countUnresolvedByRule', () => {
		test('counts open and notified findings, per rule, for the requested version', async () => {
			const [first, second, third] = await Promise.all([
				createWorkflow(),
				createWorkflow(),
				createWorkflow(),
			]);
			await findingRepository.insertMany(
				[
					finding(first.id, 'rule-a'),
					finding(second.id, 'rule-a'),
					finding(third.id, 'rule-a'),
					finding(first.id, 'rule-b'),
					finding(first.id, 'rule-a', 'v2'),
				],
				ctx,
			);
			const [fixed] = await findingRepository.listForWorkflows('v3', [third.id], ctx);
			await findingRepository.markFixedForIds([fixed.id], ctx);
			const [notified] = await findingRepository.listForWorkflows('v3', [second.id], ctx);
			await findingRepository.markNotifiedForIds([notified.id], ctx);

			const counts = await findingRepository.countUnresolvedByRule('v3', undefined, ctx);

			expect(counts.sort((a, b) => a.ruleId.localeCompare(b.ruleId))).toEqual([
				{ ruleId: 'rule-a', count: 2 },
				{ ruleId: 'rule-b', count: 1 },
			]);
		});

		test('does not count the findings of archived workflows', async () => {
			const [kept, archived] = await Promise.all([
				createWorkflow(),
				createWorkflow({ isArchived: true }),
			]);
			await findingRepository.insertMany(
				[
					finding(kept.id, 'rule-a'),
					finding(archived.id, 'rule-a'),
					finding(archived.id, 'rule-b'),
				],
				ctx,
			);
			const [wontFix] = await findingRepository.listForWorkflows('v3', [archived.id], ctx);
			await findingRepository.updateStatusForIds([wontFix.id], 'wont_fix', undefined, ctx);

			expect(await findingRepository.countUnresolvedByRule('v3', undefined, ctx)).toEqual([
				{ ruleId: 'rule-a', count: 1 },
			]);
			expect(await findingRepository.countWontFixByRule('v3', undefined, ctx)).toEqual([]);
			expect(await findingRepository.countDistinctUnresolvedWorkflows('v3', undefined, ctx)).toBe(
				1,
			);
			const listed = await findingRepository.listTriageableForRule('v3', 'rule-a', undefined, ctx);
			expect(listed.map(({ workflow }) => workflow.isArchived)).toEqual([false, true]);
		});

		test('counts a fixed_unpublished finding as unresolved', async () => {
			const [fixedUnpublished, fixed] = await Promise.all([createWorkflow(), createWorkflow()]);
			await findingRepository.insertMany(
				[
					{ ...finding(fixedUnpublished.id, 'rule-a'), status: 'fixed_unpublished' },
					finding(fixed.id, 'rule-a'),
				],
				ctx,
			);
			await setStatus(fixed.id, 'rule-a', 'fixed');

			expect(await findingRepository.countUnresolvedByRule('v3', undefined, ctx)).toEqual([
				{ ruleId: 'rule-a', count: 1 },
			]);
			expect(await findingRepository.countDistinctUnresolvedWorkflows('v3', undefined, ctx)).toBe(
				1,
			);
			expect(
				await findingRepository.listWorkflowIdsWithUnresolvedFindings(
					'v3',
					[fixedUnpublished.id, fixed.id],
					ctx,
				),
			).toEqual([fixedUnpublished.id]);
		});

		test('returns an empty list when the version has no open findings', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany([finding(workflow.id, 'rule-a', 'v2')], ctx);

			expect(await findingRepository.countUnresolvedByRule('v3', undefined, ctx)).toEqual([]);
		});
	});

	describe('countWontFixByRule', () => {
		test('counts wont_fix findings per rule for the requested version', async () => {
			const [first, second, third] = await Promise.all([
				createWorkflow(),
				createWorkflow(),
				createWorkflow(),
			]);
			await findingRepository.insertMany(
				[
					finding(first.id, 'rule-a'),
					finding(second.id, 'rule-a'),
					finding(third.id, 'rule-b'),
					finding(first.id, 'rule-c'),
					finding(first.id, 'rule-d', 'v2'),
				],
				ctx,
			);
			await setStatus(first.id, 'rule-a', 'wont_fix');
			await setStatus(second.id, 'rule-a', 'wont_fix');
			await setStatus(third.id, 'rule-b', 'fixed');
			await findingTable.update(
				{ targetVersion: 'v2', ruleId: 'rule-d', workflowId: first.id },
				{ status: 'wont_fix' },
			);

			expect(await findingRepository.countWontFixByRule('v3', undefined, ctx)).toEqual([
				{ ruleId: 'rule-a', count: 2 },
			]);
		});
	});

	describe('countDistinctUnresolvedWorkflows', () => {
		test('counts a workflow once even when several rules hit it, counts notified, and ignores fixed and other versions', async () => {
			const [first, second, third] = await Promise.all([
				createWorkflow(),
				createWorkflow(),
				createWorkflow(),
			]);
			await findingRepository.insertMany(
				[
					finding(first.id, 'rule-a'),
					finding(first.id, 'rule-b'),
					finding(second.id, 'rule-a'),
					finding(third.id, 'rule-a'),
					finding(third.id, 'rule-b', 'v2'),
				],
				ctx,
			);
			const [fixed] = await findingRepository.listForWorkflows('v3', [third.id], ctx);
			await findingRepository.markFixedForIds([fixed.id], ctx);
			const [notified] = await findingRepository.listForWorkflows('v3', [second.id], ctx);
			await findingRepository.markNotifiedForIds([notified.id], ctx);

			expect(await findingRepository.countDistinctUnresolvedWorkflows('v3', undefined, ctx)).toBe(
				2,
			);
		});

		test('returns zero when the version has no open findings', async () => {
			expect(await findingRepository.countDistinctUnresolvedWorkflows('v3', undefined, ctx)).toBe(
				0,
			);
		});
	});

	describe('listWorkflowIdsWithUnresolvedFindings', () => {
		test('returns each given workflow with an open or notified finding once, skipping fixed findings, other versions and other workflows', async () => {
			const [first, second, third, fourth] = await Promise.all([
				createWorkflow(),
				createWorkflow(),
				createWorkflow(),
				createWorkflow(),
			]);
			await findingRepository.insertMany(
				[
					finding(first.id, 'rule-a'),
					finding(first.id, 'rule-b'),
					finding(second.id, 'rule-a'),
					finding(third.id, 'rule-a', 'v2'),
					finding(fourth.id, 'rule-a'),
				],
				ctx,
			);
			const [fixed] = await findingRepository.listForWorkflows('v3', [second.id], ctx);
			await findingRepository.markFixedForIds([fixed.id], ctx);
			const [notified] = await findingRepository.listForWorkflows('v3', [fourth.id], ctx);
			await findingRepository.markNotifiedForIds([notified.id], ctx);

			const ids = await findingRepository.listWorkflowIdsWithUnresolvedFindings(
				'v3',
				[first.id, second.id, third.id, fourth.id],
				ctx,
			);

			expect(ids.sort()).toEqual([first.id, fourth.id].sort());
		});

		test('returns an empty list for an empty id array', async () => {
			expect(await findingRepository.listWorkflowIdsWithUnresolvedFindings('v3', [], ctx)).toEqual(
				[],
			);
		});
	});

	describe('listTriageableForRule', () => {
		test('returns each open, notified, fixed_unpublished and wont_fix finding of the rule with its status, workflow name, published state and last update', async () => {
			const published = await createWorkflowWithHistory({ name: 'Published flow' });
			await setActiveVersion(published.id, published.versionId);
			const [dismissed, fixed, notified, fixedUnpublished, otherRule] = await Promise.all([
				createWorkflow({ name: 'Dismissed flow' }),
				createWorkflow({ name: 'Fixed flow' }),
				createWorkflow({ name: 'Notified flow' }),
				createWorkflow({ name: 'Fixed unpublished flow' }),
				createWorkflow({ name: 'Other rule flow' }),
			]);
			await findingRepository.insertMany(
				[
					finding(published.id, 'rule-a'),
					finding(dismissed.id, 'rule-a'),
					finding(fixed.id, 'rule-a'),
					finding(notified.id, 'rule-a'),
					finding(fixedUnpublished.id, 'rule-a'),
					finding(otherRule.id, 'rule-b'),
					finding(published.id, 'rule-a', 'v2'),
				],
				ctx,
			);
			await setStatus(dismissed.id, 'rule-a', 'wont_fix');
			await setStatus(fixed.id, 'rule-a', 'fixed');
			const [notifiedRow] = await findingRepository.listForWorkflows('v3', [notified.id], ctx);
			await findingRepository.markNotifiedForIds([notifiedRow.id], ctx);
			await setStatus(fixedUnpublished.id, 'rule-a', 'fixed_unpublished');

			const listed = await findingRepository.listTriageableForRule('v3', 'rule-a', undefined, ctx);

			expect(listed.map((f) => f.workflowId).sort()).toEqual(
				[published.id, dismissed.id, notified.id, fixedUnpublished.id].sort(),
			);
			expect(listed.find((f) => f.workflowId === fixedUnpublished.id)?.status).toBe(
				'fixed_unpublished',
			);
			for (const row of listed) {
				expect(row.ruleId).toBe('rule-a');
				expect(row.id).toEqual(expect.any(Number));
				expect(row.workflow.updatedAt).toBeInstanceOf(Date);
			}

			const publishedFinding = listed.find((f) => f.workflowId === published.id);
			expect(publishedFinding?.status).toBe('open');
			expect(publishedFinding?.workflow).toMatchObject({
				id: published.id,
				name: 'Published flow',
				activeVersionId: published.versionId,
			});

			const dismissedFinding = listed.find((f) => f.workflowId === dismissed.id);
			expect(dismissedFinding?.status).toBe('wont_fix');
			expect(dismissedFinding?.workflow).toMatchObject({
				id: dismissed.id,
				name: 'Dismissed flow',
				activeVersionId: null,
			});

			const notifiedFinding = listed.find((f) => f.workflowId === notified.id);
			expect(notifiedFinding?.status).toBe('notified');
			expect(notifiedFinding?.notifiedAt).toBeInstanceOf(Date);
			expect(publishedFinding?.notifiedAt).toBeNull();
		});

		test('returns an empty list when the rule has no open or wont_fix findings', async () => {
			const [fixed, otherRule] = await Promise.all([createWorkflow(), createWorkflow()]);
			await findingRepository.insertMany(
				[finding(fixed.id, 'rule-a'), finding(otherRule.id, 'rule-b')],
				ctx,
			);
			await setStatus(fixed.id, 'rule-a', 'fixed');

			expect(await findingRepository.listTriageableForRule('v3', 'rule-a', undefined, ctx)).toEqual(
				[],
			);
		});
	});

	describe('workflow filter', () => {
		test('limits the counts and the rule list to the given workflows', async () => {
			const [first, second, third] = await Promise.all([
				createWorkflow(),
				createWorkflow(),
				createWorkflow(),
			]);
			await findingRepository.insertMany(
				[
					finding(first.id, 'rule-a'),
					finding(first.id, 'rule-b'),
					finding(second.id, 'rule-a'),
					finding(third.id, 'rule-a'),
				],
				ctx,
			);
			await setStatus(first.id, 'rule-b', 'wont_fix');
			await setStatus(second.id, 'rule-a', 'wont_fix');
			const inScope = [first.id, third.id];

			const counts = await findingRepository.countUnresolvedByRule('v3', inScope, ctx);
			expect(counts).toEqual([{ ruleId: 'rule-a', count: 2 }]);
			expect(await findingRepository.countWontFixByRule('v3', inScope, ctx)).toEqual([
				{ ruleId: 'rule-b', count: 1 },
			]);
			expect(await findingRepository.countDistinctUnresolvedWorkflows('v3', inScope, ctx)).toBe(2);
			const listed = await findingRepository.listTriageableForRule('v3', 'rule-a', inScope, ctx);
			expect(listed.map((row) => row.workflowId).sort()).toEqual([...inScope].sort());
		});

		test('an empty filter yields nothing without touching the table', async () => {
			const workflow = await createWorkflow();
			await findingRepository.insertMany([finding(workflow.id, 'rule-a')], ctx);

			expect(await findingRepository.countUnresolvedByRule('v3', [], ctx)).toEqual([]);
			expect(await findingRepository.countWontFixByRule('v3', [], ctx)).toEqual([]);
			expect(await findingRepository.countDistinctUnresolvedWorkflows('v3', [], ctx)).toBe(0);
			expect(await findingRepository.listTriageableForRule('v3', 'rule-a', [], ctx)).toEqual([]);
		});
	});

	describe('setTriageStatus', () => {
		const RULE_ID = 'removed-nodes-v3';

		test('sets open on a notified finding and clears notifiedAt', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);
			await findingRepository.markNotifiedForIds([id], ctx);

			const updated = await findingRepository.setTriageStatus(
				'v3',
				RULE_ID,
				workflow.id,
				'open',
				ctx,
			);

			expect(updated).toBe(true);
			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('open');
			expect(after.notifiedAt).toBeNull();
		});

		test.each(['wont_fix', 'open'] as const)(
			'sets %s on a fixed_unpublished finding',
			async (status) => {
				const workflow = await createWorkflow();
				await findingRepository.insertMany(
					[{ ...finding(workflow.id, RULE_ID), status: 'fixed_unpublished' }],
					ctx,
				);

				const updated = await findingRepository.setTriageStatus(
					'v3',
					RULE_ID,
					workflow.id,
					status,
					ctx,
				);

				expect(updated).toBe(true);
				const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
				expect(after.status).toBe(status);
			},
		);

		test('sets wont_fix on a notified finding and keeps notifiedAt', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);
			await findingRepository.markNotifiedForIds([id], ctx);

			const updated = await findingRepository.setTriageStatus(
				'v3',
				RULE_ID,
				workflow.id,
				'wont_fix',
				ctx,
			);

			expect(updated).toBe(true);
			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('wont_fix');
			expect(after.notifiedAt).toBeInstanceOf(Date);
		});

		test('sets wont_fix on an open finding and moves statusChangedAt', async () => {
			const workflow = await createWorkflow();
			await insertWithStatusChangedAt(workflow.id, PAST);

			const updated = await findingRepository.setTriageStatus(
				'v3',
				RULE_ID,
				workflow.id,
				'wont_fix',
				ctx,
			);

			expect(updated).toBe(true);
			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('wont_fix');
			expect(after.statusChangedAt.getTime()).toBeGreaterThan(PAST.getTime());
		});

		test('sets open on a wont_fix finding and moves statusChangedAt', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);
			await findingTable.update({ id }, { status: 'wont_fix', statusChangedAt: PAST });

			const updated = await findingRepository.setTriageStatus(
				'v3',
				RULE_ID,
				workflow.id,
				'open',
				ctx,
			);

			expect(updated).toBe(true);
			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('open');
			expect(after.statusChangedAt.getTime()).toBeGreaterThan(PAST.getTime());
		});

		test('returns true and keeps statusChangedAt when the status does not change', async () => {
			const workflow = await createWorkflow();
			await insertWithStatusChangedAt(workflow.id, PAST);

			const updated = await findingRepository.setTriageStatus(
				'v3',
				RULE_ID,
				workflow.id,
				'open',
				ctx,
			);

			expect(updated).toBe(true);
			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('open');
			expect(after.statusChangedAt.getTime()).toBe(PAST.getTime());
		});

		test('returns false and keeps the finding fixed when a sync marks it fixed after the read', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);
			const { manager } = findingTable;
			const findOne = manager.findOne.bind(manager);
			vi.spyOn(manager, 'findOne').mockImplementationOnce(async (...args) => {
				const row = await findOne(...args);
				await findingRepository.markFixedForIds([id], ctx);
				return row;
			});

			const updated = await findingRepository.setTriageStatus(
				'v3',
				RULE_ID,
				workflow.id,
				'wont_fix',
				ctx,
			);

			expect(updated).toBe(false);
			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('fixed');
		});

		test('returns false and keeps a fixed finding fixed', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);
			await findingRepository.markFixedForIds([id], ctx);

			const updated = await findingRepository.setTriageStatus(
				'v3',
				RULE_ID,
				workflow.id,
				'wont_fix',
				ctx,
			);

			expect(updated).toBe(false);
			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('fixed');
		});

		test('returns false when the finding does not exist', async () => {
			const workflow = await createWorkflow();

			expect(
				await findingRepository.setTriageStatus('v3', RULE_ID, workflow.id, 'wont_fix', ctx),
			).toBe(false);
			expect(await findingTable.count()).toBe(0);
		});

		test('changes only the finding of the given version, rule and workflow', async () => {
			const [target, other] = await Promise.all([createWorkflow(), createWorkflow()]);
			await findingRepository.insertMany(
				[
					finding(target.id, RULE_ID),
					finding(target.id, RULE_ID, 'v2'),
					finding(target.id, 'rule-b'),
					finding(other.id, RULE_ID),
				],
				ctx,
			);

			await findingRepository.setTriageStatus('v3', RULE_ID, target.id, 'wont_fix', ctx);

			const rows = await findingTable.find();
			const statusOf = (workflowId: string, ruleId: string, targetVersion: string) =>
				rows.find(
					(row) =>
						row.workflowId === workflowId &&
						row.ruleId === ruleId &&
						row.targetVersion === targetVersion,
				)?.status;
			expect(statusOf(target.id, RULE_ID, 'v3')).toBe('wont_fix');
			expect(statusOf(target.id, RULE_ID, 'v2')).toBe('open');
			expect(statusOf(target.id, 'rule-b', 'v3')).toBe('open');
			expect(statusOf(other.id, RULE_ID, 'v3')).toBe('open');
		});
	});

	describe('setTriageStatusForWorkflows', () => {
		const RULE_ID = 'removed-nodes-v3';

		test('sets the status on the findings of the given workflows and moves statusChangedAt', async () => {
			const [first, second] = await Promise.all([createWorkflow(), createWorkflow()]);
			await insertWithStatusChangedAt(first.id, PAST);
			await insertWithStatusChangedAt(second.id, PAST);

			await findingRepository.setTriageStatusForWorkflows(
				'v3',
				RULE_ID,
				[first.id, second.id],
				'wont_fix',
				ctx,
			);

			const rows = await findingRepository.listForWorkflows('v3', [first.id, second.id], ctx);
			expect(rows.map((row) => row.status)).toEqual(['wont_fix', 'wont_fix']);
			for (const row of rows) {
				expect(row.statusChangedAt.getTime()).toBeGreaterThan(PAST.getTime());
			}
		});

		test('keeps statusChangedAt on a finding that already has the status', async () => {
			const workflow = await createWorkflow();
			const id = await insertWithStatusChangedAt(workflow.id, PAST);
			await findingTable.update({ id }, { status: 'wont_fix', statusChangedAt: PAST });

			await findingRepository.setTriageStatusForWorkflows(
				'v3',
				RULE_ID,
				[workflow.id],
				'wont_fix',
				ctx,
			);

			const [after] = await findingRepository.listForWorkflows('v3', [workflow.id], ctx);
			expect(after.status).toBe('wont_fix');
			expect(after.statusChangedAt.getTime()).toBe(PAST.getTime());
		});

		test('keeps a fixed finding fixed and still updates the others', async () => {
			const [fixed, open] = await Promise.all([createWorkflow(), createWorkflow()]);
			const fixedId = await insertWithStatusChangedAt(fixed.id, PAST);
			await insertWithStatusChangedAt(open.id, PAST);
			await findingRepository.markFixedForIds([fixedId], ctx);

			await findingRepository.setTriageStatusForWorkflows(
				'v3',
				RULE_ID,
				[fixed.id, open.id],
				'wont_fix',
				ctx,
			);

			const rows = await findingTable.find();
			expect(rows.find((row) => row.workflowId === fixed.id)?.status).toBe('fixed');
			expect(rows.find((row) => row.workflowId === open.id)?.status).toBe('wont_fix');
		});

		test('changes only the findings of the given version, rule and workflows', async () => {
			const [target, other] = await Promise.all([createWorkflow(), createWorkflow()]);
			await findingRepository.insertMany(
				[
					finding(target.id, RULE_ID),
					finding(target.id, RULE_ID, 'v2'),
					finding(target.id, 'rule-b'),
					finding(other.id, RULE_ID),
				],
				ctx,
			);

			await findingRepository.setTriageStatusForWorkflows(
				'v3',
				RULE_ID,
				[target.id],
				'wont_fix',
				ctx,
			);

			const rows = await findingTable.find();
			const statusOf = (workflowId: string, ruleId: string, targetVersion: string) =>
				rows.find(
					(row) =>
						row.workflowId === workflowId &&
						row.ruleId === ruleId &&
						row.targetVersion === targetVersion,
				)?.status;
			expect(statusOf(target.id, RULE_ID, 'v3')).toBe('wont_fix');
			expect(statusOf(target.id, RULE_ID, 'v2')).toBe('open');
			expect(statusOf(target.id, 'rule-b', 'v3')).toBe('open');
			expect(statusOf(other.id, RULE_ID, 'v3')).toBe('open');
		});
	});

	describe('cascade delete', () => {
		test('deletes the findings of a deleted workflow and keeps the others', async () => {
			const [deleted, kept] = await Promise.all([createWorkflow(), createWorkflow()]);
			await findingRepository.insertMany([finding(deleted.id), finding(kept.id)], ctx);

			await Container.get(WorkflowRepository).delete({ id: deleted.id });

			expect(await findingTable.findBy({ workflowId: deleted.id })).toEqual([]);
			expect(await findingTable.findBy({ workflowId: kept.id })).toHaveLength(1);
		});
	});
});

describe('MigrationFindingSyncRepository', () => {
	test('getForVersion returns null when no scan ran for the version', async () => {
		expect(await syncRepository.getForVersion('v3', ctx)).toBeNull();
	});

	test('upsertForVersion inserts a record and then overwrites it', async () => {
		const firstSync = new Date('2026-01-01T00:00:00.000Z');
		await syncRepository.upsertForVersion(
			{ targetVersion: 'v3', syncedAt: firstSync, ruleSetFingerprint: 'fp-1' },
			ctx,
		);

		const inserted = await syncRepository.getForVersion('v3', ctx);
		expect(inserted?.syncedAt.getTime()).toBe(firstSync.getTime());
		expect(inserted?.ruleSetFingerprint).toBe('fp-1');

		const secondSync = new Date('2026-02-01T00:00:00.000Z');
		await syncRepository.upsertForVersion(
			{ targetVersion: 'v3', syncedAt: secondSync, ruleSetFingerprint: 'fp-2' },
			ctx,
		);

		const updated = await syncRepository.getForVersion('v3', ctx);
		expect(updated?.syncedAt.getTime()).toBe(secondSync.getTime());
		expect(updated?.ruleSetFingerprint).toBe('fp-2');
		expect(await syncTable.count()).toBe(1);
	});

	test('keeps the records of different target versions apart', async () => {
		const syncedAt = new Date('2026-01-01T00:00:00.000Z');
		await syncRepository.upsertForVersion(
			{ targetVersion: 'v2', syncedAt, ruleSetFingerprint: 'fp-v2' },
			ctx,
		);
		await syncRepository.upsertForVersion(
			{ targetVersion: 'v3', syncedAt, ruleSetFingerprint: 'fp-v3' },
			ctx,
		);

		expect((await syncRepository.getForVersion('v2', ctx))?.ruleSetFingerprint).toBe('fp-v2');
		expect((await syncRepository.getForVersion('v3', ctx))?.ruleSetFingerprint).toBe('fp-v3');
	});

	test('deleteForVersion removes the record of that version only', async () => {
		const syncedAt = new Date('2026-01-01T00:00:00.000Z');
		await syncRepository.upsertForVersion(
			{ targetVersion: 'v2', syncedAt, ruleSetFingerprint: 'fp-v2' },
			ctx,
		);
		await syncRepository.upsertForVersion(
			{ targetVersion: 'v3', syncedAt, ruleSetFingerprint: 'fp-v3' },
			ctx,
		);

		await syncRepository.deleteForVersion('v3', ctx);

		expect(await syncRepository.getForVersion('v3', ctx)).toBeNull();
		expect((await syncRepository.getForVersion('v2', ctx))?.ruleSetFingerprint).toBe('fp-v2');
	});

	test('deleteForVersion is a no-op when the version has no record', async () => {
		await expect(syncRepository.deleteForVersion('v3', ctx)).resolves.toBeUndefined();
		expect(await syncTable.count()).toBe(0);
	});

	test('reads and writes inside an active transaction and rolls back on failure', async () => {
		const syncedAt = new Date('2026-01-01T00:00:00.000Z');
		await syncRepository.upsertForVersion(
			{ targetVersion: 'v2', syncedAt, ruleSetFingerprint: 'fp-v2' },
			ctx,
		);

		await expect(
			Container.get(TransactionRunner).run(ctx, async (trxCtx) => {
				await syncRepository.upsertForVersion(
					{ targetVersion: 'v3', syncedAt, ruleSetFingerprint: 'fp-v3' },
					trxCtx,
				);
				expect((await syncRepository.getForVersion('v3', trxCtx))?.ruleSetFingerprint).toBe(
					'fp-v3',
				);
				await syncRepository.deleteForVersion('v2', trxCtx);
				expect(await syncRepository.getForVersion('v2', trxCtx)).toBeNull();
				throw new Error('abort');
			}),
		).rejects.toThrow('abort');

		expect(await syncRepository.getForVersion('v3', ctx)).toBeNull();
		expect((await syncRepository.getForVersion('v2', ctx))?.ruleSetFingerprint).toBe('fp-v2');
	});
});
