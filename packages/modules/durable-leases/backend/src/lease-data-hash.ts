import { createHash } from 'node:crypto';

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value !== null && typeof value === 'object') {
		const sorted: Record<string, unknown> = Object.create(null);
		for (const key of Object.keys(value).sort()) {
			sorted[key] = canonical(Reflect.get(value, key));
		}
		return sorted;
	}
	return value;
}

/** Hashes the data in its stored JSON form, with object keys sorted. */
export function leaseDataHash(data: Record<string, unknown>): string {
	return (
		createHash('sha256')
			// eslint-disable-next-line n8n-local-rules/no-json-parse-json-stringify -- the hash must match the data in its stored JSON form, which deepCopy does not give
			.update(JSON.stringify(canonical(JSON.parse(JSON.stringify(data)))))
			.digest('hex')
	);
}
