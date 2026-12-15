import { z } from 'zod';

import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const aiGatewayMcpServerShape = {
	// Also the path segment in `/v1/gateway/mcp/<slug>`.
	slug: z.string(),
	name: z.string(),
	title: z.string(),
	description: z.string(),
	tagline: z.string(),
	version: z.string(),
	updatedAt: z.string(),
	websiteUrl: z.string().optional(),
	icons: z
		.array(
			z.object({
				src: z.string(),
				mimeType: z.string().optional(),
				theme: z.enum(['light', 'dark']).optional(),
			}),
		)
		.max(ARRAY_MAX_LENGTH),
	tags: z.array(z.string()).max(ARRAY_MAX_LENGTH).optional(),
	tools: z
		.array(
			z.object({
				name: z.string(),
				title: z.string().optional(),
				readOnlyHint: z.boolean().optional(),
			}),
		)
		.max(ARRAY_MAX_LENGTH),
};

export type AiGatewayMcpServer = z.infer<z.ZodObject<typeof aiGatewayMcpServerShape>>;

/** Response of `GET /v1/gateway/mcp-servers`: the MCP servers that the AI Gateway hosts. */
export class AiGatewayMcpServersResponse extends Z.class({
	servers: z.array(z.object(aiGatewayMcpServerShape)).max(ARRAY_MAX_LENGTH),
}) {}
