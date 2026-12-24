import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod/v4';

import type { TelemetryEventRegistry } from './define';

export type TelemetryCatalogProperty = {
	name: string;
	type: string;
	optional: boolean;
	description?: string;
	deprecated?: boolean;
};

export type TelemetryCatalogEntry = {
	domain: string;
	key: string;
	name: string;
	description: string;
	deprecated: boolean;
	properties: TelemetryCatalogProperty[];
};

// zod 4.6 writes a discriminated union as `oneOf` and a plain union as `anyOf`.
function unionMembers(schema: Record<string, unknown>): Array<Record<string, unknown>> | undefined {
	const members = schema.oneOf ?? schema.anyOf;
	return Array.isArray(members) ? members.filter(isRecord) : undefined;
}

function typeSummary(schema: Record<string, unknown>): string {
	if ('const' in schema) return JSON.stringify(schema.const);
	if (Array.isArray(schema.enum)) {
		return schema.enum.map((value) => JSON.stringify(value)).join(' | ');
	}
	const members = unionMembers(schema);
	if (members) return members.map(typeSummary).join(' | ');
	if (typeof schema.type === 'string') return schema.type;
	if (Array.isArray(schema.type)) return schema.type.join(' | ');
	return 'unknown';
}

export function buildCatalog(registry: TelemetryEventRegistry): TelemetryCatalogEntry[] {
	const catalog: TelemetryCatalogEntry[] = [];
	for (const [domain, events] of Object.entries(registry)) {
		for (const [key, entry] of Object.entries(events)) {
			const schema: unknown = z.toJSONSchema(entry.properties);
			const schemaRecord = isRecord(schema) ? schema : {};
			const variants = (unionMembers(schemaRecord) ?? [schemaRecord]).map((variant) => ({
				required: new Set(Array.isArray(variant.required) ? variant.required : []),
				properties: isRecord(variant.properties) ? variant.properties : {},
			}));
			const propertyNames = new Set(variants.flatMap((variant) => Object.keys(variant.properties)));
			catalog.push({
				domain,
				key,
				name: entry.name,
				description: entry.description,
				deprecated: schemaRecord.deprecated === true,
				properties: [...propertyNames].map((propertyName) => {
					const propertyVariants = variants
						.map((variant) => variant.properties[propertyName])
						.filter(isRecord);
					const description = propertyVariants.find(
						(property) => typeof property.description === 'string',
					)?.description;
					return {
						name: propertyName,
						type: [...new Set(propertyVariants.map(typeSummary))].join(' | '),
						optional: variants.some((variant) => !variant.required.has(propertyName)),
						...(typeof description === 'string' ? { description } : {}),
						...(propertyVariants.length > 0 &&
						propertyVariants.every((property) => property.deprecated === true)
							? { deprecated: true }
							: {}),
					};
				}),
			});
		}
	}
	return catalog;
}

export function formatCatalog(catalog: TelemetryCatalogEntry[]): string {
	const lines: string[] = [];
	let currentDomain = '';
	for (const entry of catalog) {
		if (entry.domain !== currentDomain) {
			if (currentDomain) lines.push('');
			currentDomain = entry.domain;
			lines.push(entry.domain);
		}
		lines.push(`  ${entry.name}${entry.deprecated ? ' (deprecated)' : ''} — ${entry.description}`);
		for (const property of entry.properties) {
			const propertyDescription = property.description ? ` — ${property.description}` : '';
			lines.push(
				`    ${property.name}${property.optional ? '?' : ''}: ${property.type}${property.deprecated ? ' (deprecated)' : ''}${propertyDescription}`,
			);
		}
	}
	return lines.join('\n');
}
