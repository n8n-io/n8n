import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { NotFoundError, UnexpectedError, UserError } from '@n8n/errors';
import {
	holdsSsoLogin,
	holdsSsoLoginOf,
	isSsoLoginEnabled,
	LATEST_TRUSTED_SOURCE_CONFIG_VERSION,
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	TrustedSourceStore,
	type SsoLoginProtocol,
	type SurfaceId,
	type TrustedSource,
	type TrustedSourceConfigInput,
	type TrustedSourceConfigLatest,
	type TrustedSourceMetadata,
	TrustedSourceMetadataSchema,
	type TrustedSourceStatus,
	withoutSsoLoginPart,
	withOidcLoginOf,
	withSsoLoginOf,
	withSsoLoginPartOf,
} from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { Cipher } from 'n8n-core';
import isEqual from 'lodash/isEqual';
import { jsonParse } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import type { TrustedSourceEntity } from './database/entities/trusted-source.entity';
import { TrustedSourceIdentityRepository } from './database/repositories/trusted-source-identity.repository';
import {
	TrustedSourceRepository,
	type TrustedSourceRowChanges,
} from './database/repositories/trusted-source.repository';
import { DbLock, DbLockService, isUniqueConstraintError, type OperationContext } from '@n8n/db';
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
 * the issuer takes only the `protocol` part of the `sso-login` block, and the surface.
 */
export type SaveSsoLoginInput = CreateTrustedSourceInput & { protocol: SsoLoginProtocol };

/**
 * What an SSO save or removal did to one trusted source. `created`: a new source holds the login.
 * `updated`: an existing source took the login, or its login settings changed. `login-removed`:
 * the source lost the login and keeps its other surfaces. `deleted`: the source lost the login and
 * had no surface left.
 */
export type SsoLoginSourceChange = Pick<TrustedSource, 'id' | 'issuer'> & {
	change: 'created' | 'updated' | 'login-removed' | 'deleted';
};

/** The source that holds the login after the save, and each source that the save changed. */
export type SaveSsoLoginResult = Pick<TrustedSource, 'id' | 'issuer'> & {
	changes: SsoLoginSourceChange[];
};

/**
 * As `SaveSsoLoginResult`, for a save in the caller's transaction. The cache keeps the old rows
 * until the caller calls `invalidateCache` after the commit.
 */
export type SsoLoginWrite = SaveSsoLoginResult & {
	/** Clears the cache of each row that the save wrote. It logs a failure and does not throw. */
	invalidateCache: () => Promise<void>;
};

/** A config as the database holds it: without the keys that are set to `undefined`. */
const asStored = (config: TrustedSourceConfigLatest): unknown => jsonParse(JSON.stringify(config));

const hrefOf = (url: string | undefined) => (url === undefined ? undefined : URL.parse(url)?.href);

/** Whether two URLs are the same after normalization, as discovery compares them. */
const isSameUrl = (url: string | undefined, other: string | undefined): boolean => {
	const href = hrefOf(url);
	return href !== undefined && href === hrefOf(other);
};

/**
 * Whether the OIDC save wrote the discovery of `config`: its metadata URL is the discovery
 * endpoint of the OIDC login. The trusted-sources API sets any other metadata URL.
 */
const holdsOidcLoginDiscovery = (config: TrustedSourceConfigLatest): boolean => {
	const { authentication } = config;
	return (
		authentication.type === 'oauth2' &&
		authentication.discovery.mode === 'manual' &&
		isSameUrl(authentication.discovery.metadataUrl, config['sso-login']?.oidc?.discoveryEndpoint)
	);
};

/** `authentication` without the client that triggers sign users in with. */
const withoutTriggerClient = (
	authentication: TrustedSourceConfigLatest['authentication'],
): TrustedSourceConfigLatest['authentication'] => {
	if (authentication.type !== 'oauth2') return authentication;
	const { client: _client, ...withoutClient } = authentication;
	return withoutClient;
};

export class SystemTrustedSourceModificationError extends UserError {
	constructor(action: 'update' | 'delete') {
		super(`Cannot ${action} a system-managed trusted source.`);
	}
}

/**
 * The SSO settings own the login of a source, so the API cannot move its issuer, or delete it
 * while the SSO login is on.
 */
