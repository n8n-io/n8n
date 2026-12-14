import { createHash } from 'node:crypto';
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod/v3';

import type { Topology } from './config/env-yaml';
import { dataDir, displayPath, type EnvPaths, expandHome } from './config/paths';
import { RigError } from './errors';
import { liveStates } from './runtime/state';
import { projectRunning, removeProjectContainers } from './services/compose';

const registrySchema = z.record(
	z.string(),
	z.object({
		checkout: z.string(),
		slot: z.number().int().min(0).optional(),
		retired: z.literal(true).optional(),
	}),
);

/**
 * Instance id to checkout. The first instance has no `slot`: it uses the slot in
 * env.yaml. A retired instance has no slot either: its checkout is gone, and its
 * id stays taken until the same checkout comes back.
 */
export type InstanceRegistry = z.infer<typeof registrySchema>;

/**
 * One copy of an environment for one checkout. All instances share the
 * definition: env.yaml, the layers, and secrets.env. Each has its own data,
 * logs, state, slot, and containers.
 */
export interface Instance {
	/** Undefined for the first instance of a `source: auto` environment before a checkout runs it. */
	id: string | undefined;
	/** The real path of the checkout. */
	checkout: string | undefined;
	/** Undefined when no slot is free for a new instance. */
	slot: number | undefined;
	/** The first instance keeps the directory, the slot, and the container names of the environment. */
	primary: boolean;
	/** False until the instance first starts. */
	registered: boolean;
	paths: EnvPaths;
}

/** An instance id from the directory name of a checkout. */
export function instanceId(checkout: string): string {
	const id = basename(checkout)
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return id || 'local';
}

function realPath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

export function readInstances(paths: EnvPaths): InstanceRegistry {
	if (!existsSync(paths.instancesFile)) return {};
	try {
		const result = registrySchema.safeParse(JSON.parse(readFileSync(paths.instancesFile, 'utf8')));
		return result.success ? result.data : {};
	} catch {
		return {};
	}
}

function fromEntry(
	paths: EnvPaths,
	topology: Topology,
	id: string,
	entry: InstanceRegistry[string],
): Instance {
	const primary = entry.slot === undefined && !entry.retired;
	return {
		id,
		checkout: entry.checkout,
		slot: entry.slot ?? topology.slot,
		primary,
		registered: true,
		paths: primary ? paths : paths.instance(id),
	};
}

function repoInstance(paths: EnvPaths, topology: Topology): Instance {
	const checkout = realPath(expandHome(topology.source.slice('repo:'.length)));
	return {
		id: instanceId(checkout),
		checkout,
		slot: topology.slot,
		primary: true,
		registered: true,
		paths,
	};
}

/**
 * Every instance of an environment. The first instance comes first, even before
 * a checkout runs it. Later instances stay after a change to `repo:<path>`.
 */
export function envInstances(paths: EnvPaths, topology: Topology): Instance[] {
	const instances = Object.entries(readInstances(paths))
		.filter(([, entry]) => !entry.retired)
		.map(([id, entry]) => fromEntry(paths, topology, id, entry));
	if (topology.source !== 'auto') {
		return [repoInstance(paths, topology), ...instances.filter((instance) => !instance.primary)];
	}
	const primary = instances.find((instance) => instance.primary) ?? {
		id: undefined,
		checkout: undefined,
		slot: topology.slot,
		primary: true,
		registered: false,
		paths,
	};
	return [primary, ...instances.filter((instance) => !instance.primary)];
}

/**
 * A later instance whose checkout no longer exists and of which no process or
 * container runs. Its slot is free for a new instance.
 */
export function isStaleInstance(env: string, instance: Instance): boolean {
	if (instance.primary || !instance.checkout || existsSync(instance.checkout)) return false;
	if (liveStates(instance.paths).length > 0) return false;
	return projectRunning(`${env}_${instance.id}`, instance.paths) === false;
}

/** Retires stale later instances and removes their containers. Their directory and volumes stay. */
function pruneStaleInstances(env: string, paths: EnvPaths, topology: Topology): void {
	const registry = readInstances(paths);
	const stale = Object.entries(registry).filter(([id, entry]) => {
		if (entry.retired) return false;
		const instance = fromEntry(paths, topology, id, entry);
		return (
			isStaleInstance(env, instance) && removeProjectContainers(`${env}_${id}`, instance.paths)
		);
	});
	if (stale.length === 0) return;
	for (const [id, entry] of stale) registry[id] = { checkout: entry.checkout, retired: true };
	writeInstances(paths, registry);
}

