import { z } from 'zod';

import { isoDateTime } from '../../schemas/iso-date-time.schema';
import { Z } from '../../zod-class';
import { paginationSchema } from '../pagination/pagination.dto';

const connectedAppShape = z.object({
	clientId: z.string(),
	/** The name that the app chose when it registered. It is not proof of identity. */
	name: z.string(),
	/** Unix ms when the user approved access on the consent screen. */
	grantedAt: z.number(),
	/** ISO time of the last public API request with this grant; `null` if never used. */
	lastUsedAt: isoDateTime().nullable(),
	/** API key scopes granted on the consent screen. */
	scopes: z.array(z.string()),
	/** `signed-out` when the app has no valid session left, for example after a logout. */
	status: z.enum(['active', 'signed-out']),
	/** The user who approved access; present only when listing with ownership=all. */
	owner: z
		.object({
			id: z.string(),
			firstName: z.string().nullable(),
			lastName: z.string().nullable(),
			email: z.string(),
		})
		.optional(),
});

export type ConnectedApp = z.infer<typeof connectedAppShape>;

export class ListConnectedAppsQueryDto extends Z.class({
	...paginationSchema,
	/** 'all' requires apiKey:manage; defaults to 'mine'. */
	ownership: z.enum(['mine', 'all']).optional(),
	/** Case-insensitive substring match against the app's name. */
	name: z.string().trim().min(1).max(100).optional(),
}) {}

export class ListConnectedAppsResponseDto extends Z.class({
	items: z.array(connectedAppShape),
	/** Total rows that match the filters, across all pages. */
	count: z.number(),
	/** Unfiltered totals for the tabs. `all` only for apiKey:manage callers. */
	totals: z.object({ mine: z.number(), all: z.number().optional() }),
}) {}

export class RevokeConnectedAppQueryDto extends Z.class({
	/** The user whose grant to revoke; defaults to the caller. Other users require apiKey:manage. */
	userId: z.string().max(36).optional(),
}) {}
