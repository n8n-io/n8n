import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type ResourceLimits, Worker } from 'node:worker_threads';

import { ServiceRegistry } from '../core/gym';
import { isDeeperThan, isRecord, parseTarget } from '../core/http';
import type { RequestHandler, RequestHandlerOptions, TenantSnapshot } from '../core/tenant';
import {
	type CredentialResult,
	DEFAULT_LIMITS,
	type GymLimits,
	type GymManifest,
	type GymRequest,
	type GymResponse,
} from '../core/types';
import { builtInProviders } from '../providers/registry';
import type {
	Command,
	CommandMessage,
	ReplyMessage,
	WireBody,
	WireRequest,
	WorkerStart,
} from './protocol';

export interface WorkerGymOptions {
	limits?: Partial<GymLimits>;
	/** The IDs of the built-in providers to serve. All of them when undefined. */
	providers?: string[];
	/**
	 * The cap of the heap of the worker in MB (`maxOldGenerationSizeMb`). A tenant that needs
	 * more ends the worker, not the process. Default 256.
	 */
	maxHeapMb?: number;
	/** Other `resourceLimits` of the worker. `maxHeapMb` wins over `maxOldGenerationSizeMb`. */
	resourceLimits?: ResourceLimits;
	/**
	 * Milliseconds that the worker stays after its last tenant is destroyed. `0` ends it at once.
	 * Default 30,000, so a short gap between two test chats does not start a new worker.
	 */
	idleTimeoutMs?: number;
	/** The compiled entry of the worker. Default: `worker-entry.js` of this package. */
	entry?: string;
}

/** The worker of a Gym stopped while it held tenants, for example on its heap cap. */
export class GymWorkerExitedError extends Error {
	constructor(readonly reason: string) {
		super(`The AI Gym worker stopped (${reason}). Its tenants are gone.`);
	}
}

const DEFAULT_HEAP_MB = 256;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;

interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

/** One worker thread and the calls that wait for it. Internal to `WorkerGym`. */
export class WorkerThread {
	readonly worker: Worker;

	readonly pending = new Map<number, Pending>();

	readonly exited: Promise<void>;

	private seq = 0;

	private failure: string | undefined;

	exitReason: GymWorkerExitedError | undefined;

	constructor(
		entry: string,
		start: WorkerStart,
		resourceLimits: ResourceLimits,
		onExit: (thread: WorkerThread) => void,
	) {
		this.worker = new Worker(entry, { workerData: start, resourceLimits });
		this.worker.on('message', (message: ReplyMessage) => {
			const pending = this.pending.get(message.seq);
			if (!pending) return;
			this.pending.delete(message.seq);
			if (message.ok) pending.resolve(message.value);
			else pending.reject(new Error(message.error));
		});
		this.worker.on('error', (error: Error & { code?: string }) => {
			this.failure =
				error.code === 'ERR_WORKER_OUT_OF_MEMORY'
					? `it reached its heap cap of ${resourceLimits.maxOldGenerationSizeMb} MB`
					: error.message;
		});
		this.exited = new Promise((resolve) => {
			this.worker.once('exit', (code) => {
				this.exitReason = new GymWorkerExitedError(this.failure ?? `exit code ${code}`);
				for (const pending of this.pending.values()) pending.reject(this.exitReason);
				this.pending.clear();
				onExit(this);
				resolve();
			});
		});
	}

	async send(command: Command): Promise<unknown> {
		if (this.exitReason) throw this.exitReason;
		const seq = ++this.seq;
		return await new Promise((resolve, reject) => {
			this.pending.set(seq, { resolve, reject });
			this.worker.postMessage({ ...command, seq } satisfies CommandMessage);
		});
	}
}

/**
 * A Gym in a `worker_threads` Worker with a heap cap. It has the interface of the in-process
 * Gym that n8n uses. The worker starts with the first tenant and ends after its last tenant is
 * destroyed and an idle time passes, so its memory goes back to the process.
 *
 * A tenant that exceeds the heap cap ends the worker and each of its tenants: their calls
 * reject with `GymWorkerExitedError`. The next new tenant starts a new worker.
 */
export class WorkerGym {
	/** The thread that new tenants go to. */
	private thread: WorkerThread | undefined;

	/** Each thread that has not exited yet, also one that is ending. */
	private readonly threads = new Set<WorkerThread>();

	private readonly live = new Set<WorkerTenant>();

	private idleTimer: NodeJS.Timeout | undefined;

	private closed = false;

	private handles = 0;

	private started = 0;

	private readonly limits: GymLimits;

