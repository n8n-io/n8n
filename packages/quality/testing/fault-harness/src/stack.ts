import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { N8NStack } from 'n8n-containers/stack';
import { createN8NStack } from 'n8n-containers/stack';

import { hook, HOOK_DIR, preloadNodeOptions } from './hooks/control';
import type { HarnessHookSpec, Role } from './hooks/spec';
import { parseHookSpecs, rolesOf } from './hooks/spec';
import { uninstalledHooks } from './install-check';
import { N8nClient } from './n8n-client';
import type { Container } from './process';
import { poll } from './poll';
import { logs } from './process';
import { EngineProbe, PostgresProbe, RedisProbe } from './probes';
import { licenceEnv, scaledTimeouts } from './timeouts';

export interface StackOptions {
	name: string;
	mains?: number;
	workers: number;
	runners: 'internal' | 'external';
	/** Divides lock, renew, stall and grace timeouts. */
	scale: number;
	hooks?: HarnessHookSpec[];
	env?: Record<string, string>;
	/** n8n image for this stack. The runners image stays the one TEST_IMAGE_N8N selects, so use it with internal runners. */
	image?: string;
	/** Runs engine v2 in the main (`in-process`) or in a separate `n8n engine` container. */
	engine?: 'in-process' | 'container';
}

export const CONTROL_POSTGRES = /(?<!-engine)-postgres$/;
export const ENGINE_POSTGRES = /-engine-postgres$/;

const byName = (containers: Container[]): Container[] =>
	[...containers].sort((a, b) => a.getName().localeCompare(b.getName(), 'en', { numeric: true }));

/** Cuts the name so that a container name with the longest service suffix is a valid host name of 63 characters. */
const projectNameOf = (name: string): string =>
	`harness-${name.slice(0, 14)}-${process.pid}-${Date.now().toString(36)}`;

const running = new Set<HarnessStack>();
const starting = new Set<Promise<unknown>>();

/** Stops every stack this process started and has not stopped, for cleanup after a timeout or an interrupt. */
export async function stopAllStacks(): Promise<void> {
	await Promise.allSettled([...starting]);
	const results = await Promise.allSettled(
		[...running].map(async (harness) => await harness.stop()),
	);
	const errors = results.flatMap((result) =>
		result.status === 'rejected' ? [result.reason as unknown] : [],
	);
	if (errors.length > 0) throw new AggregateError(errors, 'failed to stop every stack');
}

/** A running n8n stack with hooks, REST client and probes. */
export class HarnessStack {
	readonly api: N8nClient;

	readonly db: PostgresProbe;

	readonly redis: RedisProbe;

	/** The engine v2 database; on the stack Postgres in-process, on its own Postgres with an engine container. */
	readonly engineDb: EngineProbe;

	private stopping?: Promise<void>;

	private readonly returnedHits = new Set<string>();

	private constructor(
		readonly stack: N8NStack,
		readonly hooks: HarnessHookSpec[],
	) {
		this.api = new N8nClient(stack.baseUrl);
		this.db = new PostgresProbe(async (command) => await this.execIn(CONTROL_POSTGRES, command));
		this.redis = new RedisProbe(async (command) => await this.execIn(/-redis$/, command));
		this.engineDb = new EngineProbe(async (query) => {
			const dedicated = this.stack.findContainers(ENGINE_POSTGRES).length > 0;
			return await this.execIn(dedicated ? ENGINE_POSTGRES : CONTROL_POSTGRES, [
				'psql',
				'-U',
				dedicated ? 'engine_user' : 'n8n_user',
				'-d',
				'n8n_engine',
				'-tAc',
				query,
			]);
		});
	}

	static async start(options: StackOptions): Promise<HarnessStack> {
		if (options.runners === 'external' && options.workers > 1) {
			throw new Error(
				'external runners serve only worker 1; use internal runners for more workers',
			);
		}
		const hooks = parseHookSpecs(options.hooks ?? []);
		const mains = options.mains ?? 1;
		const creating = createN8NStack({
			projectName: projectNameOf(options.name),
			postgres: true,
			mains,
			workers: options.workers,
			image: options.image,
			engine: options.engine,
			// A busy Docker VM can take well over the default 60 s to migrate and start.
			startupTimeoutMs: 300_000,
			abortOnContainerExit: true,
			env: {
				N8N_RUNNERS_MODE: options.runners,
				N8N_RUNNERS_ENABLED: 'true',
				NODE_OPTIONS: preloadNodeOptions(),
				FAULT_HARNESS_HOOKS: JSON.stringify(hooks),
				...licenceEnv(mains),
				...scaledTimeouts(options.scale),
				...options.env,
				FAULT_HARNESS_HOOK_DIR: HOOK_DIR,
			},
		}).then((stack) => {
			const harness = new HarnessStack(stack, hooks);
			running.add(harness);
			return harness;
		});
		starting.add(creating);
		const harness = await creating.finally(() => starting.delete(creating));
		try {
			await harness.assertHooksInstalled();
		} catch (cause) {
			const where = await harness.saveLogs().then(
				(dir) => `in ${dir}`,
				(failure: unknown) => `not saved: ${String(failure)}`,
			);
			const reason = cause instanceof Error ? cause.message : String(cause);
			const error = new Error(`${reason}; container logs ${where}`, { cause });
			const [stopped] = await Promise.allSettled([harness.stop()]);
			if (stopped.status === 'rejected') {
				throw new AggregateError(
					[error, stopped.reason],
					`${error.message}; the stack also failed to stop`,
				);
			}
			throw error;
		}
		return harness;
	}

