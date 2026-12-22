import type { OidcConfigDto } from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import type { OperationContext } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import {
	migrateToLatest,
	oidcTriggerOf,
	trustedSourceConfigSchemaFor,
	withOidcLoginOf,
	type TrustedSource,
	type TrustedSourceConfigLatest,
} from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import isEqual from 'lodash/isEqual';
import isUndefined from 'lodash/isUndefined';
import omitBy from 'lodash/omitBy';

import type { RelayEventMap } from '@/events/maps/relay.event-map';
import {
	type SaveSsoLoginInput,
	type SsoLoginSourceChange,
	type SsoLoginWrite,
	TrustedSourceDbStore,
} from '@/modules/inbound-auth-core/trusted-source.store';
import { isSsoSourceOnTriggersEnabled } from '@/sso.ee/sso-trusted-source-flag';

import { OIDC_TRUSTED_SOURCE_NAME } from './constants';
import type { InvalidOidcSettingsCode, StoredOidcSettings } from './oidc-settings';
import { fromOidcSettings, toOidcSettings } from './oidc-trusted-source';

export type StartupSyncSources = {
	/**
	 * The settings row, with the client secret decrypted. With `ctx`, it reads the row in the
	 * transaction of `ctx`.
	 */
	readSettings: (ctx?: OperationContext) => Promise<StoredOidcSettings>;
	/** The issuer the provider names in its discovery document. Makes a network call. */
	discoverIssuer: (settings: OidcConfigDto) => Promise<string>;
};

export type OidcTrustedSourceSyncFailureReason =
	| InvalidOidcSettingsCode
	| 'discovery_failed'
	| 'write_failed'
	| 'unexpected_error';

/** What the check knows when it fails, for the failure event. */
type FailureContext = { hadSource: boolean | null; loginEnabled: boolean | null };

/**
 * What the startup check did. `removed`: no OIDC settings name a provider, so the login left the
 * trusted sources. `undefined` when no OIDC settings are saved and no source holds the login.
 */
type StartupOutcome =
	| { status: 'created' | 'updated' | 'unchanged' | 'removed' | 'skipped' | 'superseded' }
	| { status: 'failed'; reason: OidcTrustedSourceSyncFailureReason }
	| undefined;

/** The stored config drops keys set to `undefined`, so equal settings must compare equal. */
const normalized = (value: object | undefined) => value && omitBy(value, isUndefined);

/**
 * Whether `holder` holds the OIDC login part and surface that `config` describes, and the trigger
 * surface settings and client that a save of `config` leaves on it.
 */
const holdsSameOidcLogin = (holder: TrustedSource, config: TrustedSourceConfigLatest): boolean => {
	const saved = withOidcLoginOf(holder.config, config);
	return (
		isEqual(normalized(holder.config['sso-login']?.oidc), normalized(saved['sso-login']?.oidc)) &&
		isEqual(
			normalized(holder.config.surfaces['sso-login']),
			normalized(saved.surfaces['sso-login']),
		) &&
		isEqual(oidcTriggerOf(saved), oidcTriggerOf(holder.config))
	);
};

/**
 * Writes the OIDC settings to the trusted source for the provider. A settings save writes the
 * source in the same transaction as the settings row, so a failed source write fails the save. The
 * startup check never stops a start: it logs and reports its failures.
 */
@Service()
export class OidcTrustedSourceSyncService {
	constructor(
		private readonly logger: Logger,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly eventService: EventService,
	) {}

	/**
	 * The store for a settings save. The save also writes the source, so it cannot run without the
	 * inbound-auth-core module.
	 * @throws {UserError} when the inbound-auth-core module is not active
	 */
	storeForSave(): TrustedSourceDbStore {
		if (!this.moduleRegistry.isActive('inbound-auth-core')) {
			throw new UserError(
				'Cannot save the OIDC settings: the inbound-auth-core module must be active.',
			);
		}
		return Container.get(TrustedSourceDbStore);
	}

	/**
	 * Writes the settings to the source in the transaction of `ctx`. It takes the trusted source
	 * write lock, so call it first in that transaction. After the commit, call `invalidateCache`
	 * of the result, then `reportSaved`.
	 */
	async storeInTransaction(
		store: TrustedSourceDbStore,
		issuer: string,
		settings: OidcConfigDto,
		ctx: OperationContext,
	): Promise<SsoLoginWrite> {
		return await store.saveSsoLoginInTransaction(this.saveInput(issuer, settings), ctx);
	}

