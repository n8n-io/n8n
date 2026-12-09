import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { NotFoundError, UserError } from '@n8n/errors';
import {
	LATEST_TRUSTED_SOURCE_CONFIG_VERSION,
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	TrustedSourceStore,
	type SsoLoginSettings,
	type SurfaceId,
	type TrustedSource,
	type TrustedSourceConfigInput,
	type TrustedSourceConfigLatest,
	type TrustedSourceMetadata,
	TrustedSourceMetadataSchema,
	type TrustedSourceStatus,
} from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { Cipher } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import type { TrustedSourceEntity } from './database/entities/trusted-source.entity';
import { TrustedSourceIdentityRepository } from './database/repositories/trusted-source-identity.repository';
import {
	TrustedSourceRepository,
	type TrustedSourceRowChanges,
} from './database/repositories/trusted-source.repository';
import { isUniqueConstraintError, type OperationContext, TransactionRunner } from '@n8n/db';
import { Time } from '@n8n/constants';
import { CacheService } from '@n8n/backend-services';

/** The store still validates `config`: the admin-vs-system rules depend on the row, not the type. */
export type CreateTrustedSourceInput = {
	name: string;
	issuer: string;
	config: TrustedSourceConfigInput;
};
export type UpdateTrustedSourceInput = Partial<CreateTrustedSourceInput>;
export type SeedSystemSourceInput = CreateTrustedSourceInput & { id: string };
/** `conflict`: an admin row already holds the id, name or issuer, so the system row is not written. */
export type SeedSystemSourceOutcome = 'inserted' | 'issuer-updated' | 'unchanged' | 'conflict';

/**
 * `config` is the whole document of a source the save creates. A source that already exists for
 * the issuer takes only its `login` block and its `sso-login` surface.
 */
export type SaveSsoLoginInput = CreateTrustedSourceInput;
/** The rows an SSO save wrote: their cache keys are invalidated once the transaction commits. */
export type SsoSourceWrite = { rows: Array<Pick<TrustedSourceEntity, 'id' | 'issuer'>> };

export class SystemTrustedSourceModificationError extends UserError {
	constructor(action: 'update' | 'delete') {
		super(`Cannot ${action} a system-managed trusted source.`);
	}
}

/** The SSO settings own the login of a source, so the API cannot move its issuer or config. */
export class SsoTrustedSourceModificationError extends UserError {
	constructor(action: 'change the issuer of' | 'change the config of') {
		super(
			`Cannot ${action} a trusted source that holds the SSO login settings. Change the SSO settings first.`,
		);
	}
}

/** The SSO save cannot use the source that holds the issuer, or cannot create one. */
export class SsoTrustedSourceConflictError extends UserError {}

/** Whether a source config holds the SSO login, which only the SSO settings save writes. */
export const holdsSsoLogin = (config: TrustedSourceConfigLatest): boolean =>
	config.login !== undefined || config.surfaces['sso-login'] !== undefined;

/** The SSO protocols a `login` block can hold. Each SSO settings save writes only its own. */
export type SsoProtocol = 'oidc' | 'saml';

/** The protocol of an SSO save: a SAML source has its own authentication type. */
export const ssoProtocolOf = (config: TrustedSourceConfigLatest): SsoProtocol =>
	config.authentication.type === 'saml' ? 'saml' : 'oidc';

/** The protocols whose SSO login the source holds. */
export const ssoProtocolsHeldBy = (config: TrustedSourceConfigLatest): SsoProtocol[] =>
	(['oidc', 'saml'] as const).filter((protocol) => config.login?.[protocol] !== undefined);

const holdsSsoLoginFor = (config: TrustedSourceConfigLatest, protocol: SsoProtocol): boolean =>
	config.login?.[protocol] !== undefined;

/**
 * The config without the `protocol` login, as the source holds it when that SSO moves to another
 * provider. The `login` block and the `sso-login` surface go only when no other protocol is left.
 */