	main(index = 1): Container {
		const found = this.mains()[index - 1];
		if (!found) throw new Error(`main ${index} not found`);
		return found;
	}

	mains(): Container[] {
		return byName(this.stack.findContainers(/-n8n(-main-\d+)?$/));
	}

	worker(index: number): Container {
		const found = this.workers()[index - 1];
		if (!found) throw new Error(`worker ${index} not found`);
		return found;
	}

	workers(): Container[] {
		return byName(this.stack.findContainers(/-n8n-worker-\d+$/));
	}

	/** The `n8n engine` container of a stack with `engine: 'container'`. */
	engine(): Container {
		const [found] = this.engines();
		if (!found) throw new Error('engine container not found');
		return found;
	}

	engines(): Container[] {
		return this.stack.findContainers(/-n8n-engine$/);
	}

	runner(): Container {
		return this.container(/-task-runner$/);
	}

	container(pattern: RegExp): Container {
		const [found] = this.stack.findContainers(pattern);
		if (!found) throw new Error(`container ${String(pattern)} not found`);
		return found;
	}

	/** Every n8n process container with its role and a short name: main, main-2, worker-1, ..., engine */
	n8nContainers(): Array<{ name: string; role: Role; container: Container }> {
		return [
			...this.mains().map((container, index) => ({
				name: index === 0 ? 'main' : `main-${index + 1}`,
				role: 'main' as const,
				container,
			})),
			...this.workers().map((container, index) => ({
				name: `worker-${index + 1}`,
				role: 'worker' as const,
				container,
			})),
			...this.engines().map((container) => ({
				name: 'engine',
				role: 'engine' as const,
				container,
			})),
		];
	}

	/** Control for a declared hook, in every container of its roles or only in `containers`. */
	hook(point: string, containers?: Container[]): ReturnType<typeof hook> {
		const controllable = this.hooks.filter((spec) => spec.kind !== 'set');
		const declared = controllable.find((spec) => spec.point === point);
		if (!declared) {
			const points = controllable.map((spec) => spec.point).join(', ');
			throw new Error(`hook ${point} is not declared; use ${points}`);
		}
		const roles = rolesOf(declared);
		const inRoles = this.n8nContainers()
			.filter(({ role }) => roles.includes(role))
			.map(({ container }) => container);
		const targets = containers ?? inRoles;
		if (targets.length === 0) {
			throw new Error(`hook ${point} has no container; its roles are ${roles.join(', ')}`);
		}
		return hook(targets, point, this.returnedHits);
	}

	/** Writes the log of every n8n container to a new temp folder and returns its path. */
	private async saveLogs(): Promise<string> {
		const dir = await mkdtemp(join(tmpdir(), 'fault-harness-logs-'));
		await Promise.all(
			this.n8nContainers().map(async ({ name, container }) => {
				const text = await logs(container).catch(String);
				await writeFile(join(dir, `${name}.log`), text);
			}),
		);
		return dir;
	}

	private async execIn(pattern: RegExp, command: string[]): Promise<string> {
		const { output, exitCode } = await this.container(pattern).exec(command);
		if (exitCode !== 0) {
			throw new Error(`${command.join(' ')} exited with ${exitCode}: ${output.trim()}`);
		}
		return output.trim();
	}

	/** Fails when a declared hook did not install in the containers of its roles. */
	async assertHooksInstalled(): Promise<void> {
		const readMissing = async (): Promise<string[]> => {
			const containers = await Promise.all(
				this.n8nContainers().map(async ({ container, role }) => {
					const text = await logs(container);
					return { name: container.getName(), role, logs: text };
				}),
			);
			return uninstalledHooks(this.hooks, containers);
		};
		if (this.hooks.some((spec) => !spec.lazy)) {
			const missing = await poll(readMissing, (names) => names.length === 0, 20_000, 500);
			if (missing.length > 0) throw new Error(`hooks not installed: ${missing.join(', ')}`);
		}
	}

	async stop(): Promise<void> {
		this.stopping ??= this.stack.stop().finally(() => {
			running.delete(this);
		});
		await this.stopping;
	}
}
