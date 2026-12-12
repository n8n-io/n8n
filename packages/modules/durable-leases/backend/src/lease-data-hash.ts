import { createHash } from 'node:crypto';

function sortObjectKeys(_key: string, value: unknown): unknown {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
	const sorted: Record<string, unknown> = Object.create(null);
	for (const key of Object.keys(value).sort()) sorted[key] = Reflect.get(value, key);
	return sorted;
}

/** Hashes the data as JSON with sorted object keys, so equal data gives equal hashes. */
export function hashLeaseData(data: Record<string, unknown>): string {
	return createHash('sha256').update(JSON.stringify(data, sortObjectKeys)).digest('hex');
}