function withoutSsoLogin(
	config: TrustedSourceConfigLatest,
	protocol: SsoProtocol,
): TrustedSourceConfigLatest {
	const login: SsoLoginSettings = { ...(config.login ?? { enabled: false }) };
	delete login[protocol];
	// The other protocol stays. The source keeps its OAuth2 authentication even when only SAML is
	// left: an admin may have added trigger surfaces to it, which a SAML source cannot serve.
	if (protocol === 'oidc' && login.saml) {
		return {
			...config,
			login: { ...login, enabled: login.saml.enabled, emailVerifiedRequired: undefined },
		};
	}
	if (protocol === 'saml' && login.oidc) return { ...config, login };
	const { login: __, ...rest } = config;
	const { 'sso-login': ___, ...surfaces } = config.surfaces;
	return { ...rest, surfaces };
}

/**
 * `current` with the `protocol` login of `incoming`. The other protocol's login stays. When OIDC
 * and SAML share a source, `authentication` is the OIDC one and the SAML provider moves to
 * `login.saml.provider`, so OIDC tokens keep verifying.
 */
function mergeSsoLogin(
	current: TrustedSourceConfigLatest,
	incoming: TrustedSourceConfigLatest,
	protocol: SsoProtocol,
): TrustedSourceConfigLatest {
	const login: SsoLoginSettings = { ...(current.login ?? { enabled: false }) };
	if (protocol === 'oidc') {
		login.enabled = incoming.login?.enabled ?? false;
		login.emailVerifiedRequired = incoming.login?.emailVerifiedRequired;
		login.oidc = incoming.login?.oidc;
		let authentication = current.authentication;
		if (current.authentication.type === 'saml') {
			// The source was SAML only: it becomes an OIDC source that also holds the SAML login.
			authentication = incoming.authentication;
			if (login.saml) login.saml = { ...login.saml, provider: current.authentication };
		} else if (incoming.authentication.type === 'oauth2') {
			// The source's client follows the SSO client, so a trigger sign-in uses the same app.
			authentication = {
				...current.authentication,
				client: incoming.authentication.client ?? current.authentication.client,
			};
		}
		return {
			...current,
			authentication,
			// Surfaces the source lacks are added; the ones it has keep their settings.
			surfaces: {
				...incoming.surfaces,
				...current.surfaces,
				'sso-login': incoming.surfaces['sso-login'] ?? {},
			},
			login,
		};
	}

	const samlLogin = incoming.login?.saml;
	// Without an OIDC login, the top-level switch mirrors the SAML one for generic readers.
	if (!login.oidc) {
		login.enabled = samlLogin?.enabled ?? false;
		login.emailVerifiedRequired = samlLogin?.emailVerifiedRequired;
	}
	if (current.authentication.type === 'saml' || !samlLogin) {
		login.saml = samlLogin;
		return {
			...current,
			authentication: incoming.authentication,
			surfaces: { ...current.surfaces, 'sso-login': current.surfaces['sso-login'] ?? {} },
			login,
		};
	}
	// An OAuth2 source with the same issuer: it keeps its authentication.
	const provider = incoming.authentication.type === 'saml' ? incoming.authentication : undefined;
	login.saml = { ...samlLogin, provider };
	return {
		...current,
		surfaces: { ...current.surfaces, 'sso-login': current.surfaces['sso-login'] ?? {} },
		login,
	};
}

// One hash tag keeps every key of this cache in one cluster slot, so the multi-key DEL in
// invalidateCache is valid on cluster-mode Redis.
const idKey = (id: string) => `{trusted-source}:id:${id}`;
const issuerKey = (issuer: string) => `{trusted-source}:issuer:${issuer}`;
const ALL_KEY = '{trusted-source}:all';
// Reads are look-aside, so a read that started before a concurrent write can re-cache the old
// row after the write invalidated it. We accept that; this TTL caps the stale window at 5 minutes.
const CACHE_TTL = 5 * Time.minutes.toMilliseconds;
// A run that dies mid-discovery leaves its lease behind; the next run takes it over after this.
const DISCOVERY_LEASE_SECONDS = 60;
/** A failed source is retried soon; a healthy one is refreshed on a slow cadence. */
export const ERROR_RETRY_SECONDS = 5 * Time.minutes.toSeconds;
// ponytail: 1 h staleness ceiling after key rotation.
export const HEALTHY_REFRESH_SECONDS = 1 * Time.hours.toSeconds;

/** What one discovery run leaves behind. `metadata` omitted keeps the previous documents. */
export type DiscoveryResult = {
	metadata?: TrustedSourceMetadata;
	status: TrustedSourceStatus;
	lastError: string | null;
};

