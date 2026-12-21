import { z } from 'zod';

import { discoverQueryFieldDocs, discoverResponseFieldDocs } from './discover-public.openapi';
import { Z } from '../../zod-class';

const discoverEndpointPublicSchema = z.object({
	method: z.string(),
	path: z.string(),
	operationId: z.string(),
	requestSchema: z
		.record(z.string(), z.unknown())
		.optional()
		.meta(discoverResponseFieldDocs.requestSchema),
});

const discoverResourcePublicSchema = z.object({
	operations: z.array(z.string()),
	endpoints: z.array(discoverEndpointPublicSchema),
});

const discoverFilterPublicSchema = z.object({
	description: z.string(),
	values: z.array(z.string()),
});

export const discoverDataPublicSchema = z.object({
	scopes: z.array(z.string()).meta(discoverResponseFieldDocs.scopes),
	resources: z.record(z.string(), discoverResourcePublicSchema),
	filters: z.record(z.string(), discoverFilterPublicSchema).meta(discoverResponseFieldDocs.filters),
	specUrl: z.string().meta(discoverResponseFieldDocs.specUrl),
});

export type DiscoverDataPublic = z.infer<typeof discoverDataPublicSchema>;

export class DiscoverPublicDto extends Z.class({
	data: discoverDataPublicSchema,
}) {}

const DISCOVER_INCLUDE_VALUES = ['schemas'] as const;

// Strict on purpose: the legacy validator answered 400 to an unknown query parameter on this
// route, and a client that relies on that must keep getting it. The list DTOs are not strict.
export class DiscoverQueryPublicDto extends Z.class(
	{
		include: z
			.enum(DISCOVER_INCLUDE_VALUES, {
				message: `must be equal to one of the allowed values: ${DISCOVER_INCLUDE_VALUES.join(', ')}`,
			})
			.optional()
			.meta(discoverQueryFieldDocs.include),
		resource: z.string().optional().meta(discoverQueryFieldDocs.resource),
		operation: z.string().optional().meta(discoverQueryFieldDocs.operation),
	},
	{ strict: true },
) {}
