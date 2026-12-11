import { getHeapStatistics } from 'node:v8';
import { parentPort, workerData } from 'node:worker_threads';

import { Gym } from '../core/gym';
import type { Tenant } from '../core/tenant';
import type { GymRequest } from '../core/types';
import { builtInProviders } from '../providers/registry';
import type { CommandMessage, ReplyMessage, WireBody, WorkerStart } from './protocol';

/**
 * The thread of a worker Gym. It holds one in-process Gym and answers the commands of the
 * parent thread, one at a time. Each command gets one reply with the same `seq`.
 */
const port = parentPort;
if (!port) throw new Error('The AI Gym worker must run in a worker thread.');

const start: WorkerStart = workerData;
const gym = new Gym({ providers: builtInProviders(start.providers), limits: start.limits });
const maxJsonDepth = gym.limits.maxJsonDepth;
const tenants = new Map<number, Tenant>();
/** The handlers of each tenant by their services, so a destroy drops them without a scan. */
const handlers = new Map<number, Map<string, ReturnType<Tenant['requestHandler']>>>();

port.on('message', (message: CommandMessage) => {
	void run(message).then(
		(value) => port.postMessage({ seq: message.seq, ok: true, value } satisfies ReplyMessage),
		(error: unknown) =>
			port.postMessage({
				seq: message.seq,
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			} satisfies ReplyMessage),
	);
});

async function run(message: CommandMessage): Promise<unknown> {
	switch (message.op) {
		case 'createTenant': {
			tenants.set(message.handle, await gym.createTenant({ id: message.id }));
			return undefined;
		}
		case 'importTenant': {
			tenants.set(message.handle, await gym.importTenant(message.snapshot, { id: message.id }));
			return undefined;
		}
		case 'export':
			// The reply is a structured clone, so the parent never holds an object of the store.
			return await tenantOf(message.handle).export();
		case 'mintCredential':
			return await tenantOf(message.handle).mintCredential(message.service);
		case 'state':
			return await tenantOf(message.handle).state(message.service);
		case 'request': {
			const key = message.services.join(',');
			let ofTenant = handlers.get(message.handle);
			let handler = ofTenant?.get(key);
			if (!handler) {
				handler = tenantOf(message.handle).requestHandler({ services: message.services });
				if (!ofTenant) {
					ofTenant = new Map();
					handlers.set(message.handle, ofTenant);
				}
				ofTenant.set(key, handler);
			}
			const { body, ...rest } = message.request;
			const request: GymRequest = { ...rest, body: readBody(body) };
			return await handler(request);
		}
		case 'destroy': {
			const tenant = tenants.get(message.handle);
			tenants.delete(message.handle);
			handlers.delete(message.handle);
			return await tenant?.destroy();
		}
		case 'heapUsed':
			// With `node --expose-gc`, the worker has `gc` too, so a measure sees live data only.
			if (typeof globalThis.gc === 'function') globalThis.gc();
			return getHeapStatistics().used_heap_size;
	}
}

function tenantOf(handle: number): Tenant {
	const tenant = tenants.get(handle);
	if (!tenant) throw new Error('The tenant is not in this AI Gym worker.');
	return tenant;
}

function readBody(body: WireBody): unknown {
	switch (body.kind) {
		case 'none':
			return undefined;
		case 'bytes':
			return Buffer.from(body.value.buffer, body.value.byteOffset, body.value.byteLength);
		case 'text':
			return body.value;
		case 'object': {
			const parsed: unknown = JSON.parse(body.json);
			return parsed;
		}
		case 'too-deep': {
			// An object one level deeper than the limit gets the same reply as the deep original.
			let deep: Record<string, unknown> = {};
			for (let depth = 1; depth <= maxJsonDepth; depth++) deep = { nested: deep };
			return deep;
		}
		case 'value':
			return body.value;
	}
}