@Service()
export class TrustedSourceDbStore extends TrustedSourceStore {
	constructor(
		private readonly logger: Logger,
		private readonly trustedSourceRepository: TrustedSourceRepository,
		private readonly cipher: Cipher,
		private readonly cacheService: CacheService,
		private readonly trustedSourceIdentityRepository: TrustedSourceIdentityRepository,
		private readonly transactionRunner: TransactionRunner,
	) {
		super();
	}

	async getById(id: string): Promise<TrustedSource | undefined> {
		return await this.cacheService.get(idKey(id), {
			ttl: CACHE_TTL,
			refreshFn: async () => await this.load(await this.trustedSourceRepository.findById(id, {})),
		});
	}

	async getByIssuer(issuer: string): Promise<TrustedSource | undefined> {
		return await this.cacheService.get(issuerKey(issuer), {
			ttl: CACHE_TTL,
			refreshFn: async () =>
				await this.load(await this.trustedSourceRepository.findByIssuer(issuer, {})),
		});
	}

	async listAll(): Promise<TrustedSource[]> {
		return (
			(await this.cacheService.get(ALL_KEY, {
				ttl: CACHE_TTL,
				refreshFn: async () => await this.loadAll(),
			})) ?? []
		);
	}

	async listBySurface(surface: SurfaceId): Promise<TrustedSource[]> {
		const all = await this.listAll();
		return all.filter((source) => source.config.surfaces[surface] !== undefined);
	}

	/** Uncached: the status as the database holds it now, for a run that holds the lease. */
	async getStatus(id: string): Promise<TrustedSourceStatus | undefined> {
		return (await this.trustedSourceRepository.findById(id, {}))?.status;
	}

	/**
	 * `true` for the one caller that stamps the row; the database decides between instances. A
	 * snapshot that already carries the stamp skips the write, so the steady state costs no query.
	 * A snapshot cached before the column existed has no stamp either way, hence the truthy check.
	 */
	async recordFirstAuthentication(source: TrustedSource): Promise<boolean> {
		if (source.firstAuthenticatedAt) return false;
		const first = await this.trustedSourceRepository.markFirstAuthenticated(source.id, {});
		// Win or loss, the snapshot is stale: the next read must carry the stamp to short-circuit.
		// The stamp is committed; a failed invalidation must not hide the win from the caller.
		try {
			await this.invalidateCache(source);
		} catch (error) {
			this.logger.warn('First authentication stamped but the cache could not be invalidated', {
				id: source.id,
				error,
			});
		}
		return first;
	}

	/** Sources due for discovery, most urgent first; not cached, the task reads it once a minute. */
	async listDue(limit: number): Promise<TrustedSource[]> {
		const rows = await this.trustedSourceRepository.findDue(
			{
				errorRetrySeconds: ERROR_RETRY_SECONDS,
				healthyRefreshSeconds: HEALTHY_REFRESH_SECONDS,
				limit,
			},
			{},
		);
		const sources = await Promise.all(rows.map(async (row) => await this.load(row)));
		return sources.filter((source): source is TrustedSource => source !== undefined);
	}

	/** Takes the discovery lease on `source`; the run's token, or `null` when another run holds it. */
	async claimDiscovery(source: TrustedSource): Promise<string | null> {
		const token = randomUUID();
		const claimed = await this.trustedSourceRepository.claimForDiscovery(
			source.id,
			token,
			DISCOVERY_LEASE_SECONDS,
			{},
		);
		if (!claimed) return null;
		// The lease is committed. A failed invalidation must not fail the run that holds it.
		try {
			await this.invalidateCache(source);
		} catch (error) {
			this.logger.warn('Discovery lease taken but the cache could not be invalidated', {
				id: source.id,
				error,
			});
		}
		return token;
	}

	/** Writes the run's result and releases the lease; `false` when the lease was lost. */
	async recordDiscovery(
		source: TrustedSource,
		token: string,
		result: DiscoveryResult,
	): Promise<boolean> {
		// Metadata is never cleared: an error keeps the last good documents readable.
		const recorded = await this.trustedSourceRepository.recordDiscovery(
			source.id,
			token,
			{
				status: result.status,
				lastError: result.lastError,
				...(result.metadata && { metadata: JSON.stringify(result.metadata) }),
			},
			{},
		);
		// The write is committed at this point. A failed invalidation leaves stale reads for at most
		// CACHE_TTL; it must not turn the write into a failure for the caller.
		if (recorded) {
			try {
				await this.invalidateCache(source);
			} catch (error) {
				this.logger.warn('Discovery result written but the cache could not be invalidated', {
					id: source.id,
					error,
				});
			}
		}
		return recorded;
	}

