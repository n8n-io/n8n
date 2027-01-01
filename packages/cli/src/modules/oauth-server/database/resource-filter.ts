import { type FindOperator, IsNull, Not, Or } from '@n8n/typeorm';

/** Selects the tokens of one resource, or the tokens of all other resources. */
export type ResourceFilter = { only: string } | { except: string };

/** A row without a resource is older than the column, or belongs to the default resource. */
export function whereResource(filter: ResourceFilter | undefined): {
	resource?: string | FindOperator<string>;
} {
	if (!filter) return {};
	if ('only' in filter) return { resource: filter.only };
	return { resource: Or(IsNull(), Not(filter.except)) };
}
