import type { InstanceRegistration } from '@n8n/api-types';

type ProcessGroup = {
	type: InstanceRegistration['instanceType'];
	/** `null` means no CPU limit. */
	cpu: number | null;
	/** `null` means no memory limit. */
	memory_kib: number | null;
	version: string;
	count: number;
};

/**
 * Groups the registered processes by type, limits and version for the `pulse` packet,
 * and counts the worker pools that workers registered in.
 * Only these numbers leave: the host names, keys and pool names in the registrations stay here.
 * Returns nothing when the registry is empty, so a missing registry does not read as zero processes.
 */
export function summarizeFootprint(instances: InstanceRegistration[]): {
	processes?: ProcessGroup[];
	worker_pool_count?: number;
} {
	if (instances.length === 0) return {};

	const groups = new Map<string, ProcessGroup>();
	const poolNames = new Set<string>();
	for (const { instanceType, cpuLimit, memoryLimit, version, poolName } of instances) {
		if (instanceType === 'worker' && poolName) poolNames.add(poolName);

		const cpu = cpuLimit ?? null;
		const memory_kib = typeof memoryLimit === 'number' ? memoryLimit / 1024 : null;
		const key = JSON.stringify([instanceType, cpu, memory_kib, version]);
		const group = groups.get(key);
		if (group) group.count++;
		else groups.set(key, { type: instanceType, cpu, memory_kib, version, count: 1 });
	}

	return { processes: [...groups.values()], worker_pool_count: poolNames.size };
}
