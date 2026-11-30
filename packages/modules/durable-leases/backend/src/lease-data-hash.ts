import { createHash } from 'node:crypto';

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value !== null && typeof value === 'object') {
		const sorted: Record<string, unknown> = {};
		for (const key of Object.keys(value).sort()) {
			sorted[key] = canonical(Reflect.get(value, key));
		}
		return sorted;
	}
	return value;
}

export function leaseDataHash(data: Record<string, unknown>): string {
	return createHash('sha256')
		.update(JSON.stringify(canonical(JSON.parse(JSON.stringify(data)))))
		.digest('hex');
}
