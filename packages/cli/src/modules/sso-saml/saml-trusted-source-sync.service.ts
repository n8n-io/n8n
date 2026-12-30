import type { SamlPreferences } from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { Container, Service } from '@n8n/di';
import {
	migrateToLatest,
	type TrustedSource,
	type TrustedSourceConfigLatest,
	trustedSourceConfigSchemaFor,
	withSsoLoginPartOf,
} from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { truncate } from '@n8n/utils/string/truncate';
import isEqual from 'lodash/isEqual';
import { jsonParse } from 'n8n-workflow';

import type { RelayEventMap } from '@/events/maps/relay.event-map';
import {
	TrustedSourceDbStore,
	type SsoLoginSourceChange,
} from '@/modules/inbound-auth-core/trusted-source.store';

import { SAML_TRUSTED_SOURCE_NAME } from './constants';
import { fromSamlSettings } from './saml-trusted-source';

export type SamlSettingsForSource = {
	/** The settings as a save writes them. The signing private key stays encrypted. */
	settings: SamlPreferences;
	/** The entity ID that the identity provider metadata names. */
	entityIdOf: (metadata: string) => string | Promise<string>;
};

export type SamlStartupSyncInput = SamlSettingsForSource & {
	/**
	 * Whether the settings row still holds the value that this start loaded. A save on another
	 * main instance can commit newer settings during the start. That save writes the source
	 * itself, so the step must not write the settings that it loaded before.
	 */
	settingsUnchanged: () => Promise<boolean>;
};

/** Why the start-up step left the trusted sources as they were. */
export type SamlStartupSyncFailure =
	| 'invalid_metadata'
	| 'not_valid_trusted_source'
	| 'write_failed'
	| 'unexpected_error';

/**
 * What the start-up step did. `created`: no single source held the SAML login before. `removed`:
 * the settings name no identity provider. `skipped`: the trusted source module is not active.
 * `superseded`: a save changed the settings row during the start, and that save writes the source.
 */
export type SamlStartupSyncOutcome =
	| { status: 'created' | 'updated' | 'unchanged' | 'removed' | 'skipped' | 'superseded' }
	| { status: 'failed'; reason: SamlStartupSyncFailure };

/** A config as the database holds it: without the keys that are set to `undefined`. */
const asStored = (config: TrustedSourceConfigLatest): unknown => jsonParse(JSON.stringify(config));

/**
 * Whether a save of `config` leaves `holder` as it is. The save merges into the source of the
 * issuer, so the check merges too: a source that also holds the login of another protocol keeps
 * the settings that the SAML settings do not have. The metadata is part of the config and names
 * the issuer, so the check needs no entity ID.
 */
const isInLine = (holder: TrustedSource, config: TrustedSourceConfigLatest) =>
	isEqual(asStored(withSsoLoginPartOf(holder.config, config, 'saml')), asStored(holder.config));

/**
 * Writes the SAML settings to the trusted source for the identity provider. The settings row is
 * the record that a save writes first, so no failure here stops a save or a start.
 */
@Service()
export class SamlTrustedSourceSyncService {
	constructor(
		private readonly logger: Logger,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly eventService: EventService,
	) {}

	/**
	 * Copies the saved settings to the trusted source for the issuer of the identity provider.
	 * Settings without metadata name no provider, so they remove the SAML login from the trusted
	 * sources. The store runs the write in a transaction of its own, after the settings commit. A
	 * failure, a write lock timeout included, is logged and does not fail the save.
	 */
	async store({ settings, entityIdOf }: SamlSettingsForSource): Promise<void> {
		if (!this.moduleRegistry.isActive('inbound-auth-core')) {
			this.logger.warn(
				'The SAML settings are not stored as a trusted source: the inbound-auth-core module is not active',
			);
			return;
		}
		const store = Container.get(TrustedSourceDbStore);
		let issuer: string | undefined;
		try {
			const { metadata } = settings;
			issuer = metadata ? await entityIdOf(metadata) : undefined;
			const changes =
				metadata && issuer
					? await this.saveLogin(store, issuer, { ...settings, metadata })
					: await store.removeSsoLogin('saml');
			this.reportChanges(changes, 'sso-settings');
		} catch (error) {
			this.logger.error('Could not store the SAML settings as a trusted source', { issuer, error });
		}
	}

	/**
	 * The settings row is gone, so no trusted source holds the SAML login. A failure is logged. Only
	 * the start deletes the row, when it cannot read the saved metadata.
	 */
	async remove(): Promise<void> {
		if (!this.moduleRegistry.isActive('inbound-auth-core')) return;
		try {
			this.reportChanges(
				await Container.get(TrustedSourceDbStore).removeSsoLogin('saml'),
				'startup',
			);
		} catch (error) {
			this.logger.error('Could not remove the SAML login from the trusted sources', { error });
		}
	}

	/**
	 * Brings the trusted sources in line with the settings that this instance loaded at startup.
	 * Settings that an older version saved, or that the start wrote from environment variables,
	 * get their source without a save. The step writes only when a save of the same settings
	 * changes a source, so a restart and a second main instance write nothing. Before it writes, it
	 * reads the settings row again: when a save changed the row, it leaves the source to that save.
	 * It reports the outcome when the settings name an identity provider, or when the step changed
	 * or failed to change a source. It never rejects.
	 */
	async syncOnStartup(input: SamlStartupSyncInput): Promise<SamlStartupSyncOutcome> {
		const outcome = await this.checkOnStartup(input);
		const { metadata, loginEnabled } = input.settings;
		if (metadata || (outcome.status !== 'unchanged' && outcome.status !== 'skipped')) {
			this.eventService.emit('sso-trusted-source-startup-checked', {
				protocol: 'saml',
				outcome: outcome.status,
				...(outcome.status === 'failed' && { reason: outcome.reason }),
				loginEnabled: loginEnabled ?? null,
			});
		}
		return outcome;
	}

