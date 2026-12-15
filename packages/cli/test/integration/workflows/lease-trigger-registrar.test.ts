import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import { createWorkflowWithHistory, setActiveVersion, testDb } from '@n8n/backend-test-utils';
import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { node } from '@/workflows/triggers/__tests__/trigger-test-utils';
import { LeaseTriggerRegistrar } from '@/workflows/triggers/lease-trigger-registrar';
import { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';
import { workflowTriggerLeaseKey } from '@/workflows/triggers/workflow-trigger-lease-kind';
import { WorkflowTriggerLeaseSource } from '@/workflows/triggers/workflow-trigger-lease-source';

const key = (workflowId: string, nodeId: string) => workflowTriggerLeaseKey({ workflowId, nodeId });

describe('LeaseTriggerRegistrar', () => {
	let registrar: LeaseTriggerRegistrar;
	let repository: WorkflowTriggerRegistrationRepository;
	let source: WorkflowTriggerLeaseSource;

	const publishedWorkflow = async (id?: string) => {
		const workflow = await createWorkflowWithHistory(id === undefined ? {} : { id });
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

	it('adds new nodes and refreshes registered ones in one call', async () => {
		const workflow = await publishedWorkflow();
		await registrar.register(workflow.id, [node('a', 't')]);
		const [before] = await source.listDesired([key(workflow.id, 'a')]);

		await registrar.register(workflow.id, [node('a', 't'), node('b', 't')]);

		const specs = await source.listDesired([key(workflow.id, 'a'), key(workflow.id, 'b')]);
		expect(specs.map((spec) => spec.key).sort()).toEqual([
			key(workflow.id, 'a'),
			key(workflow.id, 'b'),
		]);
		const refreshed = specs.find((spec) => spec.key === key(workflow.id, 'a'));
		expect(refreshed?.data.registrationId).not.toBe(before.data.registrationId);
		const rows = await repository.findByWorkflowIds([workflow.id]);
		expect(rows.map((row) => row.versionId)).toEqual([workflow.versionId, workflow.versionId]);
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

	it('removes registrations', async () => {
		const workflow = await publishedWorkflow();
		await registrar.register(workflow.id, [node('a', 't'), node('b', 't')]);

		await registrar.deregister(workflow.id, ['a']);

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
			expect(page.specs).not.toHaveLength(0);
			keys.push(...page.specs.map((spec) => spec.key));
			cursor = page.nextCursor;
		} while (cursor !== undefined);

		const expected = workflows.flatMap((w) => [key(w.id, 'a'), key(w.id, 'b')]);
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
				key(first.id, 'a'),
				key(second.id, 'a'),
				key(second.id, 'missing'),
				key('unknown-workflow', 'a'),
				`${first.id}:a`,
			]);

			expect(specs.map((spec) => spec.key).sort()).toEqual(
				[key(first.id, 'a'), key(second.id, 'a')].sort(),
			);
		});
		it('finds workflow and node ids that contain colons and digits', async () => {
			const workflow = await publishedWorkflow('12:3');
			const other = await publishedWorkflow('12');
			await registrar.register(workflow.id, [node('4:5', 't')]);
			await registrar.register(other.id, [node('3:4:5', 't')]);

			const specs = await source.listDesired([key('12:3', '4:5')]);

			expect(specs.map((spec) => spec.key)).toEqual([key('12:3', '4:5')]);
		});
	});

	describe('pageDesired', () => {
		it('returns no specs and no cursor for an empty table', async () => {
			expect(await source.pageDesired(undefined, 5)).toEqual({
				specs: [],
				nextCursor: undefined,
			});
		});
	});
});
