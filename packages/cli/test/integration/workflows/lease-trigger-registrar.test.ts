import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import { createWorkflowWithHistory, setActiveVersion, testDb } from '@n8n/backend-test-utils';
import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { LeaseTriggerRegistrar } from '@/workflows/triggers/lease-trigger-registrar';
import { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';
import { WorkflowTriggerLeaseSource } from '@/workflows/triggers/workflow-trigger-lease-source';

const node = (id: string, type: string): INode => ({
	id,
	name: id,
	type,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
});

describe('LeaseTriggerRegistrar', () => {
	let registrar: LeaseTriggerRegistrar;
	let repository: WorkflowTriggerRegistrationRepository;
	let source: WorkflowTriggerLeaseSource;

	const publishedWorkflow = async () => {
		const workflow = await createWorkflowWithHistory({});
		await setActiveVersion(workflow.id, workflow.versionId);
		return workflow;
	};

	beforeAll(async () => {
		await testDb.init();
		Container.set(DurableLeaseService, mock<DurableLeaseService>());
		Container.set(LeasedTriggerPolicy, mock<LeasedTriggerPolicy>());
		registrar = Container.get(LeaseTriggerRegistrar);
		repository = Container.get(WorkflowTriggerRegistrationRepository);
		source = Container.get(WorkflowTriggerLeaseSource);
	});

	beforeEach(async () => {
		vi.restoreAllMocks();
		await testDb.truncate(['WorkflowTriggerRegistration', 'WorkflowEntity']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('stores the active version and a registration id', async () => {
		const workflow = await publishedWorkflow();

		await registrar.register(workflow.id, [node('a', 't')]);

		const [row] = await repository.findByWorkflowIds([workflow.id]);
		expect(row.versionId).toBe(workflow.versionId);
		expect(row.registrationId).toMatch(/^[0-9a-f-]{36}$/);
	});

	it('stores one row per node when the same node id repeats', async () => {
		const workflow = await publishedWorkflow();

		await registrar.register(workflow.id, [node('a', 't'), node('a', 't'), node('b', 't')]);

		const rows = await repository.findByWorkflowIds([workflow.id]);
		expect(rows.map((row) => row.nodeId).sort()).toEqual(['a', 'b']);
	});

	it('adds new nodes and refreshes registered ones in one call', async () => {
		const workflow = await publishedWorkflow();
		await registrar.register(workflow.id, [node('a', 't')]);
		const [before] = await source.listDesired([`${workflow.id}:a`]);

		await registrar.register(workflow.id, [node('a', 't'), node('b', 't')]);

		const specs = await source.listDesired([`${workflow.id}:a`, `${workflow.id}:b`]);
		expect(specs.map((spec) => spec.key).sort()).toEqual([`${workflow.id}:a`, `${workflow.id}:b`]);
		const refreshed = specs.find((spec) => spec.key === `${workflow.id}:a`);
		expect(refreshed?.data.registrationId).not.toBe(before.data.registrationId);
	});

	it('issues a new registration id when registering again', async () => {
		const workflow = await publishedWorkflow();
		const key = `${workflow.id}:a`;

		await registrar.register(workflow.id, [node('a', 't')]);
		const [before] = await source.listDesired([key]);
		await registrar.register(workflow.id, [node('a', 't')]);
		const [after] = await source.listDesired([key]);

		expect(after.data.registrationId).not.toBe(before.data.registrationId);
	});

	it('writes no rows for an unpublished workflow', async () => {
		const workflow = await createWorkflowWithHistory({});

		await registrar.register(workflow.id, [node('a', 't')]);

		expect(await repository.findByWorkflowIds([workflow.id])).toEqual([]);
	});

	it('rolls back a failing registration', async () => {
		const workflow = await publishedWorkflow();
		await registrar.register(workflow.id, [node('a', 't')]);
		const [before] = await repository.findByWorkflowIds([workflow.id]);
		const original = repository.upsertRegistrations.bind(repository);
		vi.spyOn(repository, 'upsertRegistrations').mockImplementation(async (...args) => {
			await original(...args);
			throw new Error('write failed');
		});

		await expect(registrar.register(workflow.id, [node('a', 't'), node('b', 't')])).rejects.toThrow(
			'write failed',
		);

		expect(await repository.findByWorkflowIds([workflow.id])).toEqual([before]);
	});

	it('removes registrations and ignores unknown node ids', async () => {
		const workflow = await publishedWorkflow();
		await registrar.register(workflow.id, [node('a', 't'), node('b', 't')]);

		await registrar.deregister(workflow.id, ['a', 'unknown']);

		expect(await registrar.registeredNodeIds(workflow.id)).toEqual(new Set(['b']));
	});

	it('rolls back a failing deregistration', async () => {
		const workflow = await publishedWorkflow();
		await registrar.register(workflow.id, [node('a', 't')]);
		const original = repository.deleteRegistrations.bind(repository);
		vi.spyOn(repository, 'deleteRegistrations').mockImplementation(async (...args) => {
			await original(...args);
			throw new Error('delete failed');
		});

		await expect(registrar.deregister(workflow.id, ['a'])).rejects.toThrow('delete failed');

		expect(await registrar.registeredNodeIds(workflow.id)).toEqual(new Set(['a']));
	});

	it('pages every registration exactly once', async () => {
		const workflows = [
			await publishedWorkflow(),
			await publishedWorkflow(),
			await publishedWorkflow(),
		];
		for (const workflow of workflows) {
			await registrar.register(workflow.id, [node('a', 't'), node('b', 't')]);
		}

		const keys: string[] = [];
		let cursor: string | undefined;
		do {
			const page = await source.pageDesired(cursor, 2);
			keys.push(...page.specs.map((spec) => spec.key));
			cursor = page.nextCursor;
		} while (cursor !== undefined);

		const expected = workflows.flatMap((w) => [`${w.id}:a`, `${w.id}:b`]);
		expect(keys.sort()).toEqual(expected.sort());
		expect(new Set(keys).size).toBe(keys.length);
	});

	describe('listDesired', () => {
		it('returns the requested keys of several workflows and skips unknown ones', async () => {
			const first = await publishedWorkflow();
			const second = await publishedWorkflow();
			await registrar.register(first.id, [node('a', 't'), node('b', 't')]);
			await registrar.register(second.id, [node('a', 't')]);

			const specs = await source.listDesired([
				`${first.id}:a`,
				`${second.id}:a`,
				`${second.id}:missing`,
				'unknown-workflow:a',
			]);

			expect(specs.map((spec) => spec.key).sort()).toEqual(
				[`${first.id}:a`, `${second.id}:a`].sort(),
			);
		});

		it('returns nothing for an empty key list', async () => {
			const workflow = await publishedWorkflow();
			await registrar.register(workflow.id, [node('a', 't')]);

			expect(await source.listDesired([])).toEqual([]);
		});
	});

	describe('pageDesired', () => {
		it('returns no specs and no cursor for an empty table', async () => {
			expect(await source.pageDesired(undefined, 5)).toEqual({
				specs: [],
				nextCursor: undefined,
			});
		});

		it('ends on the first page when the limit equals the row count', async () => {
			const workflow = await publishedWorkflow();
			await registrar.register(workflow.id, [node('a', 't'), node('b', 't'), node('c', 't')]);

			const page = await source.pageDesired(undefined, 3);

			expect(page.specs).toHaveLength(3);
			expect(page.nextCursor).toBeUndefined();
		});

		it('ends without an empty page when the row count is a multiple of the limit', async () => {
			const workflow = await publishedWorkflow();
			await registrar.register(workflow.id, [
				node('a', 't'),
				node('b', 't'),
				node('c', 't'),
				node('d', 't'),
			]);

			const first = await source.pageDesired(undefined, 2);
			const second = await source.pageDesired(first.nextCursor, 2);

			expect(first.nextCursor).toBeDefined();
			expect(second.specs).toHaveLength(2);
			expect(second.nextCursor).toBeUndefined();
		});
	});
});
