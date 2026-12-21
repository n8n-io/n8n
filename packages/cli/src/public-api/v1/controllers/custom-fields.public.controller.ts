import {
	CreateCustomFieldPublicDto,
	CustomFieldDefinitionListPublicDto,
	CustomFieldDefinitionPublicDto,
	customFieldIdParamSchema,
	ListCustomFieldsPublicQueryDto,
	UpdateCustomFieldPublicDto,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	ApiDescription,
	ApiErrorResponse,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Body,
	Delete,
	EnabledWhen,
	Get,
	GlobalScope,
	Param,
	Patch,
	Post,
	PublicApiController,
	Query,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import type { Response } from 'express';

import {
	encodeNextCursor,
	resolveOffsetPagination,
} from '@/public-api/v1/shared/services/pagination.service';
import { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';

const tags = ['CustomField'];

/** While the feature is off, the routes answer 404, as the REST routes do. */
const isCustomFieldsEnabled = () => Container.get(CustomFieldValuesProxyService).isEnabled();

@PublicApiController('/custom-fields')
export class CustomFieldsPublicController {
	constructor(private readonly customFieldValues: CustomFieldValuesProxyService) {}

	@Get('/')
	@EnabledWhen(isCustomFieldsEnabled)
	@ApiKeyScope('customField:read')
	@GlobalScope('customField:read')
	@ApiSummary('List custom fields')
	@ApiDescription(
		'List the custom field definitions of the instance, with their options. ' +
			'The response is one cursor page: read the next page with the cursor query parameter.',
	)
	@ApiTags(tags)
	@ApiResponse(200, CustomFieldDefinitionListPublicDto)
	async listCustomFields(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: ListCustomFieldsPublicQueryDto,
	): Promise<CustomFieldDefinitionListPublicDto> {
		const { offset, limit } = resolveOffsetPagination(query);
		const definitions = await (await this.service()).list();

		return {
			data: definitions.slice(offset, offset + limit),
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: definitions.length }),
		};
	}

	@Get('/:customFieldId')
	@EnabledWhen(isCustomFieldsEnabled)
	@ApiKeyScope('customField:read')
	@GlobalScope('customField:read')
	@ApiSummary('Retrieve a custom field')
	@ApiDescription('Retrieve one custom field definition, with its options.')
	@ApiTags(tags)
	@ApiResponse(200, CustomFieldDefinitionPublicDto)
	@ApiErrorResponse(404)
	async getCustomField(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('customFieldId', customFieldIdParamSchema) customFieldId: string,
	): Promise<CustomFieldDefinitionPublicDto> {
		return await (await this.service()).get(customFieldId);
	}

	@Post('/')
	@EnabledWhen(isCustomFieldsEnabled)
	@ApiKeyScope('customField:create')
	@GlobalScope('customField:create')
	@ApiSummary('Create a custom field')
	@ApiDescription(
		'Create a custom field definition. Only the select types can have options. ' +
			'The key and the type cannot change after the create.',
	)
	@ApiTags(tags)
	@ApiResponse(201, CustomFieldDefinitionPublicDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(409)
	async createCustomField(
		req: AuthenticatedRequest,
		_res: Response,
		@Body body: CreateCustomFieldPublicDto,
	): Promise<CustomFieldDefinitionPublicDto> {
		return await (await this.service()).create(req.user, body, req.ctx ?? {});
	}

	@Patch('/:customFieldId')
	@EnabledWhen(isCustomFieldsEnabled)
	@ApiKeyScope('customField:update')
	@GlobalScope('customField:update')
	@ApiSummary('Update a custom field')
	@ApiDescription(
		'Update a custom field definition. Fields that are not in the body stay unchanged. ' +
			'An option with an ID is renamed, an option without an ID is added. ' +
			'Options that are not in the body stay.',
	)
	@ApiTags(tags)
	@ApiResponse(200, CustomFieldDefinitionPublicDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	async updateCustomField(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('customFieldId', customFieldIdParamSchema) customFieldId: string,
		@Body body: UpdateCustomFieldPublicDto,
	): Promise<CustomFieldDefinitionPublicDto> {
		return await (await this.service()).update(req.user, customFieldId, body, req.ctx ?? {});
	}

	@Delete('/:customFieldId')
	@EnabledWhen(isCustomFieldsEnabled)
	@ApiKeyScope('customField:delete')
	@GlobalScope('customField:delete')
	@ApiSummary('Delete a custom field')
	@ApiDescription(
		'Delete a custom field definition and its values on all workflows and agents. ' +
			'The response is the definition before the delete.',
	)
	@ApiTags(tags)
	@ApiResponse(200, CustomFieldDefinitionPublicDto)
	@ApiErrorResponse(404)
	async deleteCustomField(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('customFieldId', customFieldIdParamSchema) customFieldId: string,
	): Promise<CustomFieldDefinitionPublicDto> {
		const service = await this.service();
		const definition = await service.get(customFieldId);
		await service.delete(req.user, customFieldId, req.ctx ?? {});
		return definition;
	}

	private async service() {
		const service = await this.customFieldValues.definitionsService();
		// The feature can turn off after the route check.
		if (!service) throw new NotFoundError('Not Found');
		return service;
	}
}
