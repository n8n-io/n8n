/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import type { SqliteConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { SelectQueryBuilder } from '@n8n/typeorm';
import { In, LessThan, LessThanOrEqual, MoreThanOrEqual, And, Not } from '@n8n/typeorm';
import { ErrorReporter, shouldReportError } from 'n8n-core';
import type { IRunExecutionData, IWorkflowBase } from 'n8n-workflow';
import { nanoid } from 'nanoid';
import { mock } from 'vitest-mock-extended';

import { ExecutionData, ExecutionEntity, Project, type WorkflowEntity } from '../../entities';
import type { IExecutionResponse } from '../../entities/types-db';
import { TransactionRunner } from '../../services/transaction';
import { TypeOrmTransaction } from '../../services/typeorm-transaction';
import { mockEntityManager } from '../../utils/test-utils/mock-entity-manager';
import { mockInstance } from '../../utils/test-utils/mock-instance';
import { ExecutionRepository } from '../execution.repository';
import { SharedWorkflowRepository } from '../shared-workflow.repository';

const GREATER_THAN_MAX_UPDATE_THRESHOLD = 901;

/**
 * TODO: add tests for all the other methods
 */
describe('ExecutionRepository', () => {
	const entityManager = mockEntityManager(ExecutionEntity);
	const globalConfig = mockInstance(GlobalConfig, {
		logging: { outputs: ['console'], scopes: [] },
	});
	const logger = mockInstance(Logger);
	const sharedWorkflowRepository = mockInstance(SharedWorkflowRepository);
	const errorReporter = mockInstance(ErrorReporter);
	const transactionRunner = mock<TransactionRunner>();
	Container.set(TransactionRunner, transactionRunner);
	const executionRepository = Container.get(ExecutionRepository);

	beforeEach(() => {
		vi.resetAllMocks();
		globalConfig.database.type = 'sqlite';
		transactionRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
		sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(new Map());
	});

	describe('countInWorkflows', () => {
		test('should get executions matching all filter parameters', async () => {
			const mockCount = 20;
			const workflowIds = ['3', '4'];
			const options = {
				limit: 10,
				lastId: '3',
			};

			entityManager.count.mockResolvedValueOnce(mockCount);
			const result = await executionRepository.countInWorkflows(workflowIds, options);

			expect(entityManager.count).toHaveBeenCalledWith(ExecutionEntity, {
				where: {
					id: LessThan(options.lastId),
					workflowId: In(workflowIds),
				},
				take: options.limit,
			});
			expect(result).toBe(mockCount);
		});

		test('should get executions matching the workflowIds filter', async () => {
			const mockCount = 12;
			const workflowIds = ['7', '8'];
			const options = {
				limit: 10,
			};

			entityManager.count.mockResolvedValueOnce(mockCount);
			const result = await executionRepository.countInWorkflows(workflowIds, options);

			expect(entityManager.count).toHaveBeenCalledWith(ExecutionEntity, {
				where: {
					workflowId: In(workflowIds),
				},
				take: options.limit,
			});
			expect(result).toBe(mockCount);
		});

		describe('with id filters', () => {
			test.each`
				lastId       | excludedExecutionsIds | expectedIdCondition
				${'5'}       | ${['2', '3']}         | ${And(LessThan('5'), Not(In(['2', '3'])))}
				${'5'}       | ${[]}                 | ${LessThan('5')}
				${'5'}       | ${undefined}          | ${LessThan('5')}
				${undefined} | ${['2', '3']}         | ${Not(In(['2', '3']))}
				${undefined} | ${[]}                 | ${undefined}
				${undefined} | ${undefined}          | ${undefined}
			`(
				'should find with id less than "$lastId" and not in "$excludedExecutionsIds"',
				async ({ lastId, excludedExecutionsIds, expectedIdCondition }) => {
					const mockCount = 15;
					const workflowIds = ['wf-1'];
					const options = {
						limit: 10,
						...(lastId ? { lastId } : {}),
						...(excludedExecutionsIds ? { excludedExecutionsIds } : {}),
					};
					entityManager.count.mockResolvedValueOnce(mockCount);
					const result = await executionRepository.countInWorkflows(workflowIds, options);

					expect(entityManager.count).toHaveBeenCalledWith(ExecutionEntity, {
						where: {
							workflowId: In(workflowIds),
							...(expectedIdCondition ? { id: expectedIdCondition } : {}),
						},
						take: options.limit,
					});
					expect(result).toBe(mockCount);
				},
			);
		});

		describe('with status filter', () => {
			test.each`
				filterStatus  | entityStatus
				${'canceled'} | ${'canceled'}
				${'crashed'}  | ${'crashed'}
				${'error'}    | ${'error'}
				${'new'}      | ${'new'}
				${'running'}  | ${'running'}
				${'success'}  | ${'success'}
				${'unknown'}  | ${'unknown'}
				${'waiting'}  | ${'waiting'}
			`('should retrieve all $filterStatus executions', async ({ filterStatus, entityStatus }) => {
				const limit = 10;
				const mockCount = 20;
				const workflowIds = ['wf-1'];

				entityManager.count.mockResolvedValueOnce(mockCount);
				const result = await executionRepository.countInWorkflows(workflowIds, {
					limit,
					status: filterStatus,
				});

				expect(entityManager.count).toHaveBeenCalledWith(ExecutionEntity, {
					where: { status: entityStatus, workflowId: In(workflowIds) },
					take: limit,
				});

				expect(result).toBe(mockCount);
			});

			test('should find all executions without status filter', async () => {
				const limit = 10;
				const mockCount = 20;
				const workflowIds = ['wf-1'];

				entityManager.count.mockResolvedValueOnce(mockCount);
				const result = await executionRepository.countInWorkflows(workflowIds, { limit });

				expect(entityManager.count).toHaveBeenCalledWith(ExecutionEntity, {
					where: { workflowId: In(workflowIds) },
					take: limit,
				});

				expect(result).toBe(mockCount);
			});
		});

		describe.each(['sqlite', 'postgresdb'] as const)('with start-time filters on %s', (dbType) => {
			const startedAfter = '2024-01-01T00:00:00.000Z';
			const startedBefore = '2024-12-31T23:59:59.999Z';
			const startedAfterCondition = MoreThanOrEqual(
				dbType === 'sqlite' ? '2024-01-01 00:00:00.000' : new Date(startedAfter),
			);
			const startedBeforeCondition = LessThanOrEqual(
				dbType === 'sqlite' ? '2024-12-31 23:59:59.999' : new Date(startedBefore),
			);

			beforeEach(() => {
				globalConfig.database.type = dbType;
			});

			test('should filter executions started after a given time', async () => {
				const limit = 10;
				const mockCount = 4;
				const workflowIds = ['wf-1'];

				entityManager.count.mockResolvedValueOnce(mockCount);
				const result = await executionRepository.countInWorkflows(workflowIds, {
					limit,
					startedAfter,
				});

				expect(entityManager.count).toHaveBeenCalledWith(ExecutionEntity, {
					where: {
						workflowId: In(workflowIds),
						startedAt: And(startedAfterCondition),
					},
					take: limit,
				});
				expect(result).toBe(mockCount);
			});

			test('should filter executions started before a given time', async () => {
				const limit = 10;
				const mockCount = 6;
				const workflowIds = ['wf-1'];

				entityManager.count.mockResolvedValueOnce(mockCount);
				const result = await executionRepository.countInWorkflows(workflowIds, {
					limit,
					startedBefore,
				});

				expect(entityManager.count).toHaveBeenCalledWith(ExecutionEntity, {
					where: {
						workflowId: In(workflowIds),
						startedAt: And(startedBeforeCondition),
					},
					take: limit,
				});
				expect(result).toBe(mockCount);
			});

			test('should filter executions started within a time range', async () => {
				const limit = 10;
				const mockCount = 3;
				const workflowIds = ['wf-1'];

				entityManager.count.mockResolvedValueOnce(mockCount);
				const result = await executionRepository.countInWorkflows(workflowIds, {
					limit,
					startedAfter,
					startedBefore,
				});

				expect(entityManager.count).toHaveBeenCalledWith(ExecutionEntity, {
					where: {
						workflowId: In(workflowIds),
						startedAt: And(startedAfterCondition, startedBeforeCondition),
					},
					take: limit,
				});
				expect(result).toBe(mockCount);
			});
		});
	});

	describe('logMissingFilesystemData', () => {
		test('should log the executions and not report them', () => {
			const execution = Object.assign(new ExecutionEntity(), {
				id: '42',
				storedAt: 'fs',
				status: 'success',
				jsonSizeBytes: 1024,
			});

			executionRepository.logMissingFilesystemData([execution]);

			expect(logger.info).toHaveBeenCalledWith(
				'Found executions with missing filesystem data and retained bundle folders',
				{
					executionIds: ['42'],
					executions: [{ id: '42', storedAt: 'fs', status: 'success', jsonSizeBytes: 1024 }],
				},
			);
			expect(errorReporter.error).not.toHaveBeenCalled();
		});
	});

	describe('reportMissingFilesystemData', () => {
		test('should report the executions to Sentry as a warning with a fingerprint of its own', () => {
			const execution = Object.assign(new ExecutionEntity(), {
				id: '42',
				storedAt: 'fs',
				status: 'success',
				jsonSizeBytes: 1024,
			});

			executionRepository.reportMissingFilesystemData([execution]);

			const [error, options] = errorReporter.error.mock.calls[0];
			expect(error).toMatchObject({
				message: 'Found executions with missing filesystem data and retained bundle folders',
				extra: {
					executionIds: ['42'],
					executions: [{ id: '42', storedAt: 'fs', status: 'success', jsonSizeBytes: 1024 }],
				},
			});
			expect(shouldReportError(error)).toBe(true);
			expect(options).toEqual({ level: 'warning', fingerprint: ['executions-without-fs-bundle'] });
		});
	});

	describe('logMissingObjectStoreData', () => {
		test('should log the executions and not report them', () => {
			const execution = Object.assign(new ExecutionEntity(), {
				id: '42',
				storedAt: 'az',
				status: 'success',
				jsonSizeBytes: 1024,
			});

			executionRepository.logMissingObjectStoreData([execution]);

			expect(logger.info).toHaveBeenCalledWith(
				'Found executions whose data the object store no longer has',
				{
					executionIds: ['42'],
					executions: [{ id: '42', storedAt: 'az', status: 'success', jsonSizeBytes: 1024 }],
				},
			);
			expect(errorReporter.error).not.toHaveBeenCalled();
		});
	});

	describe('reportMissingObjectStoreData', () => {
		test('should report the executions to Sentry as a warning with a fingerprint of its own', () => {
			const execution = Object.assign(new ExecutionEntity(), {
				id: '42',
				storedAt: 'az',
				status: 'success',
				jsonSizeBytes: 1024,
			});

			executionRepository.reportMissingObjectStoreData([execution]);

			const [error, options] = errorReporter.error.mock.calls[0];
			expect(error).toMatchObject({
				message: 'Found executions whose data the object store no longer has',
				extra: {
					executionIds: ['42'],
					executions: [{ id: '42', storedAt: 'az', status: 'success', jsonSizeBytes: 1024 }],
				},
			});
			// A warning level on the error itself would stop it before Sentry.
			expect(shouldReportError(error)).toBe(true);
			expect(options).toEqual({
				level: 'warning',
				fingerprint: ['executions-without-object-store-data'],
			});
		});
	});

	describe('reportInvalidExecutions', () => {
		test('should report the loaded row fields of each execution without data', () => {
			const execution = Object.assign(new ExecutionEntity(), {
				id: '42',
				storedAt: 'fs',
				status: 'success',
				mode: 'manual',
				finished: true,
				createdAt: new Date('2026-11-01T10:00:00.000Z'),
				startedAt: new Date('2026-11-01T10:00:01.000Z'),
				stoppedAt: new Date('2026-11-01T10:00:02.000Z'),
				jsonSizeBytes: 1024,
				deletedAt: null,
				retryOf: null,
			});

			executionRepository.reportInvalidExecutions([execution]);

			const [error] = errorReporter.error.mock.calls[0];
			expect(error).toMatchObject({
				message: 'Found executions without executionData',
				extra: { executionIds: ['42'] },
			});
			expect(error).toHaveProperty('extra.executions', [
				{
					id: '42',
					storedAt: 'fs',
					status: 'success',
					mode: 'manual',
					finished: true,
					createdAt: '2026-11-01T10:00:00.000Z',
					startedAt: '2026-11-01T10:00:01.000Z',
					stoppedAt: '2026-11-01T10:00:02.000Z',
					jsonSizeBytes: 1024,
				},
			]);
		});

		test('should report all ids but the row fields of at most 20 executions', () => {
			const executions = Array.from({ length: 25 }, (_, i) =>
				Object.assign(new ExecutionEntity(), { id: String(i) }),
			);

			executionRepository.reportInvalidExecutions(executions);

			const [error] = errorReporter.error.mock.calls[0];
			expect(error).toHaveProperty(
				'extra.executionIds',
				executions.map(({ id }) => id),
			);
			expect(error).toHaveProperty(
				'extra.executions',
				executions.slice(0, 20).map(({ id }) => ({ id })),
			);
		});
	});

	describe('getConcurrentExecutionsCount', () => {
		test('should count running executions with mode webhook or trigger', async () => {
			const mockCount = 5;
			entityManager.count.mockResolvedValueOnce(mockCount);

			const result = await executionRepository.getConcurrentExecutionsCount();

			expect(entityManager.count).toHaveBeenCalledWith(ExecutionEntity, {
				where: { status: 'running', mode: In(['webhook', 'trigger']) },
			});
			expect(result).toBe(mockCount);
		});
	});

	describe('findUnfinishedIds', () => {
		test('should select ids of running or unknown executions', async () => {
			entityManager.find.mockResolvedValueOnce([{ id: '1' }, { id: '2' }]);

			const result = await executionRepository.findUnfinishedIds();

			expect(entityManager.find).toHaveBeenCalledWith(ExecutionEntity, {
				select: ['id'],
				where: { status: In(['running', 'unknown']) },
			});
			expect(result).toEqual(['1', '2']);
		});
	});

	describe('findRunningIds', () => {
		test('should select the ids among the given ones of running executions', async () => {
			entityManager.find.mockResolvedValueOnce([{ id: '1' }]);

			const result = await executionRepository.findRunningIds(['1', '2']);

			expect(entityManager.find).toHaveBeenCalledWith(ExecutionEntity, {
				select: ['id'],
				where: { id: In(['1', '2']), status: 'running' },
			});
			expect(result).toEqual(['1']);
		});
	});

	const crashedStartedAt = new Date('2025-01-01T00:00:00.000Z');

	const crashableRow = (id: string, overrides: Partial<ExecutionEntity> = {}) =>
		Object.assign(new ExecutionEntity(), {
			id,
			workflowId: `workflow-${id}`,
			mode: 'trigger',
			startedAt: crashedStartedAt,
			workflow: mock<WorkflowEntity>({ id: `workflow-${id}`, name: `Workflow ${id}` }),
			...overrides,
		});

	const ownerProject = (
		id: string,
		customTelemetryTags: Array<{ key: string; value: string }> = [],
	) => Object.assign(new Project(), { id, customTelemetryTags });

	const executionIdsOfLength = (length: number) =>
		Array(length)
			.fill(undefined)
			.map((_, i) => i.toString());

	describe('markAsCrashed', () => {
		test('should batch updates above a threshold and report each batch as it transitions', async () => {
			const manyExecutionsToMarkAsCrashed = executionIdsOfLength(GREATER_THAN_MAX_UPDATE_THRESHOLD);
			entityManager.find.mockResolvedValue([crashableRow('1')]);
			const reported: string[][] = [];

			const crashed = await executionRepository.markAsCrashed(
				manyExecutionsToMarkAsCrashed,
				(batch) => reported.push(batch.map(({ id }) => id)),
			);

			expect(entityManager.update).toBeCalledTimes(2);
			expect(reported).toEqual([['1'], ['1']]);
			expect(crashed).toHaveLength(2);
		});

		test('should crash only in-progress rows and clear their `waitTill`', async () => {
			const executionIds = ['1', '2'];
			entityManager.find.mockResolvedValue(executionIds.map((id) => crashableRow(id)));

			await executionRepository.markAsCrashed(executionIds);

			expect(entityManager.update).toHaveBeenCalledWith(
				ExecutionEntity,
				{ id: In(executionIds), status: In(['new', 'running', 'unknown']) },
				expect.objectContaining({ status: 'crashed', waitTill: null }),
			);
		});

		test('should report the workflow, name, mode and start time of each execution it transitioned', async () => {
			entityManager.find.mockResolvedValue([crashableRow('1')]);

			const crashed = await executionRepository.markAsCrashed(['1', '2']);

			expect(crashed).toEqual([
				{
					id: '1',
					workflowId: 'workflow-1',
					workflowName: 'Workflow 1',
					mode: 'trigger',
					startedAt: crashedStartedAt,
					stoppedAt: expect.any(Date),
				},
			]);
		});

		test('should read back only the rows carrying the `stoppedAt` it wrote, soft-deleted ones included', async () => {
			entityManager.find.mockResolvedValue([crashableRow('1')]);

			await executionRepository.markAsCrashed(['1']);

			const updateValues = entityManager.update.mock.calls[0][2] as { stoppedAt: Date };
			const findOptions = entityManager.find.mock.calls[0][1];

			expect(findOptions).toMatchObject({
				select: {
					workflowVersionId: true,
					retryOf: true,
					workflow: { settings: { customTelemetryTags: true } },
				},
				where: { id: In(['1']), status: 'crashed', stoppedAt: updateValues.stoppedAt },
				withDeleted: true,
			});
		});

		test('should read back and report the trace context of each execution', async () => {
			const tracingContext = {
				traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
			};
			entityManager.find.mockResolvedValue([
				crashableRow('1', { tracingContext }),
				crashableRow('2', { tracingContext: null }),
			]);

			const crashed = await executionRepository.markAsCrashed(['1', '2']);

			const findOptions = entityManager.find.mock.calls[0][1];

			expect(findOptions).toMatchObject({ select: { tracingContext: { traceparent: true } } });
			expect(crashed[0].tracingContext).toEqual(tracingContext);
			expect(crashed[1].tracingContext).toBeUndefined();
		});

		test('should read back and report the version id, retry source and workflow tags', async () => {
			const customTelemetryTags = [{ key: 'env', value: 'production' }];
			entityManager.find.mockResolvedValue([
				crashableRow('1', {
					workflowVersionId: 'version-1',
					retryOf: '9',
					workflow: mock<WorkflowEntity>({ settings: { customTelemetryTags } }),
				}),
				crashableRow('2', { workflowVersionId: null }),
			]);

			const crashed = await executionRepository.markAsCrashed(['1', '2']);

			expect(crashed[0]).toMatchObject({
				workflowVersionId: 'version-1',
				retryOf: '9',
				workflowCustomTelemetryTags: customTelemetryTags,
			});
			expect(crashed[1].workflowVersionId).toBeUndefined();
			expect(crashed[1].retryOf).toBeUndefined();
		});

		test('should report the owner project of each execution', async () => {
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([['workflow-1', ownerProject('project-1', [{ key: 'team', value: 'platform' }])]]),
			);
			entityManager.find.mockResolvedValue([crashableRow('1'), crashableRow('2')]);

			const crashed = await executionRepository.markAsCrashed(['1', '2']);

			expect(crashed[0].project).toEqual({
				id: 'project-1',
				customTelemetryTags: [{ key: 'team', value: 'platform' }],
			});
			expect(crashed[1].project).toBeUndefined();
		});

		test('should report the crash when the owner lookup fails after commit', async () => {
			const commit = vi.fn();
			transactionRunner.run.mockImplementationOnce(async (_ctx, fn) => {
				const result = await fn({ trx: new TypeOrmTransaction(entityManager) });
				commit();
				return result;
			});
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockRejectedValue(
				new Error('connection reset'),
			);
			entityManager.find.mockResolvedValue([crashableRow('1')]);

			const report = vi.fn();
			const crashed = await executionRepository.markAsCrashed(['1'], report);

			expect(sharedWorkflowRepository.findOwnerProjectsByWorkflowIds).toHaveBeenCalledAfter(commit);
			expect(report).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ id: '1' })]);
			expect(crashed[0].project).toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to load owner projects for crashed executions',
				expect.objectContaining({ error: expect.any(Error) }),
			);
		});

		test('should look up the owner projects once for each batch, on deduplicated workflow ids', async () => {
			entityManager.find.mockResolvedValue([
				crashableRow('1', { workflowId: 'workflow-1' }),
				crashableRow('2', { workflowId: 'workflow-1' }),
			]);

			await executionRepository.markAsCrashed(['1', '2']);

			expect(sharedWorkflowRepository.findOwnerProjectsByWorkflowIds).toHaveBeenCalledTimes(1);
			expect(sharedWorkflowRepository.findOwnerProjectsByWorkflowIds).toHaveBeenCalledWith(
				['workflow-1'],
				expect.anything(),
			);
		});

		test('should collapse duplicated ids before batching', async () => {
			const oneBatchWorthOfIds = executionIdsOfLength(GREATER_THAN_MAX_UPDATE_THRESHOLD - 1);
			entityManager.find.mockResolvedValue([crashableRow('1')]);

			await executionRepository.markAsCrashed([...oneBatchWorthOfIds, '0']);

			expect(entityManager.update).toBeCalledTimes(1);
		});

		test('should hand the claimed rows to the callback in the status transaction', async () => {
			const row = crashableRow('1');
			entityManager.find.mockResolvedValue([row]);
			let txCtx: unknown;
			transactionRunner.run.mockImplementationOnce(async (_ctx, fn) => {
				txCtx = { trx: new TypeOrmTransaction(entityManager) };
				return await fn(txCtx as never);
			});
			const inTransaction = vi.fn().mockResolvedValue(undefined);

			await executionRepository.markAsCrashed(['1'], undefined, inTransaction);

			expect(inTransaction).toHaveBeenCalledExactlyOnceWith(
				[expect.objectContaining({ id: '1', workflowId: 'workflow-1' })],
				txCtx,
			);
			// The callback ran before the repository returned, so its insert commits with the status.
			const [readOrder] = entityManager.find.mock.invocationCallOrder;
			const [callbackOrder] = inTransaction.mock.invocationCallOrder;
			expect(readOrder).toBeLessThan(callbackOrder);
		});

		test('should not report a crash when the owner lookup fails in the transaction', async () => {
			entityManager.find.mockResolvedValue([crashableRow('1')]);
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockRejectedValue(
				new Error('owner lookup failed'),
			);
			const report = vi.fn();
			const inTransaction = vi.fn();

			await expect(executionRepository.markAsCrashed(['1'], report, inTransaction)).rejects.toThrow(
				'owner lookup failed',
			);

			expect(inTransaction).not.toHaveBeenCalled();
			expect(report).not.toHaveBeenCalled();
		});

		test('should reject and roll back the batch when the callback throws', async () => {
			entityManager.find.mockResolvedValue([crashableRow('1')]);
			let rolledBack = false;
			transactionRunner.run.mockImplementationOnce(async (_ctx, fn) => {
				try {
					return await fn({ trx: new TypeOrmTransaction(entityManager) });
				} catch (error) {
					rolledBack = true;
					throw error;
				}
			});

			await expect(
				executionRepository.markAsCrashed(['1'], undefined, async () => {
					throw new Error('ended insert failed');
				}),
			).rejects.toThrow('ended insert failed');

			expect(rolledBack).toBe(true);
		});

		test('should skip the read-back and report nothing when the UPDATE affects no rows', async () => {
			entityManager.update.mockResolvedValue({ affected: 0, raw: [], generatedMaps: [] });

			const crashed = await executionRepository.markAsCrashed(['1']);

			expect(entityManager.find).not.toHaveBeenCalled();
			expect(sharedWorkflowRepository.findOwnerProjectsByWorkflowIds).not.toHaveBeenCalled();
			expect(crashed).toEqual([]);
		});
	});

	describe('markWorkflowExecutionsAsCrashed', () => {
		test('should select the rows to crash by workflow rather than by id, and report each one it transitioned', async () => {
			entityManager.find.mockResolvedValue([crashableRow('1')]);

			const crashed = await executionRepository.markWorkflowExecutionsAsCrashed('workflow-1');

			expect(entityManager.update).toBeCalledTimes(1);
			expect(entityManager.update).toHaveBeenCalledWith(
				ExecutionEntity,
				{ workflowId: 'workflow-1', status: In(['new', 'running', 'unknown']) },
				expect.objectContaining({ status: 'crashed', waitTill: null }),
			);
			expect(crashed).toEqual([
				{
					id: '1',
					workflowId: 'workflow-1',
					workflowName: 'Workflow 1',
					mode: 'trigger',
					startedAt: crashedStartedAt,
					stoppedAt: expect.any(Date),
				},
			]);
		});

		test('should report the owner project of each execution it transitioned', async () => {
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([['workflow-1', ownerProject('project-1')]]),
			);
			entityManager.find.mockResolvedValue([crashableRow('1')]);

			const crashed = await executionRepository.markWorkflowExecutionsAsCrashed('workflow-1');

			expect(crashed[0].project).toEqual({ id: 'project-1', customTelemetryTags: [] });
		});
	});

	describe('setRunning', () => {
		beforeEach(() => {
			entityManager.transaction.mockImplementation(async (fn: unknown) => {
				return await (fn as (em: typeof entityManager) => Promise<unknown>)(entityManager);
			});
		});

		test('should set startedAt when not already set', async () => {
			const executionId = '123';

			entityManager.findOneBy.mockResolvedValueOnce({ startedAt: null });

			const result = await executionRepository.setRunning(executionId);

			expect(entityManager.transaction).toHaveBeenCalled();
			expect(entityManager.findOneBy).toHaveBeenCalledWith(ExecutionEntity, {
				id: executionId,
			});
			expect(entityManager.update).toHaveBeenCalledWith(
				ExecutionEntity,
				{ id: executionId },
				{ status: 'running', startedAt: expect.any(Date), waitTill: null },
			);
			expect(result).toBeInstanceOf(Date);
		});

		test('should preserve existing startedAt for resumed executions', async () => {
			const executionId = '456';
			const existingStartedAt = new Date('2025-12-02T09:04:47.150Z');

			entityManager.findOneBy.mockResolvedValueOnce({ startedAt: existingStartedAt });

			const result = await executionRepository.setRunning(executionId);

			expect(entityManager.transaction).toHaveBeenCalled();
			expect(entityManager.update).toHaveBeenCalledWith(
				ExecutionEntity,
				{ id: executionId },
				{ status: 'running', startedAt: existingStartedAt, waitTill: null },
			);
			expect(result).toBe(existingStartedAt);
		});
	});

	describe('markAsCanceled', () => {
		test('should cancel only unfinished executions by default and clear waitTill', async () => {
			entityManager.update.mockResolvedValue({ affected: 0, raw: [], generatedMaps: [] });

			await executionRepository.markAsCanceled(['1', '2', '1']);

			expect(entityManager.update).toHaveBeenCalledWith(
				ExecutionEntity,
				{ id: In(['1', '2']), status: In(['new', 'running', 'unknown', 'waiting']) },
				expect.objectContaining({ status: 'canceled', waitTill: null }),
			);
		});

		test('should update in batches of 900 ids', async () => {
			entityManager.update.mockResolvedValue({ affected: 0, raw: [], generatedMaps: [] });
			const ids = Array.from({ length: 901 }, (_, i) => String(i));

			await executionRepository.markAsCanceled(ids);

			expect(entityManager.update).toHaveBeenCalledTimes(2);
		});

		test('should cancel without an owner lookup when there is no transaction callback', async () => {
			entityManager.find.mockResolvedValue([crashableRow('1')]);

			const canceled = await executionRepository.markAsCanceled(['1']);

			expect(canceled).toMatchObject([{ id: '1', workflowId: 'workflow-1' }]);
			expect(sharedWorkflowRepository.findOwnerProjectsByWorkflowIds).not.toHaveBeenCalled();
		});

		test('should give the callback the owner project from the status transaction', async () => {
			entityManager.find.mockResolvedValue([crashableRow('1')]);
			sharedWorkflowRepository.findOwnerProjectsByWorkflowIds.mockResolvedValue(
				new Map([['workflow-1', ownerProject('project-1')]]),
			);
			const txCtx = { trx: new TypeOrmTransaction(entityManager) };
			transactionRunner.run.mockImplementationOnce(async (_ctx, fn) => await fn(txCtx));
			const inTransaction = vi.fn().mockResolvedValue(undefined);

			await executionRepository.markAsCanceled(['1'], ['running'], inTransaction);

			expect(
				sharedWorkflowRepository.findOwnerProjectsByWorkflowIds,
			).toHaveBeenCalledExactlyOnceWith(['workflow-1'], txCtx);
			expect(inTransaction).toHaveBeenCalledExactlyOnceWith(
				[
					expect.objectContaining({
						id: '1',
						workflowId: 'workflow-1',
						project: { id: 'project-1', customTelemetryTags: [] },
					}),
				],
				txCtx,
			);
		});
	});

	describe('getWaitingExecutions', () => {
		const mockDate = new Date('2023-12-28 12:34:56.789Z');

		beforeAll(() => vi.useFakeTimers().setSystemTime(mockDate));
		afterAll(() => vi.useRealTimers());

		test.each(['sqlite', 'postgresdb'] as const)(
			'on %s, should only return executions with status=waiting',
			async (dbType) => {
				globalConfig.database.type = dbType;
				entityManager.find.mockResolvedValueOnce([]);

				await executionRepository.getWaitingExecutions();

				expect(entityManager.find).toHaveBeenCalledWith(ExecutionEntity, {
					order: { waitTill: 'ASC' },
					select: ['id', 'waitTill'],
					where: {
						status: 'waiting',
						waitTill: LessThanOrEqual(
							dbType === 'sqlite'
								? '2023-12-28 12:36:06.789'
								: new Date('2023-12-28T12:36:06.789Z'),
						),
					},
				});
			},
		);
	});

	describe('findExecutionsToDelete', () => {
		test('should return the matching executions without deleting anything', async () => {
			const workflowId = nanoid();
			const deleteSpy = vi.spyOn(executionRepository, 'delete');

			vi.spyOn(executionRepository, 'createQueryBuilder').mockReturnValue(
				mock<SelectQueryBuilder<ExecutionEntity>>({
					select: vi.fn().mockReturnThis(),
					andWhere: vi.fn().mockReturnThis(),
					getMany: vi.fn().mockResolvedValue([{ id: '1', workflowId, storedAt: 'db' }]),
				}),
			);

			const refs = await executionRepository.findExecutionsToDelete({
				filters: { id: '1' },
				accessibleWorkflowIds: ['1'],
				deleteConditions: { ids: ['1'] },
			});

			expect(refs).toEqual([{ executionId: '1', workflowId, storedAt: 'db' }]);
			expect(deleteSpy).not.toHaveBeenCalled();
		});
	});

	describe('updateExistingExecution', () => {
		test.each([0, 1])(
			'guards the wait timestamp before writing row and data (matched rows: %s)',
			async (affected) => {
				const expectedWait = new Date('3000-01-01T00:00:00.000Z');
				const nextWait = new Date('2026-11-17T12:00:00.000Z');
				entityManager.transaction.mockImplementation(
					async (fn: unknown) =>
						await (fn as (em: typeof entityManager) => Promise<boolean>)(entityManager),
				);
				entityManager.update.mockResolvedValue({ affected, raw: [], generatedMaps: [] });

				const updated = await executionRepository.updateExistingExecution(
					'1',
					{ waitTill: nextWait, data: mock<IRunExecutionData>() },
					{ requireStatus: 'waiting', requireWaitTill: expectedWait },
				);

				expect(entityManager.update).toHaveBeenNthCalledWith(
					1,
					ExecutionEntity,
					{ id: '1', status: 'waiting', waitTill: expectedWait },
					{ waitTill: nextWait },
				);
				expect(updated).toBe(affected === 1);
				expect(entityManager.update).toHaveBeenCalledTimes(affected === 1 ? 2 : 1);
				if (affected === 1) {
					expect(entityManager.update).toHaveBeenLastCalledWith(
						ExecutionData,
						{ executionId: '1' },
						expect.objectContaining({ data: expect.any(String) }),
					);
				}
			},
		);

		test.each(['sqlite', 'postgresdb'] as const)(
			'should update execution and data in transaction on %s',
			async (dbType) => {
				globalConfig.database.type = dbType;
				globalConfig.database.sqlite = mock<SqliteConfig>({ poolSize: 1 });

				const executionId = '1';
				const execution = mock<IExecutionResponse>({
					id: executionId,
					data: mock<IRunExecutionData>(),
					workflowData: mock<IWorkflowBase>(),
					status: 'success',
				});

				const txCallback = vi.fn();
				entityManager.transaction.mockImplementation(async (fn: unknown) => {
					await (fn as (em: typeof entityManager) => Promise<unknown>)(entityManager);
					txCallback();
				});
				entityManager.update.mockResolvedValue({ affected: 1, raw: [], generatedMaps: [] });

				await executionRepository.updateExistingExecution(executionId, execution);

				expect(entityManager.transaction).toHaveBeenCalled();
				expect(entityManager.update).toHaveBeenCalledWith(
					ExecutionEntity,
					{ id: executionId },
					expect.objectContaining({ status: 'success' }),
				);
				expect(txCallback).toHaveBeenCalledTimes(1);
			},
		);
	});

	describe('findWorkflowIdByExecutionId', () => {
		test('returns null for a non-integer id without querying', async () => {
			await expect(executionRepository.findWorkflowIdByExecutionId('abc')).resolves.toBeNull();

			expect(entityManager.findOne).not.toHaveBeenCalled();
		});

		test('returns null when the id is above the PostgreSQL integer limit', async () => {
			await expect(
				executionRepository.findWorkflowIdByExecutionId('2147483648'),
			).resolves.toBeNull();

			expect(entityManager.findOne).not.toHaveBeenCalled();
		});

		test('returns the workflow id for the largest PostgreSQL integer id', async () => {
			entityManager.findOne.mockResolvedValueOnce({ workflowId: 'wf-1' });

			await expect(executionRepository.findWorkflowIdByExecutionId('2147483647')).resolves.toBe(
				'wf-1',
			);
		});
	});
});
