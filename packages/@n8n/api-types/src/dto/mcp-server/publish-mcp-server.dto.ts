import { z } from 'zod';

import {
	MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_VERSION_NAME_MAX_LENGTH,
	mcpServerDraftVersionIdSchema,
} from '../../schemas/mcp-server.schema';
import { Z } from '../../zod-class';

const versionLabel = {
	versionName: z.string().trim().min(1).max(MCP_SERVER_VERSION_NAME_MAX_LENGTH),
	description: z.string().trim().max(MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH).optional(),
};

export class NameMcpServerVersionDto extends Z.class(versionLabel, { strict: true }) {}

export class PublishMcpServerDto extends Z.class(
	{
		/** The draft version that the publish dialog showed. If the draft moved since, n8n answers 409. */
		draftVersionId: mcpServerDraftVersionIdSchema,
		...versionLabel,
	},
	{ strict: true },
) {}
