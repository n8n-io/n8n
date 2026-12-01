import {
	MCP_GATEWAY_CREDITS_ACCESS,
	MCP_GATEWAY_CREDITS_MAX_ALLOWED_REDIRECT_URIS,
	Z,
} from '@n8n/api-types';
import { z } from 'zod';

const updateMcpSettingsShape = {
	mcpAccessEnabled: z.boolean().optional(),
	autoExposeNewWorkflows: z.boolean().optional(),
	preferencesEnabled: z.boolean().optional(),
	gatewayCreditsAccess: z.enum(MCP_GATEWAY_CREDITS_ACCESS).optional(),
	gatewayCreditsDailyLimitUsd: z.number().min(1).multipleOf(0.01).optional(),
	// Exact HTTPS redirect URIs of apps outside n8n that run on other servers, such as a hosted Nod.
	gatewayCreditsAllowedRedirectUris: z
		.array(
			z
				.string()
				.trim()
				.refine((value) => URL.parse(value)?.protocol === 'https:', {
					message: 'Each redirect URI must be a valid https URL',
				})
				.transform((value) => new URL(value).href),
		)
		.max(MCP_GATEWAY_CREDITS_MAX_ALLOWED_REDIRECT_URIS)
		.transform((uris) => [...new Set(uris)])
		.optional(),
};

const updateMcpSettingsSchema = z
	.object(updateMcpSettingsShape)
	.refine((value) => Object.values(value).some((setting) => setting !== undefined), {
		message:
			'Provide at least one of mcpAccessEnabled, autoExposeNewWorkflows, preferencesEnabled, gatewayCreditsAccess, gatewayCreditsDailyLimitUsd or gatewayCreditsAllowedRedirectUris',
	});

export class UpdateMcpSettingsDto extends Z.class(updateMcpSettingsShape) {
	constructor(data: z.infer<typeof updateMcpSettingsSchema>) {
		super(updateMcpSettingsSchema.parse(data));
	}

	static override safeParse(data: unknown) {
		return updateMcpSettingsSchema.safeParse(data);
	}

	static override parse(data: unknown) {
		return updateMcpSettingsSchema.parse(data);
	}
}
