import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { z } from 'zod';

import type { Topology } from './config/env-yaml';
import { type EnvPaths, expandHome } from './config/paths';

const registrySchema = z.record(
	z.string(),
	z.object({ checkout: z.string(), slot: z.number().int().min(0).optional() }),
);

/** Instance id to checkout. Only the first instance has no `slot`: it uses the slot in env.yaml. */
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
	const primary = entry.slot === undefined;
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

/** Every instance of an environment. The first instance comes first, even before a checkout runs it. */
export function envInstances(paths: EnvPaths, topology: Topology): Instance[] {
	if (topology.source !== 'auto') return [repoInstance(paths, topology)];
	const instances = Object.entries(readInstances(paths)).map(([id, entry]) =>
		fromEntry(paths, topology, id, entry),
	);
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

function uniqueId(registry: InstanceRegistry, checkout: string): string {
	const id = instanceId(checkout);
	if (!registry[id]) return id;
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
	if (known) return fromEntry(paths, topology, ...known);
	const [primary] = envInstances(paths, topology);
	if (!real) return primary;
	const id = uniqueId(registry, real);
	if (!primary.registered) return { ...primary, id, checkout: real };
	return {
		id,
		checkout: real,
		slot: freeSlot(),
		primary: false,
		registered: false,
		paths: paths.instance(id),
	};
}

/** Saves a new instance in the registry of its environment. */
export function registerInstance(paths: EnvPaths, instance: Instance): void {
	if (instance.registered || !instance.id || !instance.checkout) return;
	mkdirSync(instance.paths.instanceRoot, { recursive: true });
	const registry = readInstances(paths);
	if (Object.values(registry).some((entry) => entry.checkout === instance.checkout)) return;
	registry[instance.id] = instance.primary
		? { checkout: instance.checkout }
		: { checkout: instance.checkout, slot: instance.slot };
	writeFileSync(paths.instancesFile, `${JSON.stringify(registry, null, '\t')}\n`);
}
