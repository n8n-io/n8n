import { WORKFLOW_EXECUTION_BLOCK_CAUSES, type WorkflowExecutionBlockCause } from '@n8n/api-types';
import { isCustomFieldsFilter } from '@n8n/db';
import { Expose, Transform } from 'class-transformer';
import {
	ArrayMaxSize,
	ArrayUnique,
	IsOptional,
	IsString,
	IsBoolean,
	IsArray,
	IsIn,
	ValidateBy,
} from 'class-validator';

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
	@ValidateBy({
		name: 'isCustomFieldsFilter',
		validator: {
			validate: (value: unknown) => isCustomFieldsFilter(value) && Object.keys(value).length <= 50,
		},
	})
	@IsOptional()
	@Expose()
	// Without this, `excludeExtraneousValues` removes the keys of the object.
	@Transform(({ obj }: { obj: Record<string, unknown> }) => obj.customFields)
	customFields?: Record<string, string>;

	static async fromString(rawFilter: string) {
		return await this.toFilter(rawFilter, WorkflowFilter);
	}
}
