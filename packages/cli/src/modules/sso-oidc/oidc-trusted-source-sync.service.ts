import type { OidcConfigDto } from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { TransactionRunner } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import {
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type TrustedSource,
	type TrustedSourceConfigLatest,
} from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import isEqual from 'lodash/isEqual';
import isUndefined from 'lodash/isUndefined';
import omitBy from 'lodash/omitBy';

import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';

import { OIDC_TRUSTED_SOURCE_NAME } from './constants';
import type { InvalidOidcSettingsCode, StoredOidcSettings } from './oidc-settings';
import { fromOidcSettings } from './oidc-trusted-source';

export type StartupSyncSources = {
	/** The settings row, with the client secret decrypted. */
	readSettings: () => Promise<StoredOidcSettings>;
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

/** The stored config drops keys set to `undefined`, so equal settings must compare equal. */
const normalized = (value: object | undefined) => value && omitBy(value, isUndefined);

/** Whether `holder` holds the OIDC login part and surface that `config` describes. */
const holdsSameOidcLogin = (holder: TrustedSource, config: TrustedSourceConfigLatest): boolean =>
	isEqual(normalized(holder.config['sso-login']?.oidc), normalized(config['sso-login']?.oidc)) &&
	isEqual(
		normalized(holder.config.surfaces['sso-login']),
		normalized(config.surfaces['sso-login']),
	);

/**
 * Writes the OIDC settings to the trusted source for the provider. The login still reads the
 * settings row, so no failure here stops a save, a start or a login.
 */
@Service()
export class OidcTrustedSourceSyncService {
	constructor(
		private readonly logger: Logger,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly transactionRunner: TransactionRunner,
		private readonly eventService: EventService,
	) {}

	/** The store, or `undefined` when the inbound-auth-core module is not active. */
	storeForWrite(): TrustedSourceDbStore | undefined {
		if (!this.moduleRegistry.isActive('inbound-auth-core')) {
			this.logger.warn(
				'The OIDC settings are not stored as a trusted source: the inbound-auth-core module is not active',
			);
			return undefined;
		}
		return Container.get(TrustedSourceDbStore);
	}

	/** Copies the settings to the source, in a transaction of its own. `false` when it fails. */
	async store(
		store: TrustedSourceDbStore,
		issuer: string,
		settings: OidcConfigDto,
	): Promise<boolean> {
		try {
			await this.write(store, issuer, settings);
			return true;
		} catch (error) {
			this.logger.error('Could not store the OIDC settings as a trusted source', { issuer, error });
			return false;
		}
	}

	/**
	 * Brings the trusted source of the OIDC login in line with the saved OIDC settings, so
	 * settings saved before the upgrade, or a save whose source write failed, end up on the source.
	 * Runs on each start. When the source already matches, it costs two reads and no network call.
	 * It never rejects, and it never writes the settings row.
	 */
	async syncOnStartup(sources: StartupSyncSources): Promise<void> {
		const context: FailureContext = { hadSource: null, loginEnabled: null };
		try {
			await this.runStartupSync(sources, context);
		} catch (error) {
			this.logger.error('Could not store the OIDC settings as a trusted source', { error });
			this.reportFailure('unexpected_error', context);
		}
	}

	private async runStartupSync(
		{ readSettings, discoverIssuer }: StartupSyncSources,
		context: FailureContext,
	) {
		if (!this.moduleRegistry.isActive('inbound-auth-core')) return;

		const stored = await readSettings();
		if (stored.kind === 'none') return;
		if (stored.kind === 'settings') context.loginEnabled = stored.settings.loginEnabled;

		const store = Container.get(TrustedSourceDbStore);
		const holder = await store.findSsoLoginHolder('oidc');
		context.hadSource = holder !== undefined;

		if (stored.kind === 'invalid') {
			await this.reportInvalid(store, holder, stored.code, stored.reason, context);
			return;
		}

		const { settings } = stored;
		const parsed = trustedSourceConfigSchemaFor('admin').safeParse(fromOidcSettings(settings));
		if (!parsed.success) {
			await this.reportInvalid(
				store,
				holder,
				'not_valid_trusted_source',
				`The stored OIDC settings are not a valid trusted source: ${parsed.error.issues
					.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
					.join('; ')}`,
				context,
			);
			return;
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
				this.reportFailure('discovery_failed', context);
				return;
			}
			// A save on another main can commit newer settings during discovery. That save writes the
			// source itself, so the settings read before discovery must not overwrite it.
			const latest = await readSettings();
			if (latest.kind !== 'settings' || !isEqual(latest.settings, settings)) {
				this.logger.info(
					'The OIDC settings changed during discovery, so the startup check leaves the trusted source to that save',
				);
				return;
			}
		}

		if (holder?.issuer === issuer && holdsSameOidcLogin(holder, config)) return;

		try {
			await this.write(store, issuer, settings);
		} catch (error) {
			// Another main can store the same settings first, and win the unique issuer.
			const current = await store.findSsoLoginHolder('oidc');
			if (!(current?.issuer === issuer && holdsSameOidcLogin(current, config))) {
				this.logger.error('Could not store the OIDC settings as a trusted source', {
					issuer,
					error,
				});
				this.reportFailure('write_failed', context);
				return;
			}
		}

		this.logger.info('Stored the OIDC settings as a trusted source', { issuer });
	}

	private async reportInvalid(
		store: TrustedSourceDbStore,
		holder: TrustedSource | undefined,
		code: InvalidOidcSettingsCode,
		reason: string,
		context: FailureContext,
	) {
		this.reportFailure(code, context);
		if (holder) {
			await store.markError(holder, reason);
			this.logger.error('The trusted source of the OIDC login is set to failed', {
				id: holder.id,
				reason,
			});
			return;
		}
		this.logger.error('The stored OIDC settings cannot be stored as a trusted source', { reason });
	}

	private reportFailure(reason: OidcTrustedSourceSyncFailureReason, context: FailureContext) {
		this.eventService.emit('oidc-trusted-source-sync-failed', { reason, ...context });
	}

	private async write(store: TrustedSourceDbStore, issuer: string, settings: OidcConfigDto) {
		const write = await this.transactionRunner.run(
			{},
			async (ctx) =>
				await store.saveSsoLogin(
					{
						name: OIDC_TRUSTED_SOURCE_NAME,
						issuer,
						protocol: 'oidc',
						config: fromOidcSettings(settings),
					},
					ctx,
				),
		);
		// After the commit, or another reader can cache the old rows again.
		await store.invalidateAfterSsoWrite(write);
	}
}