export class SsoTrustedSourceModificationError extends UserError {
	constructor(action: 'change the issuer of' | 'delete') {
		super(
			action === 'delete'
				? 'Cannot delete a trusted source that holds an enabled SSO login. Turn off the SSO login first.'
				: 'Cannot change the issuer of a trusted source that holds the SSO login settings. Change the SSO settings first.',
		);
	}
}

/**
 * A source of the SAML type holds only the SAML login, which the SAML settings save writes, so the
 * API can only read it.
 */
export class SamlTrustedSourceModificationError extends UserError {
	constructor(action: 'update' | 'delete') {
		super(`Cannot ${action} a SAML trusted source. Change the SAML settings instead.`);
	}
}

/** The SSO save cannot use the source that holds the issuer, or cannot create one. */
export class SsoTrustedSourceConflictError extends UserError {}

// One hash tag keeps every key of this cache in one cluster slot, so the multi-key DEL in
// invalidateCache is valid on cluster-mode Redis. The `enc` segment keeps these entries apart from
// the decrypted ones that older versions cache, so a rolling deploy never mixes the two shapes.
const idKey = (id: string) => `{trusted-source}:enc:id:${id}`;
const issuerKey = (issuer: string) => `{trusted-source}:enc:issuer:${issuer}`;
const ALL_KEY = '{trusted-source}:enc:all';
// Reads are look-aside, so a read that started before a concurrent write can re-cache the old
// row after the write invalidated it. We accept that; this TTL caps the stale window at 5 minutes.
const CACHE_TTL = 5 * Time.minutes.toMilliseconds;
// Admin writes take milliseconds. A write that waits longer for the lock fails instead of hanging.
const WRITE_LOCK_TIMEOUT_MS = 10 * Time.seconds.toMilliseconds;
// A run that dies mid-discovery leaves its lease behind; the next run takes it over after this.
const DISCOVERY_LEASE_SECONDS = 60;
/** A failed source is retried soon; a healthy one is refreshed on a slow cadence. */
export const ERROR_RETRY_SECONDS = 5 * Time.minutes.toSeconds;
// ponytail: 1 h staleness ceiling after key rotation.
export const HEALTHY_REFRESH_SECONDS = 1 * Time.hours.toSeconds;

/**
 * A source as the shared cache holds it. The cache can be Redis, which stores plain JSON, and the
 * config holds client secrets, so it stays encrypted there. Each read decrypts it.
 */
