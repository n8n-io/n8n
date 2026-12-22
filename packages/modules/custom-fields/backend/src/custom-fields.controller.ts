import {
	CreateCustomFieldDefinitionDto,
	type CustomFieldDefinitionResponse,
	UpdateCustomFieldDefinitionDto,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	GlobalScope,
	Param,
	Patch,
	Post,
	RestController,
} from '@n8n/decorators';
import type { Response } from 'express';

import { CustomFieldsService } from './custom-fields.service';

@RestController('/custom-fields')
export class CustomFieldsController {
	constructor(private readonly customFields: CustomFieldsService) {}

	@Get('/')
	@GlobalScope('customField:list')
	async list(_req: AuthenticatedRequest, _res: Response): Promise<CustomFieldDefinitionResponse[]> {
		return await this.customFields.list();
	}

	@Post('/')
	@GlobalScope('customField:create')
	async create(
		req: AuthenticatedRequest,
		_res: Response,
		@Body body: CreateCustomFieldDefinitionDto,
	): Promise<CustomFieldDefinitionResponse> {
		return await this.customFields.create(req.user, body, req.ctx ?? {});
	}

	@Patch('/:id')
	@GlobalScope('customField:update')
	async update(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
		@Body body: UpdateCustomFieldDefinitionDto,
	): Promise<CustomFieldDefinitionResponse> {
		return await this.customFields.update(req.user, id, body, req.ctx ?? {});
	}

	@Delete('/:id')
	@GlobalScope('customField:delete')
	async delete(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
	): Promise<{ success: true }> {
		await this.customFields.delete(req.user, id, req.ctx ?? {});
		return { success: true };
	}

	/** An option delete is a hard delete, so it needs `customField:delete`. */
	@Delete('/:id/options/:optionId')
	@GlobalScope('customField:delete')
	async deleteOption(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('id') id: string,
		@Param('optionId') optionId: string,
	): Promise<CustomFieldDefinitionResponse> {
		return await this.customFields.deleteOption(req.user, id, optionId, req.ctx ?? {});
	}
}
