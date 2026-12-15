import '../../openapi-extend';
import { z } from 'zod';

import {
	aiPreferenceScopeSchema,
	aiPreferenceSourceSchema,
} from '../../schemas/ai-preference.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import { AiPreferenceRequestDto } from './ai-preference-request.dto';

const { projectId, userId } = AiPreferenceRequestDto.schema.shape;

const aiPreferencePublicBodyShape = {
	...AiPreferenceRequestDto.schema.shape,
	scope: aiPreferenceScopeSchema.openapi({
		description:
			'Where the preference applies: `user` for one user, `project` for one project, or `instance` for all users',
	}),
	projectId: projectId.openapi({
		description:
			'The ID of the project of the preference. The `project` scope needs it. Other scopes do not accept it.',
	}),
	userId: userId.openapi({
		description:
			'The ID of the user of the preference. Use it only with the `user` scope. A create without it makes the preference for you. An update with the `user` scope needs it.',
	}),
};

const aiPreferencePublicSchema = z.object({
	id: z.string(),
	content: z.string(),
	scope: aiPreferenceScopeSchema,
	userId: z.string().nullable(),
	projectId: z.string().nullable(),
	source: aiPreferenceSourceSchema,
	createdAt: z.string(),
	updatedAt: z.string(),
});

export class AiPreferencePublicDto extends Z.class(aiPreferencePublicSchema.shape) {}

export class AiPreferenceListPublicDto extends Z.class({
	data: z.array(aiPreferencePublicSchema),
	nextCursor: z.string().nullable(),
}) {}

export class ListAiPreferencesPublicQueryDto extends Z.class({
	cursor: z.string().optional(),
	limit: publicApiPaginationSchema.limit,
	scope: aiPreferenceScopeSchema
		.optional()
		.openapi({ description: 'Return only the preferences of this scope' }),
	projectId: z.string().min(1).max(36).optional().openapi({
		description:
			'Return only the preferences of this project. Use it with no scope or with the `project` scope.',
	}),
}) {}

export class CreateAiPreferencePublicDto extends Z.class(aiPreferencePublicBodyShape, {
	strict: true,
}) {}

export class UpdateAiPreferencePublicDto extends CreateAiPreferencePublicDto {}
