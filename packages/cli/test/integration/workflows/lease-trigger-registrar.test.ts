import { DurableLeaseService, type LeaseTransaction } from '@n8n/backend-module-durable-leases';
import { createWorkflowWithHistory, setActiveVersion, testDb } from '@n8n/backend-test-utils';
import {
	TransactionRunner,
	WorkflowRepository,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { LeaseService, type LeaseProvider } from '@n8n/leases';
import { mock } from 'vitest-mock-extended';

import { logger, node } from '@/workflows/triggers/__tests__/trigger-test-utils';
import { LeaseTriggerRegistrar } from '@/workflows/triggers/lease-trigger-registrar';
import { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';
import {
	workflowTriggerLeaseKindDefinition,
	type WorkflowTriggerLeaseKey,
} from '@/workflows/triggers/workflow-trigger-lease-kind';
import type { WorkflowTriggerLeaseHolder } from '@/workflows/triggers/workflow-trigger-lease-holder';
import { WorkflowTriggerLeaseSource } from '@/workflows/triggers/workflow-trigger-lease-source';

const key = (workflowId: string, nodeId: string): WorkflowTriggerLeaseKey => ({
	workflowId,
	nodeId,
});

const sorted = (keys: WorkflowTriggerLeaseKey[]) =>
	[...keys].sort(
		(a, b) => a.workflowId.localeCompare(b.workflowId) || a.nodeId.localeCompare(b.nodeId),
	);

describe('LeaseTriggerRegistrar and WorkflowTriggerLeaseSource', () => {
	let registrar: LeaseTriggerRegistrar;
	let repository: WorkflowTriggerRegistrationRepository;
	let source: WorkflowTriggerLeaseSource;

	const publishedWorkflow = async (nodeIds = ['a', 'b']) => {
		const workflow = await createWorkflowWithHistory({
			nodes: nodeIds.map((nodeId) => node(nodeId, 't')),
		});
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
		expect(sorted(specs.map((spec) => spec.key))).toEqual([
			key(workflow.id, 'a'),
			key(workflow.id, 'b'),
		]);
		const refreshed = specs.find((spec) => spec.key.nodeId === 'a');
		expect(refreshed?.data.registrationId).not.toBe(before.data.registrationId);
		const rows = await repository.findByWorkflowIds([workflow.id]);
		expect(rows.map((row) => row.versionId)).toEqual([workflow.versionId, workflow.versionId]);
	});

	it('keeps a registration made while the lease kind is still registering', async () => {
		const leaseService = new LeaseService<LeaseTransaction>(
			mock<LeaseProvider<LeaseTransaction>>({
				registerHolder: async () => await new Promise<void>(() => {}),
			}),
		);
		void leaseService.registerKind({
			...workflowTriggerLeaseKindDefinition,
			handler: mock<WorkflowTriggerLeaseHolder>(),
			source,
		});
		const durableLeaseService = mock<DurableLeaseService>();
		durableLeaseService.changed.mockImplementation(
			async (kind, keys) => await leaseService.changed(kind, keys),
		);
		const registeringRegistrar = new LeaseTriggerRegistrar(
			Container.get(LeasedTriggerPolicy),
			Container.get(TransactionRunner),
			Container.get(WorkflowRepository),
			repository,
			durableLeaseService,
			logger,
		);
		const workflow = await publishedWorkflow(['a']);

		await expect(
			registeringRegistrar.register(workflow.id, [node('a', 't')]),
		).resolves.toBeUndefined();

		expect(await registrar.registeredNodeIds(workflow.id)).toEqual(new Set(['a']));
	});

	it('registers only the nodes that the published version has', async () => {
		const workflow = await publishedWorkflow(['a']);

		await registrar.register(workflow.id, [node('a', 't'), node('gone', 't')]);

		expect(await registrar.registeredNodeIds(workflow.id)).toEqual(new Set(['a']));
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

		const keys: WorkflowTriggerLeaseKey[] = [];
		let cursor: string | undefined;
		do {
			const page = await source.pageDesired(cursor, 2);
			expect(page.specs).not.toHaveLength(0);
			keys.push(...page.specs.map((spec) => spec.key));
			cursor = page.nextCursor;
		} while (cursor !== undefined);

		const expected = workflows.flatMap((w) => [key(w.id, 'a'), key(w.id, 'b')]);
		expect(sorted(keys)).toEqual(sorted(expected));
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
			]);

			expect(sorted(specs.map((spec) => spec.key))).toEqual(
				sorted([key(first.id, 'a'), key(second.id, 'a')]),
			);
		});
	});
});