	private async checkOnStartup(input: SamlStartupSyncInput): Promise<SamlStartupSyncOutcome> {
		try {
			if (!this.moduleRegistry.isActive('inbound-auth-core')) {
				// A warning only when there is something to store, as for a save.
				const message =
					'The SAML settings are not checked against the trusted sources: the inbound-auth-core module is not active';
				if (input.settings.metadata) this.logger.warn(message);
				else this.logger.debug(message);
				return { status: 'skipped' };
			}
			return await this.bringInLine(Container.get(TrustedSourceDbStore), input);
		} catch (error) {
			return this.failed('unexpected_error', error);
		}
	}

	private async bringInLine(
		store: TrustedSourceDbStore,
		{ settings, entityIdOf, settingsUnchanged }: SamlStartupSyncInput,
	): Promise<SamlStartupSyncOutcome> {
		const { metadata } = settings;
		if (!metadata) return await this.removeAtStartup(store, settingsUnchanged);

		const withMetadata = { ...settings, metadata };
		// Stryker disable next-line StringLiteral: every value but 'system' gets the rules of an admin source
		const parsed = trustedSourceConfigSchemaFor('admin').safeParse(fromSamlSettings(withMetadata));
		if (!parsed.success) {
			const issues = parsed.error.issues.map(
				(issue) => `${issue.path.join('.')}: ${issue.message}`,
			);
			return this.failed('not_valid_trusted_source', issues.join('; '));
		}
		// Stryker disable next-line ObjectLiteral,StringLiteral: the mapper writes the latest version, so no migration reads the context
		const config = migrateToLatest(parsed.data, { managedBy: 'admin' });

		// Before the entity ID is read: a start with nothing to write does not parse the metadata.
		const holder = await store.findSsoLoginSource('saml');
		if (holder && isInLine(holder, config)) return { status: 'unchanged' };

		let issuer: string;
		try {
			issuer = await entityIdOf(metadata);
		} catch (error) {
			return this.failed('invalid_metadata', error);
		}
		if (!issuer) return this.failed('invalid_metadata', 'the metadata names no entity ID');

		if (!(await settingsUnchanged())) return this.superseded();
		try {
			this.reportChanges(await this.saveLogin(store, issuer, withMetadata), 'startup');
		} catch (error) {
			// Another main instance can store the same settings first. Then the source is in line.
			const winner = await store.findSsoLoginSource('saml');
			if (winner && isInLine(winner, config)) return { status: 'unchanged' };
			return this.failed('write_failed', error);
		}
		this.logger.info(
			holder
				? 'Updated the trusted source of the SAML login from the SAML settings at startup'
				: 'Stored the SAML settings as a trusted source at startup',
			{ issuer },
		);
		return { status: holder ? 'updated' : 'created' };
	}

	/** The settings name no identity provider, as after a save that cleared the metadata. */
	private async removeAtStartup(
		store: TrustedSourceDbStore,
		settingsUnchanged: () => Promise<boolean>,
	): Promise<SamlStartupSyncOutcome> {
		if (!(await settingsUnchanged())) return this.superseded();
		let removed: SsoLoginSourceChange[];
		try {
			removed = await store.removeSsoLogin('saml');
		} catch (error) {
			return this.failed('write_failed', error);
		}
		this.reportChanges(removed, 'startup');
		if (removed.length === 0) return { status: 'unchanged' };
		this.logger.info(
			'Removed the SAML login from the trusted sources at startup: the SAML settings name no identity provider',
		);
		return { status: 'removed' };
	}

	private superseded(): SamlStartupSyncOutcome {
		this.logger.info(
			'The SAML settings changed during the start, so the startup step leaves the trusted source to that save',
		);
		return { status: 'superseded' };
	}

	private failed(reason: SamlStartupSyncFailure, cause: unknown): SamlStartupSyncOutcome {
		const detail = typeof cause === 'string' ? cause : ensureError(cause).message;
		// The default log format prints only the message, so the message holds the reason.
		this.logger.error(
			`Could not store the SAML settings as a trusted source at startup, the next start tries again (${reason}): ${truncate(detail.replace(/\s+/g, ' '), 300)}`,
			{ reason, error: cause },
		);
		return { status: 'failed', reason };
	}

	/** The change to each source that the save wrote. */
	private async saveLogin(
		store: TrustedSourceDbStore,
		issuer: string,
		settings: SamlPreferences & { metadata: string },
	): Promise<SsoLoginSourceChange[]> {
		const { changes } = await store.saveSsoLogin({
			name: SAML_TRUSTED_SOURCE_NAME,
			issuer,
			protocol: 'saml',
			// The signing key goes to the source as the settings hold it: encrypted.
			config: fromSamlSettings(settings),
		});
		return changes;
	}

	private reportChanges(
		changes: SsoLoginSourceChange[],
		origin: RelayEventMap['sso-trusted-source-changed']['origin'],
	) {
		for (const { id, issuer, change } of changes) {
			this.eventService.emit('sso-trusted-source-changed', {
				protocol: 'saml',
				origin,
				sourceId: id,
				issuer,
				change,
			});
		}
	}
}