	private readonly resourceLimits: ResourceLimits;

	private readonly idleTimeoutMs: number;

	private readonly entry: string;

	private readonly providerIds: string[] | undefined;

	/** The providers in this thread: for the manifest, and the replies of a destroyed tenant. */
	private readonly registry: ServiceRegistry;

	constructor(options: WorkerGymOptions = {}) {
		this.providerIds = options.providers;
		this.registry = new ServiceRegistry(builtInProviders(options.providers));
		this.limits = { ...DEFAULT_LIMITS, ...options.limits };
		this.resourceLimits = {
			...options.resourceLimits,
			maxOldGenerationSizeMb:
				options.maxHeapMb ?? options.resourceLimits?.maxOldGenerationSizeMb ?? DEFAULT_HEAP_MB,
		};
		this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
		this.entry = options.entry ?? workerEntry();
	}

	static async create(options: WorkerGymOptions = {}): Promise<WorkerGym> {
		return new WorkerGym(options);
	}

	/** The parent knows the providers, so the manifest does not start the worker. */
	async manifest(): Promise<GymManifest> {
		return this.registry.manifest();
	}

	/** `true` while a worker thread runs, also one that is ending. */
	get isRunning(): boolean {
		return this.threads.size > 0;
	}

	/** The number of worker threads that this Gym started. */
	get workerStarts(): number {
		return this.started;
	}

	get tenantCount(): number {
		return this.live.size;
	}

	/**
	 * The bytes that the heap of the current worker uses. `0` when no worker runs. Under
	 * `node --expose-gc` the worker collects its garbage first.
	 */
	async workerHeapUsed(): Promise<number> {
		if (!this.thread) return 0;
		const used = await this.thread.send({ op: 'heapUsed' });
		return typeof used === 'number' ? used : 0;
	}

	/** Resolves when no worker thread runs. */
	async whenStopped(): Promise<void> {
		await Promise.all([...this.threads].map(async (thread) => await thread.exited));
	}

	async createTenant(options: { id: string }): Promise<WorkerTenant> {
		return await this.open(options.id, (handle) => ({
			op: 'createTenant',
			handle,
			id: options.id,
		}));
	}

	/** A tenant from `export()` of a tenant of any Gym, in or out of a worker. */
	async importTenant(snapshot: unknown, options: { id: string }): Promise<WorkerTenant> {
		return await this.open(options.id, (handle) => ({
			op: 'importTenant',
			handle,
			id: options.id,
			snapshot,
		}));
	}

	private async open(id: string, command: (handle: number) => Command): Promise<WorkerTenant> {
		if (this.closed) throw new Error('The Gym is closed.');
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = undefined;
		const thread = this.ensureThread();
		const handle = ++this.handles;
		try {
			await thread.send(command(handle));
		} catch (error) {
			// A worker with no tenant ends after its idle time, also after a failed open.
			this.idleWhenEmpty();
			throw error;
		}
		const tenant = new WorkerTenant(
			id,
			handle,
			thread,
			this.limits.maxJsonDepth,
			this.registry,
			(gone) => this.release(gone),
		);
		this.live.add(tenant);
		return tenant;
	}

	/** Ends the worker. A handler of a tenant then answers as for a destroyed tenant. */
	close(): void {
		if (this.closed) return;
		this.closed = true;
		for (const tenant of this.live) tenant.markDestroyed();
		this.live.clear();
		this.stop();
	}

	private ensureThread(): WorkerThread {
		if (this.thread && !this.thread.exitReason) return this.thread;
		const start: WorkerStart = { limits: this.limits, providers: this.providerIds };
		const thread = new WorkerThread(this.entry, start, this.resourceLimits, (exited) => {
			this.threads.delete(exited);
			if (this.thread === exited) this.thread = undefined;
			for (const tenant of this.live) if (tenant.thread === exited) this.live.delete(tenant);
		});
		this.thread = thread;
		this.threads.add(thread);
		this.started++;
		return thread;
	}

	private release(tenant: WorkerTenant): void {
		this.live.delete(tenant);
		this.idleWhenEmpty();
	}

	private idleWhenEmpty(): void {
		// A tenant that another call still opens counts as live.
		if (this.live.size > 0 || !this.thread || this.thread.pending.size > 0) return;
		if (this.idleTimeoutMs <= 0) {
			this.stop();
			return;
		}
		this.idleTimer = setTimeout(() => this.stop(), this.idleTimeoutMs);
		this.idleTimer.unref();
	}

