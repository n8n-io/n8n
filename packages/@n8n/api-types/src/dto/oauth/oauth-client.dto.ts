import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import { MCP_CLIENT_CONNECTED_PERIODS, MCP_CLIENT_TYPE_FILTERS } from '../../schemas/mcp.schema';
import { Z } from '../../zod-class';
import { paginationSchema } from '../pagination/pagination.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const oauthClientOwnerShape = z.object({
	id: z.string(),
	firstName: z.string().nullable(),
	lastName: z.string().nullable(),
	email: z.string(),
});

const oauthClientShape = {
	id: z.string(),
	name: z.string(),
	redirectUris: z.array(z.string()).max(ARRAY_MAX_LENGTH),
	grantTypes: z.array(z.string()).max(ARRAY_MAX_LENGTH),
	tokenEndpointAuthMethod: z.string(),
	createdAt: isoDateTime(), // Using string for date serialization over HTTP
	updatedAt: isoDateTime(),
	/** Unix ms when the user granted access on the consent screen. */
	grantedAt: z.number(),
	/** Scopes granted on the consent screen. */
	scopes: z.array(z.string()).max(ARRAY_MAX_LENGTH),
	/** ISO time of the last instance MCP or trigger request with this grant; `null` if never used. */
	lastUsedAt: isoDateTime().nullable(),
	/** Consent owner; present only when listing with ownership=all. */
	owner: oauthClientOwnerShape.optional(),
};

/**
 * DTO for OAuth client response (excludes sensitive data like clientSecret)
 */
export class OAuthClientResponseDto extends Z.class(oauthClientShape) {}

/**
 * DTO for the OAuth clients list query
 */
export class ListOAuthClientsQueryDto extends Z.class({
	...paginationSchema,
	/** 'all' requires mcp:manage; defaults to 'mine'. */
	ownership: z.enum(['mine', 'all']).optional(),
	/** Case-insensitive substring match against the client's name. */
	name: z.string().trim().min(1).max(100).optional(),
	/** Narrow the `all` view to consents of this user. Ignored without mcp:manage. */
	ownerId: z.string().max(36).optional(),
	/** Client type bucket, resolved from the client name via the shared brand matchers. */
	type: z.enum(MCP_CLIENT_TYPE_FILTERS).optional(),
	/** Date bucket applied to the consent's grantedAt. */
	connected: z.enum(MCP_CLIENT_CONNECTED_PERIODS).optional(),
}) {}

/**
 * DTO for listing OAuth clients response
 */
export class ListOAuthClientsResponseDto extends Z.class({
	data: z.array(z.object(oauthClientShape)).max(ARRAY_MAX_LENGTH),
	/** Total rows matching the filters (across all pages) for the current ownership. */
	count: z.number(),
	/** Tool names each grantable scope unlocks on this instance, for the client details view. */
	scopeTools: z.record(z.string(), z.array(z.string()).max(ARRAY_MAX_LENGTH)).optional(),
	/** Unfiltered per-ownership totals for the tab badges. `all` only for mcp:manage callers. */
	totals: z.object({ mine: z.number(), all: z.number().optional() }),
	/** Distinct consent owners for the "Connected by" filter; only for mcp:manage callers. */
	owners: z.array(oauthClientOwnerShape).max(ARRAY_MAX_LENGTH).optional(),
}) {}

/**
 * DTO for the OAuth client delete query
 */
export class DeleteOAuthClientQueryDto extends Z.class({
	/** Consent owner whose grant to revoke; defaults to the caller. Other users require mcp:manage. */
	userId: z.string().max(36).optional(),
}) {}

/**
 * DTO for deleting an OAuth client response
 */
export class DeleteOAuthClientResponseDto extends Z.class({
	success: z.boolean(),
	message: z.string(),
}) {}

/**
 * DTO for instance-wide MCP OAuth client capacity stats (admin-only)
 */
export class InstanceMcpClientStatsResponseDto extends Z.class({
	count: z.number(),
	limit: z.number(),
	atCapacity: z.boolean(),
}) {}
