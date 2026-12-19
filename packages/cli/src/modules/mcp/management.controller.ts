import { SafeUrlSchema } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { AuthenticatedRequest } from '@n8n/db';
import { Get, GlobalScope, Patch, Post, RestController } from '@n8n/decorators';
import { BadRequestError } from '@n8n/errors';
import type { Response } from 'express';
import { z } from 'zod';

import { McpServerApiKeyService } from './mcp-api-key.service';
import { McpSettingsService } from './mcp.settings.service';

const settingsPatch = z
	.object({
		mcpAccessEnabled: z.boolean(),
		preferencesEnabled: z.boolean(),
		skillsEnabled: z.boolean(),
	})
	.partial()
	.strict()
	.refine((patch) => Object.keys(patch).length > 0);

const redirectUri = SafeUrlSchema.max(2048).refine((uri) => {
	const url = URL.parse(uri);
	if (!url || url.username || url.password || !/^https?:\/\/[^\s\\#]+$/i.test(uri)) return false;
	return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
});

const redirectUrisPatch = z.strictObject({ uris: z.array(redirectUri) });
const keyOptions = z.strictObject({ preset: z.enum(['read-only', 'build', 'full']).optional() });

@RestController('/mcp')
export class McpManagementController {
	constructor(
		private readonly settings: McpSettingsService,
		private readonly keys: McpServerApiKeyService,
	) {}

	@Patch('/settings')
	@GlobalScope('mcp:manage')
	async updateSettings(req: AuthenticatedRequest) {
		const patch = settingsPatch.safeParse(req.body);
		if (!patch.success) throw new BadRequestError('Invalid MCP settings');
		return await this.settings.updateSettings(patch.data);
	}

	@Get('/oauth/allowed-redirect-uris')
	@GlobalScope('mcp:manage')
	async getAllowedRedirectUris() {
		return { uris: await this.settings.getAllowedRedirectUris() };
	}

	@Patch('/oauth/allowed-redirect-uris')
	@GlobalScope('mcp:manage')
	async updateAllowedRedirectUris(req: AuthenticatedRequest) {
		const patch = redirectUrisPatch.safeParse(req.body);
		if (!patch.success) throw new BadRequestError('Invalid OAuth redirect URIs');
		await this.settings.setAllowedRedirectUris(patch.data.uris);
		return { success: true };
	}

	@Get('/api-key')
	@GlobalScope('mcpApiKey:create')
	async getApiKey(req: AuthenticatedRequest) {
		return await this.keys.getApiKey(req.user);
	}

	@Post('/api-key/rotate')
	@GlobalScope('mcpApiKey:rotate')
	async rotateApiKey(req: AuthenticatedRequest, res: Response) {
		const options = keyOptions.safeParse(req.body === undefined ? {} : req.body);
		if (!options.success) throw new BadRequestError('Invalid MCP key options');
		res.setHeader('Cache-Control', 'no-store');
		return await this.keys.rotateApiKey(req.user, options.data.preset);
	}
}
