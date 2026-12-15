import '../../openapi-extend';
import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import { tagFieldDocs, tagRequestReadOnlyFieldDocs } from './tag-public.openapi';
import { readOnlyPublicSchema } from '../../schemas/read-only-public.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export const tagPublicSchema = z.object({
	id: z.string().openapi(tagFieldDocs.id),
	name: z.string().openapi(tagFieldDocs.name),
	createdAt: isoDateTime().openapi(tagFieldDocs.createdAt),
	updatedAt: isoDateTime().openapi(tagFieldDocs.updatedAt),
});

export class TagPublicDto extends Z.class(tagPublicSchema.shape) {}

export class TagListPublicDto extends Z.class({
	data: z.array(tagPublicSchema).max(ARRAY_MAX_LENGTH),
	nextCursor: z.string().nullable(),
}) {}

const tagWritePublicShape = {
	id: readOnlyPublicSchema(tagRequestReadOnlyFieldDocs.id),
	name: z.string().openapi(tagFieldDocs.name),
	createdAt: readOnlyPublicSchema(tagRequestReadOnlyFieldDocs.createdAt),
	updatedAt: readOnlyPublicSchema(tagRequestReadOnlyFieldDocs.updatedAt),
};

export class CreateTagPublicDto extends Z.class(tagWritePublicShape, { strict: true }) {}

export class UpdateTagPublicDto extends Z.class(tagWritePublicShape, { strict: true }) {}

export class UpdatedTagPublicDto extends Z.class({
	...tagPublicSchema.shape,
	createdAt: tagPublicSchema.shape.createdAt.optional(),
	updatedAt: tagPublicSchema.shape.updatedAt.optional(),
}) {}
