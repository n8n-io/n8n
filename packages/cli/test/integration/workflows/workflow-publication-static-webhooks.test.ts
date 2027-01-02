import { CacheService, WorkflowPublishedDataService } from '@n8n/backend-services';
import {
	createWorkflowWithHistory,
	mockInstance,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import {
	type User,
	WebhookEntity,
	WebhookRepository,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationRetryStateRepository,
	WorkflowPublicationTriggerStatusRepository,
	WorkflowPublishedVersionRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type EntitySubscriberInterface } from '@n8n/typeorm';
import { ActiveWorkflowTriggers, ExternalSecretsProxy, InstanceSettings } from 'n8n-core';
import type { INode } from 'n8n-workflow';

import { ActiveExecutions } from '@/active-executions';
import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { TRIGGER_ACTIVATION_MAX_ATTEMPTS } from '@/constants';
import { ExecutionService } from '@/executions/execution.service';
import { ExternalHooks } from '@/external-hooks';
import { Push } from '@/push';
import { OwnershipService } from '@/services/ownership.service';
import { Telemetry } from '@/telemetry';
import { WebhookService } from '@/webhooks/webhook.service';
import { WorkflowPublicationOutboxConsumer } from '@/workflows/publication/workflow-publication-outbox-consumer';
import { WorkflowPushNotifier } from '@/workflows/workflow-push-notifier.service';
import { WorkflowService } from '@/workflows/workflow.service';

import { createOwner } from '../shared/db/users';
import { createWorkflowHistoryItem } from '../shared/db/workflow-history';
import { initNodeTypes } from '../shared/utils';

mockInstance(ActiveExecutions);
mockInstance(Push);
mockInstance(ExternalSecretsProxy);
mockInstance(ExecutionService);
mockInstance(WorkflowService);
mockInstance(OwnershipService);
mockInstance(ExternalHooks);
mockInstance(Telemetry);

vi.mock('@n8n/utils/sleep', () => ({ sleep: vi.fn() }));

beforeAll(async () => {
	await testDb.init();
	await initNodeTypes();
	Container.get(InstanceSettings).markAsLeader();
	const config = Container.get(WorkflowsConfig);
	const original = config.useWorkflowPublicationService;
	config.useWorkflowPublicationService = true;
	return () => {
		config.useWorkflowPublicationService = original;
	};
});

afterEach(async () => {
	await Container.get(ActiveWorkflowManager).removeAll();
	await Container.get(CacheService).reset();
	await testDb.truncate([
		'WebhookEntity',
		'WorkflowPublishedVersion',
		'WorkflowPublicationOutbox',
		'WorkflowPublicationTriggerStatus',
		'WorkflowPublicationRetryState',
		'WorkflowPublishHistory',
		'WorkflowEntity',
		'WorkflowHistory',
	]);
});

afterAll(async () => {
	await testDb.terminate();
});

const webhook = (path: string): INode => ({
	id: 'node-webhook',
	name: 'Webhook',
	type: 'n8n-nodes-base.webhook',
	typeVersion: 2,
	webhookId: 'webhook-id',
	position: [0, 0],
	parameters: { httpMethod: 'GET', path },
});

const schedule: INode = {
	id: 'node-schedule',
	name: 'Schedule',
	type: 'n8n-nodes-base.scheduleTrigger',
	typeVersion: 1,
	position: [0, 100],
	parameters: {},
};

async function publish(workflowId: string, versionId: string) {
	const outbox = Container.get(WorkflowPublicationOutboxRepository);
	await outbox.enqueue(workflowId, versionId, 'publish');
	const record = await outbox.claimNextPendingRecord();
	assert(record);
	await Container.get(WorkflowPublicationOutboxConsumer).processRecord(
		record,
		new AbortController().signal,
	);
	return await outbox.findOneByOrFail({ id: record.id });
}

async function createPublishedWebhook(owner: User, path: string) {
	const { id, versionId } = await createWorkflowWithHistory(
		{ active: true, nodes: [webhook(path)] },
		owner,
	);
	await setActiveVersion(id, versionId);
	expect(await publish(id, versionId)).toMatchObject({ status: 'completed' });
	expect(await Container.get(WebhookService).findWebhook('GET', path)).toMatchObject({
		workflowId: id,
	});
	return { id, versionId };
}

async function publishWithInsertFailures(id: string, versionId: string, failures: number) {
	const { subscribers } = Container.get(DataSource);
	let attempts = 0;
	const failure: EntitySubscriberInterface<WebhookEntity> = {
		listenTo: () => WebhookEntity,
		beforeInsert({ entity }) {
			if (entity.workflowId !== id || entity.webhookPath !== 'replacement') return;
			attempts++;
			if (attempts <= failures) throw new Error('Cannot insert replacement route');
		},
	};
	subscribers.push(failure);
	try {
		const result = await publish(id, versionId);
		return { result, attempts };
	} finally {
		subscribers.splice(subscribers.indexOf(failure), 1);
	}
}

test.each([
	{ change: 'a webhook alone', addSchedule: false },
	{ change: 'a webhook with a new schedule', addSchedule: true },
])(
	'keeps the previous route and version until retry succeeds for $change',
	async ({ addSchedule }) => {
		const webhooks = Container.get(WebhookService);
		const published = Container.get(WorkflowPublishedVersionRepository);
		const executionData = Container.get(WorkflowPublishedDataService);
		const triggers = Container.get(ActiveWorkflowTriggers);
		const { id, versionId } = await createPublishedWebhook(await createOwner(), 'previous');
		const next = await createWorkflowHistoryItem(id, {
			nodes: addSchedule ? [webhook('replacement'), schedule] : [webhook('replacement')],
		});
		await setActiveVersion(id, next.versionId);

		const { result } = await publishWithInsertFailures(id, next.versionId, Infinity);
		expect(result).toMatchObject({
			status: 'failed',
			errorMessage: expect.stringContaining('Cannot insert replacement route'),
		});

		expect(await webhooks.getRegisteredWebhooks(id)).toMatchObject([
			{ method: 'GET', webhookPath: 'previous', node: 'Webhook' },
		]);
		expect(triggers.get(id)?.has(schedule.id) ?? false).toBe(false);
		expect(await published.getPublishedVersionId(id)).toBe(versionId);
		expect(await webhooks.findWebhook('GET', 'previous')).toMatchObject({ workflowId: id });
		expect(await webhooks.findWebhook('GET', 'replacement')).toBeNull();
		expect(await executionData.getCachedPublishedWorkflowDataForExecution(id)).toMatchObject({
			versionId,
		});

		expect(await publish(id, next.versionId)).toMatchObject({ status: 'completed' });
		expect(triggers.get(id)?.has(schedule.id) ?? false).toBe(addSchedule);
		expect(await webhooks.getRegisteredWebhooks(id)).toMatchObject([
			{ method: 'GET', webhookPath: 'replacement', node: 'Webhook' },
		]);
		expect(await published.getPublishedVersionId(id)).toBe(next.versionId);
		expect(await webhooks.findWebhook('GET', 'previous')).toBeNull();
		expect(await webhooks.findWebhook('GET', 'replacement')).toMatchObject({ workflowId: id });
		expect(await executionData.getCachedPublishedWorkflowDataForExecution(id)).toMatchObject({
			versionId: next.versionId,
		});
	},
);

test('keeps a changed schedule running when a replacement route cannot be stored', async () => {
	const { id, versionId } = await createWorkflowWithHistory(
		{ active: true, nodes: [webhook('before'), schedule] },
		await createOwner(),
	);
	await setActiveVersion(id, versionId);
	expect(await publish(id, versionId)).toMatchObject({ status: 'completed' });
	const triggers = Container.get(ActiveWorkflowTriggers);
	expect(triggers.get(id)?.has(schedule.id)).toBe(true);
	const next = await createWorkflowHistoryItem(id, {
		nodes: [webhook('replacement'), { ...schedule, name: 'Updated schedule' }],
	});
	await setActiveVersion(id, next.versionId);

	await publishWithInsertFailures(id, next.versionId, Infinity);

	expect(triggers.get(id)?.has(schedule.id)).toBe(true);
});

test.each([
	{ source: 'a removed node', staleName: 'Former node', extraNodes: [] },
	{ source: 'the renamed target', staleName: 'Renamed', extraNodes: [] },
	{
		source: 'a disabled node',
		staleName: 'Disabled',
		extraNodes: [
			{
				...webhook('replacement'),
				id: 'disabled',
				webhookId: 'disabled-id',
				name: 'Disabled',
				disabled: true,
			},
		],
	},
])('updates a stale route of the same workflow from $source', async ({ staleName, extraNodes }) => {
	const { id } = await createPublishedWebhook(await createOwner(), 'previous');
	await Container.get(WebhookRepository).insert({
		workflowId: id,
		webhookPath: 'replacement',
		method: 'GET',
		node: staleName,
	});
	const next = await createWorkflowHistoryItem(id, {
		nodes: [{ ...webhook('replacement'), name: 'Renamed' }, ...extraNodes],
	});
	await setActiveVersion(id, next.versionId);
	expect(await publish(id, next.versionId)).toMatchObject({ status: 'completed' });
	expect(await Container.get(WebhookService).getRegisteredWebhooks(id)).toMatchObject([
		{ node: 'Renamed', method: 'GET', webhookPath: 'replacement' },
	]);
});

test.each(['current', 'new'])(
	'reports a failure when the %s version cannot restore the only route',
	async (version) => {
		const owner = await createOwner();
		const { id, versionId: previous } = await createPublishedWebhook(
			owner,
			version === 'current' ? 'shared' : 'previous',
		);
		const versionId =
			version === 'current'
				? previous
				: (await createWorkflowHistoryItem(id, { nodes: [webhook('shared')] })).versionId;
		await setActiveVersion(id, versionId);
		const webhooks = Container.get(WebhookService);
		await webhooks.deleteWorkflowWebhooks(id);
		const current = await createPublishedWebhook(owner, 'shared');
		const notify = vi.spyOn(Container.get(WorkflowPushNotifier), 'notify');

		expect(await publish(id, versionId)).toMatchObject({ status: 'failed' });
		expect(await webhooks.findWebhook('GET', 'shared')).toMatchObject({ workflowId: current.id });
		expect(
			await Container.get(WorkflowPublicationTriggerStatusRepository).findByWorkflowId(id),
		).toMatchObject([{ versionId, nodeId: 'node-webhook', status: 'failed' }]);
		expect(notify).toHaveBeenCalledWith(id, {
			type: 'workflowFailedToActivate',
			data: expect.objectContaining({ workflowId: id, nodeId: 'node-webhook' }),
		});
	},
);

test('uses the last activation attempt to replace the route within one publication', async () => {
	const { id } = await createPublishedWebhook(await createOwner(), 'previous');
	const next = await createWorkflowHistoryItem(id, { nodes: [webhook('replacement')] });
	await setActiveVersion(id, next.versionId);

	const { result, attempts } = await publishWithInsertFailures(
		id,
		next.versionId,
		TRIGGER_ACTIVATION_MAX_ATTEMPTS - 1,
	);

	expect(result.status).toBe('completed');
	expect(attempts).toBe(TRIGGER_ACTIVATION_MAX_ATTEMPTS);
	expect(await Container.get(WorkflowPublishedVersionRepository).getPublishedVersionId(id)).toBe(
		next.versionId,
	);
	expect(await Container.get(WebhookService).getRegisteredWebhooks(id)).toMatchObject([
		{ method: 'GET', webhookPath: 'replacement', node: 'Webhook' },
	]);
});

test('a delayed publication cannot remove the current route or change the version and trigger count', async () => {
	const { id, versionId } = await createPublishedWebhook(await createOwner(), 'current');
	const delayed = await createWorkflowHistoryItem(id, { nodes: [] });
	const published = Container.get(WorkflowPublishedVersionRepository);

	const applied = await published.replacePublishedWebhooks(id, 'stale-version', delayed.versionId, {
		remove: ['Webhook'],
		insert: [],
		triggerCount: 0,
	});

	expect(applied).toBeNull();
	expect(await published.getPublishedVersionId(id)).toBe(versionId);
	expect(await Container.get(WebhookService).getRegisteredWebhooks(id)).toMatchObject([
		{ method: 'GET', webhookPath: 'current', node: 'Webhook' },
	]);
	expect(await Container.get(WorkflowRepository).findOneBy({ id })).toMatchObject({
		triggerCount: 1,
	});
});

test('restores a missing method on an unchanged webhook when another webhook changes path', async () => {
	const multiMethod: INode = {
		...webhook('shared'),
		id: 'node-multi',
		name: 'Multiple methods',
		webhookId: 'multi-id',
		parameters: { path: 'shared', multipleMethods: true, httpMethod: ['GET', 'POST'] },
	};
	const { id, versionId } = await createWorkflowWithHistory(
		{ active: true, nodes: [webhook('before'), multiMethod] },
		await createOwner(),
	);
	await setActiveVersion(id, versionId);
	expect(await publish(id, versionId)).toMatchObject({ status: 'completed' });

	// Simulate an interrupted registration that stored only the first method.
	const deleted = await Container.get(WebhookRepository).delete({
		workflowId: id,
		webhookPath: 'shared',
		method: 'POST',
	});
	expect(deleted.affected).toBe(1);
	const next = await createWorkflowHistoryItem(id, { nodes: [webhook('after'), multiMethod] });
	await setActiveVersion(id, next.versionId);

	expect(await publish(id, next.versionId)).toMatchObject({ status: 'completed' });
	const routes = await Container.get(WebhookService).getRegisteredWebhooks(id);
	expect(routes.map(({ method, webhookPath }) => `${method} ${webhookPath}`).sort()).toEqual([
		'GET after',
		'GET shared',
		'POST shared',
	]);
});

test('a conflict rolls back every method of that node and keeps independent routes', async () => {
	const owner = await createOwner();
	const existing = await createPublishedWebhook(owner, 'taken');
	const { id } = await createPublishedWebhook(owner, 'previous');
	const next = await createWorkflowHistoryItem(id, {
		nodes: [
			{
				...webhook('taken'),
				parameters: { path: 'taken', multipleMethods: true, httpMethod: ['POST', 'GET'] },
			},
			{ ...webhook('independent'), id: 'another', name: 'Another', webhookId: 'independent' },
		],
	});
	await setActiveVersion(id, next.versionId);
	expect(await publish(id, next.versionId)).toMatchObject({ status: 'partial_success' });
	const webhooks = Container.get(WebhookService);
	expect(await webhooks.getRegisteredWebhooks(id)).toMatchObject([
		{ method: 'GET', webhookPath: 'independent', node: 'Another' },
	]);
	expect(await webhooks.findWebhook('POST', 'taken')).toBeNull();
	expect(await webhooks.findWebhook('GET', 'taken')).toMatchObject({ workflowId: existing.id });

	// A successor can retry the same version after the route transaction commits.
	expect(await publish(id, next.versionId)).toMatchObject({ status: 'partial_success' });
	expect(await webhooks.getRegisteredWebhooks(id)).toMatchObject([
		{ method: 'GET', webhookPath: 'independent', node: 'Another' },
	]);
	expect(await webhooks.findWebhook('POST', 'taken')).toBeNull();
	expect(await webhooks.findWebhook('GET', 'taken')).toMatchObject({ workflowId: existing.id });
});

test.each(['added', 'changed', 'unchanged'])(
	'a path conflict lets an %s schedule run',
	async (change) => {
		const alreadyActive = change !== 'added';
		const owner = await createOwner();
		const existing = await createPublishedWebhook(owner, 'taken');
		const { id, versionId } = await createWorkflowWithHistory(
			{ active: true, nodes: alreadyActive ? [webhook('before'), schedule] : [webhook('before')] },
			owner,
		);
		await setActiveVersion(id, versionId);
		expect(await publish(id, versionId)).toMatchObject({ status: 'completed' });
		const triggers = Container.get(ActiveWorkflowTriggers);
		expect(triggers.get(id)?.has(schedule.id) ?? false).toBe(alreadyActive);

		const next = await createWorkflowHistoryItem(id, {
			nodes: [
				webhook('taken'),
				change === 'changed' ? { ...schedule, name: 'Updated schedule' } : schedule,
			],
		});
		await setActiveVersion(id, next.versionId);
		expect(await publish(id, next.versionId)).toMatchObject({ status: 'partial_success' });
		expect(triggers.get(id)?.has(schedule.id)).toBe(true);
		expect(await Container.get(WorkflowPublishedVersionRepository).getPublishedVersionId(id)).toBe(
			next.versionId,
		);
		expect(await Container.get(WebhookService).findWebhook('GET', 'taken')).toMatchObject({
			workflowId: existing.id,
		});
	},
);

test('keeps the previous routes if all replacements conflict after a schedule stops', async () => {
	const owner = await createOwner();
	await createPublishedWebhook(owner, 'first');
	await createPublishedWebhook(owner, 'second');
	const { id, versionId } = await createWorkflowWithHistory(
		{ active: true, nodes: [webhook('previous'), schedule] },
		owner,
	);
	await setActiveVersion(id, versionId);
	expect(await publish(id, versionId)).toMatchObject({ status: 'completed' });
	const triggers = Container.get(ActiveWorkflowTriggers);
	expect(triggers.get(id)?.has(schedule.id)).toBe(true);
	const next = await createWorkflowHistoryItem(id, {
		nodes: [
			webhook('first'),
			{ ...webhook('second'), id: 'another', name: 'Another', webhookId: 'independent' },
		],
	});
	await setActiveVersion(id, next.versionId);
	expect(await publish(id, next.versionId)).toMatchObject({ status: 'failed' });
	expect(triggers.get(id)?.has(schedule.id) ?? false).toBe(false);
	const statuses = await Container.get(WorkflowPublicationTriggerStatusRepository).findByWorkflowId(
		id,
	);
	expect(statuses).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ versionId, nodeId: 'node-webhook', status: 'activated' }),
			expect.objectContaining({ versionId, nodeId: 'node-schedule', status: 'failed' }),
		]),
	);
	expect(await Container.get(WorkflowPublishedVersionRepository).getPublishedVersionId(id)).toBe(
		versionId,
	);
	expect(await Container.get(WebhookService).getRegisteredWebhooks(id)).toMatchObject([
		{ method: 'GET', webhookPath: 'previous' },
	]);
});

