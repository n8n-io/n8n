import type { SelectQueryBuilder, ObjectLiteral } from '@n8n/typeorm';

import { AgentCustomFieldValue } from '../entities/agent-custom-field-value';
import type { CustomFieldResourceType } from '../entities/custom-field-definition';
import { CustomFieldDefinition } from '../entities/custom-field-definition';
import { CustomFieldOption } from '../entities/custom-field-option';
import { WorkflowCustomFieldValue } from '../entities/workflow-custom-field-value';

/** Custom field key to the value to match, as a list filter receives it. */
export type CustomFieldsFilter = Record<string, string>;

export function isCustomFieldsFilter(value: unknown): value is CustomFieldsFilter {
	return (
		typeof value === 'object' &&
		value !== null &&
		!Array.isArray(value) &&
		Object.values(value).every((entry) => typeof entry === 'string')
	);
}

// Postgres refuses to compare a uuid column with a value that is not a uuid.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const valueEntities = {
	workflow: { entity: WorkflowCustomFieldValue, resourceIdColumn: 'workflowId' },
	agent: { entity: AgentCustomFieldValue, resourceIdColumn: 'agentId' },
} as const;

/**
 * Builds a subquery that returns the ids of the resources that have `value` for the custom
 * field `key`. A select value matches an option label without case. When no option of the
 * field has `value` as its label, a select value matches an option id. A user
 * value matches the user id. A multi-select matches when one of its values matches. An unknown
 * key matches nothing. `index` makes the parameter names unique for each key.
 */
export function buildCustomFieldValueSubquery<T extends ObjectLiteral>(
	qb: SelectQueryBuilder<T>,
	resource: CustomFieldResourceType,
	key: string,
	value: string,
	index: number,
) {
	const { entity, resourceIdColumn } = valueEntities[resource];
	const keyParam = `customFieldFilterKey${index}`;
	const valueParam = `customFieldFilterValue${index}`;
	const labelParam = `customFieldFilterLabel${index}`;
	const userParam = `customFieldFilterUser${index}`;
	const appliesToParam = `customFieldFilterAppliesTo${index}`;
	// Values stay when a definition stops applying to a resource type, but reads hide them.
	const appliesToColumn = `cfd.${qb.connection.driver.escape('appliesTo')}`;
	const appliesTo =
		qb.connection.options.type === 'postgres' ? `${appliesToColumn}::text` : appliesToColumn;

	const matches = [`cfo.labelKey = :${labelParam}`];
	// Only compare IDs with values that the database can store in the ID column.
	if (/^[1-9]\d*$/.test(value) && Number(value) <= 2_147_483_647) {
		// A label wins over an ID, so that one value never matches two different options.
		const labelExists = qb
			.subQuery()
			.select('1')
			.from(CustomFieldOption, 'cfol')
			.where('cfol.definitionId = cfd.id')
			.andWhere(`cfol.labelKey = :${labelParam}`)
			.getQuery();
		matches.push(`(cfv.optionId = :${valueParam} AND NOT EXISTS ${labelExists})`);
	}
	if (UUID_PATTERN.test(value)) matches.push(`cfv.userId = :${userParam}`);

	return qb
		.subQuery()
		.select(`cfv.${resourceIdColumn}`)
		.from(entity, 'cfv')
		.innerJoin(CustomFieldDefinition, 'cfd', 'cfd.id = cfv.definitionId')
		.leftJoin(CustomFieldOption, 'cfo', 'cfo.id = cfv.optionId')
		.where(`cfd.key = :${keyParam}`)
		.andWhere(`${appliesTo} LIKE :${appliesToParam}`)
		.andWhere(`(${matches.join(' OR ')})`)
		.setParameters({
			[keyParam]: key.toLowerCase(),
			[valueParam]: Number(value),
			[labelParam]: value.toLowerCase(),
			[userParam]: value,
			[appliesToParam]: `%"${resource}"%`,
		});
}

/** Keeps only the resources that match all entries of `filter`. */
export function applyCustomFieldsFilter<T extends ObjectLiteral>(
	qb: SelectQueryBuilder<T>,
	resource: CustomFieldResourceType,
	resourceIdExpression: string,
	filter: CustomFieldsFilter,
) {
	Object.entries(filter).forEach(([key, value], index) => {
		const subQuery = buildCustomFieldValueSubquery(qb, resource, key, value, index);
		qb.andWhere(`${resourceIdExpression} IN (${subQuery.getQuery()})`, subQuery.getParameters());
	});
}
