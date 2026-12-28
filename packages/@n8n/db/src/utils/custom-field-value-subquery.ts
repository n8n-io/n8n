import { customFieldsFilterSchema, type CustomFieldsFilter } from '@n8n/api-types';
import type { SelectQueryBuilder, ObjectLiteral } from '@n8n/typeorm';

import { AgentCustomFieldValue } from '../entities/agent-custom-field-value';
import type { CustomFieldResourceType } from '../entities/custom-field-definition';
import { CustomFieldDefinition } from '../entities/custom-field-definition';
import { CustomFieldOption } from '../entities/custom-field-option';
import { WorkflowCustomFieldValue } from '../entities/workflow-custom-field-value';

export type { CustomFieldsFilter } from '@n8n/api-types';

export function isCustomFieldsFilter(value: unknown): value is CustomFieldsFilter {
	return customFieldsFilterSchema.safeParse(value).success;
}

// Postgres refuses to compare a uuid column with a value that is not a uuid.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const valueEntities = {
	workflow: { entity: WorkflowCustomFieldValue, resourceIdColumn: 'workflowId' },
	agent: { entity: AgentCustomFieldValue, resourceIdColumn: 'agentId' },
} as const;

export function buildCustomFieldValueSubquery<T extends ObjectLiteral>(
	qb: SelectQueryBuilder<T>,
	resource: CustomFieldResourceType,
	key: string,
	value: CustomFieldsFilter[string],
	index: number,
) {
	const { entity, resourceIdColumn } = valueEntities[resource];
	const keyParam = `customFieldFilterKey${index}`;
	const valueParam = `customFieldFilterValue${index}`;
	const userParam = `customFieldFilterUser${index}`;
	const appliesToParam = `customFieldFilterAppliesTo${index}`;
	// Values stay when a definition stops applying to a resource type, but reads hide them.
	const appliesToColumn = `cfd.${qb.connection.driver.escape('appliesTo')}`;
	const appliesTo =
		qb.connection.options.type === 'postgres' ? `${appliesToColumn}::text` : appliesToColumn;

	const parameters: Record<string, string | number> = {
		[keyParam]: key.toLowerCase(),
		[appliesToParam]: `%"${resource}"%`,
	};
	let match = '1 = 0';
	if (typeof value === 'string') {
		match = `cfo.labelKey = :${valueParam}`;
		parameters[valueParam] = value.toLowerCase();
		if (UUID_PATTERN.test(value)) {
			match = `(${match} OR cfv.userId = :${userParam})`;
			parameters[userParam] = value;
		}
	} else if (/^[1-9]\d*$/.test(value.id) && Number(value.id) <= 2_147_483_647) {
		match = `cfv.optionId = :${valueParam}`;
		parameters[valueParam] = Number(value.id);
	}

	return qb
		.subQuery()
		.select(`cfv.${resourceIdColumn}`)
		.from(entity, 'cfv')
		.innerJoin(CustomFieldDefinition, 'cfd', 'cfd.id = cfv.definitionId')
		.leftJoin(CustomFieldOption, 'cfo', 'cfo.id = cfv.optionId')
		.where(`cfd.key = :${keyParam}`)
		.andWhere(`${appliesTo} LIKE :${appliesToParam}`)
		.andWhere(match)
		.setParameters(parameters);
}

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