	async create(input: CreateTrustedSourceInput): Promise<TrustedSource> {
		// Persist the parsed, migrated output, not the raw input: stored rows hold the latest version
		// with defaults filled in, so a later default change must not alter them.
		const config = migrateToLatest(trustedSourceConfigSchemaFor('admin').parse(input.config), {
			managedBy: 'admin',
		});
		const row = await this.trustedSourceRepository.insertRow(
			{
				name: input.name,
				issuer: input.issuer,
				type: config.authentication.type,
				managedBy: 'admin',
				status: 'unchecked',
				lastError: null,
				lastCheckedAt: null,
				configVersion: config.version,
				config: await this.cipher.encryptV2(config),
				metadata: null,
			},
			{},
		);
		await this.invalidateCache(row);
		return this.toRuntime(row, config);
	}

	async update(
		id: string,
		input: UpdateTrustedSourceInput,
		options?: { clearBindings: boolean },
	): Promise<void> {
		const row = await this.loadAdminRow(id, 'update');
		const current = await this.readConfig(row);
		const ssoLogin = current && holdsSsoLogin(current) ? current : undefined;
		// The SSO save finds its source by the provider's issuer, so the API cannot move it.
		if (ssoLogin && input.issuer !== undefined && input.issuer !== row.issuer) {
			throw new SsoTrustedSourceModificationError('change the issuer of');
		}
		// The API cannot write a SAML authentication, so a config update would drop the provider.
		if (current?.authentication.type === 'saml' && input.config !== undefined) {
			throw new SsoTrustedSourceModificationError('change the config of');
		}
		const changes: TrustedSourceRowChanges = {};
		if (input.name !== undefined) changes.name = input.name;
		if (input.issuer !== undefined) changes.issuer = input.issuer;
		if (input.config !== undefined) {
			let config = migrateToLatest(
				trustedSourceConfigSchemaFor(row.managedBy).parse(input.config),
				{ managedBy: row.managedBy },
			);
			// The SSO settings own these two fields: an API update replaces the rest and keeps them.
			if (ssoLogin) {
				config = {
					...config,
					surfaces: { ...config.surfaces, 'sso-login': ssoLogin.surfaces['sso-login'] ?? {} },
					login: ssoLogin.login,
				};
			}
			changes.configVersion = config.version;
			changes.config = await this.cipher.encryptV2(config);
		}
		// A new issuer or config starts from nothing: the old documents must not vouch for it, the
		// source is due again, and a discovery run that started on the old configuration loses its
		// lease, so it cannot record its result against the new one.
		if (input.issuer !== undefined || input.config !== undefined) {
			changes.metadata = null;
			changes.status = 'unchecked';
			changes.lastError = null;
			changes.discoveryClaimToken = null;
			changes.discoveryClaimedAt = null;
		}
		await this.transactionRunner.run({}, async (ctx) => {
			if (Object.keys(changes).length > 0) {
				await this.trustedSourceRepository.updateById(id, changes, ctx);
			}
			// After the row write, so a failed update does not drop bindings.
			if (options?.clearBindings) {
				await this.trustedSourceIdentityRepository.clearByTrustedSourceId(id, ctx);
			}
		});
		await this.invalidateCache(row, changes.issuer);
	}

	/**
	 * A source whose config cannot be read can still be deleted. `assertCanDelete` gets the SSO
	 * protocols whose login the source holds and can refuse before any write. Returns the id and
	 * issuer of the deleted row and those protocols, so the caller can clear their SSO settings.
	 */
	async delete(
		id: string,
		assertCanDelete?: (ssoProtocols: SsoProtocol[]) => void,
	): Promise<Pick<TrustedSource, 'id' | 'issuer'> & { ssoProtocols: SsoProtocol[] }> {
		const row = await this.loadAdminRow(id, 'delete');
		const config = await this.readConfig(row);
		const ssoProtocols = config ? ssoProtocolsHeldBy(config) : [];
		assertCanDelete?.(ssoProtocols);
		await this.trustedSourceRepository.deleteById(id, {}); // identities go with it via FK cascade
		await this.invalidateCache(row);
		return { id: row.id, issuer: row.issuer, ssoProtocols };
	}

