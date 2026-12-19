import {
	TEAMS_DESCRIPTION_MAX,
	TEAMS_DISPLAY_NAME_MAX,
	type AgentTeamsIntegrationSettings,
	type TeamsAgentAppManifest,
} from '@n8n/api-types';
import { Service } from '@n8n/di';
import { zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { v5 as uuidv5 } from 'uuid';

import type { TeamsAppIcons } from './teams-app-icons';
import { sanitiseAppName, truncateToCodePoints } from '../../integration-helpers';

// 1.25 is the first version with `supportsChannelFeatures`, which Teams requires.
const MANIFEST_VERSION = '1.25';
const MANIFEST_SCHEMA = `https://developer.microsoft.com/json-schemas/teams/v${MANIFEST_VERSION}/MicrosoftTeams.schema.json`;

/** Matches the bundled icons, the default agent icon used when the agent's cannot be drawn. */
export const ACCENT_COLOR = '#FF4A00';

const DEFAULT_APP_NAME = 'n8n Agent';

/**
 * Fixed namespace for the manifest id, so the GUID for an agent never changes.
 * Teams keys an installed app on this id: a new one installs a second app
 * instead of updating the first.
 */
const MANIFEST_ID_NAMESPACE = 'b6b3f2a4-1c5e-4d9a-9f3b-7e2c8a1d4f60';

/** Teams rejects anything longer, naming the field. */
const LIMITS = {
	// The same caps the settings schema enforces, so a value it accepts is never
	// truncated on its way into the manifest.
	shortName: TEAMS_DISPLAY_NAME_MAX,
	shortDescription: TEAMS_DESCRIPTION_MAX,
	fullName: 100,
	fullDescription: 4000,
	developerName: 32,
} as const;

export interface BuildTeamsManifestOptions {
	agentName: string;
	agentId: string;
	/** Application (client) ID of the Entra app backing the bot. */
	botId: string;
	/**
	 * Drives the manifest version, so a re-upload is an update. It has to move
	 * whenever anything else in the manifest does: Teams ignores a package whose
	 * version it has already seen, so an unchanged version silently discards the
	 * new scopes or name.
	 */
	versionAt: Date;
	/**
	 * Where the app may be used and how it appears. Absent means direct chat
	 * only, with the name and description falling back to the agent's.
	 */
	settings?: AgentTeamsIntegrationSettings;
	/** Drawn from the agent's personalisation. Absent means the bundled default agent icon. */
	icons?: TeamsAppIcons;
}

/** The placeholder Microsoft's own resource-specific consent examples carry. */
const RSC_RESOURCE = 'https://RscBasedStoreApp';

/**
 * Each surface asks to read its messages, because Teams leaves files out of a
 * shared conversation's activity and they are read through Graph instead. The
 * permission also makes Teams deliver every message there, not only @mentions;
 * `setting` decides whether the agent acts on them. `conversationType` is the
 * surface as Teams reports it on an activity.
 */
export const READ_PERMISSIONS = [
	{
		setting: 'readAllChannelMessages',
		requires: 'teamChannels',
		name: 'ChannelMessage.Read.Group',
		conversationType: 'channel',
	},
	{
		setting: 'readAllGroupMessages',
		requires: 'groupChats',
		name: 'ChatMessage.Read.Chat',
		conversationType: 'groupChat',
	},
] as const;

function describeApp(appName: string): string {
	return `Chat with ${appName}, an agent powered by n8n.`;
}

@Service()
export class TeamsManifestService {
	buildManifest(options: BuildTeamsManifestOptions): TeamsAgentAppManifest {
		const appName = sanitiseAppName(
			options.settings?.displayName ?? options.agentName,
			LIMITS.fullName,
			DEFAULT_APP_NAME,
		);
		// Falls back to describing the chosen name, not the agent's, so a renamed
		// app does not describe itself as something else.
		const shortDescription = options.settings?.description ?? describeApp(appName);
		return {
			$schema: MANIFEST_SCHEMA,
			manifestVersion: MANIFEST_VERSION,
			version: this.buildVersion(options.versionAt),
			id: this.buildManifestId(options.agentId),
			developer: {
				name: this.truncate('n8n', LIMITS.developerName),
				websiteUrl: 'https://n8n.io',
				privacyUrl: 'https://n8n.io/legal/privacy',
				termsOfUseUrl: 'https://n8n.io/legal/',
			},
			name: {
				short: this.truncate(appName, LIMITS.shortName),
				full: this.truncate(appName, LIMITS.fullName),
			},
			description: {
				short: this.truncate(shortDescription, LIMITS.shortDescription),
				full: this.truncate(shortDescription, LIMITS.fullDescription),
			},
			icons: {
				color: 'color.png',
				outline: 'outline.png',
			},
			accentColor: options.icons?.accentColor ?? ACCENT_COLOR,
			bots: [
				{
					botId: options.botId,
					scopes: this.buildScopes(options.settings),
					isNotificationOnly: false,
					supportsFiles: true,
				},
			],
			permissions: ['identity', 'messageTeamMembers'],
			validDomains: [],
			supportsChannelFeatures: 'tier1',
			...this.buildReadPermissions(options.botId, options.settings),
		};
	}

	/**
	 * What Teams would show from this manifest, so two builds can be compared.
	 * The version is left out: it moves on every build without changing the app.
	 * The agent's icon is included ahead of the package carrying it.
	 */
	fingerprint(manifest: TeamsAgentAppManifest, icon?: unknown): string {
		const { version: _version, ...content } = manifest;
		return createHash('sha256')
			.update(JSON.stringify({ content, icon: icon ?? null }))
			.digest('hex');
	}

	/**
	 * A flat zip. A nested folder is the single most common reason the Teams
	 * upload fails, so entries are added by name and never by directory.
	 */
	async buildPackage(options: BuildTeamsManifestOptions): Promise<Buffer> {
		const manifest = this.buildManifest(options);
		const [color, outline] = options.icons
			? [options.icons.color, options.icons.outline]
			: await Promise.all([
					readFile(join(__dirname, 'assets', 'color.png')),
					readFile(join(__dirname, 'assets', 'outline.png')),
				]);

		return Buffer.from(
			zipSync({
				'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
				'color.png': color,
				'outline.png': outline,
			}),
		);
	}

	/** Direct chat is always on: it is what makes the connection testable. */
	private buildScopes(availability: BuildTeamsManifestOptions['settings']): string[] {
		return [
			'personal',
			...(availability?.teamChannels ? ['team'] : []),
			...(availability?.groupChats ? ['groupChat'] : []),
		];
	}

	/**
	 * `webApplicationInfo` is required alongside resource-specific permissions,
	 * so both appear together or neither does.
	 *
	 * `resource` does nothing in a resource-specific grant, but Microsoft answers
	 * with an error when it is missing, so it carries the placeholder their own
	 * examples use.
	 */
	private buildReadPermissions(
		botId: string,
		availability: BuildTeamsManifestOptions['settings'],
	): Partial<TeamsAgentAppManifest> {
		const resourceSpecific = READ_PERMISSIONS.filter(
			({ requires }) => availability?.[requires],
		).map(({ name }) => ({ name, type: 'Application' as const }));

		if (resourceSpecific.length === 0) return {};
		return {
			webApplicationInfo: { id: botId, resource: RSC_RESOURCE },
			authorization: { permissions: { resourceSpecific } },
		};
	}

	/** What the manifest falls back to, so the setup can show it before saving. */
	defaultIdentity(agentName: string): { displayName: string; description: string } {
		const appName = sanitiseAppName(agentName, LIMITS.fullName, DEFAULT_APP_NAME);
		return {
			displayName: this.truncate(appName, LIMITS.shortName),
			description: this.truncate(describeApp(appName), LIMITS.shortDescription),
		};
	}

	/** Stable per agent, so a re-download updates the same Teams app. */
	buildManifestId(agentId: string): string {
		return uuidv5(agentId, MANIFEST_ID_NAMESPACE);
	}

	/**
	 * Teams only accepts an update whose version is higher than the installed
	 * one, so the version tracks the agent rather than being a constant. Major
	 * stays 1 because Teams rejects a leading 0.
	 */
	private buildVersion(updatedAt: Date): string {
		const millis = Math.max(0, updatedAt.getTime());
		const days = Math.floor(millis / 86_400_000);
		// Milliseconds, not seconds: two downloads a moment apart would otherwise
		// carry the same version, and Teams ignores a version it has already seen.
		const millisIntoDay = millis % 86_400_000;
		return `1.${days}.${millisIntoDay}`;
	}

	/**
	 * The same cut `sanitiseAppName` makes, so the shorter cap cannot halve an
	 * emoji the longer one kept whole.
	 */
	private truncate(value: string, max: number): string {
		return truncateToCodePoints(value, max);
	}
}
