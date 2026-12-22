import type { N8NStack } from 'n8n-containers/stack';
import { createN8NStack } from 'n8n-containers/stack';

import { HOOK_DIR, preloadNodeOptions } from './hooks/control';
import type { HarnessHookSpec } from './hooks/spec';
import { parseHookSpecs } from './hooks/spec';
import type { HookContainer } from './install-check';
import { uninstalledHooks } from './install-check';
import { N8nClient } from './n8n-client';
import type { Container } from './process';
import { poll } from './poll';
import { logs } from './process';
import { PostgresProbe, RedisProbe } from './probes';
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
}

const byName = (containers: Container[]) =>
	[...containers].sort((a, b) => a.getName().localeCompare(b.getName(), 'en', { numeric: true }));

const running = new Set<HarnessStack>();
const starting = new Set<Promise<unknown>>();

/** Stops every stack this process started and has not stopped, for cleanup after a timeout or an interrupt. */
export async function stopAllStacks() {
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

	private stopping?: Promise<void>;

	private constructor(
		readonly stack: N8NStack,
		readonly hooks: HarnessHookSpec[],
	) {
		this.api = new N8nClient(stack.baseUrl);
		this.db = new PostgresProbe(async (command) => await this.execIn(/-postgres$/, command));
		this.redis = new RedisProbe(async (command) => await this.execIn(/-redis$/, command));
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
			projectName: `harness-${options.name}-${process.pid}-${Date.now().toString(36)}`,
			postgres: true,
			mains,
			workers: options.workers,
			image: options.image,
			// A busy Docker VM can take well over the default 60 s to migrate and start.
			startupTimeoutMs: 300_000,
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
		} catch (error) {
			const [stopped] = await Promise.allSettled([harness.stop()]);
			if (stopped.status === 'rejected') {
				throw new AggregateError(
					[error, stopped.reason],
					`${String(error)}; the stack also failed to stop`,
				);
			}
			throw error;
		}
		return harness;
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

	container(pattern: RegExp): Container {
		const [found] = this.stack.findContainers(pattern);
		if (!found) throw new Error(`container ${String(pattern)} not found`);
		return found;
	}

	/** Every n8n process container with a short name: main, main-2, worker-1, ... */
	n8nContainers(): Array<{ name: string; container: Container }> {
		const mains = this.mains();
		return [
			...mains.map((container, index) => ({
				name: index === 0 ? 'main' : `main-${index + 1}`,
				container,
			})),
			...this.workers().map((container, index) => ({ name: `worker-${index + 1}`, container })),
		];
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
			const containers = await this.hookContainers();
			return uninstalledHooks(this.hooks, containers);
		};
		if (this.hooks.some((hook) => !hook.lazy)) {
			const missing = await poll(readMissing, (names) => names.length === 0, 20_000, 500);
			if (missing.length > 0) throw new Error(`hooks not installed: ${missing.join(', ')}`);
		}
	}

	private async hookContainers(): Promise<HookContainer[]> {
		const tagged = [
			...this.mains().map((container) => ({ container, role: 'main' as const })),
			...this.workers().map((container) => ({ container, role: 'worker' as const })),
		];
		return await Promise.all(
			tagged.map(async ({ container, role }) => {
				const text = await logs(container);
				return { name: container.getName(), role, logs: text };
			}),
		);
	}

	async stop(): Promise<void> {
		this.stopping ??= this.stack.stop().finally(() => {
			running.delete(this);
		});
		await this.stopping;
	}
}
