import '../../openapi-extend';
import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod';

import {
	aiPreferenceScopeSchema,
	aiPreferenceSourceSchema,
} from '../../schemas/ai-preference.schema';
import { Z, type DtoParseParams } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import { AiPreferenceRequestDto } from './ai-preference-request.dto';

const { content } = AiPreferenceRequestDto.schema.shape;

const aiPreferenceIdKeys = ['userId', 'projectId'] as const;
type AiPreferenceIdKey = (typeof aiPreferenceIdKeys)[number];

const isAiPreferenceIdKey = (key: string): key is AiPreferenceIdKey =>
	aiPreferenceIdKeys.includes(key as AiPreferenceIdKey);

function stripNullIds(requiredIdByScope: Partial<Record<string, AiPreferenceIdKey>>) {
	return (body: unknown): unknown => {
		if (!isRecord(body)) {
			return body;
		}

		const requiredId = typeof body.scope === 'string' ? requiredIdByScope[body.scope] : undefined;

		const filteredEntries = Object.entries(body).filter(
			([key, value]) => !(isAiPreferenceIdKey(key) && key !== requiredId && value === null),
		);
		return Object.fromEntries(filteredEntries);
	};
}

const userAiPreferenceFields = {
	scope: z.literal('user').openapi({
		description:
			'Where the preference applies: `user` for one user, `project` for one project, or `instance` for all users',
	}),
	content,
};

const createUserAiPreferenceBody = z
	.object({
		...userAiPreferenceFields,
		userId: z.guid().optional().openapi({
			description:
				'The ID of the user that owns the preference. Leave empty to create the preference for yourself.',
		}),
	})
	.strict()
	.openapi('CreateUserAiPreference', { description: 'A preference for one user.' });

const updateUserAiPreferenceBody = z
	.object({
		...userAiPreferenceFields,
		userId: z.guid().openapi({ description: 'The ID of the user that owns the preference' }),
	})
	.strict()
	.openapi('UpdateUserAiPreference', { description: 'A preference for one user.' });

const projectAiPreferenceBody = z
	.object({
		scope: z.literal('project'),
		content,
		projectId: z
			.string()
			.max(36)
			.openapi({ description: 'The ID of the project that owns the preference' }),
	})
	.strict()
	.openapi('ProjectAiPreference', { description: 'A preference for one project.' });

const instanceAiPreferenceBody = z
	.object({ scope: z.literal('instance'), content })
	.strict()
	.openapi('InstanceAiPreference', { description: 'A preference for all users of the instance.' });

const createAiPreferencePublicSchema = z.preprocess(
	stripNullIds({ project: 'projectId' }),
	z.discriminatedUnion('scope', [
		createUserAiPreferenceBody,
		projectAiPreferenceBody,
		instanceAiPreferenceBody,
	]),
);

const updateAiPreferencePublicSchema = z.preprocess(
	stripNullIds({ user: 'userId', project: 'projectId' }),
	z.discriminatedUnion('scope', [
		updateUserAiPreferenceBody,
		projectAiPreferenceBody,
		instanceAiPreferenceBody,
	]),
);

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

export type CreateAiPreferencePublicDto = z.infer<typeof createAiPreferencePublicSchema>;
export const CreateAiPreferencePublicDto = class {
	static schema = createAiPreferencePublicSchema;

	static safeParse(data: unknown, params?: DtoParseParams) {
		return createAiPreferencePublicSchema.safeParse(data, params);
	}

	static parse(data: unknown): CreateAiPreferencePublicDto {
		return createAiPreferencePublicSchema.parse(data);
	}
};

export type UpdateAiPreferencePublicDto = z.infer<typeof updateAiPreferencePublicSchema>;
export const UpdateAiPreferencePublicDto = class {
	static schema = updateAiPreferencePublicSchema;

	static safeParse(data: unknown, params?: DtoParseParams) {
		return updateAiPreferencePublicSchema.safeParse(data, params);
	}

	static parse(data: unknown): UpdateAiPreferencePublicDto {
		return updateAiPreferencePublicSchema.parse(data);
	}
};
