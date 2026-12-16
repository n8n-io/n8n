import { existsSync, readdirSync } from 'node:fs';

import { loadTopology, MAX_SLOT } from '../config/env-yaml';
import { type EnvPaths, envPaths, listEnvNames } from '../config/paths';
import { RigError } from '../errors';
import { envInstances, type Instance } from '../instances';
import { RIG } from '../meta';
import { liveState } from '../runtime/state';

/** The instances of every environment. Environments with an invalid env.yaml do not count. */
function allInstances(): Array<{ env: string; instance: Instance }> {
	return listEnvNames().flatMap((env) => {
		try {
			const paths = envPaths(env);
			return envInstances(paths, loadTopology(paths.envYaml)).map((instance) => ({
				env,
				instance,
			}));
		} catch {
			// rig reports the error when the environment loads.
			return [];
		}
	});
}

/** An environment, or `<env> (<instance>)` for an instance after the first. */
export function instanceLabel(env: string, instance: Instance): string {
	return instance.primary ? env : `${env} (${instance.id})`;
}

/** The slot of each instance of each environment, by label. */
export function slotsInUse(exclude?: string): Map<number, string[]> {
	const slots = new Map<number, string[]>();
	for (const { env, instance } of allInstances()) {
		const label = instanceLabel(env, instance);
		if (label === exclude || instance.slot === undefined) continue;
		slots.set(instance.slot, [...(slots.get(instance.slot) ?? []), label]);
	}
	return slots;
}

/** The lowest slot that no other instance uses, or undefined when all are in use. */
export function lowestFreeSlot(exclude?: string): number | undefined {
	const used = slotsInUse(exclude);
	for (let slot = 0; slot <= MAX_SLOT; slot++) {
		if (!used.has(slot)) return slot;
	}
	return undefined;
}

/** The lowest slot that no other instance uses. */
export function freeSlot(exclude?: string): number {
	const slot = lowestFreeSlot(exclude);
	if (slot !== undefined) return slot;
	throw new RigError(
		`All slots from 0 to ${MAX_SLOT} are in use.`,
		`Set \`slot\` in env.yaml to share a slot with an environment that does not run at the same time, or free the slots of instances whose checkout is gone with \`${RIG} prune\`.`,
	);
}

/** Parses `--slot`: a number, or `auto` for the lowest free slot. */
export function parseSlot(value: string | undefined, envName: string): number | undefined {
	if (value === undefined) return undefined;
	if (value === 'auto') return freeSlot(envName);
	const slot = /^\d+$/.test(value) ? Number(value) : Number.NaN;
	if (!Number.isInteger(slot) || slot < 0 || slot > MAX_SLOT) {
		throw new RigError(`Invalid slot "${value}". Use a number from 0 to ${MAX_SLOT}, or auto.`);
	}
	return slot;
}

/** The running component of another instance that uses a port. */
export function componentUsingPort(
	port: number,
	exclude: EnvPaths,
): { env: string; instance: Instance; component: string } | undefined {
	for (const { env, instance } of allInstances()) {
		const { paths } = instance;
		if (paths.instanceRoot === exclude.instanceRoot || !existsSync(paths.stateDir)) continue;
		for (const file of readdirSync(paths.stateDir)) {
			if (!file.endsWith('.json') || file === 'tunnel.json') continue;
			const state = liveState(paths, file.slice(0, -'.json'.length));
			if (state?.ports.includes(port)) return { env, instance, component: state.component };
		}
	}
	return undefined;
}