	/**
	 * The seeder's write path to a system row. It inserts the row once and
	 * afterwards follows the issuer, because the instance base URL can change between boots. It
	 * never rewrites the config: a later change to the seeded config needs a config migration.
	 */
	async seedSystemSource(input: SeedSystemSourceInput): Promise<SeedSystemSourceOutcome> {
		const { id, name, issuer } = input;
		const existing = await this.trustedSourceRepository.findById(id, {});

		if (!existing) {
			const config = migrateToLatest(trustedSourceConfigSchemaFor('system').parse(input.config), {
				managedBy: 'system',
			});
			await this.trustedSourceRepository.insertIfAbsent(
				{
					id,
					name,
					issuer,
					type: config.authentication.type,
					managedBy: 'system',
					status: 'unchecked',
					lastError: null,
					lastCheckedAt: null,
					configVersion: config.version,
					config: await this.cipher.encryptV2(config),
					metadata: null,
				},
				{},
			);
			// `orIgnore` also drops the insert when an admin row holds the name or the issuer.
			if (!(await this.trustedSourceRepository.findById(id, {}))) return 'conflict';
			await this.invalidateCacheAfterSeed({ id, issuer });
			return 'inserted';
		}

		// Only a direct database write can put an admin row under the reserved id.
		if (existing.managedBy !== 'system') return 'conflict';
		if (existing.issuer === issuer) return 'unchanged';

		// Another seeder can move the issuer first; then the row holding it is this one.
		const holder = await this.trustedSourceRepository.findByIssuer(issuer, {});
		if (holder) return holder.id === id ? 'unchanged' : 'conflict';

		try {
			// The keys do not change, so the source stays usable. Discovery fetches the metadata for the
			// new issuer on its next run. A run that started before the move loses its lease.
			await this.trustedSourceRepository.updateById(
				id,
				{
					issuer,
					lastCheckedAt: null,
					discoveryClaimToken: null,
					discoveryClaimedAt: null,
				},
				{},
			);
		} catch (error) {
			// Another row can take the issuer between the check and the update. A conflict must not
			// stop the boot, so classify it by reading the issuer again.
			const winner = await this.trustedSourceRepository.findByIssuer(issuer, {});
			if (!winner) throw error;
			return winner.id === id ? 'unchanged' : 'conflict';
		}
		await this.invalidateCacheAfterSeed(existing, issuer);
		return 'issuer-updated';
	}

	/**
	 * Stores the SSO login of one protocol on the source for the provider's issuer. An admin source
	 * with the issuer keeps its name, identity and other surfaces, and takes only the protocol's
	 * part of the `login` block and the `sso-login` surface. Without one, the save creates a source
	 * from `input.config`. A source that held the login of the same protocol for another issuer
	 * loses it, and is deleted when it has no surface left. The login of the other protocol is
	 * never touched, so OIDC and SAML can sit side by side. Discovery data is kept.
	 *
	 * Runs in the caller's transaction and does not touch the cache: call `invalidateAfterSsoWrite`
	 * after the commit, or another reader can cache the old rows again.
	 */
	async saveSsoLogin(input: SaveSsoLoginInput, ctx: OperationContext): Promise<SsoSourceWrite> {
		const config = migrateToLatest(trustedSourceConfigSchemaFor('admin').parse(input.config), {
			managedBy: 'admin',
		});
		const protocol = ssoProtocolOf(config);

		const target = await this.trustedSourceRepository.findByIssuer(input.issuer, ctx);
		if (target?.managedBy === 'system') {
			throw new SsoTrustedSourceConflictError(
				'Cannot store the SSO settings: the issuer belongs to a built-in n8n trusted source.',
			);
		}

		// Before the insert, so a deleted holder frees the name a new source may take.
		const written = await this.removeSsoLoginExcept(protocol, target?.id, ctx, input.name);

		try {
			if (target) {
				const current = await this.readConfig(target);
				if (!current) {
					throw new SsoTrustedSourceConflictError(
						'Cannot store the SSO settings: the trusted source for this issuer cannot be read.',
					);
				}
				const merged = mergeSsoLogin(current, config, protocol);
				await this.trustedSourceRepository.updateById(
					target.id,
					{
						type: merged.authentication.type,
						configVersion: merged.version,
						config: await this.cipher.encryptV2(merged),
					},
					ctx,
				);
				written.push(target);
			} else {
				const row = await this.trustedSourceRepository.insertRow(
					{
						name: input.name,
						issuer: input.issuer,
						type: config.authentication.type,
						managedBy: 'admin',
						status: 'unchecked',
						lastError: null,
						lastCheckedAt: null,
						configVersion: config.version,
						config: await this.cipher.encryptV2(config),
						metadata: null,
					},
					ctx,
				);
				written.push(row);
			}
		} catch (error) {
			if (isUniqueConstraintError(error)) {
				throw new SsoTrustedSourceConflictError(
					`Cannot store the SSO settings: another trusted source is already named "${input.name}".`,
				);
			}
			throw error;
		}
		return { rows: written };
	}

