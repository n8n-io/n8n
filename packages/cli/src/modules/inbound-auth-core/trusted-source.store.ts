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
	withSsoLoginOf,
	withSsoLoginPartOf,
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
 * the issuer takes only the `protocol` part of the `sso-login` block, and the surface.
 */
export type SaveSsoLoginInput = CreateTrustedSourceInput & { protocol: SsoLoginProtocol };
/** The rows an SSO save wrote: their cache keys are invalidated once the transaction commits. */
export type SsoSourceWrite = { rows: Array<Pick<TrustedSourceEntity, 'id' | 'issuer'>> };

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
// invalidateCache is valid on cluster-mode Redis.
const idKey = (id: string) => `{trusted-source}:id:${id}`;
const issuerKey = (issuer: string) => `{trusted-source}:issuer:${issuer}`;
const ALL_KEY = '{trusted-source}:all';
// Reads are look-aside, so a read that started before a concurrent write can re-cache the old
// row after the write invalidated it. We accept that; this TTL caps the stale window at 5 minutes.
const CACHE_TTL = 5 * Time.minutes.toMilliseconds;
// A run that dies mid-discovery leaves its lease behind; the next run takes it over after this.
const DISCOVERY_LEASE_SECONDS = 60;
// The numbers a source name can take when another source has the name the SSO save gives.
const LAST_NAME_NUMBER = 20;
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
		const row = await this.insertAdminRow(input, config, {});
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
		const row = await this.loadAdminRow(id, 'update');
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
	 * A source whose config cannot be read can still be deleted. A source that holds an enabled SSO
	 * login cannot: users would lose their sign-in. A source of the SAML type cannot either: the
	 * SAML settings own all of it. Returns the id and issuer of the deleted row.
	 */
	async delete(id: string): Promise<Pick<TrustedSource, 'id' | 'issuer'>> {
		const row = await this.loadAdminRow(id, 'delete');
		if (row.type === 'saml') throw new SamlTrustedSourceModificationError('delete');
		const config = await this.readConfig(row);
		if (config && isSsoLoginEnabled(config)) throw new SsoTrustedSourceModificationError('delete');
		await this.trustedSourceRepository.deleteById(id, {}); // identities go with it via FK cascade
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
	 * other protocols, and takes only the `protocol` part and the `sso-login` surface. Without one,
	 * the save creates a source from `input.config`. A source that held the login of this protocol
	 * for another issuer loses that part, and is deleted when it has no surface left. Discovery data
	 * is kept: the login settings do not change which keys verify.
	 *
	 * A source that the SAML save created has the `saml` authentication, which verifies no token.
	 * The save of another protocol for the same issuer gives the source its own authentication, and
	 * discovery starts for it.
	 *
	 * Runs in the caller's transaction and does not touch the cache: call `invalidateAfterSsoWrite`
	 * after the commit, or another reader can cache the old rows again.
	 */
	async saveSsoLogin(input: SaveSsoLoginInput, ctx: OperationContext): Promise<SsoSourceWrite> {
		const { protocol } = input;
		const config = migrateToLatest(trustedSourceConfigSchemaFor('admin').parse(input.config), {
			managedBy: 'admin',
		});
		if (!holdsSsoLoginOf(config, protocol)) {
			throw new UnexpectedError(`The SSO save has no '${protocol}' login settings`);
		}
		const written: SsoSourceWrite['rows'] = [];

		const target = await this.trustedSourceRepository.findByIssuer(input.issuer, ctx);
		if (target?.managedBy === 'system') {
			throw new SsoTrustedSourceConflictError(
				'Cannot store the SSO settings: the issuer belongs to a built-in n8n trusted source.',
			);
		}

		// Before the insert, so a deleted holder frees the name a new source may take.
		written.push(...(await this.removeSsoLoginFromHolders(protocol, target?.id, ctx)));

		let name = input.name;
		try {
			if (target) {
				const current = await this.readConfig(target);
				if (!current) {
					throw new SsoTrustedSourceConflictError(
						'Cannot store the SSO settings: the trusted source for this issuer cannot be read.',
					);
				}
				let merged = withSsoLoginPartOf(current, config, protocol);
				const changes: TrustedSourceRowChanges = {};
				if (current.authentication.type === 'saml' && config.authentication.type !== 'saml') {
					merged = { ...merged, authentication: config.authentication };
					changes.type = config.authentication.type;
					// As after an API update of the config: the source is due for its first discovery.
					changes.metadata = null;
					changes.status = 'unchecked';
					changes.lastError = null;
					changes.discoveryClaimToken = null;
					changes.discoveryClaimedAt = null;
				}
				changes.configVersion = merged.version;
				changes.config = await this.cipher.encryptV2(merged);
				await this.trustedSourceRepository.updateById(target.id, changes, ctx);
				written.push(target);
			} else {
				name = await this.freeNameFor(input.name, ctx);
				written.push(await this.insertAdminRow({ name, issuer: input.issuer }, config, ctx));
			}
		} catch (error) {
			// A concurrent SSO save can take the issuer first, so the clash is not always the name.
			if (isUniqueConstraintError(error)) {
				throw new SsoTrustedSourceConflictError(
					`Cannot store the SSO settings: another trusted source already has the name "${name}" or this issuer.`,
				);
			}
			throw error;
		}
		return { rows: written };
	}

	/**
	 * `name`, or `name` with the first free number. A source that held the login before can keep
	 * the name: it stays when it has other surfaces or the login of another protocol.
	 */
	private async freeNameFor(name: string, ctx: OperationContext): Promise<string> {
		if (!(await this.trustedSourceRepository.existsByName(name, ctx))) return name;
		for (let suffix = 2; suffix <= LAST_NAME_NUMBER; suffix++) {
			const numbered = `${name} ${suffix}`;
			if (!(await this.trustedSourceRepository.existsByName(numbered, ctx))) return numbered;
		}
		// No free number: the insert fails on the name, and the caller reports the clash.
		return name;
	}

	/**
	 * Removes the SSO login of `protocol` from every source, as a save with no provider does. A
	 * source with no surface left is deleted. Runs in the caller's transaction: call
	 * `invalidateAfterSsoWrite` after the commit.
	 */
	async removeSsoLogin(protocol: SsoLoginProtocol, ctx: OperationContext): Promise<SsoSourceWrite> {
		return { rows: await this.removeSsoLoginFromHolders(protocol, undefined, ctx) };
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

	/** Removes the `protocol` part from every holder except `keepId`. Returns the rows it wrote. */
	private async removeSsoLoginFromHolders(
		protocol: SsoLoginProtocol,
		keepId: string | undefined,
		ctx: OperationContext,
	): Promise<SsoSourceWrite['rows']> {
		const written: SsoSourceWrite['rows'] = [];
		for (const holder of await this.findSsoLoginHolders(protocol, ctx)) {
			if (holder.row.id === keepId) continue;
			const remaining = withoutSsoLoginPart(holder.config, protocol);
			if (Object.keys(remaining.surfaces).length === 0) {
				await this.trustedSourceRepository.deleteById(holder.row.id, ctx); // bindings cascade
			} else {
				await this.trustedSourceRepository.updateById(
					holder.row.id,
					{ configVersion: remaining.version, config: await this.cipher.encryptV2(remaining) },
					ctx,
				);
			}
			written.push(holder.row);
		}
		return written;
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
