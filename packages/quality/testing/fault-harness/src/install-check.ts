import { parseHookLine } from './hooks/control';
import type { HarnessHookSpec, Role } from './hooks/spec';
import { rolesOf } from './hooks/spec';

export interface HookContainer {
	name: string;
	role: Role;
	logs: string;
}

/** The preload logs a scope install under `<target or exports>.<method>`, not under the hook point. */
function scopeInstalled(hook: HarnessHookSpec, logs: string): boolean {
	if (!('scope' in hook) || !hook.scope) return true;
	const name = `${hook.scope.target || 'exports'}.${hook.scope.method}`;
	return logs
		.split('\n')
		.map(parseHookLine)
		.some((line) => line?.event === 'scope-installed' && line.point === name);
}

/** Returns `point@container` for each hook that has not logged its install yet; throws on a hook that cannot install. */
export function uninstalledHooks(hooks: HarnessHookSpec[], containers: HookContainer[]): string[] {
	const missing: string[] = [];
	for (const hook of hooks.filter((h) => !h.lazy)) {
		const roles = rolesOf(hook);
		const targets = containers.filter((container) => roles.includes(container.role));
		if (targets.length === 0 && !hook.optional) {
			throw new Error(`hook ${hook.point} has no container for roles ${roles.join(', ')}`);
		}
		for (const container of targets) {
			const events = container.logs
				.split('\n')
				.map(parseHookLine)
				.filter((line) => line?.point === hook.point);
			const failed = events.find((line) => line?.event === 'missing');
			if (failed) {
				throw new Error(
					`hook ${hook.point} missing in ${container.name}: ${JSON.stringify(failed.detail)}`,
				);
			}
			const installed = events.some((line) => line?.event === 'installed');
			const settled = installed ? scopeInstalled(hook, container.logs) : hook.optional;
			if (!settled) missing.push(`${hook.point}@${container.name}`);
		}
	}
	return missing;
}