	/**
	 * Removes the `protocol` login from every source that holds it, except `keepId`. A source left
	 * with no surface is deleted, and so is one the SSO save created (`ssoSourceName`) once it holds
	 * no login. Used by a save without an issuer (SAML without metadata).
	 */
	async removeSsoLoginExcept(
		protocol: SsoProtocol,
		keepId: string | undefined,
		ctx: OperationContext,
		ssoSourceName?: string,
	): Promise<SsoSourceWrite['rows']> {
		const written: SsoSourceWrite['rows'] = [];
		for (const holder of await this.findSsoLoginHolders(protocol, ctx)) {
			if (holder.row.id === keepId) continue;
			const remaining = withoutSsoLogin(holder.config, protocol);
			const createdBySso = holder.row.name === ssoSourceName && remaining.login === undefined;
			if (Object.keys(remaining.surfaces).length === 0 || createdBySso) {
				await this.trustedSourceRepository.deleteById(holder.row.id, ctx); // bindings cascade
			} else {
				await this.trustedSourceRepository.updateById(
					holder.row.id,
					{
						type: remaining.authentication.type,
						configVersion: remaining.version,
						config: await this.cipher.encryptV2(remaining),
					},
					ctx,
				);
			}
			written.push(holder.row);
		}
		return written;
	}

	/**
	 * The sources that hold the `protocol` login, read in the caller's transaction. Unreadable rows
	 * hold none. Uncached, so the startup copy can use it to find whether a copy is needed.
	 */
	async findSsoLoginHolders(protocol: SsoProtocol, ctx: OperationContext) {
		const holders: Array<{ row: TrustedSourceEntity; config: TrustedSourceConfigLatest }> = [];
		for (const row of await this.trustedSourceRepository.findAll(ctx)) {
			if (row.managedBy !== 'admin') continue;
			const config = await this.readConfig(row);
			if (config && holdsSsoLoginFor(config, protocol)) holders.push({ row, config });
		}
		return holders;
	}

	/** The migrated config of a row, or `undefined` when it cannot be read. */
	private async readConfig(
		row: TrustedSourceEntity,
	): Promise<TrustedSourceConfigLatest | undefined> {
		try {
			return migrateToLatest(await this.parseConfig(row), { managedBy: row.managedBy });
		} catch {
			return undefined;
		}
	}

	/** The write is committed: a cache failure leaves stale reads for at most `CACHE_TTL`. */
	async invalidateAfterSsoWrite(write: SsoSourceWrite): Promise<void> {
		for (const row of write.rows) {
			try {
				await this.invalidateCache(row);
			} catch (error) {
				this.logger.warn('SSO trusted source written but the cache could not be invalidated', {
					id: row.id,
					error,
				});
			}
		}
	}

	/** The seed row is committed, and the seeder runs at boot: a cache failure must not stop it. */
	private async invalidateCacheAfterSeed(
		row: Pick<TrustedSourceEntity, 'id' | 'issuer'>,
		newIssuer?: string,
	) {
		try {
			await this.invalidateCache(row, newIssuer);
		} catch (error) {
			this.logger.warn('System trusted source seeded but the cache could not be invalidated', {
				id: row.id,
				error,
			});
		}
	}