	/** Reports each source that a settings save changed. Call it after the commit. */
	reportSaved({ changes }: SsoLoginWrite) {
		this.reportChanges(changes, 'sso-settings');
	}

	/**
	 * The settings of the source that holds the OIDC login, with the client secret in plain text.
	 * `undefined` when no source holds the login, or the inbound-auth-core module is not active.
	 */
	async readFromSource(): Promise<OidcConfigDto | undefined> {
		if (!this.moduleRegistry.isActive('inbound-auth-core')) return undefined;
		const holder = await Container.get(TrustedSourceDbStore).findSsoLoginHolder('oidc');
		return holder && toOidcSettings(holder.config);
	}

	/**
	 * Brings the trusted source of the OIDC login in line with the saved OIDC settings, so
	 * settings saved before the upgrade, or written to the row by the environment loader, end up on
	 * the source. Settings that name no provider remove the OIDC login from the sources, as the
	 * environment variables write them when OIDC is off. Runs on each start. When the source already
	 * matches, it costs two reads and no network call. It never rejects, and it never writes the
	 * settings row. It reports the outcome when OIDC settings are saved, when a source still holds
	 * the login while no settings name a provider, and when the step fails.
	 */
	async syncOnStartup(sources: StartupSyncSources): Promise<void> {
		const context: FailureContext = { hadSource: null, loginEnabled: null };
		let outcome: StartupOutcome;
		try {
			outcome = await this.runStartupSync(sources, context);
		} catch (error) {
			this.logger.error('Could not store the OIDC settings as a trusted source', { error });
			outcome = this.reportFailure('unexpected_error', context);
		}
		if (!outcome) return;
		this.eventService.emit('sso-trusted-source-startup-checked', {
			protocol: 'oidc',
			outcome: outcome.status,
			...(outcome.status === 'failed' && { reason: outcome.reason }),
			loginEnabled: context.loginEnabled,
		});
	}

	private async runStartupSync(
		{ readSettings, discoverIssuer }: StartupSyncSources,
		context: FailureContext,
	): Promise<StartupOutcome> {
		const stored = await readSettings();
		if (stored.kind === 'settings') context.loginEnabled = stored.settings.loginEnabled;

		if (!this.moduleRegistry.isActive('inbound-auth-core')) {
			// Without settings there is nothing to store, so there is nothing to warn about.
			if (stored.kind === 'none') return undefined;
			this.logger.warn(
				'The OIDC settings are not checked against the trusted sources: the inbound-auth-core module is not active',
			);
			return { status: 'skipped' };
		}

		const store = Container.get(TrustedSourceDbStore);
		const holder = await store.findSsoLoginHolder('oidc');
		context.hadSource = holder !== undefined;

		if (stored.kind === 'none') {
			if (!holder) return undefined;
			context.loginEnabled = false;
			return await this.removeAtStartup(store, readSettings, context);
		}

		if (stored.kind === 'invalid') {
			return await this.reportInvalid(store, holder, stored.code, stored.reason, context);
		}

		const { settings } = stored;
		const parsed = trustedSourceConfigSchemaFor('admin').safeParse(this.configOf(settings));
		if (!parsed.success) {
			return await this.reportInvalid(
				store,
				holder,
				'not_valid_trusted_source',
				`The stored OIDC settings are not a valid trusted source: ${parsed.error.issues
					.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
					.join('; ')}`,
				context,
			);
		}
		const config = migrateToLatest(parsed.data, { managedBy: 'admin' });

		let issuer: string;
		if (holder?.config['sso-login']?.oidc?.discoveryEndpoint === settings.discoveryEndpoint) {
			issuer = holder.issuer;
		} else {
			try {
				issuer = await discoverIssuer(settings);
			} catch (error) {
				this.logger.warn(
					'Could not discover the OIDC provider, so the OIDC settings are not stored as a trusted source yet. The next start tries again.',
					{ reason: ensureError(error).message },
				);
				return this.reportFailure('discovery_failed', context);
			}
			// A save on another main can commit newer settings during discovery. That save writes the
			// source itself, so the settings read before discovery must not overwrite it.
			const latest = await readSettings();
			if (latest.kind !== 'settings' || !isEqual(latest.settings, settings)) {
				this.logger.info(
					'The OIDC settings changed during discovery, so the startup check leaves the trusted source to that save',
				);
				return { status: 'superseded' };
			}
		}

		if (holder?.issuer === issuer && holdsSameOidcLogin(holder, config)) {
			return { status: 'unchanged' };
		}

		try {
			this.reportChanges(await this.write(store, issuer, settings), 'startup');
		} catch (error) {
			// Another main can store the same settings first, and win the unique issuer.
			const current = await store.findSsoLoginHolder('oidc');
			if (current?.issuer === issuer && holdsSameOidcLogin(current, config)) {
				return { status: 'unchanged' };
			}
			this.logger.error('Could not store the OIDC settings as a trusted source', {
				issuer,
				error,
			});
			return this.reportFailure('write_failed', context);
		}

		this.logger.info('Stored the OIDC settings as a trusted source', { issuer });
		return { status: holder ? 'updated' : 'created' };
	}

