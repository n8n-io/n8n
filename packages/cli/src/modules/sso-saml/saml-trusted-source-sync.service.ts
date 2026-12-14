import type { SamlPreferences } from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { Container, Service } from '@n8n/di';

import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';

import { SAML_TRUSTED_SOURCE_NAME } from './constants';
import { fromSamlSettings } from './saml-trusted-source';

export type SamlSettingsForSource = {
	/** The settings as a save writes them. The signing private key stays encrypted. */
	settings: SamlPreferences;
	/** The entity ID that the identity provider metadata names. */
	entityIdOf: (metadata: string) => string | Promise<string>;
};

/**
 * Writes the SAML settings to the trusted source for the identity provider. The settings row is
 * the record that a save writes first, so no failure here stops a save.
 */
@Service()
export class SamlTrustedSourceSyncService {
	constructor(
		private readonly logger: Logger,
		private readonly moduleRegistry: ModuleRegistry,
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
			if (metadata && issuer) {
				await this.saveLogin(store, issuer, { ...settings, metadata });
			} else {
				await store.removeSsoLogin('saml');
			}
		} catch (error) {
			this.logger.error('Could not store the SAML settings as a trusted source', { issuer, error });
		}
	}

	/** The settings row is gone, so no trusted source holds the SAML login. A failure is logged. */
	async remove(): Promise<void> {
		if (!this.moduleRegistry.isActive('inbound-auth-core')) return;
		try {
			await Container.get(TrustedSourceDbStore).removeSsoLogin('saml');
		} catch (error) {
			this.logger.error('Could not remove the SAML login from the trusted sources', { error });
		}
	}

	private async saveLogin(
		store: TrustedSourceDbStore,
		issuer: string,
		settings: SamlPreferences & { metadata: string },
	): Promise<void> {
		await store.saveSsoLogin({
			name: SAML_TRUSTED_SOURCE_NAME,
			issuer,
			protocol: 'saml',
			// The signing key goes to the source as the settings hold it: encrypted.
			config: fromSamlSettings(settings),
		});
	}
}