	/**
	 * Rewrites every row stored below the latest config version, so the database holds what reads
	 * return. Only the config changes: status, metadata and bindings stay. Reads still migrate on
	 * demand, so a row this skips stays usable. Returns the number of rows it rewrote.
	 */
	async upgradeStoredConfigs(): Promise<number> {
		const rows = await this.trustedSourceRepository.findWithConfigVersionBelow(
			LATEST_TRUSTED_SOURCE_CONFIG_VERSION,
			{},
		);
		let upgraded = 0;
		for (const row of rows) {
			let written: boolean;
			try {
				const config = migrateToLatest(await this.parseConfig(row), {
					managedBy: row.managedBy,
				});
				written = await this.trustedSourceRepository.upgradeConfig(
					row.id,
					row.configVersion,
					{ config: await this.cipher.encryptV2(config), configVersion: config.version },
					{},
				);
			} catch (error) {
				this.logger.warn('Could not upgrade the config of a trusted source', {
					id: row.id,
					reason: ensureError(error).message,
				});
				continue;
			}
			if (!written) continue;
			upgraded += 1;
			// Cached copies were migrated on read, so a stale entry still serves the same config.
			try {
				await this.invalidateCache(row);
			} catch (error) {
				this.logger.warn('Config upgraded but the cache could not be invalidated', {
					id: row.id,
					error,
				});
			}
		}
		if (upgraded > 0) {
			this.logger.info('Upgraded stored trusted source configs', {
				count: upgraded,
				version: LATEST_TRUSTED_SOURCE_CONFIG_VERSION,
			});
		}
		return upgraded;
	}

	private async loadAdminRow(id: string, action: 'update' | 'delete') {
		const row = await this.trustedSourceRepository.findById(id, {});
		if (!row) throw new NotFoundError(`Trusted source "${id}" not found`);
		if (row.managedBy === 'system') throw new SystemTrustedSourceModificationError(action);
		return row;
	}

	/** `row` is the state before the write, so `row.issuer` is the old issuer. */
	private async invalidateCache(
		row: Pick<TrustedSourceEntity, 'id' | 'issuer'>,
		newIssuer = row.issuer,
	) {
		await this.cacheService.deleteMany([
			idKey(row.id),
			issuerKey(row.issuer),
			issuerKey(newIssuer),
			ALL_KEY,
		]);
	}

	/** Any failure makes the row unusable: warn and skip it. Reads never write. */
	private async load(row: TrustedSourceEntity | null): Promise<TrustedSource | undefined> {
		if (!row) return undefined;
		try {
			const config = migrateToLatest(await this.parseConfig(row), { managedBy: row.managedBy });
			return this.toRuntime(row, config);
		} catch (error) {
			this.logger.warn('Skipping unusable trusted source', {
				id: row.id,
				reason: ensureError(error).message,
			});
			return undefined;
		}
	}

	/** The stored document, validated for the row but not migrated. Throws when it is unusable. */
	private async parseConfig(row: TrustedSourceEntity) {
		const document = jsonParse<unknown>(await this.cipher.decryptV2(row.config));
		return trustedSourceConfigSchemaFor(row.managedBy).parse(document);
	}

	private async loadAll(): Promise<TrustedSource[]> {
		const rows = await this.trustedSourceRepository.findAll({});
		const sources = await Promise.all(rows.map(async (row) => await this.load(row)));
		return sources.filter((source): source is TrustedSource => source !== undefined);
	}

	private toRuntime(row: TrustedSourceEntity, config: TrustedSourceConfigLatest): TrustedSource {
		return {
			id: row.id,
			name: row.name,
			type: row.type,
			issuer: row.issuer,
			managedBy: row.managedBy,
			status: row.status,
			lastError: row.lastError,
			lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
			firstAuthenticatedAt: row.firstAuthenticatedAt?.toISOString() ?? null,
			createdAt: row.createdAt.toISOString(),
			updatedAt: row.updatedAt.toISOString(),
			config,
			metadata: this.parseMetadata(row),
		};
	}

	/** Discovery data is advisory: an unreadable column reads as "not discovered yet". */
	private parseMetadata(row: TrustedSourceEntity): TrustedSourceMetadata | null {
		if (row.metadata === null) return null;
		const parsed = TrustedSourceMetadataSchema.safeParse(
			jsonParse<unknown>(row.metadata, { fallbackValue: null }),
		);
		if (parsed.success) return parsed.data;
		this.logger.warn('Ignoring unreadable trusted source metadata', {
			id: row.id,
			reason: parsed.error.message,
		});
		return null;
	}
}
