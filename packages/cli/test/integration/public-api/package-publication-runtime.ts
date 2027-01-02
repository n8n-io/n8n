import { EventService, WorkflowPublishedDataService } from '@n8n/backend-services';
import { WorkflowsConfig } from '@n8n/config';
import {
	WebhookEntity,
	WorkflowEntity,
	WorkflowPublicationOutbox,
	WorkflowPublicationTriggerStatus,
	WorkflowPublishedVersion,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';
import { InstanceSettings } from 'n8n-core';
import assert from 'node:assert/strict';

import { WebhookService } from '@/webhooks/webhook.service';

export interface ExpectedWebhook {
	id: string;
	versionId: string;
	path: string;
	nodeName: string;
	nodeId?: string;
	oldPath?: string;
}

/** Start the same single-main consumer that receives the request's publication notifications. */
export async function setupPublicationRuntime() {
	const settings = Container.get(InstanceSettings);
	const config = Container.get(WorkflowsConfig);
	assert(!settings.isMultiMain, 'This benchmark needs a single main');
	const role = settings.instanceRole;
	const enabled = config.useWorkflowPublicationService;
	config.useWorkflowPublicationService = true;
	settings.markAsLeader();

	const { WorkflowPublicationOutboxConsumer } = await import(
		'@/workflows/publication/workflow-publication-outbox-consumer.js'
	);
	const consumer = Container.get(WorkflowPublicationOutboxConsumer);
	const events = Container.get(EventService);
	const db = Container.get(DataSource).manager;
	const webhooks = Container.get(WebhookService);
	const published = Container.get(WorkflowPublishedDataService);
	await consumer.init();
	let processed = 0;
	const recordCompleted = () => {
		processed++;
	};
	events.on('workflow-publication-outbox-record-processed', recordCompleted);

	return {
		get processed() {
			return processed;
		},
		concurrency: config.workflowPublicationConcurrency,
		// Observe the consumer without changing its polling schedule.
		async waitForCompletions(expected: number) {
			const deadline = performance.now() + 120_000;
			while (processed < expected) {
				if (performance.now() > deadline) throw new Error('Missing publication completion events');
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			assert.equal(processed, expected);
		},
		async verify(expected: ExpectedWebhook[]) {
			assert(expected.length > 0);
			assert.equal(new Set(expected.map((e) => e.id)).size, expected.length);
			for (let i = 0; i < expected.length; i += 400) {
				const batch = expected.slice(i, i + 400);
				const ids = batch.map((e) => e.id);
				const where = { workflowId: In(ids) };
				const [requests, mappings, statuses, routes, workflows] = await Promise.all([
					db.find(WorkflowPublicationOutbox, { where, order: { id: 'ASC' } }),
					db.findBy(WorkflowPublishedVersion, where),
					db.findBy(WorkflowPublicationTriggerStatus, where),
					db.findBy(WebhookEntity, where),
					db.find(WorkflowEntity, {
						where: { id: In(ids) },
						select: ['id', 'activeVersionId', 'versionId'],
					}),
				]);
				for (const request of requests) {
					assert.equal(
						request.status,
						'completed',
						request.workflowId + ' ' + request.errorMessage,
					);
				}
				const latest = new Map(requests.map((r) => [r.workflowId, r.publishedVersionId]));
				const applied = new Map(mappings.map((r) => [r.workflowId, r.publishedVersionId]));
				const active = new Map(workflows.map((r) => [r.id, r.activeVersionId]));
				const triggers = new Map(statuses.map((r) => [r.workflowId, r]));
				const registered = new Map(routes.map((r) => [r.workflowId, r]));
				assert.equal(
					routes.length,
					batch.length,
					'Expected exactly one registered webhook per workflow',
				);
				for (const { id, versionId, path, nodeName, nodeId } of batch) {
					assert.equal(latest.get(id), versionId, 'Outbox ' + id);
					assert.equal(active.get(id), versionId, 'Active version ' + id);
					assert.equal(applied.get(id), versionId, 'Applied version ' + id);
					const trigger = triggers.get(id);
					assert.equal(trigger?.status, 'activated', id + ' ' + trigger?.errorMessage);
					assert.equal(trigger?.versionId, versionId, 'Trigger version ' + id);
					assert.equal(trigger?.triggerKind, 'persisted', 'Trigger kind ' + id);
					if (nodeId) assert.equal(trigger?.nodeId, nodeId, 'Trigger node ' + id);
					const route = registered.get(id);
					assert.equal(route?.method, 'GET', 'Webhook method ' + id);
					assert.equal(route?.webhookPath, path, 'Webhook path ' + id);
					assert.equal(route?.node, nodeName, 'Webhook node ' + id);
				}
			}

			// Exercise both lookups used by LiveWebhooks without executing any workflow actions.
			for (const { id, versionId, path, nodeName, nodeId, oldPath } of expected) {
				const route = await webhooks.findWebhook('GET', path);
				assert.equal(route?.workflowId, id, 'Resolved route ' + path);
				assert.equal(route?.node, nodeName, 'Resolved node ' + path);
				if (oldPath && oldPath !== path) {
					assert.equal(await webhooks.findWebhook('GET', oldPath), null, 'Stale route ' + oldPath);
				}
				const data = await published.getPublishedWorkflowData(id);
				assert.equal(data?.publishedVersion.versionId, versionId, 'Live version ' + id);
				const node = data?.publishedVersion.nodes.find((n) => n.name === nodeName);
				assert.equal(node?.type, 'n8n-nodes-base.webhook', 'Live node ' + id);
				assert.equal(node?.parameters.path, path, 'Live path ' + id);
				if (nodeId) assert.equal(node?.id, nodeId, 'Live node ID ' + id);
			}
		},
		async close() {
			events.off('workflow-publication-outbox-record-processed', recordCompleted);
			await consumer.shutdown();
			settings.instanceRole = role;
			config.useWorkflowPublicationService = enabled;
		},
	};
}