test('reports a path conflict and keeps both workflows on their original routes', async () => {
	const owner = await createOwner();
	const existing = await createPublishedWebhook(owner, 'taken');
	const requester = await createPublishedWebhook(owner, 'available');
	const next = await createWorkflowHistoryItem(requester.id, { nodes: [webhook('taken')] });
	await setActiveVersion(requester.id, next.versionId);

	expect(await publish(requester.id, next.versionId)).toMatchObject({
		status: 'failed',
		errorMessage: expect.stringContaining(
			'The URL path that the "Webhook" node uses is already taken',
		),
	});
	expect(
		await Container.get(WorkflowPublicationRetryStateRepository).findOneBy({
			workflowId: requester.id,
		}),
	).toMatchObject({
		targetVersionId: next.versionId,
		retryDelaySeconds: null,
	});

	const webhooks = Container.get(WebhookService);
	const published = Container.get(WorkflowPublishedVersionRepository);
	expect(await webhooks.findStaticWebhookInDb('POST', 'taken')).toBeNull();
	for (const { id, versionId, path } of [
		{ ...existing, path: 'taken' },
		{ ...requester, path: 'available' },
	]) {
		expect(await webhooks.getRegisteredWebhooks(id)).toMatchObject([
			{ method: 'GET', webhookPath: path, node: 'Webhook' },
		]);
		expect(await webhooks.findWebhook('GET', path)).toMatchObject({ workflowId: id });
		expect(await published.getPublishedVersionId(id)).toBe(versionId);
	}
});
