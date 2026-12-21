import type { WorkerStatus } from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { PubSubEventBus } from '@n8n/backend-services';
import { ExecutionsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { hasGlobalScope } from '@n8n/permissions';
import { withTimeout } from '@n8n/utils/promise/with-timeout';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';

import { editorRead } from './access';
import { type Call, type Operation, OperationError } from '../../operation';

const sampleMs = 1500;
const event = 'response-to-get-worker-status';

function enabled() {
	return (
		Container.get(ExecutionsConfig).mode === 'queue' &&
		Container.get(LicenseState).isWorkerViewLicensed()
	);
}

function requireOrchestration({ user }: Call) {
	if (!hasGlobalScope(user, 'orchestration:read')) {
		throw new OperationError('Worker monitoring is not available.');
	}
}

function summary(worker: WorkerStatus) {
	return {
		workerId: worker.senderId,
		poolName: worker.poolName,
		queueName: worker.queueName,
		version: worker.version,
		uptimeSeconds: worker.process.uptime,
		loadAvg: worker.loadAvg,
		rssBytes: worker.process.memory.rss,
		heapUsedBytes: worker.process.memory.heapUsed,
		heapTotalBytes: worker.process.memory.heapTotal,
		runningJobs: worker.runningJobsSummary.length,
	};
}

async function workerStatus(call: Call) {
	requireOrchestration(call);
	const { WorkerStatusService } = await import('@/scaling/worker-status.service.ee.js');
	const service = Container.get(WorkerStatusService);
	const bus = Container.get(PubSubEventBus);
	// Use a unique reply address so this sample does not also push events to an editor session.
	const address = `mcp:${randomUUID()}`;
	const workers = new Map<string, ReturnType<typeof summary>>();
	const collect = (status: WorkerStatus & { requestingUserId: string }) => {
		if (status.requestingUserId === address) workers.set(status.senderId, summary(status));
	};
	call.signal.throwIfAborted();
	bus.on(event, collect);
	try {
		await withTimeout(
			service.requestWorkerStatus(address),
			3000,
			() => new OperationError('Worker status request timed out.'),
		);
		await wait(sampleMs, undefined, { signal: call.signal });
		return { sampleMs, workers: [...workers.values()] };
	} finally {
		bus.off(event, collect);
	}
}

async function queueHealth(call: Call) {
	requireOrchestration(call);
	const { ScalingService } = await import('@/scaling/scaling.service.js');
	const queue = Container.get(ScalingService);
	async function probe() {
		await queue.pingQueue();
		const { active, waiting } = await queue.getPendingJobCounts();
		return { reachable: true, active, waiting };
	}
	try {
		return await withTimeout(probe(), 3000, () => new OperationError('Queue request timed out.'));
	} catch {
		return { reachable: false };
	}
}

export function workerActions(): Operation[] {
	return [
		editorRead('workersView:manage', enabled, {
			name: 'get_worker_status',
			description:
				'Sample worker load, memory, uptime and job counts. Only workers that reply within the sample window appear.',
			input: z.strictObject({}),
			run: workerStatus,
		}),
		editorRead('workersView:manage', enabled, {
			name: 'get_queue_health',
			description:
				'Check queue connectivity and count active and waiting jobs across queues on this main instance.',
			input: z.strictObject({}),
			run: queueHealth,
		}),
	];
}
