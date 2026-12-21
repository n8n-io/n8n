import { WORKFLOW_EXECUTION_BLOCK_CAUSES, type WorkflowExecutionBlockCause } from '@n8n/api-types';
import { isObjectLiteral } from '@n8n/backend-common';
import { isCustomFieldsFilter, type CustomFieldsFilter } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { Expose } from 'class-transformer';
import {
	ArrayMaxSize,
	ArrayUnique,
	IsOptional,
	IsString,
	IsBoolean,
	IsArray,
	IsIn,
} from 'class-validator';
import { jsonParse } from 'n8n-workflow';

import { BaseFilter } from './base.filter.dto';

export class WorkflowFilter extends BaseFilter {
	@IsArray()
	@ArrayMaxSize(50)
	@ArrayUnique()
	@IsString({ each: true })
	@IsOptional()
	@Expose()
	ids?: string[];

	@IsString()
	@IsOptional()
	@Expose()
	query?: string;

	@IsBoolean()
	@IsOptional()
	@Expose()
	active?: boolean;

	@IsBoolean()
	@IsOptional()
	@Expose()
	isArchived?: boolean;

	@IsArray()
	@IsString({ each: true })
	@IsOptional()
	@Expose()
	tags?: string[];

	@IsString()
	@IsOptional()
	@Expose()
	projectId?: string;

	@IsString()
	@IsOptional()
	@Expose()
	parentFolderId?: string;

	@IsBoolean()
	@IsOptional()
	@Expose()
	availableInMCP?: boolean;

	@IsBoolean()
	@IsOptional()
	@Expose()
	excludePersonalProjectsOfOthers?: boolean;

	@IsArray()
	@IsString({ each: true })
	@IsOptional()
	@Expose()
	nodeTypes?: string[];

	@IsArray()
	@IsString({ each: true })
	@IsOptional()
	@Expose()
	triggerNodeTypes?: string[];

	@IsArray()
	@ArrayUnique()
	@IsIn(WORKFLOW_EXECUTION_BLOCK_CAUSES, { each: true })
	@IsOptional()
	@Expose()
	executionBlockedBy?: WorkflowExecutionBlockCause[];

	/** Custom field key to the value to match. Each key must match. */
	customFields?: CustomFieldsFilter;

	static async fromString(rawFilter: string) {
		const dto = jsonParse<Record<string, unknown>>(rawFilter, {
			errorMessage: 'Failed to parse filter JSON',
		});
		// class-transformer fails on keys such as `constructor`, so check this record apart.
		const { customFields, ...rest } = isObjectLiteral(dto) ? dto : { customFields: undefined };
		const filter = await this.toFilter(
			isObjectLiteral(dto) ? JSON.stringify(rest) : rawFilter,
			WorkflowFilter,
		);
		if (customFields === undefined) return filter;
		if (!isCustomFieldsFilter(customFields) || Object.keys(customFields).length > 50) {
			throw new UnexpectedError('Parsed filter does not fit the schema');
		}
		return { ...filter, customFields };
	}
}