	/**
	 * No settings name a provider, but a source still holds the OIDC login. This is the state after
	 * the environment variables turn OIDC off, because they replace the settings with
	 * `{ loginEnabled: false }`. The login leaves the sources, as the SAML login does for settings
	 * that name no identity provider, so no source allows a login that the settings do not have.
	 */
	private async removeAtStartup(
		store: TrustedSourceDbStore,
		readSettings: StartupSyncSources['readSettings'],
		context: FailureContext,
	): Promise<StartupOutcome> {
		let removed: SsoLoginSourceChange[] | undefined;
		try {
			// A save on another main can commit settings during the start, and that save writes the
			// source. The save writes under the same lock, so the read under the lock sees it.
			removed = await store.removeSsoLoginIf(
				'oidc',
				async (ctx) => (await readSettings(ctx)).kind === 'none',
			);
		} catch (error) {
			this.logger.error('Could not remove the OIDC login from the trusted sources', { error });
			return this.reportFailure('write_failed', context);
		}
		if (!removed) {
			this.logger.info(
				'The OIDC settings changed during the start, so the startup check leaves the trusted source to that save',
			);
			return { status: 'superseded' };
		}
		this.reportChanges(removed, 'startup');
		if (removed.length === 0) return { status: 'unchanged' };
		this.logger.info(
			'Removed the OIDC login from the trusted sources at startup: the OIDC settings name no provider',
		);
		return { status: 'removed' };
	}

	private async reportInvalid(
		store: TrustedSourceDbStore,
		holder: TrustedSource | undefined,
		code: InvalidOidcSettingsCode,
		reason: string,
		context: FailureContext,
	): Promise<StartupOutcome> {
		const outcome = this.reportFailure(code, context);
		if (holder) {
			await store.markError(holder, reason);
			this.logger.error('The trusted source of the OIDC login is set to failed', {
				id: holder.id,
				reason,
			});
			return outcome;
		}
		this.logger.error('The stored OIDC settings cannot be stored as a trusted source', { reason });
		return outcome;
	}

	private reportFailure(
		reason: OidcTrustedSourceSyncFailureReason,
		context: FailureContext,
	): StartupOutcome {
		this.eventService.emit('oidc-trusted-source-sync-failed', { reason, ...context });
		return { status: 'failed', reason };
	}

	/**
	 * The store runs the write under its write lock, in a transaction of its own. Returns the
	 * change to each source that the write changed.
	 */
	private async write(
		store: TrustedSourceDbStore,
		issuer: string,
		settings: OidcConfigDto,
	): Promise<SsoLoginSourceChange[]> {
		const { changes } = await store.saveSsoLogin(this.saveInput(issuer, settings));
		return changes;
	}

	private saveInput(issuer: string, settings: OidcConfigDto): SaveSsoLoginInput {
		return {
			name: OIDC_TRUSTED_SOURCE_NAME,
			issuer,
			protocol: 'oidc',
			config: this.configOf(settings),
		};
	}

	private configOf(settings: OidcConfigDto) {
		return fromOidcSettings(settings, { onTriggers: isSsoSourceOnTriggersEnabled() });
	}

	private reportChanges(
		changes: SsoLoginSourceChange[],
		origin: RelayEventMap['sso-trusted-source-changed']['origin'],
	) {
		for (const { id, issuer, change } of changes) {
			this.eventService.emit('sso-trusted-source-changed', {
				protocol: 'oidc',
				origin,
				sourceId: id,
				issuer,
				change,
			});
		}
	}
}
