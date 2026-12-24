import { z } from 'zod/v4';

import type { TelemetryEventRegistry } from './define';

export function collectDuplicateNames(registry: TelemetryEventRegistry): string[] {
	const seen = new Set<string>();
	const duplicates = new Set<string>();
	for (const domain of Object.values(registry)) {
		for (const entry of Object.values(domain)) {
			if (seen.has(entry.name)) {
				duplicates.add(entry.name);
			}
			seen.add(entry.name);
		}
	}
	return [...duplicates];
}

export function toBigQueryTableName(eventName: string): string {
	return eventName
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
}

export function collectSnakeCaseCollisions(registry: TelemetryEventRegistry): string[] {
	const seen = new Map<string, string>();
	const collisions: string[] = [];

	for (const domain of Object.values(registry)) {
		for (const entry of Object.values(domain)) {
			const tableName = toBigQueryTableName(entry.name);
			if (seen.has(tableName)) {
				const existing = seen.get(tableName);
				if (existing !== entry.name) {
					collisions.push(`"${existing}" and "${entry.name}" both map to "${tableName}"`);
				}
			} else {
				seen.set(tableName, entry.name);
			}
		}
	}

	return collisions;
}

export function validateEntrySchemas(registry: TelemetryEventRegistry): string[] {
	const errors: string[] = [];
	for (const [domainKey, domain] of Object.entries(registry)) {
		for (const [entryKey, entry] of Object.entries(domain)) {
			const id = `${domainKey}.${entryKey} ("${entry.name}")`;
			if (!entry.description.trim()) {
				errors.push(`${id}: description must not be empty`);
			}
			const schemas =
				entry.properties instanceof z.ZodUnion ? entry.properties.options : [entry.properties];
			if (!schemas.every((schema) => schema instanceof z.ZodObject)) {
				errors.push(`${id}: properties must be a zod object schema or a union of object schemas`);
				continue;
			}
			try {
				z.toJSONSchema(entry.properties);
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				errors.push(`${id}: properties are not JSON-Schema-representable: ${reason}`);
			}
		}
	}
	return errors;
}
