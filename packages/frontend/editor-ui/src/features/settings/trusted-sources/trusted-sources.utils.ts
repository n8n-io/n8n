import type { BaseTextKey } from '@n8n/i18n';

import type { TrustedSource, TrustedSourceSurfaceId } from './trusted-sources.types';

/** The order of the surface matrix. `trigger` covers webhook, form, chat and MCP triggers. */
export const TRUSTED_SOURCE_SURFACES: Array<{
	id: TrustedSourceSurfaceId;
	labelKey: BaseTextKey;
	/** Short label for the tags of the list. */
	tagKey: BaseTextKey;
	descriptionKey: BaseTextKey;
}> = [
	{
		id: 'sso-login',
		labelKey: 'settings.trustedSources.surface.sso-login',
		tagKey: 'settings.trustedSources.surfaceTag.sso-login',
		descriptionKey: 'settings.trustedSources.surface.sso-login.description',
	},
	{
		id: 'trigger',
		labelKey: 'settings.trustedSources.surface.trigger',
		tagKey: 'settings.trustedSources.surfaceTag.trigger',
		descriptionKey: 'settings.trustedSources.surface.trigger.description',
	},
	{
		id: 'public-api',
		labelKey: 'settings.trustedSources.surface.public-api',
		tagKey: 'settings.trustedSources.surfaceTag.public-api',
		descriptionKey: 'settings.trustedSources.surface.public-api.description',
	},
	{
		id: 'instance-mcp',
		labelKey: 'settings.trustedSources.surface.instance-mcp',
		tagKey: 'settings.trustedSources.surfaceTag.instance-mcp',
		descriptionKey: 'settings.trustedSources.surface.instance-mcp.description',
	},
	{
		id: 'apps',
		labelKey: 'settings.trustedSources.surface.apps',
		tagKey: 'settings.trustedSources.surfaceTag.apps',
		descriptionKey: 'settings.trustedSources.surface.apps.description',
	},
	{
		id: 'mcp-servers',
		labelKey: 'settings.trustedSources.surface.mcp-servers',
		tagKey: 'settings.trustedSources.surfaceTag.mcp-servers',
		descriptionKey: 'settings.trustedSources.surface.mcp-servers.description',
	},
];

/** The surfaces that are on, in matrix order. */
export const enabledSurfaces = (source: TrustedSource): TrustedSourceSurfaceId[] =>
	TRUSTED_SOURCE_SURFACES.map(({ id }) => id).filter((id) => source.config.surfaces[id]);

export const holdsSsoLogin = (source: TrustedSource): boolean =>
	source.config.login !== undefined || source.config.surfaces['sso-login'] !== undefined;