function uniqueId(registry: InstanceRegistry, checkout: string): string {
	const id = instanceId(checkout);
	if (!Object.hasOwn(registry, id)) return id;
	return `${id}-${createHash('sha256').update(checkout).digest('hex').slice(0, 6)}`;
}

/**
 * The instance of a checkout. A `repo:<path>` environment has one instance. In
 * a `source: auto` environment, the first checkout that runs it gets the first
 * instance, and every other checkout gets a new instance with a free slot.
 */
export function resolveInstance(
	paths: EnvPaths,
	topology: Topology,
	checkout: string | undefined,
	freeSlot: () => number | undefined,
): Instance {
	if (topology.source !== 'auto') return repoInstance(paths, topology);
	const registry = readInstances(paths);
	const real = checkout && realPath(checkout);
	const known = Object.entries(registry).find(([, entry]) => entry.checkout === real);
	if (known && !known[1].retired) return fromEntry(paths, topology, ...known);
	const [primary] = envInstances(paths, topology);
	if (!real) return primary;
	const id = known ? known[0] : uniqueId(registry, real);
	if (!primary.registered && !known) return { ...primary, id, checkout: real };
	return {
		id,
		checkout: real,
		slot: freeSlot(),
		primary: false,
		registered: false,
		paths: paths.instance(id),
	};
}

const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 30_000;

function sleepSync(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Runs `fn` while no other rig process can register an instance of any environment. */
function withInstancesLock<T>(fn: () => T): T {
	mkdirSync(dataDir(), { recursive: true });
	const lock = join(dataDir(), 'instances.lock');
	const deadline = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			closeSync(openSync(lock, 'wx'));
			break;
		} catch (error) {
			if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
			// A process that crashed while it held the lock leaves it behind.
			const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
			if (age > LOCK_STALE_MS) {
				rmSync(lock, { force: true });
				continue;
			}
			if (Date.now() > deadline) {
				throw new RigError(
					'Another rig process is registering an instance.',
					`Try again. If no other rig process runs, delete ${displayPath(lock)}.`,
				);
			}
			sleepSync(50);
		}
	}
	try {
		return fn();
	} finally {
		rmSync(lock, { force: true });
	}
}

/** The keys `<env>` and `<env>_<id>` of every instance of an environment, also of the retired ones. */
export function allInstanceKeys(env: string, paths: EnvPaths): string[] {
	const later = Object.entries(readInstances(paths))
		.filter(([, entry]) => entry.slot !== undefined || entry.retired)
		.map(([id]) => `${env}_${id}`);
	return [env, ...later];
}

function writeInstances(paths: EnvPaths, registry: InstanceRegistry): void {
	const temp = `${paths.instancesFile}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify(registry, null, '\t')}\n`);
	renameSync(temp, paths.instancesFile);
}

/**
 * Saves a new instance in the registry of its environment. Under a lock, it
 * resolves the instance again from the registry as it is now, and returns it:
 * another checkout may have taken the first instance or the slot meanwhile.
 */
export function registerInstance(
	env: string,
	paths: EnvPaths,
	topology: Topology,
	instance: Instance,
	freeSlot: () => number | undefined,
): Instance {
	if (instance.registered || !instance.id || !instance.checkout) return instance;
	const { id: loadedId, checkout } = instance;
	return withInstancesLock(() => {
		pruneStaleInstances(env, paths, topology);
		const resolved = resolveInstance(paths, topology, checkout, freeSlot);
		if (resolved.registered || !resolved.id || !resolved.checkout) return resolved;
		if (!resolved.primary && resolved.slot === undefined) return resolved;
		const registry = readInstances(paths);
		const taken =
			Object.hasOwn(registry, loadedId) && registry[loadedId].checkout !== resolved.checkout;
		// Keep the id this process loaded with, unless another checkout holds it now.
		const id = taken ? resolved.id : loadedId;
		const fresh = {
			...resolved,
			id,
			checkout: resolved.checkout,
			paths: resolved.primary ? paths : paths.instance(id),
		};
		mkdirSync(fresh.paths.instanceRoot, { recursive: true });
		registry[fresh.id] = fresh.primary
			? { checkout: fresh.checkout }
			: { checkout: fresh.checkout, slot: fresh.slot };
		writeInstances(paths, registry);
		return { ...fresh, registered: true };
	});
}
