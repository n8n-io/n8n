import {
	createTeamProject,
	createWorkflow,
	createWorkflowHistory,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import {
	WorkflowHistoryRepository,
	WorkflowPublishedVersionRepository,
	WorkflowPublishHistoryRepository,
	WorkflowReviewRequestRepository,
	WorkflowReviewRequestWorkflowRepository,
} from '@n8n/db';
import type { IWorkflowDb, WorkflowHistory } from '@n8n/db';
import { Container } from '@n8n/di';
import { In } from '@n8n/typeorm';
import { RULES, type INode } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import {
	disposableRules,
	disposableSkipRules,
} from '@/services/pruning/workflow-history-compaction.service';
import { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';

describe('WorkflowHistoryRepository', () => {
	const testNode1 = {
		id: uuid(),
		name: 'testNode1',
		parameters: {},
		type: 'aNodeType',
		typeVersion: 1,
		position: [0, 0],
	} satisfies INode;

	const alwaysMergeRule = () => true;

	// Rows written in the same millisecond have no insertion order, so every version gets its own second.
	const secondsAgo = (seconds: number) => new Date(Date.now() - seconds * 1_000);

	// A readable version id of the 36 characters a real one has. Postgres pads a shorter workflow versionId.
	const vid = (prefix: string) => prefix.padEnd(36, '0');

	beforeAll(async () => {
		await testDb.init();
	});

	beforeEach(async () => {
		await testDb.truncate([
			'WorkflowReviewRequestWorkflow',
			'WorkflowReviewRequest',
			'WorkflowPublishedVersion',
			'WorkflowPublishHistory',
			// Before WorkflowHistory: workflow_entity.activeVersionId restricts the delete of its version.
			'WorkflowEntity',
			'WorkflowHistory',
			'Project',
			'User',
		]);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('pruneHistory', () => {
		it('should prune superseded version', async () => {
			const id1 = uuid();
			const id2 = uuid();

			const workflow = await createWorkflow({ versionId: id2 });
			await createWorkflowHistory(
				{ ...workflow, versionId: id1, nodes: [{ ...testNode1, parameters: { a: 'a' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(4) },
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: uuid(), nodes: [{ ...testNode1, parameters: { a: 'ab' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(3) },
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: uuid(), nodes: [{ ...testNode1, parameters: { a: 'abc' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(2) },
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: id2, nodes: [{ ...testNode1, parameters: { a: 'abcd' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(1) },
			);

			// ACT
			const repository = Container.get(WorkflowHistoryRepository);

			const tenMinsAgo = new Date();
			tenMinsAgo.setMinutes(tenMinsAgo.getMinutes() - 10);

			const aMinAgo = new Date();
			aMinAgo.setMinutes(aMinAgo.getMinutes() - 1);

			const nextMin = new Date();
			nextMin.setMinutes(nextMin.getMinutes() + 1);

			const inTenMins = new Date();
			inTenMins.setMinutes(inTenMins.getMinutes() + 10);

			{
				// Don't touch workflows younger than range
				const { deleted, seen } = await repository.pruneHistory(workflow.id, tenMinsAgo, aMinAgo, [
					RULES.mergeAdditiveChanges,
				]);
				expect(deleted).toBe(0);
				expect(seen).toBe(0);

				const history = await repository.find();
				expect(history.length).toBe(4);
			}

			{
				// Don't touch workflows older
				const { deleted, seen } = await repository.pruneHistory(workflow.id, nextMin, inTenMins, [
					RULES.mergeAdditiveChanges,
				]);
				expect(deleted).toBe(0);
				expect(seen).toBe(0);

				const history = await repository.find();
				expect(history.length).toBe(4);
			}

			{
				const { deleted, seen } = await repository.pruneHistory(workflow.id, aMinAgo, nextMin, [
					RULES.mergeAdditiveChanges,
				]);
				expect(seen).toBe(4);
				expect(deleted).toBe(3);

				const history = await repository.find();
				expect(history.length).toBe(1);
				expect(history).toEqual([expect.objectContaining({ versionId: id2 })]);
			}
		});
		it('should not prune non-additive version', async () => {
			const id1 = uuid();
			const id2 = uuid();

			const workflow = await createWorkflow({ versionId: id2 });
			await createWorkflowHistory(
				{ ...workflow, versionId: id1, nodes: [{ ...testNode1, parameters: { a: 'abcde' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(4) },
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: uuid(), nodes: [{ ...testNode1, parameters: { a: 'ab' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(3) },
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: uuid(), nodes: [{ ...testNode1, parameters: { a: 'abc' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(2) },
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: id2, nodes: [{ ...testNode1, parameters: { a: 'abcd' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(1) },
			);

			// ACT
			const repository = Container.get(WorkflowHistoryRepository);

			const tenMinsAgo = new Date();
			tenMinsAgo.setMinutes(tenMinsAgo.getMinutes() - 10);

			const aMinAgo = new Date();
			aMinAgo.setMinutes(aMinAgo.getMinutes() - 1);

			const nextMin = new Date();
			nextMin.setMinutes(nextMin.getMinutes() + 1);

			const inTenMins = new Date();
			inTenMins.setMinutes(inTenMins.getMinutes() + 10);

			{
				const { deleted, seen } = await repository.pruneHistory(workflow.id, aMinAgo, nextMin, [
					RULES.mergeAdditiveChanges,
				]);
				expect(seen).toBe(4);
				expect(deleted).toBe(2);

				const history = await repository.find();
				expect(history.length).toBe(2);
				expect(history).toEqual([
					expect.objectContaining({ versionId: id1 }),
					expect.objectContaining({ versionId: id2 }),
				]);
			}
		});

		it('should never prune previously active or named versions', async () => {
			// ARRANGE
			const id1 = uuid();
			const id2 = uuid();
			const id3 = uuid();
			const id4 = uuid();
			const id5 = uuid();

			const workflow = await createWorkflow({ versionId: id5 });
			await createWorkflowHistory(
				{ ...workflow, versionId: id1, nodes: [{ ...testNode1, parameters: { a: 'a' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(5) },
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: id2, nodes: [{ ...testNode1, parameters: { a: 'ab' } }] },
				undefined,
				undefined,
				{ name: 'aVersionName', createdAt: secondsAgo(4) },
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: id3, nodes: [{ ...testNode1, parameters: { a: 'abc' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(3) },
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: id4, nodes: [{ ...testNode1, parameters: { a: 'abcd' } }] },
				undefined,
				{ event: 'activated' },
				{ createdAt: secondsAgo(2) },
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: id5, nodes: [{ ...testNode1, parameters: { a: 'abcde' } }] },
				undefined,
				undefined,
				{ createdAt: secondsAgo(1) },
			);

			// ACT
			const repository = Container.get(WorkflowHistoryRepository);

			const aDayAgo = new Date();
			aDayAgo.setDate(aDayAgo.getDate() - 1);

			const nextDay = new Date();
			nextDay.setDate(nextDay.getDate() + 1);

			const { deleted, seen } = await repository.pruneHistory(workflow.id, aDayAgo, nextDay, [
				alwaysMergeRule,
			]);

			// ASSERT
			expect(seen).toBe(5);
			expect(deleted).toBe(2);

			const history = await repository.find();
			expect(history).toEqual([
				expect.objectContaining({ versionId: id2 }),
				expect.objectContaining({ versionId: id4 }),
				expect.objectContaining({ versionId: id5 }),
			]);

			const redo = await repository.pruneHistory(workflow.id, aDayAgo, nextDay, [alwaysMergeRule]);

			// ASSERT
			expect(redo.deleted).toBe(0);
			expect(redo.seen).toBe(3);
		});

		it('should not delete a version that was named after the versions were read', async () => {
			const id1 = uuid();
			const id2 = uuid();
			const workflow = await createWorkflow({ versionId: id2, nodes: [testNode1] });
			await createWorkflowHistory({ ...workflow, versionId: id1 }, undefined, undefined, {
				createdAt: secondsAgo(2),
			});
			await createWorkflowHistory({ ...workflow, versionId: id2 }, undefined, undefined, {
				createdAt: secondsAgo(1),
			});
			const repository = Container.get(WorkflowHistoryRepository);
			const originalDelete = repository.delete.bind(repository);
			const deleteSpy = vi
				.spyOn(repository, 'delete')
				.mockImplementationOnce(async (criteria: Parameters<typeof originalDelete>[0]) => {
					await repository.update({ versionId: id1 }, { name: 'named late' });
					return await originalDelete(criteria);
				});

			const aDayAgo = new Date(Date.now() - 24 * 60 * 60_000);
			const nextDay = new Date(Date.now() + 24 * 60 * 60_000);
			const { deleted } = await repository.pruneHistory(workflow.id, aDayAgo, nextDay, [
				alwaysMergeRule,
			]);
			deleteSpy.mockRestore();

			expect(deleted).toBe(0);
			const history = await repository.find({ order: { createdAt: 'ASC' } });
			expect(history).toEqual([
				expect.objectContaining({ versionId: id1, name: 'named late' }),
				expect.objectContaining({ versionId: id2 }),
			]);
		});

		it('should not delete a version that was described after the versions were read', async () => {
			const id1 = uuid();
			const id2 = uuid();
			const workflow = await createWorkflow({ versionId: id2, nodes: [testNode1] });
			await createWorkflowHistory({ ...workflow, versionId: id1 }, undefined, undefined, {
				createdAt: secondsAgo(2),
			});
			await createWorkflowHistory({ ...workflow, versionId: id2 }, undefined, undefined, {
				createdAt: secondsAgo(1),
			});
			const repository = Container.get(WorkflowHistoryRepository);
			const originalDelete = repository.delete.bind(repository);
			const deleteSpy = vi
				.spyOn(repository, 'delete')
				.mockImplementationOnce(async (criteria: Parameters<typeof originalDelete>[0]) => {
					await repository.update({ versionId: id1 }, { description: 'described late' });
					return await originalDelete(criteria);
				});

			const { deleted, seen } = await repository.pruneHistory(
				workflow.id,
				secondsAgo(60),
				new Date(),
				[alwaysMergeRule],
			);
			deleteSpy.mockRestore();

			expect({ seen, deleted }).toEqual({ seen: 2, deleted: 0 });
			await expect(repository.count()).resolves.toBe(2);
		});

		it('should keep the greatest versionId of versions with the same createdAt, whatever their insertion order', async () => {
			const createdAt = secondsAgo(30);
			const workflow = await createWorkflow({ versionId: vid('v-c'), nodes: [testNode1] });
			for (const versionId of [vid('v-b'), vid('v-c'), vid('v-a')]) {
				await createWorkflowHistory({ ...workflow, versionId }, undefined, undefined, {
					createdAt,
				});
			}
			const repository = Container.get(WorkflowHistoryRepository);

			const { deleted } = await repository.pruneHistory(workflow.id, secondsAgo(60), new Date(), [
				alwaysMergeRule,
			]);

			expect(deleted).toBe(2);
			const history = await repository.find();
			expect(history).toEqual([expect.objectContaining({ versionId: vid('v-c') })]);
		});

		it('should keep the current version of the workflow when another version shares its createdAt and sorts after it', async () => {
			const createdAt = secondsAgo(30);
			const workflow = await createWorkflow({ versionId: vid('v-a'), nodes: [testNode1] });
			for (const versionId of [vid('v-a'), vid('v-b')]) {
				await createWorkflowHistory({ ...workflow, versionId }, undefined, undefined, {
					createdAt,
				});
			}
			const repository = Container.get(WorkflowHistoryRepository);

			const { deleted } = await repository.pruneHistory(workflow.id, secondsAgo(60), new Date(), [
				alwaysMergeRule,
			]);

			expect(deleted).toBe(0);
			const remaining = (await repository.find()).map((v) => v.versionId).sort();
			expect(remaining).toEqual([vid('v-a'), vid('v-b')]);
		});

		it('should keep the current version of the workflow when a newer unnamed version follows it', async () => {
			const workflow = await createWorkflow({ versionId: vid('v-current'), nodes: [testNode1] });
			await createWorkflowHistory(
				{ ...workflow, versionId: vid('v-current') },
				undefined,
				undefined,
				{
					createdAt: secondsAgo(2),
				},
			);
			await createWorkflowHistory(
				{ ...workflow, versionId: vid('v-later') },
				undefined,
				undefined,
				{
					createdAt: secondsAgo(1),
				},
			);
			const repository = Container.get(WorkflowHistoryRepository);

			const { deleted } = await repository.pruneHistory(workflow.id, secondsAgo(60), new Date(), [
				alwaysMergeRule,
			]);

			expect(deleted).toBe(0);
			await expect(repository.count()).resolves.toBe(2);
		});

		it('should order a version with the same createdAt before a newer one, whatever its versionId', async () => {
			const workflow = await createWorkflow({ versionId: vid('v-a'), nodes: [testNode1] });
			await createWorkflowHistory({ ...workflow, versionId: vid('v-z') }, undefined, undefined, {
				createdAt: secondsAgo(2),
			});
			await createWorkflowHistory({ ...workflow, versionId: vid('v-a') }, undefined, undefined, {
				createdAt: secondsAgo(1),
			});
			const repository = Container.get(WorkflowHistoryRepository);

			await repository.pruneHistory(workflow.id, secondsAgo(60), new Date(), [alwaysMergeRule]);

			const history = await repository.find();
			expect(history).toEqual([expect.objectContaining({ versionId: vid('v-a') })]);
		});
	});
	describe('deleteEarlierThanExceptCurrentAndActive', () => {
		// Happy path: proves the setup deletes old, unreferenced versions while
		// keeping the current version.
		it('should delete old versions but keep the current version', async () => {
			const vCurrent = uuid();
			const vOld = uuid();

			const tenDaysAgo = new Date();
			tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);

			const oneDayAgo = new Date();
			oneDayAgo.setDate(oneDayAgo.getDate() - 1);

			const workflow = await createWorkflow({
				versionId: vCurrent,
				nodes: [{ ...testNode1, parameters: { a: 'current' } }],
			});
			// Old, unreferenced version (should be pruned)
			await createWorkflowHistory(
				{ ...workflow, versionId: vOld, nodes: [{ ...testNode1, parameters: { a: 'old' } }] },
				undefined,
				undefined,
				{ createdAt: tenDaysAgo },
			);
			// Current version history, also old — so it is a prune candidate by date
			// and survives only via the current-version (workflow_entity.versionId)
			// exclusion, not because it is too recent to delete.
			await createWorkflowHistory(workflow, undefined, undefined, { createdAt: tenDaysAgo });

			const repository = Container.get(WorkflowHistoryRepository);
			await repository.deleteEarlierThanExceptCurrentAndActive(
				oneDayAgo,
				false,
				new AbortController().signal,
			);

			const remainingIds = (await repository.find()).map((r) => r.versionId);
			expect(remainingIds).toContain(vCurrent);
			expect(remainingIds).not.toContain(vOld);
		});

		// A workflow_history row referenced by
		// workflow_published_version.publishedVersionId carries an ON DELETE
		// RESTRICT FK, so deleting it aborts the whole prune DELETE with
		// "SQLITE_CONSTRAINT: FOREIGN KEY constraint failed". The prune must
		// exclude published versions, mirroring the sibling pruneHistory().
		it('should preserve versions referenced by a published version', async () => {
			const vCurrent = uuid();
			const vPublished = uuid();
			const vOther = uuid();

			const tenDaysAgo = new Date();
			tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);

			const oneDayAgo = new Date();
			oneDayAgo.setDate(oneDayAgo.getDate() - 1);

			const workflow = await createWorkflow({
				versionId: vCurrent,
				nodes: [{ ...testNode1, parameters: { a: 'current' } }],
			});

			// Old version that is still the published version (RESTRICT FK)
			await createWorkflowHistory(
				{
					...workflow,
					versionId: vPublished,
					nodes: [{ ...testNode1, parameters: { a: 'published' } }],
				},
				undefined,
				undefined,
				{ createdAt: tenDaysAgo },
			);
			// Old version that is NOT referenced anywhere (should be pruned)
			await createWorkflowHistory(
				{ ...workflow, versionId: vOther, nodes: [{ ...testNode1, parameters: { a: 'other' } }] },
				undefined,
				undefined,
				{ createdAt: tenDaysAgo },
			);
			// Current version history (recent)
			await createWorkflowHistory(workflow);

			// The published version has advanced away from current/active
			await Container.get(WorkflowPublishedVersionRepository).setPublishedVersion(
				workflow.id,
				vPublished,
			);

			const repository = Container.get(WorkflowHistoryRepository);

			// Must not throw SQLITE_CONSTRAINT: FOREIGN KEY constraint failed
			await repository.deleteEarlierThanExceptCurrentAndActive(
				oneDayAgo,
				false,
				new AbortController().signal,
			);

			const remainingIds = (await repository.find()).map((r) => r.versionId);
			expect(remainingIds).toContain(vPublished); // preserved: referenced as published
			expect(remainingIds).toContain(vCurrent); // preserved: current version
			expect(remainingIds).not.toContain(vOther); // pruned: old and unreferenced
		});

		// The open-review exclusion must hold even when named-version preservation
		// is off (unlicensed), because review pins are named versions and would
		// otherwise be pruned mid-review. A closed review no longer protects its pin.
		it('should preserve versions pinned by an open review but not by a closed one', async () => {
			const vCurrent = uuid();
			const vOpenPinned = uuid();
			const vClosedPinned = uuid();

			const tenDaysAgo = new Date();
			tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);

			const oneDayAgo = new Date();
			oneDayAgo.setDate(oneDayAgo.getDate() - 1);

			const workflow = await createWorkflow({
				versionId: vCurrent,
				nodes: [{ ...testNode1, parameters: { a: 'current' } }],
			});
			await createWorkflowHistory(
				{
					...workflow,
					versionId: vOpenPinned,
					nodes: [{ ...testNode1, parameters: { a: 'open-pinned' } }],
				},
				undefined,
				undefined,
				{ createdAt: tenDaysAgo, name: 'Open review pin' },
			);
			await createWorkflowHistory(
				{
					...workflow,
					versionId: vClosedPinned,
					nodes: [{ ...testNode1, parameters: { a: 'closed-pinned' } }],
				},
				undefined,
				undefined,
				{ createdAt: tenDaysAgo, name: 'Closed review pin' },
			);
			await createWorkflowHistory(workflow);

			const project = await createTeamProject('Reviews Project');
			const requestRepository = Container.get(WorkflowReviewRequestRepository);
			const linkRepository = Container.get(WorkflowReviewRequestWorkflowRepository);

			const openRequest = await requestRepository.createRequest(
				{ projectId: project.id, title: 'Open review', createdById: null },
				{},
			);
			await linkRepository.createWorkflowRow(
				{
					workflowReviewRequestId: openRequest.id,
					workflowId: workflow.id,
					workflowVersionId: vOpenPinned,
				},
				{},
			);

			const closedRequest = await requestRepository.createRequest(
				{ projectId: project.id, title: 'Closed review', state: 'closed', createdById: null },
				{},
			);
			await linkRepository.createWorkflowRow(
				{
					workflowReviewRequestId: closedRequest.id,
					workflowId: workflow.id,
					workflowVersionId: vClosedPinned,
				},
				{},
			);

			const repository = Container.get(WorkflowHistoryRepository);

			// preserveNamedVersions = false: the name on the pins must not save them here
			await repository.deleteEarlierThanExceptCurrentAndActive(
				oneDayAgo,
				false,
				new AbortController().signal,
			);

			const remainingIds = (await repository.find()).map((r) => r.versionId);
			expect(remainingIds).toContain(vOpenPinned); // preserved: pinned by an open review
			expect(remainingIds).not.toContain(vClosedPinned); // pruned: its review is closed

			// The pin was nulled by the FK, not left dangling
			const closedLinkRows = await linkRepository.findByRequestId(closedRequest.id, {});
			expect(closedLinkRows[0]?.workflowVersionId).toBeNull();
		});

		describe('in batches', () => {
			type PruneSelect = {
				findPrunableVersionIds: (
					date: Date,
					preserveNamedVersions: boolean,
					after: string | undefined,
				) => Promise<string[]>;
			};

			const OLD = new Date(Date.now() - 10 * 86_400_000);
			const PRUNE_BEFORE = new Date(Date.now() - 86_400_000);
			let BATCH_SIZE: number;
			let PRUNABLE_COUNT: number;

			beforeAll(() => {
				BATCH_SIZE = Container.get(WorkflowHistoryRepository).pruneBatchSize;
				PRUNABLE_COUNT = 2 * BATCH_SIZE;
			});

			afterEach(() => {
				vi.restoreAllMocks();
			});

			const spyOnPruneSelect = (
				wrap: (ids: string[], after: string | undefined) => string[],
			): void => {
				const repository = Container.get(WorkflowHistoryRepository);
				const select = repository as unknown as PruneSelect;
				const original = select.findPrunableVersionIds.bind(repository);
				vi.spyOn(select, 'findPrunableVersionIds').mockImplementation(
					async (date, preserveNamedVersions, after) =>
						wrap(await original(date, preserveNamedVersions, after), after),
				);
			};

			const insertOldVersions = async (workflowId: string, count: number): Promise<string[]> => {
				const repository = Container.get(WorkflowHistoryRepository);
				const versionIds = Array.from({ length: count }, () => uuid());
				await repository.insert(
					versionIds.map((versionId) =>
						repository.create({
							workflowId,
							versionId,
							nodes: [testNode1],
							connections: {},
							authors: 'Test User',
							autosaved: false,
							createdAt: OLD,
						}),
					),
				);
				return versionIds;
			};

			const remainingIds = async (): Promise<string[]> => {
				const rows = await Container.get(WorkflowHistoryRepository).find({
					select: { versionId: true },
				});
				return rows.map((row) => row.versionId).sort();
			};

			it('should delete every prunable version across several batches', async () => {
				const vCurrent = uuid();
				const workflow = await createWorkflow({ versionId: vCurrent, nodes: [testNode1] });
				await createWorkflowHistory(workflow, undefined, undefined, { createdAt: OLD });
				await insertOldVersions(workflow.id, PRUNABLE_COUNT);

				await Container.get(WorkflowHistoryRepository).deleteEarlierThanExceptCurrentAndActive(
					PRUNE_BEFORE,
					false,
					new AbortController().signal,
				);

				expect(await remainingIds()).toEqual([vCurrent]);
			});

			it('should stop before the next batch when the signal aborts during a run', async () => {
				const workflow = await createWorkflow({ versionId: uuid(), nodes: [testNode1] });
				await insertOldVersions(workflow.id, PRUNABLE_COUNT);
				const controller = new AbortController();
				let selects = 0;
				spyOnPruneSelect((ids) => {
					if (++selects === 2) controller.abort();
					return ids;
				});

				await Container.get(WorkflowHistoryRepository).deleteEarlierThanExceptCurrentAndActive(
					PRUNE_BEFORE,
					false,
					controller.signal,
				);

				expect(await remainingIds()).toHaveLength(PRUNABLE_COUNT - BATCH_SIZE);
			});

			it('should keep a version that became protected after the select', async () => {
				const vCurrent = uuid();
				const workflow = await createWorkflow({ versionId: vCurrent, nodes: [testNode1] });
				await createWorkflowHistory(workflow, undefined, undefined, { createdAt: OLD });
				await insertOldVersions(workflow.id, 1);
				spyOnPruneSelect((ids) => [...ids, vCurrent]);

				await Container.get(WorkflowHistoryRepository).deleteEarlierThanExceptCurrentAndActive(
					PRUNE_BEFORE,
					false,
					new AbortController().signal,
				);

				expect(await remainingIds()).toEqual([vCurrent]);
			});

			it('should read each batch after the last ID of the previous batch', async () => {
				const workflow = await createWorkflow({ versionId: uuid(), nodes: [testNode1] });
				await insertOldVersions(workflow.id, PRUNABLE_COUNT);
				const batches: Array<{ after: string | undefined; ids: string[] }> = [];
				spyOnPruneSelect((ids, after) => {
					batches.push({ after, ids });
					return ids;
				});

				await Container.get(WorkflowHistoryRepository).deleteEarlierThanExceptCurrentAndActive(
					PRUNE_BEFORE,
					false,
					new AbortController().signal,
				);

				expect(batches.map(({ after }) => after)).toEqual([
					undefined,
					...batches.slice(0, -1).map(({ ids }) => ids.at(-1)),
				]);
			});
		});
	});

	describe('MCP versions', () => {
		const MCP_AUTHOR = 'Alice (via MCP)';
		const HOUR = 60 * 60_000;
		const MINUTE = 60_000;
		const NO_ENGINE = {};
		const ENGINE_V2 = { engineType: 'v2' as const };

		const mcpVersion = async (
			workflow: IWorkflowDb,
			versionId: string,
			createdAt: Date,
			overrides: Partial<WorkflowHistory> = {},
		) =>
			await createWorkflowHistory({ ...workflow, versionId }, undefined, undefined, {
				authors: MCP_AUTHOR,
				isDisposable: true,
				name: 'Saved over MCP',
				createdAt,
				...overrides,
			});

		const pinInOpenReview = async (workflowId: string, versionId: string) => {
			const project = await createTeamProject('Reviews Project');
			const request = await Container.get(WorkflowReviewRequestRepository).createRequest(
				{ projectId: project.id, title: 'Open review', createdById: null },
				{},
			);
			await Container.get(WorkflowReviewRequestWorkflowRepository).createWorkflowRow(
				{ workflowReviewRequestId: request.id, workflowId, workflowVersionId: versionId },
				{},
			);
		};

		const remainingIds = async (): Promise<string[]> => {
			const rows = await Container.get(WorkflowHistoryRepository).find({
				select: { versionId: true },
			});
			return rows.map((row) => row.versionId).sort();
		};

		it('should save a version with updatedAt equal to createdAt', async () => {
			const workflow = await createWorkflow({ nodes: [testNode1] });

			await Container.get(WorkflowHistoryService).saveVersion(
				'Alice',
				workflow,
				workflow.id,
				false,
				'n8n-mcp',
			);

			const saved = await Container.get(WorkflowHistoryRepository).findOneByOrFail({
				versionId: workflow.versionId,
			});
			expect(saved.updatedAt).toEqual(saved.createdAt);
		});

		it('should clear the MCP flag when a review names the version', async () => {
			const workflow = await createWorkflow({ nodes: [testNode1] });
			await mcpVersion(workflow, workflow.versionId, secondsAgo(1));
			const repository = Container.get(WorkflowHistoryRepository);

			await repository.updateVersionMetadata(
				{ workflowId: workflow.id, versionId: workflow.versionId, name: 'Release candidate' },
				{},
			);

			const named = await repository.findOneByOrFail({ versionId: workflow.versionId });
			expect(named.isDisposable).toBe(false);
		});

		it('should prune a named disposable version and keep a version named by a person when named versions are preserved', async () => {
			const vCurrent = uuid();
			const vMcp = uuid();
			const vHuman = uuid();
			const tenDaysAgo = new Date(Date.now() - 10 * 24 * HOUR);
			const workflow = await createWorkflow({ versionId: vCurrent, nodes: [testNode1] });
			await mcpVersion(workflow, vMcp, tenDaysAgo);
			await createWorkflowHistory({ ...workflow, versionId: vHuman }, undefined, undefined, {
				name: 'Release',
				createdAt: tenDaysAgo,
			});
			await createWorkflowHistory(workflow);

			await Container.get(WorkflowHistoryRepository).deleteEarlierThanExceptCurrentAndActive(
				new Date(Date.now() - 24 * HOUR),
				true,
				new AbortController().signal,
			);

			expect(await remainingIds()).toEqual([vCurrent, vHuman].sort());
		});

		it('should merge a named disposable version and keep a version named by a person', async () => {
			const vMcp = uuid();
			const vRenamed = uuid();
			const vCurrent = uuid();
			const workflow = await createWorkflow({ versionId: vCurrent, nodes: [testNode1] });
			await mcpVersion(workflow, vMcp, secondsAgo(3));
			await mcpVersion(workflow, vRenamed, secondsAgo(2), {
				name: 'Renamed by Alice',
				isDisposable: false,
			});
			await mcpVersion(workflow, vCurrent, secondsAgo(1));

			await Container.get(WorkflowHistoryRepository).pruneHistory(
				workflow.id,
				secondsAgo(60),
				new Date(),
				[alwaysMergeRule],
			);

			expect(await remainingIds()).toEqual([vRenamed, vCurrent].sort());
		});

		it('should keep a merged disposable version renamed between the read and the delete', async () => {
			const vMcp = uuid();
			const vCurrent = uuid();
			const workflow = await createWorkflow({ versionId: vCurrent, nodes: [testNode1] });
			await mcpVersion(workflow, vMcp, secondsAgo(2));
			await mcpVersion(workflow, vCurrent, secondsAgo(1));
			const repository = Container.get(WorkflowHistoryRepository);
			const deleteVersions = repository.delete.bind(repository);
			const deleteSpy = vi.spyOn(repository, 'delete').mockImplementationOnce(async (criteria) => {
				await repository.update(
					{ versionId: vMcp },
					{ name: 'Renamed by Alice', isDisposable: false },
				);
				return await deleteVersions(criteria);
			});

			await repository.pruneHistory(workflow.id, secondsAgo(60), new Date(), [alwaysMergeRule]);
			deleteSpy.mockRestore();

			expect(await remainingIds()).toEqual([vMcp, vCurrent].sort());
		});

		it('should keep a flagged version of an open review, as the backfill flags a version pinned in the same second as its save', async () => {
			const vPinned = uuid();
			const vCurrent = uuid();
			const workflow = await createWorkflow({ versionId: vCurrent });
			await mcpVersion(workflow, vPinned, secondsAgo(2), {
				nodes: [{ ...testNode1, parameters: { a: 'a' } }],
			});
			await mcpVersion(workflow, vCurrent, secondsAgo(1), {
				nodes: [{ ...testNode1, parameters: { a: 'ab' } }],
			});
			await pinInOpenReview(workflow.id, vPinned);

			await Container.get(WorkflowHistoryRepository).pruneHistory(
				workflow.id,
				secondsAgo(60),
				new Date(),
				[RULES.mergeAdditiveChanges],
			);

			expect(await remainingIds()).toEqual([vPinned, vCurrent].sort());
		});

		it('should list each workflow with a disposable version older than the cutoff once', async () => {
			const [withOldMcp, withYoungMcp, withoutMcp] = await Promise.all([
				createWorkflow(),
				createWorkflow(),
				createWorkflow(),
			]);
			await mcpVersion(withOldMcp, uuid(), new Date(Date.now() - 3 * HOUR));
			await mcpVersion(withOldMcp, uuid(), new Date(Date.now() - 2 * HOUR));
			await mcpVersion(withYoungMcp, uuid(), secondsAgo(1));
			await createWorkflowHistory({ ...withoutMcp, versionId: uuid() }, undefined, undefined, {
				createdAt: new Date(Date.now() - 3 * HOUR),
			});

			const workflowIds = await Container.get(
				WorkflowHistoryRepository,
			).findWorkflowIdsWithDisposableVersions(new Date(Date.now() - HOUR));

			expect(workflowIds).toEqual([withOldMcp.id]);
		});

		describe('compactDisposableVersions', () => {
			type CompactionDelete = {
				deleteCompactedDisposableVersions: (workflowId: string, ids: string[]) => Promise<number>;
			};

			const compact = async (workflowId: string, signal = new AbortController().signal) =>
				await Container.get(WorkflowHistoryRepository).compactDisposableVersions(
					workflowId,
					new Date(Date.now() - HOUR),
					disposableRules,
					disposableSkipRules,
					signal,
				);

			const spyOnCompactionDelete = (before: () => Promise<void>): void => {
				const repository = Container.get(WorkflowHistoryRepository);
				const target = repository as unknown as CompactionDelete;
				const original = target.deleteCompactedDisposableVersions.bind(repository);
				vi.spyOn(target, 'deleteCompactedDisposableVersions').mockImplementation(
					async (workflowId, ids) => {
						await before();
						return await original(workflowId, ids);
					},
				);
			};

			afterEach(() => {
				vi.restoreAllMocks();
			});

			it('should keep the newest disposable version of each hour and every version a rule protects', async () => {
				const T0 = Date.now() - 10 * 24 * HOUR;
				const at = (minutes: number) => new Date(T0 + minutes * MINUTE);
				type FixtureVersion = {
					key: string;
					createdAt: Date;
					outcome: 'kept' | 'removed';
					overrides?: Partial<WorkflowHistory>;
				};
				const rows: FixtureVersion[] = [
					{ key: 'olderInSlot', createdAt: at(0), outcome: 'removed' },
					{ key: 'newestOfSlot', createdAt: at(30), outcome: 'kept' },
					{ key: 'beforeAuthorChange', createdAt: at(100), outcome: 'kept' },
					{
						key: 'otherAuthor',
						createdAt: at(110),
						outcome: 'kept',
						overrides: { authors: 'Bob (via MCP)' },
					},
					{ key: 'beforeSettingsChange', createdAt: at(200), outcome: 'kept' },
					{
						key: 'olderInSlotAfterSettingsChange',
						createdAt: at(210),
						outcome: 'removed',
						overrides: { settings: ENGINE_V2 },
					},
					{
						key: 'beforeHuman',
						createdAt: at(230),
						outcome: 'kept',
						overrides: { settings: ENGINE_V2 },
					},
					{
						key: 'human',
						createdAt: at(240),
						outcome: 'kept',
						overrides: {
							settings: ENGINE_V2,
							authors: 'Alice',
							isDisposable: false,
							name: null,
						},
					},
					{
						key: 'olderInSlotBeforeCurrent',
						createdAt: at(250),
						outcome: 'removed',
						overrides: { settings: ENGINE_V2 },
					},
					{
						key: 'current',
						createdAt: at(280),
						outcome: 'kept',
						overrides: { settings: ENGINE_V2 },
					},
					{
						key: 'active',
						createdAt: at(300),
						outcome: 'kept',
						overrides: { settings: ENGINE_V2 },
					},
					{
						key: 'published',
						createdAt: at(310),
						outcome: 'kept',
						overrides: { settings: ENGINE_V2 },
					},
					{
						key: 'oncePublished',
						createdAt: at(320),
						outcome: 'kept',
						overrides: { settings: ENGINE_V2 },
					},
					{
						key: 'openReview',
						createdAt: at(330),
						outcome: 'kept',
						overrides: { settings: ENGINE_V2 },
					},
					{
						key: 'clearedFlag',
						createdAt: at(340),
						outcome: 'kept',
						overrides: { settings: ENGINE_V2, isDisposable: false },
					},
					{
						key: 'newestOld',
						createdAt: at(350),
						outcome: 'kept',
						overrides: { settings: ENGINE_V2 },
					},
					{
						key: 'youngerThanMinimumAge',
						createdAt: new Date(Date.now() - 40 * MINUTE),
						outcome: 'kept',
						overrides: { settings: ENGINE_V2 },
					},
					{
						key: 'youngest',
						createdAt: new Date(Date.now() - 30 * MINUTE),
						outcome: 'kept',
						overrides: { settings: ENGINE_V2 },
					},
				];
				const ids = new Map(rows.map(({ key }) => [key, uuid()]));
				const idOf = (key: string) => ids.get(key) ?? '';
				const workflow = await createWorkflow({ versionId: idOf('current'), nodes: [testNode1] });
				for (const { key, createdAt, overrides } of rows) {
					await mcpVersion(workflow, idOf(key), createdAt, overrides);
				}
				await setActiveVersion(workflow.id, idOf('active'));
				await Container.get(WorkflowPublishedVersionRepository).setPublishedVersion(
					workflow.id,
					idOf('published'),
				);
				await Container.get(WorkflowPublishHistoryRepository).insert({
					workflowId: workflow.id,
					versionId: idOf('oncePublished'),
					event: 'activated',
				});
				await pinInOpenReview(workflow.id, idOf('openReview'));

				await compact(workflow.id);

				const kept = rows.filter(({ outcome }) => outcome === 'kept').map(({ key }) => idOf(key));
				expect(await remainingIds()).toEqual(kept.sort());
			});

			it('should keep the same versions across pages as one pass over all versions', async () => {
				const COUNT = 2_500;
				const SPACING = 35 * MINUTE;
				const newestAt = Date.now() - 2 * HOUR;
				// Newest first. The settings change and the author change sit on the first page border.
				const rows = Array.from({ length: COUNT }, (_, i) => ({
					versionId: uuid(),
					createdAt: new Date(newestAt - i * SPACING - (i >= 1_000 ? 10 * MINUTE - SPACING : 0)),
					authors: i <= 1_000 ? MCP_AUTHOR : 'Bob (via MCP)',
					settings: i <= 999 ? ENGINE_V2 : NO_ENGINE,
				}));
				const workflow = await createWorkflow({ versionId: rows[0].versionId, nodes: [] });
				const repository = Container.get(WorkflowHistoryRepository);
				for (let start = 0; start < COUNT; start += 500) {
					await repository.insert(
						rows.slice(start, start + 500).map((row) =>
							repository.create({
								...row,
								workflowId: workflow.id,
								nodes: [],
								connections: {},
								autosaved: false,
								name: 'Saved over MCP',
								isDisposable: true,
							}),
						),
					);
				}
				// Walks from the newest version and drops an older one inside the hour of the last kept one, unless its author or settings differ.
				const expectedKept = rows.slice(1).reduce<typeof rows>(
					(kept, row) => {
						const anchor = kept[kept.length - 1];
						const merges =
							row.authors === anchor.authors &&
							JSON.stringify(row.settings) === JSON.stringify(anchor.settings) &&
							anchor.createdAt.getTime() - row.createdAt.getTime() < HOUR;
						return merges ? kept : [...kept, row];
					},
					[rows[0]],
				);
				const expectedIds = expectedKept.map(({ versionId }) => versionId);

				await compact(workflow.id);
				const second = await compact(workflow.id);

				expect(await remainingIds()).toEqual(expectedIds.sort());
				expect(second.deleted).toBe(0);
			});

			it('should keep a version published between the read and the delete', async () => {
				const vOlder = uuid();
				const vCurrent = uuid();
				const workflow = await createWorkflow({ versionId: vCurrent, nodes: [testNode1] });
				await mcpVersion(workflow, vOlder, new Date(Date.now() - 3 * HOUR));
				await mcpVersion(workflow, vCurrent, new Date(Date.now() - 2.5 * HOUR));
				spyOnCompactionDelete(async () => {
					await Container.get(WorkflowPublishHistoryRepository).insert({
						workflowId: workflow.id,
						versionId: vOlder,
						event: 'activated',
					});
				});

				await compact(workflow.id);

				expect(await remainingIds()).toEqual([vOlder, vCurrent].sort());
			});

			it('should keep a version renamed between the read and the delete', async () => {
				const vOlder = uuid();
				const vCurrent = uuid();
				const workflow = await createWorkflow({ versionId: vCurrent, nodes: [testNode1] });
				await mcpVersion(workflow, vOlder, new Date(Date.now() - 3 * HOUR));
				await mcpVersion(workflow, vCurrent, new Date(Date.now() - 2.5 * HOUR));
				spyOnCompactionDelete(async () => {
					await Container.get(WorkflowHistoryRepository).update(
						{ versionId: vOlder },
						{ name: 'Renamed by Alice', isDisposable: false },
					);
				});

				await compact(workflow.id);

				expect(await remainingIds()).toEqual([vOlder, vCurrent].sort());
			});

			it('should delete a merged version when the publish history holds a row of a pruned version', async () => {
				const vOlder = uuid();
				const vCurrent = uuid();
				const workflow = await createWorkflow({ versionId: vCurrent, nodes: [testNode1] });
				await mcpVersion(workflow, vOlder, new Date(Date.now() - 3 * HOUR));
				await mcpVersion(workflow, vCurrent, new Date(Date.now() - 2.5 * HOUR));
				await Container.get(WorkflowPublishHistoryRepository).insert({
					workflowId: workflow.id,
					versionId: null,
					event: 'activated',
				});

				await compact(workflow.id);

				expect(await remainingIds()).toEqual([vCurrent]);
			});

			it('should keep the newest version of an hour when a page is deleted between the id read and the version read', async () => {
				const COUNT = 2_500;
				const vCurrent = uuid();
				const workflow = await createWorkflow({ versionId: vCurrent, nodes: [testNode1] });
				await mcpVersion(workflow, vCurrent, new Date());
				const newestAt = Date.now() - 1.5 * HOUR;
				const versionIds = Array.from({ length: COUNT }, () => uuid());
				const repository = Container.get(WorkflowHistoryRepository);
				for (let start = 0; start < COUNT; start += 500) {
					await repository.insert(
						versionIds.slice(start, start + 500).map((versionId, offset) =>
							repository.create({
								versionId,
								workflowId: workflow.id,
								createdAt: new Date(newestAt - (start + offset) * 1_000),
								authors: MCP_AUTHOR,
								nodes: [],
								connections: {},
								autosaved: false,
								isDisposable: true,
							}),
						),
					);
				}
				type PageIdRead = {
					findDisposableCompactionPageIds: (...args: unknown[]) => Promise<string[]>;
				};
				const target = repository as unknown as PageIdRead;
				const original = target.findDisposableCompactionPageIds.bind(repository);
				let reads = 0;
				vi.spyOn(target, 'findDisposableCompactionPageIds').mockImplementation(async (...args) => {
					const ids = await original(...args);
					reads += 1;
					if (reads === 2) await repository.delete({ versionId: In(ids) });
					return ids;
				});

				await compact(workflow.id);

				expect(await remainingIds()).toEqual([vCurrent, versionIds[0]].sort());
			});

			it('should stop before the next delete chunk when the signal aborts', async () => {
				const REMOVABLE = 250;
				const vCurrent = uuid();
				const workflow = await createWorkflow({ versionId: vCurrent, nodes: [testNode1] });
				const newestAt = Date.now() - 2 * HOUR;
				await mcpVersion(workflow, vCurrent, new Date(newestAt));
				for (let i = 1; i <= REMOVABLE; i++) {
					await mcpVersion(workflow, uuid(), new Date(newestAt - i * 10_000));
				}
				const controller = new AbortController();
				spyOnCompactionDelete(async () => controller.abort());

				await compact(workflow.id, controller.signal);

				const batchSize = Container.get(WorkflowHistoryRepository).pruneBatchSize;
				expect(await remainingIds()).toHaveLength(REMOVABLE + 1 - batchSize);
			});
		});
	});

	describe('getWorkflowIdsInRange', () => {
		it('should return versions in range', async () => {
			const now = Date.now();
			const twoSecondsAhead = new Date(now + 2 * 1000);
			const fourSecondsAhead = new Date(now + 4 * 1000);
			const sixSecondsAhead = new Date(now + 6 * 1000);

			const workflowA = await createWorkflow({
				versionId: uuid(),
				nodes: [{ ...testNode1, parameters: { a: 'a' } }],
			});

			// Create workflow history for the initial version
			await createWorkflowHistory(workflowA, undefined, undefined, { createdAt: new Date(now) });

			await createWorkflowHistory(
				{
					...workflowA,
					versionId: uuid(),
					nodes: [{ ...testNode1, parameters: { a: 'abcd' } }],
				},
				undefined,
				undefined,
				{ createdAt: twoSecondsAhead },
			);

			const workflowB = await createWorkflow({
				versionId: uuid(),
				nodes: [{ ...testNode1, parameters: { a: 'a' } }],
			});
			await createWorkflowHistory(workflowB, undefined, undefined, { createdAt: fourSecondsAhead });

			// ACT
			const repository = Container.get(WorkflowHistoryRepository);
			{
				const ids = await repository.getWorkflowIdsInRange(sixSecondsAhead, sixSecondsAhead);
				expect(ids).toEqual([]);
			}
			{
				const ids = await repository.getWorkflowIdsInRange(fourSecondsAhead, sixSecondsAhead);
				expect(ids).toEqual([workflowB.id]);
			}
			{
				const ids = await repository.getWorkflowIdsInRange(twoSecondsAhead, sixSecondsAhead);
				expect(ids).toEqual(expect.arrayContaining([workflowA.id, workflowB.id]));
			}
		});
	});

	describe('findVersionSummaries', () => {
		it('scopes by workflowId, filters by versionId, selects versionId/name/createdAt, and orders by createdAt desc', async () => {
			const workflowA = await createWorkflow({
				versionId: uuid(),
				nodes: [testNode1],
			});
			const workflowB = await createWorkflow({
				versionId: uuid(),
				nodes: [testNode1],
			});

			const vOldest = uuid();
			const vMiddle = uuid();
			const vNewest = uuid();
			const vNotRequested = uuid();
			const vOtherWorkflow = uuid();

			const threeDaysAgo = new Date();
			threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);
			const twoDaysAgo = new Date();
			twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);
			const oneDayAgo = new Date();
			oneDayAgo.setDate(oneDayAgo.getDate() - 1);

			await createWorkflowHistory(workflowA, undefined, undefined, {
				versionId: vOldest,
				name: null,
				createdAt: threeDaysAgo,
			});
			await createWorkflowHistory(workflowA, undefined, undefined, {
				versionId: vMiddle,
				name: 'Release 1',
				createdAt: twoDaysAgo,
			});
			await createWorkflowHistory(workflowA, undefined, undefined, {
				versionId: vNewest,
				name: null,
				createdAt: oneDayAgo,
			});
			// Belongs to workflowA but not passed in versionIds — must be excluded
			await createWorkflowHistory(workflowA, undefined, undefined, {
				versionId: vNotRequested,
				name: 'Should not appear',
				createdAt: oneDayAgo,
			});
			// Passed in versionIds but belongs to workflowB — must be excluded by workflowId scoping
			await createWorkflowHistory(workflowB, undefined, undefined, {
				versionId: vOtherWorkflow,
				name: 'Wrong workflow',
				createdAt: oneDayAgo,
			});

			const repository = Container.get(WorkflowHistoryRepository);
			const result = await repository.findVersionSummaries(workflowA.id, [
				vOldest,
				vMiddle,
				vNewest,
				vOtherWorkflow,
				uuid(), // not present in the DB at all
			]);

			expect(result).toHaveLength(3);
			expect(result.map((v) => v.versionId)).toEqual([vNewest, vMiddle, vOldest]);
			expect(result[0]).toMatchObject({ versionId: vNewest, name: null });
			expect(result[1]).toMatchObject({ versionId: vMiddle, name: 'Release 1' });
			expect(result[2]).toMatchObject({ versionId: vOldest, name: null });
			// `select` should be applied: only versionId/name/createdAt are populated,
			// not the full entity (e.g. nodes/authors).
			expect(result[0]).not.toHaveProperty('nodes');
			expect(result[0]).not.toHaveProperty('authors');
		});

		it('returns an empty array when no versionIds match', async () => {
			const workflow = await createWorkflow({ versionId: uuid(), nodes: [testNode1] });

			const repository = Container.get(WorkflowHistoryRepository);
			const result = await repository.findVersionSummaries(workflow.id, [uuid()]);

			expect(result).toEqual([]);
		});
	});

	describe('findNodesByVersionIds', () => {
		const testNode2 = { ...testNode1, id: uuid(), name: 'testNode2' } satisfies INode;

		it('returns the versionId and nodes of each requested version, across workflows', async () => {
			const workflowA = await createWorkflow({ versionId: uuid(), nodes: [testNode1] });
			const workflowB = await createWorkflow({ versionId: uuid(), nodes: [testNode1] });
			const vA = uuid();
			const vB = uuid();
			const vNotRequested = uuid();
			await createWorkflowHistory(workflowA, undefined, undefined, {
				versionId: vA,
				nodes: [testNode1],
			});
			await createWorkflowHistory(workflowB, undefined, undefined, {
				versionId: vB,
				nodes: [testNode2],
			});
			await createWorkflowHistory(workflowA, undefined, undefined, {
				versionId: vNotRequested,
				nodes: [testNode2],
			});

			const repository = Container.get(WorkflowHistoryRepository);
			const result = await repository.findNodesByVersionIds([vA, vB, uuid()]);

			expect(result.sort((a, b) => a.versionId.localeCompare(b.versionId))).toEqual(
				[
					{ versionId: vA, nodes: [testNode1] },
					{ versionId: vB, nodes: [testNode2] },
				].sort((a, b) => a.versionId.localeCompare(b.versionId)),
			);
		});

		it('returns an empty array for an empty id list', async () => {
			const repository = Container.get(WorkflowHistoryRepository);

			expect(await repository.findNodesByVersionIds([])).toEqual([]);
		});
	});
});
