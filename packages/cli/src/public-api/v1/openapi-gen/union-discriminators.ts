import type { OpenApiGeneratorV3 } from '@asteasolutions/zod-to-openapi';
import { isRecord } from '@n8n/utils/is-record';

import { componentNameOf } from './component-refs';
import { DATA_VALUED_KEYS, SCHEMA_MAP_KEYS } from './schema-keys';

function selectorValues(member: unknown, key: string): string[] | undefined {
	if (!isRecord(member) || !isRecord(member.properties) || !Array.isArray(member.required)) {
		return undefined;
	}
	if (!member.required.includes(key)) return undefined;

	const property = member.properties[key];
	if (!isRecord(property) || !Array.isArray(property.enum) || property.enum.length === 0) {
		return undefined;
	}
	return property.enum.every((value) => typeof value === 'string') ? property.enum : undefined;
}

function sharedSelectorKey(members: unknown[]): string | undefined {
	const [first] = members;
	if (members.length < 2 || !isRecord(first) || !Array.isArray(first.required)) return undefined;

	return first.required.find((key): key is string => {
		if (typeof key !== 'string') return false;
		const values = members.map((member) => selectorValues(member, key));
		if (values.some((memberValues) => memberValues === undefined)) return false;

		const all = values.flatMap((memberValues) => memberValues ?? []);
		return new Set(all).size === all.length;
	});
}

export type GeneratedDocument = ReturnType<OpenApiGeneratorV3['generateDocument']>;

type ResolveRef = (member: unknown) => unknown;

function componentResolver(document: GeneratedDocument): ResolveRef {
	const schemas = document.components?.schemas ?? {};

	return (member) => {
		const name = isRecord(member) ? componentNameOf(member.$ref) : undefined;
		return name ? schemas[name] : member;
	};
}

interface CollectInput {
	node: unknown;
	location: string;
	resolve: ResolveRef;
	found: string[];
}

function collect({ node, location, resolve, found }: CollectInput): void {
	if (Array.isArray(node)) {
		node.forEach((item, index) =>
			collect({ node: item, location: `${location}/${index}`, resolve, found }),
		);
		return;
	}

	if (!isRecord(node)) return;

	const members = node.oneOf;
	if (node.discriminator === undefined && Array.isArray(members)) {
		const key = sharedSelectorKey(members.map(resolve));
		if (key) {
			found.push(
				`${location}: the union on \`${key}\` has no \`discriminator\` because a variant has no name. ` +
					"Give each variant a name with `.meta({ id: '<Name>' })`. Name the final variant, not a " +
					'schema that you `.extend()` later.',
			);
		}
	}

	const { discriminator } = node;
	if (
		isRecord(discriminator) &&
		typeof discriminator.propertyName === 'string' &&
		isRecord(discriminator.mapping)
	) {
		for (const [value, ref] of Object.entries(discriminator.mapping)) {
			const target = resolve({ $ref: ref });
			if (!selectorValues(target, discriminator.propertyName)?.includes(value)) {
				found.push(
					`${location}: \`${value}\` maps to ${String(ref)}, which is not the variant for ` +
						`\`${value}\`. Two variants have the same name. Give each variant its own name.`,
				);
			}
		}
	}

	for (const [key, value] of Object.entries(node)) {
		if (DATA_VALUED_KEYS.has(key)) continue;
		if (SCHEMA_MAP_KEYS.has(key) && isRecord(value)) {
			for (const [name, schema] of Object.entries(value)) {
				collect({ node: schema, location: `${location}/${key}/${name}`, resolve, found });
			}
			continue;
		}
		collect({ node: value, location: `${location}/${key}`, resolve, found });
	}
}

/**
 * Lists the discriminated unions that the generated document describes wrongly. zod-to-openapi
 * writes a `discriminator` only when every variant of a `z.discriminatedUnion` has a name. When two
 * variants have the same name, it keeps the first one and the `mapping` points at it.
 */
export function findUnionDiscriminatorProblems(document: GeneratedDocument): string[] {
	const found: string[] = [];
	collect({ node: document, location: '#', resolve: componentResolver(document), found });
	return found;
}