type CachedTrustedSource = Omit<TrustedSource, 'config'> & { encryptedConfig: string };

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
		private readonly dbLockService: DbLockService,
	) {
		super();
	}

	async getById(id: string): Promise<TrustedSource | undefined> {
		const cached = await this.cacheService.get<CachedTrustedSource>(idKey(id), {
			ttl: CACHE_TTL,
			refreshFn: async () =>
				await this.cacheable(await this.trustedSourceRepository.findById(id, {})),
		});
		return cached && (await this.fromCache(cached));
	}

	async getByIssuer(issuer: string): Promise<TrustedSource | undefined> {
		const cached = await this.cacheService.get<CachedTrustedSource>(issuerKey(issuer), {
			ttl: CACHE_TTL,
			refreshFn: async () =>
				await this.cacheable(await this.trustedSourceRepository.findByIssuer(issuer, {})),
		});
		return cached && (await this.fromCache(cached));
	}

	async listAll(): Promise<TrustedSource[]> {
		const cached =
			(await this.cacheService.get<CachedTrustedSource[]>(ALL_KEY, {
				ttl: CACHE_TTL,
				refreshFn: async () => {
					const rows = await this.trustedSourceRepository.findAll({});
					const entries = await Promise.all(rows.map(async (row) => await this.cacheable(row)));
					return entries.filter((entry): entry is CachedTrustedSource => entry !== undefined);
				},
			})) ?? [];
		const sources = await Promise.all(cached.map(async (entry) => await this.fromCache(entry)));
		return sources.filter((source): source is TrustedSource => source !== undefined);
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
		// Under the lock, so an SSO save for the same issuer sees this row and merges into it.
		const row = await this.withWriteLock(
			async (ctx) => await this.insertAdminRow(input, config, ctx),
		);
		await this.invalidateCache(row);
		return this.toRuntime(row, config);
	}

	/** A new admin source starts unchecked, so discovery runs for it before the pipeline uses it. */
	private async insertAdminRow(
		{ name, issuer }: Pick<CreateTrustedSourceInput, 'name' | 'issuer'>,
		config: TrustedSourceConfigLatest,
		ctx: OperationContext,
	): Promise<TrustedSourceEntity> {
		return await this.trustedSourceRepository.insertRow(
			{
				name,
				issuer,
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
	}

	async update(
		id: string,
		input: UpdateTrustedSourceInput,
		options?: { clearBindings: boolean },
	): Promise<void> {
		// Reads under the lock: an SSO save in between would otherwise get its login part overwritten.
		const { row, changes } = await this.withWriteLock(async (ctx) => {
			const row = await this.loadAdminRow(id, 'update', ctx);
			if (row.type === 'saml') throw new SamlTrustedSourceModificationError('update');
			const current = await this.readConfig(row);
			const ssoLoginOwner = current && holdsSsoLogin(current) ? current : undefined;
			// The SSO save finds its source by the provider's issuer, so the API cannot move it.
			if (ssoLoginOwner && input.issuer !== undefined && input.issuer !== row.issuer) {
				throw new SsoTrustedSourceModificationError('change the issuer of');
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
				if (ssoLoginOwner) config = withSsoLoginOf(config, ssoLoginOwner);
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
			if (Object.keys(changes).length > 0) {
				await this.trustedSourceRepository.updateById(id, changes, ctx);
			}
			// After the row write, so a failed update does not drop bindings.
			if (options?.clearBindings) {
				await this.trustedSourceIdentityRepository.clearByTrustedSourceId(id, ctx);
			}
			return { row, changes };
		});
		await this.invalidateCache(row, changes.issuer);
	}

	/**
	 * A source whose config cannot be read can still be deleted. A source that holds an enabled SSO
	 * login cannot: users would lose their sign-in. A source of the SAML type cannot either: the
	 * SAML settings own all of it. Returns the id and issuer of the deleted row.
	 */
	async delete(id: string): Promise<Pick<TrustedSource, 'id' | 'issuer'>> {
		// Checks under the lock: an SSO save in between could turn the login on before the delete.
		const row = await this.withWriteLock(async (ctx) => {
			const row = await this.loadAdminRow(id, 'delete', ctx);
			if (row.type === 'saml') throw new SamlTrustedSourceModificationError('delete');
			const config = await this.readConfig(row);
			if (config && isSsoLoginEnabled(config)) {
				throw new SsoTrustedSourceModificationError('delete');
			}
			await this.trustedSourceRepository.deleteById(id, ctx); // identities go with it via FK cascade
			return row;
		});
		await this.invalidateCache(row);
		return { id: row.id, issuer: row.issuer };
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
	 * with the issuer keeps its name, authentication, identity, other surfaces and the logins of
	 * other protocols, and takes only the `protocol` part and the `sso-login` surface. The OIDC save
	 * also writes the trigger surface settings and the client of `input.config`, but only where the
	 * source has none or has the ones that its OIDC login gave. Without a source, the save creates
	 * one from `input.config`. A source that held the login of this protocol for another issuer
	 * loses that part, and is deleted when it has no surface left. Discovery data is kept: the login
	 * settings do not change which keys verify.
	 *
	 * A source that the SAML save created has the `saml` authentication, which verifies no token.
	 * The save of another protocol for the same issuer gives the source its own authentication, and
	 * discovery starts for it.
	 *
	 * The OIDC save writes an https discovery endpoint as the metadata URL too. When the metadata
	 * URL of the source is the endpoint of its OIDC login, the earlier save wrote it, so the save
	 * writes its own discovery. A metadata URL that the API set stays.
	 *
	 * Runs under the write lock in a transaction of its own, and clears the cache after the commit.
	 * Returns the id and issuer of the source that holds the login now, and the change to each
	 * source that the save wrote. A save that leaves the source as it is writes nothing.
	 */
	async saveSsoLogin(input: SaveSsoLoginInput): Promise<SaveSsoLoginResult> {
		const config = this.ssoLoginConfig(input);
		// Under the lock, so a concurrent save or API write cannot work from the rows read here.
		const { holder, changes } = await this.withWriteLock(
			async (ctx) => await this.writeSsoLogin(input, config, ctx),
		);
		await this.invalidateAfterSsoWrite(changes);
		return { id: holder.id, issuer: holder.issuer, changes };
	}

	/**
	 * As `saveSsoLogin`, but in the transaction of `ctx`, so that the caller can write its own rows
	 * in the same transaction. It takes the write lock in that transaction. Call it before the other
	 * writes of the transaction: then every writer takes the locks in the same order, and no
	 * deadlock can occur. After the commit, call `invalidateCache` of the result.
	 */
	async saveSsoLoginInTransaction(
		input: SaveSsoLoginInput,
		ctx: OperationContext,
	): Promise<SsoLoginWrite> {
		const config = this.ssoLoginConfig(input);
		// The lock stays until the transaction of `ctx` ends, so the other writes wait for the commit.
		await this.dbLockService.lockInTransaction(DbLock.TRUSTED_SOURCE_WRITE, ctx, {
			timeoutMs: WRITE_LOCK_TIMEOUT_MS,
		});
		const { holder, changes } = await this.writeSsoLogin(input, config, ctx);
		return {
			id: holder.id,
			issuer: holder.issuer,
			changes,
			invalidateCache: async () => await this.invalidateAfterSsoWrite(changes),
		};
	}

	/** The config to store for the save. Throws when it holds no login of `input.protocol`. */
	private ssoLoginConfig({ protocol, config: document }: SaveSsoLoginInput) {
		const config = migrateToLatest(trustedSourceConfigSchemaFor('admin').parse(document), {
			managedBy: 'admin',
		});
		if (!holdsSsoLoginOf(config, protocol)) {
			throw new UnexpectedError(`The SSO save has no '${protocol}' login settings`);
		}
		return config;
	}

	private async writeSsoLogin(
		input: SaveSsoLoginInput,
		config: TrustedSourceConfigLatest,
		ctx: OperationContext,
	): Promise<{
		holder: Pick<TrustedSourceEntity, 'id' | 'issuer'>;
		changes: SsoLoginSourceChange[];
	}> {
		const { protocol } = input;

		const target = await this.trustedSourceRepository.findByIssuer(input.issuer, ctx);
		if (target?.managedBy === 'system') {
			throw new SsoTrustedSourceConflictError(
				'Cannot store the SSO settings: the issuer belongs to a built-in n8n trusted source.',
			);
		}

		// Before the insert, so a deleted holder frees the name a new source may take.
		const changes = await this.removeSsoLoginFromHolders(protocol, target?.id, ctx);

		let name = input.name;
		try {
			if (target) {
				const current = await this.readConfig(target);
				if (!current) {
					throw new SsoTrustedSourceConflictError(
						'Cannot store the SSO settings: the trusted source for this issuer cannot be read.',
					);
				}
				const leavesSaml =
					current.authentication.type === 'saml' && config.authentication.type !== 'saml';
				// A SAML source takes the authentication of the save without the trigger client. The OIDC
				// login then writes the client as on any other source, and records that it wrote it.
				const base = leavesSaml
					? { ...current, authentication: withoutTriggerClient(config.authentication) }
					: current;
				// The OIDC login decides which trigger settings it gave before it is replaced.
				let merged =
					protocol === 'oidc'
						? withOidcLoginOf(base, config)
						: withSsoLoginPartOf(base, config, protocol);
				const rowChanges: TrustedSourceRowChanges = {};
				if (leavesSaml) {
					rowChanges.type = config.authentication.type;
					// As after an API update of the config: the source is due for its first discovery.
					rowChanges.metadata = null;
					rowChanges.status = 'unchecked';
					rowChanges.lastError = null;
					rowChanges.discoveryClaimToken = null;
					rowChanges.discoveryClaimedAt = null;
				} else if (
					protocol === 'oidc' &&
					merged.authentication.type === 'oauth2' &&
					config.authentication.type === 'oauth2' &&
					holdsOidcLoginDiscovery(current)
				) {
					// The discovery follows the new endpoint, so discovery does not fetch the old URL.
					merged = {
						...merged,
						authentication: {
							...merged.authentication,
							discovery: config.authentication.discovery,
						},
					};
				}
				// A save of the same settings leaves the source as it is, so it writes and reports nothing.
				if (!isEqual(asStored(merged), asStored(current))) {
					rowChanges.configVersion = merged.version;
					rowChanges.config = await this.cipher.encryptV2(merged);
					await this.trustedSourceRepository.updateById(target.id, rowChanges, ctx);
					changes.push({ id: target.id, issuer: target.issuer, change: 'updated' });
				}
				return { holder: target, changes };
			}
			name = await this.freeNameFor(input.name, ctx);
			const created = await this.insertAdminRow({ name, issuer: input.issuer }, config, ctx);
			changes.push({ id: created.id, issuer: created.issuer, change: 'created' });
			return { holder: created, changes };
		} catch (error) {
			// A concurrent SSO save can take the issuer first, so the clash is not always the name.
			if (isUniqueConstraintError(error)) {
				throw new SsoTrustedSourceConflictError(
					`Cannot store the SSO settings: another trusted source already has the name "${name}" or this issuer.`,
				);
			}
			throw error;
		}
	}

	/**
	 * `name`, or `name` with the first free number. A source that held the login before can keep
	 * the name: it stays when it has other surfaces or the login of another protocol.
	 */
	private async freeNameFor(name: string, ctx: OperationContext): Promise<string> {
		if (!(await this.trustedSourceRepository.existsByName(name, ctx))) return name;
		// Each number that is not free is one source row, so the search ends.
		for (let suffix = 2; ; suffix++) {
			const numbered = `${name} ${suffix}`;
			if (!(await this.trustedSourceRepository.existsByName(numbered, ctx))) return numbered;
		}
	}

	/**
	 * Removes the SSO login of `protocol` from every source, as a save with no provider does. A
	 * source with no surface left is deleted. Runs under the write lock in a transaction of its own,
	 * and clears the cache after the commit. Returns the change to each source it wrote.
	 */
	async removeSsoLogin(protocol: SsoLoginProtocol): Promise<SsoLoginSourceChange[]> {
		return (await this.removeSsoLoginIf(protocol, async () => true)) ?? [];
	}

	/**
	 * As `removeSsoLogin`, but first calls `stillApplies` under the write lock, in the transaction
	 * of the write. When it gives `false`, nothing is written and the result is `undefined`. An SSO
	 * save takes the same lock before it writes its settings, so `stillApplies` sees each save that
	 * committed before this write, also a save on another main.
	 */
	async removeSsoLoginIf(
		protocol: SsoLoginProtocol,
		stillApplies: (ctx: OperationContext) => Promise<boolean>,
	): Promise<SsoLoginSourceChange[] | undefined> {
		// Under the lock, so a concurrent save or API write cannot work from the rows read here.
		const changes = await this.withWriteLock(async (ctx) =>
			(await stillApplies(ctx))
				? await this.removeSsoLoginFromHolders(protocol, undefined, ctx)
				: undefined,
		);
		if (changes) await this.invalidateAfterSsoWrite(changes);
		return changes;
	}

	/**
	 * The source that holds the SSO login of `protocol`, as the database has it now. Not cached: a
	 * login must see the save of another instance at once. An SSO save leaves one holder. With
	 * more than one, no source can say which provider the login trusts, so the answer is none.
	 * The status is not part of the answer: discovery does not check what the login reads.
	 */
	async findSsoLoginSource(protocol: SsoLoginProtocol): Promise<TrustedSource | undefined> {
		const holders = await this.findSsoLoginHolders(protocol, {});
		if (holders.length !== 1) return undefined;
		const [{ row, config }] = holders;
		return this.toRuntime(row, config);
	}

	/** Removes the `protocol` part from every holder except `keepId`. Returns the change to each. */
	private async removeSsoLoginFromHolders(
		protocol: SsoLoginProtocol,
		keepId: string | undefined,
		ctx: OperationContext,
	): Promise<SsoLoginSourceChange[]> {
		const changes: SsoLoginSourceChange[] = [];
		for (const { row, config } of await this.findSsoLoginHolders(protocol, ctx)) {
			if (row.id === keepId) continue;
			const remaining = withoutSsoLoginPart(config, protocol);
			if (Object.keys(remaining.surfaces).length === 0) {
				await this.trustedSourceRepository.deleteById(row.id, ctx); // bindings cascade
				changes.push({ id: row.id, issuer: row.issuer, change: 'deleted' });
			} else {
				await this.trustedSourceRepository.updateById(
					row.id,
					{ configVersion: remaining.version, config: await this.cipher.encryptV2(remaining) },
					ctx,
				);
				changes.push({ id: row.id, issuer: row.issuer, change: 'login-removed' });
			}
		}
		return changes;
	}

	/** Uncached: the admin source that holds the login of `protocol` now, or `undefined`. */
	async findSsoLoginHolder(protocol: SsoLoginProtocol): Promise<TrustedSource | undefined> {
		const [holder] = await this.findSsoLoginHolders(protocol, {});
		return holder && this.toRuntime(holder.row, holder.config);
	}

	/**
	 * Sets the source to `error` with `reason`. A discovery run in flight loses its lease, so it
	 * cannot record over the error. The next due discovery run sets the status again.
	 */
	async markError(source: Pick<TrustedSource, 'id' | 'issuer'>, reason: string): Promise<void> {
		await this.trustedSourceRepository.markError(source.id, reason, {});
		try {
			await this.invalidateCache(source);
		} catch (error) {
			this.logger.warn('Trusted source marked as failed but the cache could not be invalidated', {
				id: source.id,
				error,
			});
		}
	}

	/** The admin sources that hold the login of `protocol`. Unreadable rows hold none. */
	private async findSsoLoginHolders(protocol: SsoLoginProtocol, ctx: OperationContext) {
		const holders: Array<{ row: TrustedSourceEntity; config: TrustedSourceConfigLatest }> = [];
		for (const row of await this.trustedSourceRepository.findAll(ctx)) {
			if (row.managedBy !== 'admin') continue;
			const config = await this.readConfig(row);
			if (config && holdsSsoLoginOf(config, protocol)) holders.push({ row, config });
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
	private async invalidateAfterSsoWrite(
		rows: Array<Pick<TrustedSourceEntity, 'id' | 'issuer'>>,
	): Promise<void> {
		for (const row of rows) {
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

	/**
	 * Runs an admin write in a transaction that holds the trusted source write lock, so each write
	 * reads the rows that the write before it committed.
	 */
	private async withWriteLock<T>(fn: (ctx: OperationContext) => Promise<T>): Promise<T> {
		return await this.dbLockService.withLockContext(DbLock.TRUSTED_SOURCE_WRITE, fn, {
			timeoutMs: WRITE_LOCK_TIMEOUT_MS,
		});
	}

	private async loadAdminRow(id: string, action: 'update' | 'delete', ctx: OperationContext) {
		const row = await this.trustedSourceRepository.findById(id, ctx);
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

	private async load(row: TrustedSourceEntity | null): Promise<TrustedSource | undefined> {
		return row ? await this.fromCache(this.toCached(row)) : undefined;
	}

	/** Any failure makes the source unusable: warn and skip it. Reads never write. */
	private async fromCache({
		encryptedConfig,
		...source
	}: CachedTrustedSource): Promise<TrustedSource | undefined> {
		try {
			const stored = await this.parseConfig({
				managedBy: source.managedBy,
				config: encryptedConfig,
			});
			return { ...source, config: migrateToLatest(stored, { managedBy: source.managedBy }) };
		} catch (error) {
			this.logger.warn('Skipping unusable trusted source', {
				id: source.id,
				reason: ensureError(error).message,
			});
			return undefined;
		}
	}

	/** The stored document, validated for the row but not migrated. Throws when it is unusable. */
	private async parseConfig(row: Pick<TrustedSourceEntity, 'managedBy' | 'config'>) {
		const document = jsonParse<unknown>(await this.cipher.decryptV2(row.config));
		return trustedSourceConfigSchemaFor(row.managedBy).parse(document);
	}

	/** `undefined` for an unusable row, so the cache never holds it and it warns once per refresh. */
	private async cacheable(
		row: TrustedSourceEntity | null,
	): Promise<CachedTrustedSource | undefined> {
		return row && (await this.load(row)) ? this.toCached(row) : undefined;
	}

	private toCached(row: TrustedSourceEntity): CachedTrustedSource {
		return { ...this.describe(row), encryptedConfig: row.config };
	}

	private toRuntime(row: TrustedSourceEntity, config: TrustedSourceConfigLatest): TrustedSource {
		return { ...this.describe(row), config };
	}

	/** Every field of the runtime shape except the config. */
	private describe(row: TrustedSourceEntity): Omit<TrustedSource, 'config'> {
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