	/** A new tenant after this starts a new thread, so it does not race the end of this one. */
	private stop(): void {
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = undefined;
		const thread = this.thread;
		this.thread = undefined;
		void thread?.worker.terminate();
	}
}

/** A tenant in the worker of a `WorkerGym`. */
export class WorkerTenant {
	private destroyed = false;

	constructor(
		readonly id: string,
		private readonly handle: number,
		readonly thread: WorkerThread,
		private readonly maxJsonDepth: number,
		private readonly registry: ServiceRegistry,
		private readonly onDestroy: (tenant: WorkerTenant) => void,
	) {}

	async mintCredential(service: string): Promise<CredentialResult> {
		this.assertUsable();
		const credential = await this.thread.send({
			op: 'mintCredential',
			handle: this.handle,
			service,
		});
		if (!isRecord(credential) || typeof credential.token !== 'string') {
			throw new Error('The AI Gym worker sent no credential.');
		}
		return { ...credential, service, token: credential.token };
	}

	/** The snapshot of the tenant, copied out of the worker. */
	async export(): Promise<TenantSnapshot> {
		this.assertUsable();
		return (await this.thread.send({ op: 'export', handle: this.handle })) as TenantSnapshot;
	}

	async state(service: string): Promise<Record<string, unknown>> {
		this.assertUsable();
		const state = await this.thread.send({ op: 'state', handle: this.handle, service });
		return isRecord(state) ? state : {};
	}

	requestHandler(options: RequestHandlerOptions = {}): RequestHandler {
		const services =
			options.services ?? this.registry.manifest().vendors.map((service) => service.slug);
		const selected = new Set(services);
		return async (request) => {
			if (this.destroyed) return await replyWithoutTenant(this.registry, selected, request);
			if (this.thread.exitReason) throw this.thread.exitReason;
			const reply = await this.thread.send({
				op: 'request',
				handle: this.handle,
				services,
				request: toWire(request, this.maxJsonDepth),
			});
			return isResponse(reply) ? reply : undefined;
		};
	}

	async destroy(): Promise<{ deleted: boolean }> {
		if (this.destroyed) return { deleted: false };
		this.destroyed = true;
		try {
			if (!this.thread.exitReason) await this.thread.send({ op: 'destroy', handle: this.handle });
		} finally {
			this.onDestroy(this);
		}
		return { deleted: true };
	}

	/** For `WorkerGym.close()`: the worker ends, so the tenant is gone. */
	markDestroyed(): void {
		this.destroyed = true;
	}

	private assertUsable() {
		if (this.destroyed) throw new Error(`tenant ${this.id} was destroyed`);
		if (this.thread.exitReason) throw this.thread.exitReason;
	}
}

/** The reply of a destroyed tenant, without a call to the worker. */
async function replyWithoutTenant(
	registry: ServiceRegistry,
	selected: ReadonlySet<string>,
	request: GymRequest,
): Promise<GymResponse | undefined> {
	const target = parseTarget(request);
	if (!target) return undefined;
	return (await registry.forHost(target.host, selected))?.replyWithoutTenant(target);
}

function toWire(request: GymRequest, maxJsonDepth: number): WireRequest {
	return {
		method: request.method,
		url: request.url,
		headers: request.headers,
		body: wireBody(request.body, maxJsonDepth),
	};
}

/** The in-process Gym reads an object body as JSON, so it crosses the thread as JSON text. */
function wireBody(body: unknown, maxJsonDepth: number): WireBody {
	if (body === undefined || body === null) return { kind: 'none' };
	if (Buffer.isBuffer(body)) return { kind: 'bytes', value: body };
	if (typeof body === 'string') return { kind: 'text', value: body };
	if (body instanceof URLSearchParams) return { kind: 'text', value: body.toString() };
	if (isRecord(body)) {
		if (isDeeperThan(body, maxJsonDepth)) return { kind: 'too-deep' };
		return { kind: 'object', json: JSON.stringify(body) };
	}
	return { kind: 'value', value: body };
}

function isResponse(value: unknown): value is GymResponse {
	return isRecord(value) && typeof value.statusCode === 'number' && isRecord(value.headers);
}

/** The compiled entry next to this file, or in `dist/` when this file runs from `src/`. */
function workerEntry(): string {
	const candidates = [
		join(__dirname, 'worker-entry.js'),
		join(__dirname, '..', '..', 'dist', 'worker', 'worker-entry.js'),
	];
	const entry = candidates.find((candidate) => existsSync(candidate));
	if (!entry) {
		throw new Error('The AI Gym worker entry is missing. Build @n8n/ai-gym-ts first.');
	}
	return entry;
}
