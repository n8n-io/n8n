import { ExecutionDataJsonStore } from '@n8n/backend-services';
import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import type { CreateExecutionPayload, WorkflowEntity } from '@n8n/db';
import { ExecutionRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { StorageConfig } from 'n8n-core';
import { createEmptyRunExecutionData, createRunExecutionData } from 'n8n-workflow';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { ExecutionPersistence } from '@/executions/execution-persistence';

/** Execution data in `filesystem` mode: bundle writes run outside database transactions. */
describe('ExecutionPersistence with execution data in the filesystem', () => {
	let executionPersistence: ExecutionPersistence;
	let executionRepository: ExecutionRepository;
	let jsonStore: ExecutionDataJsonStore;
	let storageConfig: StorageConfig;
	let workflow: WorkflowEntity;
	let originalMode: StorageConfig['mode'];

	beforeAll(async () => {
		await testDb.init();
		executionPersistence = Container.get(ExecutionPersistence);
		executionRepository = Container.get(ExecutionRepository);
		jsonStore = Container.get(ExecutionDataJsonStore);
		storageConfig = Container.get(StorageConfig);
		originalMode = storageConfig.mode;
		storageConfig.mode = 'filesystem';
	});

	beforeEach(async () => {
		await testDb.truncate(['ExecutionEntity']);
		workflow = await createWorkflow();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		storageConfig.mode = originalMode;
		await testDb.terminate();
	});

	const payload = (): CreateExecutionPayload => ({
		workflowData: workflow,
		workflowId: workflow.id,
		mode: 'manual',
		finished: false,
		status: 'new',
		data: createEmptyRunExecutionData(),
	});

	const bundleFiles = (executionId: string) => {
		const dir = path.join(
			storageConfig.storagePath,
			'workflows',
			workflow.id,
			'executions',
			executionId,
			'execution_data',
		);
		return existsSync(dir) ? readdirSync(dir) : [];
	};

	const bundleFileNameOf = async (executionId: string) =>
		(
			await executionRepository.findOne({
				where: { id: executionId },
				select: ['id', 'bundleFileName'],
			})
		)?.bundleFileName;

	/** Holds the next bundle write until `release` is called. */
	const stallNextBundleWrite = () => {
		const write = jsonStore.write.bind(jsonStore);
		let release!: () => void;
		const released = new Promise<void>((resolve) => (release = resolve));
		let markStarted!: () => void;
		const started = new Promise<void>((resolve) => (markStarted = resolve));
		vi.spyOn(jsonStore, 'write').mockImplementationOnce(async (...args) => {
			markStarted();
			await released;
			return await write(...args);
		});
		return { started, release };
	};

	it('creates the row with a reserved id that later inserts do not reuse', async () => {
		const first = await executionPersistence.createRecordWithoutRun(payload());
		const second = await executionPersistence.createRecordWithoutRun(payload());

		expect(Number(second)).toBeGreaterThan(Number(first));
		const bundleFileName = await bundleFileNameOf(second);
		expect(bundleFileName).toMatch(/^bundle-[0-9a-f]{16}\.json$/);
		expect(bundleFiles(second)).toEqual([bundleFileName]);
	});

	it('does not reuse an id whose insert never happened', async () => {
		const reserved = await executionRepository.reserveId();
		const created = await executionPersistence.createRecordWithoutRun(payload());

		expect(Number(created)).toBeGreaterThan(Number(reserved));
	});

	it('lets other writes commit while a bundle write is stalled', async () => {
		const other = await executionPersistence.createRecordWithoutRun(payload());
		const stall = stallNextBundleWrite();

		const creating = executionPersistence.createRecordWithoutRun(payload());
		await stall.started;

		await expect(
			executionRepository.update({ id: other }, { status: 'running' }),
		).resolves.toMatchObject({ affected: 1 });

		stall.release();
		const created = await creating;
		expect(bundleFiles(created)).toHaveLength(1);
	});

	it('moves the row to a new file on update and deletes the old file', async () => {
		const executionId = await executionPersistence.createRecordWithoutRun(payload());
		const oldFileName = await bundleFileNameOf(executionId);

		await executionPersistence.updateExistingExecution(executionId, {
			data: createRunExecutionData({
				resultData: { pinData: { Node: [{ json: { updated: true } }] } },
			}),
		});

		const newFileName = await bundleFileNameOf(executionId);
		expect(newFileName).not.toBe(oldFileName);
		expect(bundleFiles(executionId)).toEqual([newFileName]);
		const saved = await executionPersistence.findSingleExecution(executionId, {
			includeData: true,
			unflattenData: true,
		});
		expect(saved?.data.resultData.pinData?.Node[0].json).toEqual({ updated: true });
	});

	it('keeps both changes when a merge loses the race to another write', async () => {
		const executionId = await executionPersistence.createRecordWithoutRun(payload());
		const stall = stallNextBundleWrite();

		// This merge reads the first bundle, then stalls on its write.
		const dataUpdate = executionPersistence.updateExistingExecution(executionId, {
			data: createRunExecutionData({
				resultData: { pinData: { Node: [{ json: { fromDataUpdate: true } }] } },
			}),
		});
		await stall.started;

		await executionPersistence.updateExistingExecution(executionId, {
			workflowData: { ...workflow, name: 'renamed by the other write' },
		});

		stall.release();
		await expect(dataUpdate).resolves.toBe(true);

		const saved = await executionPersistence.findSingleExecution(executionId, {
			includeData: true,
			unflattenData: true,
		});
		expect(saved?.workflowData.name).toBe('renamed by the other write');
		expect(saved?.data.resultData.pinData?.Node[0].json).toEqual({ fromDataUpdate: true });
		expect(bundleFiles(executionId)).toEqual([await bundleFileNameOf(executionId)]);
	});

	it('deletes the file and the row on hard delete', async () => {
		const executionId = await executionPersistence.createRecordWithoutRun(payload());

		await executionPersistence.hardDeleteById(executionId);

		expect(await executionRepository.findOneBy({ id: executionId })).toBeNull();
		expect(bundleFiles(executionId)).toEqual([]);
	});
});
