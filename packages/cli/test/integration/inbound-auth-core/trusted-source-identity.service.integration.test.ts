import { BLOCK_ACCESS_ASSIGNMENT } from '@n8n/api-types';
import { LicenseState, Logger } from '@n8n/backend-common';
import { CacheService, EventService } from '@n8n/backend-services';
import { RoleMappingProxyService } from '@n8n/backend-services/auth';
import { createTeamProject, linkUserToProject, testDb, testModules } from '@n8n/backend-test-utils';
import {
	PersonRepository,
	Project,
	ProjectRelation,
	ProjectRelationRepository,
	ProjectRepository,
	ServiceAccount,
	ServiceAccountDetails,
	ServiceAccountRepository,
	UserRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import {
	ClaimMappingSchema,
	trustedSourceConfigSchemaFor,
	type ManagedBy,
	type Result,
	type RoleMappingRule,
	type TrustedSource,
	type TrustedSourceIdentity,
	type Verified,
} from '@n8n/inbound-auth';
import type { ResourceGrant, SecurityContext } from '@n8n/permissions';
import { DataSource, QueryFailedError, type Repository } from '@n8n/typeorm';
import { Cipher } from 'n8n-core';
import { randomUUID } from 'node:crypto';

import { TrustedSourceIdentityEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source-identity.entity';
import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { TrustedSourceIdentityRepository } from '@/modules/inbound-auth-core/database/repositories/trusted-source-identity.repository';
import { TrustedSourceIdentityService } from '@/modules/inbound-auth-core/identity/trusted-source-identity.service';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import { OAuthClient } from '@/modules/oauth-server/database/entities/oauth-client.entity';
import { ProvisioningRoleMappingProvider } from '@/modules/provisioning.ee/role-mapping-provider.ee';
import { RoleResolverService } from '@/modules/provisioning.ee/role-resolver.service.ee';
import { UserService } from '@/services/user.service';

import { createCustomRoleWithScopeSlugs } from '../shared/db/roles';
import { createAdmin, createMember, createOwner, createUser } from '../shared/db/users';
import { LicenseMocker } from '../shared/license';

const RESOURCE = 'https://n8n.example/mcp';

let cipher: Cipher;
let cacheService: CacheService;
let rows: Repository<TrustedSourceEntity>;
let bindings: Repository<TrustedSourceIdentityEntity>;
let users: UserRepository;
let people: PersonRepository;
let service: TrustedSourceIdentityService;
let emit: ReturnType<typeof spyOnEmit>;

const spyOnEmit = () => vi.spyOn(Container.get(EventService), 'emit');

let seeded = 0;

async function seedSource(
	identity: Partial<TrustedSourceIdentity> = {},
	managedBy: ManagedBy = 'admin',
	version: 1 | 2 = 2,
): Promise<TrustedSource> {
	seeded += 1;
	const config = trustedSourceConfigSchemaFor(managedBy).parse({
		version,
		authentication: {
			type: 'oauth2',
			...(managedBy === 'system' && { keys: { kind: 'local-keystore' } }),
		},
		surfaces: { 'instance-mcp': {} },
		identity:
			version === 1
				? { ...identity, provision: { human: identity.provision?.person ?? 'off' } }
				: identity,
	});
	const row = await rows.save(
		rows.create({
			name: `source-${seeded}`,
			type: 'oauth2',
			issuer: `https://issuer-${seeded}.example`,
			managedBy,
			status: 'healthy',
			lastError: null,
			lastCheckedAt: new Date(),
			configVersion: version,
			config: await cipher.encryptV2(config),
			metadata: null,
			discoveryClaimToken: null,
			discoveryClaimedAt: null,
		}),
	);
	const source = await Container.get(TrustedSourceDbStore).getById(row.id);
	if (!source) throw new Error(`source ${row.id} did not load`);
	return source;
}

const verified = (
	source: TrustedSource,
	claims: Record<string, unknown>,
	grant?: ResourceGrant,
): Verified => ({
	surface: 'instance-mcp',
	resource: { url: RESOURCE, acceptedAudiences: [RESOURCE] },
	...(grant !== undefined && { grant }),
	request: { method: 'POST', url: '/mcp', ip: '203.0.113.7' },
	receivedAt: new Date(),
	credentialKind: 'bearer',
	source,
	claims,
	expiresAt: new Date(Date.now() + 3600_000),
});

async function bind(
	source: TrustedSource,
	subject: string,
	userId: string,
	overrides: Partial<
		Pick<TrustedSourceIdentityEntity, 'status' | 'provenance' | 'lastSeenAt'>
	> = {},
) {
	return await bindings.save(
		bindings.create({
			sourceId: source.id,
			subject,
			userId,
			provenance: 'admin',
			status: 'active',
			lastSeenAt: null,
			...overrides,
		}),
	);
}

const readBinding = async (source: TrustedSource, subject: string) =>
	await bindings.findOneByOrFail({ sourceId: source.id, subject });

function expectOk(result: Result<SecurityContext>): SecurityContext {
	if (!result.ok) throw new Error(`expected ok, got reject '${result.reason}'`);
	return result.value;
}

const rejectReason = (result: Result<SecurityContext>) => (result.ok ? 'ok' : result.reason);

/** Whole seconds: SQLite stores the column without sub-second precision. */
const secondsAgo = (seconds: number) => new Date(Math.floor(Date.now() / 1000 - seconds) * 1000);

beforeAll(async () => {
	// The OAuth server holds the clients of service accounts: a provisioned account must have none.
	await testModules.loadModules(['inbound-auth-core', 'oauth-server']);
	await testDb.init();
	// The provisioning module registers this on init; the test loads only inbound-auth-core.
	Container.get(RoleMappingProxyService).registerProvider(
		Container.get(ProvisioningRoleMappingProvider),
	);

	// Role licensing reads the license state, which only boot installs.
	const license = new LicenseMocker();
	license.mockLicenseState(Container.get(LicenseState));
	license.enable('feat:advancedPermissions');
	// Without it, a custom role is refused for its license and not for its scopes.
	license.enable('feat:customRoles');

	cipher = Container.get(Cipher);
	cacheService = Container.get(CacheService);
	await cacheService.init();
	rows = Container.get(DataSource).getRepository(TrustedSourceEntity);
	bindings = Container.get(DataSource).getRepository(TrustedSourceIdentityEntity);
	users = Container.get(UserRepository);
	people = Container.get(PersonRepository);
	service = Container.get(TrustedSourceIdentityService);
});

beforeEach(async () => {
	await testDb.truncate(['TrustedSourceIdentityEntity', 'TrustedSourceEntity', 'User']);
	await cacheService.reset();
	emit = spyOnEmit();
});

afterEach(() => {
	vi.restoreAllMocks();
});

afterAll(async () => {
	await testDb.terminate();
});

describe('TrustedSourceIdentityService (integration)', () => {
	describe('binding mode', () => {
		it('resolves an active binding to a security context without the credential', async () => {
			const source = await seedSource();
			const member = await createMember();
			await bind(source, 'alice', member.id);
			const grant: ResourceGrant = { audiences: [RESOURCE] };
			const input = verified(
				source,
				{ sub: 'alice', client_id: 'cli', scope: 'read write', acr: 'urn:mfa' },
				grant,
			);

			const context = expectOk(await service.identify(input));

			expect(context).toMatchObject({
				subject: { id: member.id, type: 'person' },
				authMethod: 'oauth-access-token',
				subjectClaim: { sourceId: source.id, issuer: source.issuer, subject: 'alice' },
				clientId: 'cli',
				tokenScopes: ['read', 'write'],
				resource: input.resource,
				grant,
				assurance: { acr: 'urn:mfa' },
			});
			// Key checks, not substring checks: role descriptions and scope slugs contain these words.
			for (const key of [
				'actor',
				'actorClaim',
				'subIdentityId',
				'credential',
				'request',
				'claims',
			]) {
				expect(context).not.toHaveProperty(key);
			}
		});

		it.each(['suspended', 'revoked'] as const)(
			'rejects a %s binding before it reads the user and leaves lastSeenAt unchanged',
			async (status) => {
				const source = await seedSource();
				const member = await createMember();
				const lastSeenAt = secondsAgo(7 * 86400);
				await bind(source, 'alice', member.id, { status, lastSeenAt });

				const result = await service.identify(verified(source, { sub: 'alice' }));

				expect(rejectReason(result)).toBe('binding-inactive');
				expect((await readBinding(source, 'alice')).lastSeenAt?.getTime()).toBe(
					lastSeenAt.getTime(),
				);
			},
		);

		it('reports the binding status before the user status', async () => {
			const source = await seedSource();
			const disabled = await createUser({ disabled: true });
			await bind(source, 'alice', disabled.id, { status: 'suspended' });

			const result = await service.identify(verified(source, { sub: 'alice' }));

			expect(rejectReason(result)).toBe('binding-inactive');
		});

		it('rejects a binding to a disabled user', async () => {
			const source = await seedSource();
			const disabled = await createUser({ disabled: true });
			await bind(source, 'alice', disabled.id);

			const result = await service.identify(verified(source, { sub: 'alice' }));

			expect(rejectReason(result)).toBe('user-disabled');
		});

		it.each([
			['null', null],
			['older than one day', secondsAgo(2 * 86400)],
		])('stamps lastSeenAt on resolve when it is %s', async (_label, lastSeenAt) => {
			const source = await seedSource();
			const member = await createMember();
			await bind(source, 'alice', member.id, { lastSeenAt });

			expectOk(await service.identify(verified(source, { sub: 'alice' })));

			const stamped = (await readBinding(source, 'alice')).lastSeenAt;
			expect(stamped).not.toBeNull();
			expect(Math.abs(Date.now() - (stamped?.getTime() ?? 0))).toBeLessThan(5000);
		});

		it('leaves lastSeenAt unchanged when it was stamped today', async () => {
			const source = await seedSource();
			const member = await createMember();
			const lastSeenAt = secondsAgo(3600);
			await bind(source, 'alice', member.id, { lastSeenAt });

			expectOk(await service.identify(verified(source, { sub: 'alice' })));

			expect((await readBinding(source, 'alice')).lastSeenAt?.getTime()).toBe(lastSeenAt.getTime());
		});

		it('resolves two subjects bound to the same user to that user', async () => {
			const source = await seedSource();
			const member = await createMember();
			await bind(source, 'alice', member.id);
			await bind(source, 'alice-2', member.id);

			const first = expectOk(await service.identify(verified(source, { sub: 'alice' })));
			const second = expectOk(await service.identify(verified(source, { sub: 'alice-2' })));

			expect(first.subject.id).toBe(member.id);
			expect(second.subject.id).toBe(member.id);
			expect(first.subjectClaim?.subject).toBe('alice');
			expect(second.subjectClaim?.subject).toBe('alice-2');
		});

		it('refuses a subject without a binding or an email and writes no row', async () => {
			const source = await seedSource();
			await createMember();

			const result = await service.identify(verified(source, { sub: 'alice' }));

			// Without an email there is nothing to link, so the request ends at provisioning.
			expect(rejectReason(result)).toBe('provision-refused');
			expect(await bindings.count()).toBe(0);
		});

		it('rejects claims without the subject claim', async () => {
			const source = await seedSource();

			const result = await service.identify(verified(source, { email: 'alice@example.com' }));

			expect(rejectReason(result)).toBe('unknown-subject');
		});

		describe('when the surface names its own user claim', () => {
			const withSurfaceClaim = (source: TrustedSource, subjectClaim: string): TrustedSource => ({
				...source,
				config: { ...source.config, surfaces: { 'instance-mcp': { subjectClaim } } },
			});

			it('resolves the binding by that claim', async () => {
				const source = await seedSource();
				const member = await createMember();
				await bind(source, 'okta-uid', member.id);

				const context = expectOk(
					await service.identify(
						verified(withSurfaceClaim(source, 'uid'), {
							sub: 'alice@example.com',
							uid: 'okta-uid',
						}),
					),
				);

				expect(context.subject.id).toBe(member.id);
				expect(context.subjectClaim?.subject).toBe('okta-uid');
			});

			it('rejects claims without that claim', async () => {
				const source = await seedSource();

				const result = await service.identify(
					verified(withSurfaceClaim(source, 'uid'), { sub: 'alice' }),
				);

				expect(rejectReason(result)).toBe('unknown-subject');
			});
		});
	});

	describe('n8n-user-id mode on a system-managed source', () => {
		it('resolves the subject as a user id, owner included, without a binding row', async () => {
			const source = await seedSource({ subject: 'n8n-user-id' }, 'system');
			const owner = await createOwner();

			const context = expectOk(await service.identify(verified(source, { sub: owner.id })));

			expect(context.subject.id).toBe(owner.id);
			expect(context.subjectClaim).toEqual({
				sourceId: source.id,
				issuer: source.issuer,
				subject: owner.id,
			});
			expect(await bindings.count()).toBe(0);
		});

		it('rejects a subject that is not a user id', async () => {
			const source = await seedSource({ subject: 'n8n-user-id' }, 'system');

			const result = await service.identify(verified(source, { sub: randomUUID() }));

			expect(rejectReason(result)).toBe('unknown-subject');
			expect(await bindings.count()).toBe(0);
		});

		it('rejects the id of a disabled user', async () => {
			const source = await seedSource({ subject: 'n8n-user-id' }, 'system');
			const disabled = await createUser({ disabled: true });

			const result = await service.identify(verified(source, { sub: disabled.id }));

			expect(rejectReason(result)).toBe('user-disabled');
			expect(await bindings.count()).toBe(0);
		});
	});

	describe('sub-identity of a service account login', () => {
		// The prototype, so that a scoped logger counts too.
		const spyOnWarn = () => vi.spyOn(Logger.prototype, 'warn');

		it('names the service account, its client and the token id', async () => {
			const source = await seedSource({ subject: 'n8n-user-id' }, 'system');
			const account = await createUser({ kind: 'service' });
			const warn = spyOnWarn();

			const context = expectOk(
				await service.identify(
					verified(source, { sub: account.id, client_id: 'client-a', jti: 'token-1' }),
				),
			);

			expect(context).toMatchObject({
				subject: { id: account.id, type: 'service' },
				clientId: 'client-a',
				subIdentityId: 'token-1',
			});
			expect(warn).not.toHaveBeenCalled();
		});

		it('names the token id for a service account that a binding resolves', async () => {
			const source = await seedSource();
			const account = await createUser({ kind: 'service' });
			await bind(source, 'deploy-bot', account.id);

			const context = expectOk(
				await service.identify(verified(source, { sub: 'deploy-bot', jti: 'token-1' })),
			);

			expect(context).toMatchObject({
				subject: { id: account.id, type: 'service' },
				subIdentityId: 'token-1',
			});
		});

		it('gives a person no sub-identity when the token has an id', async () => {
			const source = await seedSource({ subject: 'n8n-user-id' }, 'system');
			const member = await createMember();

			const context = expectOk(
				await service.identify(verified(source, { sub: member.id, jti: 'token-1' })),
			);

			expect(context.subject).toMatchObject({ id: member.id, type: 'person' });
			expect(context).not.toHaveProperty('subIdentityId');
		});

		it('accepts a service account token without an id and writes one warning', async () => {
			const source = await seedSource({ subject: 'n8n-user-id' }, 'system');
			const account = await createUser({ kind: 'service' });
			const warn = spyOnWarn();

			const context = expectOk(await service.identify(verified(source, { sub: account.id })));

			expect(context.subject).toMatchObject({ id: account.id, type: 'service' });
			expect(context).not.toHaveProperty('subIdentityId');
			expect(warn).toHaveBeenCalledTimes(1);
			// The exact metadata: the line must hold nothing from the token.
			expect(warn).toHaveBeenCalledWith(expect.any(String), {
				sourceId: source.id,
				userId: account.id,
			});
		});

		// With a binding, the subject of the token differs from the account id.
		it('names the account, not the subject of the token, in the warning', async () => {
			const source = await seedSource();
			const account = await createUser({ kind: 'service' });
			await bind(source, 'deploy-bot', account.id);
			const warn = spyOnWarn();

			expectOk(await service.identify(verified(source, { sub: 'deploy-bot' })));

			expect(warn).toHaveBeenCalledTimes(1);
			expect(warn).toHaveBeenCalledWith(expect.any(String), {
				sourceId: source.id,
				userId: account.id,
			});
		});

		it('writes no warning for a person whose token has no id', async () => {
			const source = await seedSource({ subject: 'n8n-user-id' }, 'system');
			const member = await createMember();
			const warn = spyOnWarn();

			expectOk(await service.identify(verified(source, { sub: member.id })));

			expect(warn).not.toHaveBeenCalled();
		});

		describe('on a source that refuses a token without a sub-identity', () => {
			const seedRefusingSource = async () =>
				await seedSource({ subject: 'n8n-user-id', missingSubIdentity: 'refuse' }, 'system');

			it('refuses a service account token without an id', async () => {
				const source = await seedRefusingSource();
				const account = await createUser({ kind: 'service' });

				const result = await service.identify(verified(source, { sub: account.id }));

				expect(rejectReason(result)).toBe('not-an-access-token');
			});

			it('accepts a service account token that has an id', async () => {
				const source = await seedRefusingSource();
				const account = await createUser({ kind: 'service' });

				const context = expectOk(
					await service.identify(verified(source, { sub: account.id, jti: 'token-1' })),
				);

				expect(context.subIdentityId).toBe('token-1');
			});

			it('accepts a person whose token has no id', async () => {
				const source = await seedRefusingSource();
				const member = await createMember();
				const warn = spyOnWarn();

				const context = expectOk(await service.identify(verified(source, { sub: member.id })));

				expect(context.subject.id).toBe(member.id);
				expect(warn).not.toHaveBeenCalled();
			});

			describe('for a subject that a binding resolves', () => {
				it('accepts a service account token that has an id', async () => {
					const source = await seedSource({ missingSubIdentity: 'refuse' });
					const account = await createUser({ kind: 'service' });
					await bind(source, 'deploy-bot', account.id);

					const context = expectOk(
						await service.identify(verified(source, { sub: 'deploy-bot', jti: 'token-1' })),
					);

					expect(context).toMatchObject({
						subject: { id: account.id, type: 'service' },
						subIdentityId: 'token-1',
					});
				});

				it('accepts a person whose token has no id', async () => {
					const source = await seedSource({ missingSubIdentity: 'refuse' });
					const member = await createMember();
					await bind(source, 'alice', member.id);

					const context = expectOk(await service.identify(verified(source, { sub: 'alice' })));

					expect(context.subject.id).toBe(member.id);
				});
			});
		});
	});

	describe('link by email', () => {
		const email = 'alice@example.com';

		it('links a verified email to the matching member and emits the linked event', async () => {
			const source = await seedSource({ linkByEmail: 'verified-only' });
			const member = await createUser({ email });

			const context = expectOk(
				await service.identify(verified(source, { sub: 'alice', email, email_verified: true })),
			);

			expect(context.subject.id).toBe(member.id);
			expect(await readBinding(source, 'alice')).toMatchObject({
				provenance: 'claim-match',
				status: 'active',
				userId: member.id,
			});
			expect(emit).toHaveBeenCalledWith('trusted-source-identity-linked', {
				userId: member.id,
				sourceId: source.id,
				issuer: source.issuer,
				subject: 'alice',
				provenance: 'claim-match',
			});
		});

		it('skips the lookup for an unverified email under verified-only and falls through to provisioning', async () => {
			const source = await seedSource({ linkByEmail: 'verified-only' });
			await createUser({ email });

			const result = await service.identify(
				verified(source, { sub: 'alice', email, email_verified: false }),
			);

			expect(rejectReason(result)).toBe('provision-refused');
			expect(await bindings.count()).toBe(0);
			expect(emit).not.toHaveBeenCalledWith('trusted-source-identity-linked', expect.anything());
		});

		it('links an unverified email when linkByEmail is any', async () => {
			const source = await seedSource({ linkByEmail: 'any' });
			const member = await createUser({ email });

			const context = expectOk(
				await service.identify(verified(source, { sub: 'alice', email, email_verified: false })),
			);

			expect(context.subject.id).toBe(member.id);
			expect((await readBinding(source, 'alice')).userId).toBe(member.id);
		});

		it('refuses to link when linkByEmail is off', async () => {
			const source = await seedSource({ linkByEmail: 'off' });
			await createUser({ email });

			const result = await service.identify(
				verified(source, { sub: 'alice', email, email_verified: true }),
			);

			expect(rejectReason(result)).toBe('link-refused');
			expect(await bindings.count()).toBe(0);
		});

		it('refuses to link the instance owner', async () => {
			const source = await seedSource({ linkByEmail: 'verified-only' });
			const owner = await createOwner();

			const result = await service.identify(
				verified(source, { sub: 'alice', email: owner.email, email_verified: true }),
			);

			expect(rejectReason(result)).toBe('link-refused');
			expect(await bindings.count()).toBe(0);
		});

		it('rejects a match on a disabled user and writes no row', async () => {
			const source = await seedSource({ linkByEmail: 'verified-only' });
			await createUser({ disabled: true, email });

			const result = await service.identify(
				verified(source, { sub: 'alice', email, email_verified: true }),
			);

			expect(rejectReason(result)).toBe('user-disabled');
			expect(await bindings.count()).toBe(0);
		});

		it('matches the email case-insensitively', async () => {
			const source = await seedSource({ linkByEmail: 'verified-only' });
			const member = await createUser({ email });

			const context = expectOk(
				await service.identify(
					verified(source, { sub: 'alice', email: 'Alice@Example.com', email_verified: true }),
				),
			);

			expect(context.subject.id).toBe(member.id);
			expect((await readBinding(source, 'alice')).userId).toBe(member.id);
		});

		it('resolves to the binding a concurrent first request wrote', async () => {
			const source = await seedSource({ linkByEmail: 'verified-only' });
			const member = await createUser({ email });
			const other = await createMember();
			// The other request's row lands in the same transaction: SQLite allows one writer,
			// so an out-of-band write would wait on the open transaction forever.
			const repository = Container.get(TrustedSourceIdentityRepository);
			const original = repository.insertIfAbsent.bind(repository);
			vi.spyOn(repository, 'insertIfAbsent').mockImplementationOnce(async (row, ctx) => {
				await original({ ...row, userId: other.id }, ctx);
				await original(row, ctx);
			});

			const context = expectOk(
				await service.identify(verified(source, { sub: 'alice', email, email_verified: true })),
			);

			expect(context.subject.id).toBe(other.id);
			expect(context.subject.id).not.toBe(member.id);
			expect(await bindings.countBy({ sourceId: source.id, subject: 'alice' })).toBe(1);
			expect(emit).not.toHaveBeenCalledWith(
				'trusted-source-identity-linked',
				expect.objectContaining({ userId: member.id }),
			);
		});

		it('keeps the first binding when insertIfAbsent runs twice for one subject', async () => {
			const source = await seedSource();
			const first = await createMember();
			const second = await createMember();
			const identities = Container.get(TrustedSourceIdentityRepository);
			const row = {
				sourceId: source.id,
				subject: 'alice',
				provenance: 'claim-match',
				status: 'active',
			} as const;

			await identities.insertIfAbsent({ ...row, userId: first.id }, {});
			await expect(
				identities.insertIfAbsent({ ...row, userId: second.id }, {}),
			).resolves.toBeUndefined();

			expect(await bindings.count()).toBe(1);
			expect((await readBinding(source, 'alice')).userId).toBe(first.id);
		});
		it('leaves no binding when continuous mapping rejects a fresh link', async () => {
			const source = await seedSource({
				linkByEmail: 'verified-only',
				roleMapping: {
					mode: 'continuous',
					fallbackInstanceRole: 'global:member',
					instanceRoleRules: [
						{
							id: 'r1',
							expression: '{{ $claims.groups.includes("blocked") }}',
							role: BLOCK_ACCESS_ASSIGNMENT,
							enabled: true,
						},
					],
					projectRoleRules: [],
				},
			});
			await createUser({ email });

			const result = await service.identify(
				verified(source, { sub: 'alice', email, email_verified: true, groups: ['blocked'] }),
			);

			expect(rejectReason(result)).toBe('no-role');
			expect(await bindings.count()).toBe(0);
			expect(emit).not.toHaveBeenCalledWith('trusted-source-identity-linked', expect.anything());
		});
	});

	describe('just-in-time provisioning', () => {
		const roleMapping: TrustedSourceIdentity['roleMapping'] = {
			mode: 'on-provision',
			instanceRoleRules: [],
			projectRoleRules: [],
			fallbackInstanceRole: 'global:member',
		};
		const jit: Partial<TrustedSourceIdentity> = {
			provision: { person: 'jit', service: 'off' },
			roleMapping,
		};

		it.each([1, 2] as const)(
			'creates a user with a personal project and a jit binding from config v%s',
			async (version) => {
				const source = await seedSource(jit, 'admin', version);
				expect(source.config.version).toBe(3);
				expect(source.config.identity.provision).toEqual({ person: 'jit', service: 'off' });

				const context = expectOk(
					await service.identify(
						verified(source, {
							sub: 'bob',
							email: 'New.User@Example.com',
							email_verified: true,
							name: 'Ada King Lovelace',
						}),
					),
				);

				const person = (await people.findByEmailWithAuthIdentities('new.user@example.com'))!;
				expect(person).toMatchObject({
					kind: 'person',
					firstName: 'Ada',
					lastName: 'King Lovelace',
					password: '!trusted-source-no-password',
				});
				expect(person.role.slug).toBe('global:member');
				expect(
					await Container.get(ProjectRepository).getPersonalProjectForUser(person.id),
				).not.toBeNull();
				expect(await readBinding(source, 'bob')).toMatchObject({
					provenance: 'jit',
					status: 'active',
					userId: person.id,
				});
				expect(context.subject.id).toBe(person.id);
				expect(emit).toHaveBeenCalledWith('trusted-source-user-provisioned', {
					userId: person.id,
					sourceId: source.id,
					issuer: source.issuer,
					subject: 'bob',
					role: 'global:member',
				});
			},
		);

		it('cuts the first name to 32 characters', async () => {
			const source = await seedSource(jit);
			const longFirst = 'A'.repeat(40);

			expectOk(
				await service.identify(
					verified(source, {
						sub: 'bob',
						email: 'bob@example.com',
						email_verified: true,
						name: `${longFirst} Lovelace`,
					}),
				),
			);

			const person = (await people.findByEmail('bob@example.com'))!;
			expect(person.firstName).toHaveLength(32);
			expect(person.lastName).toBe('Lovelace');
		});

		it.each([
			['no email claim', { sub: 'bob' }],
			['an invalid email', { sub: 'bob', email: 'not-an-email', email_verified: true }],
		])('refuses to provision with %s and writes nothing', async (_label, claims) => {
			const source = await seedSource(jit);
			const userCount = await users.count();

			const result = await service.identify(verified(source, claims));

			expect(rejectReason(result)).toBe('provision-refused');
			expect(await users.count()).toBe(userCount);
			expect(await bindings.count()).toBe(0);
		});

		it('refuses to provision when provisioning is off', async () => {
			const source = await seedSource();

			const result = await service.identify(
				verified(source, { sub: 'bob', email: 'bob@example.com', email_verified: true }),
			);

			expect(rejectReason(result)).toBe('provision-refused');
			expect(await people.findByEmail('bob@example.com')).toBeNull();
			expect(await bindings.count()).toBe(0);
		});

		it('rejects with no-role when the fallback role does not exist and writes nothing', async () => {
			const source = await seedSource({
				...jit,
				roleMapping: { ...roleMapping, fallbackInstanceRole: 'global:nope' },
			});

			const result = await service.identify(
				verified(source, { sub: 'bob', email: 'bob@example.com', email_verified: true }),
			);

			expect(rejectReason(result)).toBe('no-role');
			expect(await people.findByEmail('bob@example.com')).toBeNull();
			expect(await bindings.count()).toBe(0);
		});

		it('rejects with no-role when the fallback role is the agent role and writes nothing', async () => {
			const source = await seedSource({
				...jit,
				roleMapping: { ...roleMapping, fallbackInstanceRole: 'global:agent' },
			});

			const result = await service.identify(
				verified(source, { sub: 'bob', email: 'bob@example.com', email_verified: true }),
			);

			expect(rejectReason(result)).toBe('no-role');
			expect(await people.findByEmail('bob@example.com')).toBeNull();
			expect(await bindings.count()).toBe(0);
		});

		it('refuses to provision from an unverified email under verified-only', async () => {
			const source = await seedSource({ ...jit, linkByEmail: 'verified-only' });
			const userCount = await users.count();

			const result = await service.identify(
				verified(source, { sub: 'bob', email: 'bob@example.com', email_verified: false }),
			);

			expect(rejectReason(result)).toBe('provision-refused');
			expect(await users.count()).toBe(userCount);
			expect(await bindings.count()).toBe(0);
		});

		it('provisions from an unverified email when linkByEmail is any', async () => {
			const source = await seedSource({ ...jit, linkByEmail: 'any' });

			const context = expectOk(
				await service.identify(
					verified(source, { sub: 'bob', email: 'bob@example.com', email_verified: false }),
				),
			);

			const person = (await people.findByEmail('bob@example.com'))!;
			expect(context.subject.id).toBe(person.id);
			expect((await readBinding(source, 'bob')).provenance).toBe('jit');
		});
	});
	describe('role mapping', () => {
		const adminRule: RoleMappingRule = {
			id: 'r1',
			expression: '{{ $claims.groups.includes("admins") }}',
			role: 'global:admin',
			enabled: true,
		};
		const editorRule = (projectId: string): RoleMappingRule => ({
			id: 'r2',
			expression: '{{ $claims.groups.includes("team") }}',
			role: 'project:editor',
			projectId,
			enabled: true,
		});
		const mapping = (
			mode: TrustedSourceIdentity['roleMapping']['mode'],
			rules: Partial<
				Pick<TrustedSourceIdentity['roleMapping'], 'instanceRoleRules' | 'projectRoleRules'>
			> = {},
		): TrustedSourceIdentity['roleMapping'] => ({
			mode,
			fallbackInstanceRole: 'global:member',
			instanceRoleRules: [],
			projectRoleRules: [],
			...rules,
		});
		const jitSource = async (roleMapping: TrustedSourceIdentity['roleMapping']) =>
			await seedSource({
				linkByEmail: 'verified-only',
				provision: { person: 'jit', service: 'off' },
				roleMapping,
			});
		const claims = (sub: string, email: string, groups: string[]) => ({
			sub,
			email,
			email_verified: true,
			groups,
		});

		const roleOf = async (userId: string) => (await users.findByIdWithRole(userId))?.role.slug;
		const relationsOf = async (userId: string) =>
			(
				await Container.get(ProjectRelationRepository).find({
					where: { userId },
					relations: { role: true },
				})
			).map(({ projectId, role }) => ({ projectId, role: role.slug }));
		const roleUpdates = () =>
			emit.mock.calls.filter(([name]) => name === 'sso-user-instance-role-updated');
		const spyOnResolve = () => vi.spyOn(Container.get(RoleResolverService), 'resolveRoles');

		it('writes nothing and evaluates no rule when the mode is off', async () => {
			const source = await seedSource({
				roleMapping: { mode: 'off', instanceRoleRules: [adminRule], projectRoleRules: [] },
			});
			const member = await createMember();
			await bind(source, 'alice', member.id, { provenance: 'jit' });
			const resolve = spyOnResolve();

			expectOk(await service.identify(verified(source, claims('alice', member.email, ['admins']))));

			expect(await roleOf(member.id)).toBe('global:member');
			expect(resolve).not.toHaveBeenCalled();
			expect(roleUpdates()).toHaveLength(0);
		});

		it('provisions the new user with the mapped instance role and project relation', async () => {
			const team = await createTeamProject();
			const source = await jitSource(
				mapping('on-provision', {
					instanceRoleRules: [adminRule],
					projectRoleRules: [editorRule(team.id)],
				}),
			);

			const context = expectOk(
				await service.identify(
					verified(source, claims('bob', 'bob@example.com', ['admins', 'team'])),
				),
			);

			expect(await roleOf(context.subject.id)).toBe('global:admin');
			expect(await relationsOf(context.subject.id)).toEqual(
				expect.arrayContaining([
					{ projectId: team.id, role: 'project:editor' },
					expect.objectContaining({ role: 'project:personalOwner' }),
				]),
			);
			expect(await relationsOf(context.subject.id)).toHaveLength(2);
			expect(emit).toHaveBeenCalledWith(
				'trusted-source-user-provisioned',
				expect.objectContaining({ userId: context.subject.id, role: 'global:admin' }),
			);
		});

		it('leaves the roles of a provisioned user alone when later claims differ', async () => {
			const team = await createTeamProject();
			const source = await jitSource(
				mapping('on-provision', {
					instanceRoleRules: [adminRule],
					projectRoleRules: [editorRule(team.id)],
				}),
			);
			const first = expectOk(
				await service.identify(
					verified(source, claims('bob', 'bob@example.com', ['admins', 'team'])),
				),
			);

			const second = expectOk(
				await service.identify(verified(source, claims('bob', 'bob@example.com', []))),
			);

			expect(second.subject.id).toBe(first.subject.id);
			expect(await roleOf(first.subject.id)).toBe('global:admin');
			expect(await relationsOf(first.subject.id)).toContainEqual({
				projectId: team.id,
				role: 'project:editor',
			});
			expect(roleUpdates()).toHaveLength(0);
		});

		it('provisions with the fallback role when no instance rule matches', async () => {
			const source = await jitSource(mapping('on-provision', { instanceRoleRules: [adminRule] }));
			const resolve = spyOnResolve();

			const context = expectOk(
				await service.identify(verified(source, claims('bob', 'bob@example.com', ['guests']))),
			);

			expect(resolve).toHaveBeenCalledTimes(1);
			expect(await roleOf(context.subject.id)).toBe('global:member');
			expect(emit).toHaveBeenCalledWith(
				'trusted-source-user-provisioned',
				expect.objectContaining({ role: 'global:member' }),
			);
		});

		it('updates the instance role of a jit user continuously and only on change', async () => {
			const source = await jitSource(mapping('continuous', { instanceRoleRules: [adminRule] }));
			const member = await createMember();
			await bind(source, 'alice', member.id, { provenance: 'jit' });
			const input = verified(source, claims('alice', member.email, ['admins']));

			const context = expectOk(await service.identify(input));

			// The request that changes the role must already run with the new role.
			expect(context.subject.role.slug).toBe('global:admin');
			expect(await roleOf(member.id)).toBe('global:admin');
			expect(emit).toHaveBeenCalledWith('sso-user-instance-role-updated', {
				role: 'global:admin',
				userId: member.id,
			});

			const changeUserRole = vi.spyOn(Container.get(UserService), 'changeUserRole');

			expectOk(await service.identify(input));

			expect(changeUserRole).not.toHaveBeenCalled();
			expect(roleUpdates()).toHaveLength(1);
		});

		it('evaluates the rules for a claim-match binding but writes nothing', async () => {
			const source = await jitSource(mapping('continuous', { instanceRoleRules: [adminRule] }));
			const member = await createMember();
			await bind(source, 'alice', member.id, { provenance: 'claim-match' });
			const resolve = spyOnResolve();

			expectOk(await service.identify(verified(source, claims('alice', member.email, ['admins']))));

			expect(resolve).toHaveBeenCalledTimes(1);
			expect(await roleOf(member.id)).toBe('global:member');
			expect(roleUpdates()).toHaveLength(0);
		});

		it('rejects a block-access result before it stamps lastSeenAt', async () => {
			const source = await jitSource(
				mapping('continuous', {
					instanceRoleRules: [{ ...adminRule, role: BLOCK_ACCESS_ASSIGNMENT }],
				}),
			);
			const member = await createMember();
			const lastSeenAt = secondsAgo(7 * 86400);
			await bind(source, 'alice', member.id, { provenance: 'jit', lastSeenAt });

			const result = await service.identify(
				verified(source, claims('alice', member.email, ['admins'])),
			);

			expect(rejectReason(result)).toBe('no-role');
			expect((await readBinding(source, 'alice')).lastSeenAt?.getTime()).toBe(lastSeenAt.getTime());
			expect(await roleOf(member.id)).toBe('global:member');
		});

		it('rejects an instance rule that names a role that does not exist and writes nothing', async () => {
			const source = await jitSource(
				mapping('continuous', { instanceRoleRules: [{ ...adminRule, role: 'global:nope' }] }),
			);
			const member = await createMember();
			await bind(source, 'alice', member.id, { provenance: 'jit' });

			const result = await service.identify(
				verified(source, claims('alice', member.email, ['admins'])),
			);

			expect(rejectReason(result)).toBe('no-role');
			expect((await readBinding(source, 'alice')).lastSeenAt).toBeNull();
			expect(await roleOf(member.id)).toBe('global:member');
			expect(roleUpdates()).toHaveLength(0);
		});

		it('keeps existing team-project relations when no project rule is enabled', async () => {
			const source = await jitSource(mapping('continuous', { instanceRoleRules: [adminRule] }));
			const member = await createMember();
			const team = await createTeamProject();
			await linkUserToProject(member, team, 'project:editor');
			await bind(source, 'alice', member.id, { provenance: 'jit' });

			expectOk(await service.identify(verified(source, claims('alice', member.email, ['admins']))));

			expect(await roleOf(member.id)).toBe('global:admin');
			expect(await relationsOf(member.id)).toContainEqual({
				projectId: team.id,
				role: 'project:editor',
			});
		});

		it('adds and revokes a mapped team-project relation continuously', async () => {
			const team = await createTeamProject();
			const source = await jitSource(
				mapping('continuous', { projectRoleRules: [editorRule(team.id)] }),
			);
			const member = await createMember();
			await bind(source, 'alice', member.id, { provenance: 'jit' });
			const accessUpdates = () =>
				emit.mock.calls.filter(([name]) => name === 'sso-user-project-access-updated');

			expectOk(await service.identify(verified(source, claims('alice', member.email, ['team']))));

			expect(await relationsOf(member.id)).toContainEqual({
				projectId: team.id,
				role: 'project:editor',
			});
			expect(emit).toHaveBeenCalledWith('sso-user-project-access-updated', {
				projectsAdded: 1,
				projectsRemoved: 0,
				userId: member.id,
			});

			expectOk(await service.identify(verified(source, claims('alice', member.email, []))));

			// Revocation touches team projects only; the personal project stays.
			expect(await relationsOf(member.id)).toEqual([
				expect.objectContaining({ role: 'project:personalOwner' }),
			]);
			expect(emit).toHaveBeenCalledWith('sso-user-project-access-updated', {
				projectsAdded: 0,
				projectsRemoved: 1,
				userId: member.id,
			});
			expect(accessUpdates()).toHaveLength(2);

			expectOk(await service.identify(verified(source, claims('alice', member.email, []))));

			expect(accessUpdates()).toHaveLength(2);
		});

		it('never changes the role of the instance owner', async () => {
			const source = await jitSource(mapping('continuous', { instanceRoleRules: [adminRule] }));
			const owner = await createOwner();
			await bind(source, 'alice', owner.id, { provenance: 'jit' });
			const resolve = spyOnResolve();

			expectOk(await service.identify(verified(source, claims('alice', owner.email, ['admins']))));

			expect(resolve).toHaveBeenCalledTimes(1);
			expect(await roleOf(owner.id)).toBe('global:owner');
			expect(roleUpdates()).toHaveLength(0);
		});

		it('rejects a project rule that names a non-project role and provisions nothing', async () => {
			const team = await createTeamProject();
			const source = await jitSource(
				mapping('on-provision', {
					projectRoleRules: [{ ...editorRule(team.id), role: 'global:admin' }],
				}),
			);

			const result = await service.identify(
				verified(source, claims('bob', 'bob@example.com', ['team'])),
			);

			expect(rejectReason(result)).toBe('no-role');
			expect(await people.findByEmail('bob@example.com')).toBeNull();
			expect(await bindings.count()).toBe(0);
		});

		it('does not evaluate rules for an existing jit binding when the mode is on-provision', async () => {
			const source = await jitSource(
				mapping('on-provision', { instanceRoleRules: [{ ...adminRule, role: 'global:nope' }] }),
			);
			const member = await createMember();
			await bind(source, 'alice', member.id, { provenance: 'jit' });
			const resolve = spyOnResolve();

			expectOk(await service.identify(verified(source, claims('alice', member.email, ['admins']))));

			expect(await roleOf(member.id)).toBe('global:member');
			expect(resolve).not.toHaveBeenCalled();
		});

		it('rejects provisioning with no-role when no role mapping provider is registered', async () => {
			vi.spyOn(Container.get(RoleMappingProxyService), 'getProvider').mockReturnValue(null);
			const source = await jitSource(mapping('on-provision', { instanceRoleRules: [adminRule] }));

			const result = await service.identify(
				verified(source, claims('bob', 'bob@example.com', ['admins'])),
			);

			expect(rejectReason(result)).toBe('no-role');
			expect(await people.findByEmail('bob@example.com')).toBeNull();
			expect(await bindings.count()).toBe(0);
		});

		it('rejects a continuous jit binding with no-role when no provider is registered, without stamping lastSeenAt', async () => {
			vi.spyOn(Container.get(RoleMappingProxyService), 'getProvider').mockReturnValue(null);
			const source = await jitSource(mapping('continuous', { instanceRoleRules: [adminRule] }));
			const member = await createMember();
			const lastSeenAt = secondsAgo(7 * 86400);
			await bind(source, 'alice', member.id, { provenance: 'jit', lastSeenAt });

			const result = await service.identify(
				verified(source, claims('alice', member.email, ['admins'])),
			);

			expect(rejectReason(result)).toBe('no-role');
			expect((await readBinding(source, 'alice')).lastSeenAt?.getTime()).toBe(lastSeenAt.getTime());
			expect(await roleOf(member.id)).toBe('global:member');
		});

		it('treats a rule whose expression throws as no match and applies the fallback', async () => {
			const source = await jitSource(
				mapping('continuous', {
					instanceRoleRules: [{ ...adminRule, expression: '{{ $claims.x.y.z }}' }],
				}),
			);
			const admin = await createAdmin();
			await bind(source, 'alice', admin.id, { provenance: 'jit' });

			expectOk(await service.identify(verified(source, claims('alice', admin.email, ['admins']))));

			expect(await roleOf(admin.id)).toBe('global:member');
		});

		it('skips a project rule that names a personal project when provisioning', async () => {
			const other = await createMember();
			const personal = await Container.get(ProjectRepository).getPersonalProjectForUser(other.id);
			if (!personal) throw new Error('personal project of the other member did not load');
			const source = await jitSource(
				mapping('on-provision', { projectRoleRules: [editorRule(personal.id)] }),
			);

			const context = expectOk(
				await service.identify(verified(source, claims('bob', 'bob@example.com', ['team']))),
			);

			expect(await roleOf(context.subject.id)).toBe('global:member');
			const relations = await relationsOf(context.subject.id);
			expect(relations).toHaveLength(1);
			expect(relations[0]).toMatchObject({ role: 'project:personalOwner' });
			expect(relations[0].projectId).not.toBe(personal.id);
		});
	});

	describe('token kind', () => {
		const FLAG = 'N8N_ENV_FEAT_SERVICE_ACCOUNTS';
		const email = 'alice@example.com';
		const UNLINKED_SERVICE = {
			ok: false,
			reason: 'provision-refused',
			detail: 'no account is linked to this service identity',
		};
		const INVALID_KIND = {
			ok: false,
			reason: 'invalid-kind',
			detail: 'claimMapping.kind did not yield person or service',
		};

		/** A source that invents an email for a machine token, so that provisioning creates a person for it. */
		const inventsEmail: Partial<TrustedSourceIdentity> = {
			provision: { person: 'jit', service: 'off' },
			roleMapping: {
				mode: 'on-provision',
				instanceRoleRules: [],
				projectRoleRules: [],
				fallbackInstanceRole: 'global:member',
			},
			claimMapping: ClaimMappingSchema.parse({
				clientId: 'azp',
				email:
					"={{ $claims.gty === 'client-credentials' ? $claims.azp + '@m2m.invalid' : $claims.email }}",
				emailVerified:
					"={{ $claims.gty === 'client-credentials' ? true : $claims.email_verified }}",
			}),
		};
		const notAKind: Partial<TrustedSourceIdentity> = {
			claimMapping: ClaimMappingSchema.parse({ kind: "={{ 'robot' }}" }),
		};
		const machineToken = { sub: 'client-a@clients', azp: 'client-a', gty: 'client-credentials' };

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		describe('with the service accounts feature on', () => {
			beforeEach(() => {
				vi.stubEnv(FLAG, 'true');
			});

			it('refuses a service token that carries the verified email of a member and links nothing', async () => {
				const source = await seedSource({ linkByEmail: 'verified-only' });
				await createUser({ email });
				const userCount = await users.count();

				const result = await service.identify(
					verified(source, { sub: 'svc', gty: 'client-credentials', email, email_verified: true }),
				);

				expect(result).toEqual(UNLINKED_SERVICE);
				expect(await bindings.count()).toBe(0);
				expect(await users.count()).toBe(userCount);
				expect(emit).not.toHaveBeenCalledWith('trusted-source-identity-linked', expect.anything());
			});

			it('links the same token to the member when it carries no machine signal', async () => {
				const source = await seedSource({ linkByEmail: 'verified-only' });
				const member = await createUser({ email });

				const context = expectOk(
					await service.identify(verified(source, { sub: 'svc', email, email_verified: true })),
				);

				expect(context.subject).toMatchObject({ id: member.id, type: 'person' });
				expect(await readBinding(source, 'svc')).toMatchObject({ provenance: 'claim-match' });
			});

			it('refuses a new machine client on a source that invents its email and creates no person', async () => {
				const source = await seedSource(inventsEmail);

				const result = await service.identify(verified(source, machineToken));

				expect(result).toEqual(UNLINKED_SERVICE);
				expect(await people.findByEmail('client-a@m2m.invalid')).toBeNull();
				expect(await users.count()).toBe(0);
				expect(await bindings.count()).toBe(0);
			});

			it('provisions a person for a user token on the same source', async () => {
				const source = await seedSource(inventsEmail);

				const context = expectOk(
					await service.identify(
						verified(source, {
							sub: 'auth0|u1',
							azp: 'client-a',
							email: 'new.user@example.com',
							email_verified: true,
						}),
					),
				);

				expect(context.subject.type).toBe('person');
				expect(await readBinding(source, 'auth0|u1')).toMatchObject({ provenance: 'jit' });
			});

			describe('on the system source, where the subject is an account id', () => {
				const ownMachineToken = (accountId: string) => ({
					sub: accountId,
					client_id: 'client-a',
					gty: 'client-credentials',
					jti: 'token-1',
				});
				const ownPersonToken = (accountId: string) => ({
					sub: accountId,
					client_id: 'client-a',
					jti: 'token-1',
				});

				it('accepts a token whose kind is the kind of its account', async () => {
					const source = await seedSource({ subject: 'n8n-user-id' }, 'system');
					const account = await createUser({ kind: 'service' });
					const member = await createMember();

					const machine = expectOk(
						await service.identify(verified(source, ownMachineToken(account.id))),
					);
					const person = expectOk(
						await service.identify(verified(source, ownPersonToken(member.id))),
					);

					expect(machine.subject).toMatchObject({ id: account.id, type: 'service' });
					expect(person.subject).toMatchObject({ id: member.id, type: 'person' });
				});

				it('refuses a token with no mark of a machine for a service account', async () => {
					const source = await seedSource({ subject: 'n8n-user-id' }, 'system');
					const account = await createUser({ kind: 'service' });
					const warn = vi.spyOn(Logger.prototype, 'warn');

					const result = await service.identify(verified(source, ownPersonToken(account.id)));

					expect(result).toEqual({
						ok: false,
						reason: 'invalid-kind',
						detail: 'a person token cannot act as a service account',
					});
					expect(warn).toHaveBeenCalledWith(expect.any(String), {
						sourceId: source.id,
						userId: account.id,
					});
				});

				it('refuses a machine token for a person', async () => {
					const source = await seedSource({ subject: 'n8n-user-id' }, 'system');
					const member = await createMember();
					const warn = vi.spyOn(Logger.prototype, 'warn');

					const result = await service.identify(verified(source, ownMachineToken(member.id)));

					expect(result).toEqual({
						ok: false,
						reason: 'invalid-kind',
						detail: 'a service token cannot act as a person',
					});
					expect(warn).toHaveBeenCalledWith(expect.any(String), {
						sourceId: source.id,
						userId: member.id,
						subject: member.id,
					});
				});

				it('reports a disabled account before the kind', async () => {
					const source = await seedSource({ subject: 'n8n-user-id' }, 'system');
					const account = await createUser({ kind: 'service' });
					await Container.get(ServiceAccountRepository).setDisabled(account.id, true);

					const result = await service.identify(verified(source, ownPersonToken(account.id)));

					expect(rejectReason(result)).toBe('user-disabled');
				});
			});

			it('refuses a machine client whose subject is linked to a person, and logs the source and the subject', async () => {
				const source = await seedSource(inventsEmail);
				const member = await createMember();
				const lastSeenAt = secondsAgo(7 * 86400);
				await bind(source, machineToken.sub, member.id, { provenance: 'jit', lastSeenAt });
				const warn = vi.spyOn(Logger.prototype, 'warn');

				const result = await service.identify(verified(source, machineToken));

				expect(result).toEqual({
					ok: false,
					reason: 'invalid-kind',
					detail: 'a service token cannot act as a person',
				});
				// The subject is how an admin finds the person account that stands in for the machine.
				expect(warn).toHaveBeenCalledWith(expect.any(String), {
					sourceId: source.id,
					userId: member.id,
					subject: machineToken.sub,
				});
				expect(await readBinding(source, machineToken.sub)).toMatchObject({
					userId: member.id,
					lastSeenAt,
				});
				expect(await users.count()).toBe(1);
			});

			it.each([
				['has no binding', false],
				['is bound to a member', true],
			])(
				'rejects a token of a source whose mapped kind is not a kind when its subject %s',
				async (_label, bound) => {
					const source = await seedSource(notAKind);
					const member = await createUser({ email });
					if (bound) await bind(source, 'alice', member.id);

					const result = await service.identify(
						verified(source, { sub: 'alice', email, email_verified: true }),
					);

					expect(result).toEqual(INVALID_KIND);
					expect(await bindings.count()).toBe(bound ? 1 : 0);
				},
			);
		});

		describe('with the service accounts feature off', () => {
			beforeEach(() => {
				vi.stubEnv(FLAG, '');
			});

			it('does not read the kind, so a mapped kind that is not a kind refuses nothing', async () => {
				const source = await seedSource(notAKind);
				const member = await createUser({ email });

				const context = expectOk(
					await service.identify(verified(source, { sub: 'alice', email, email_verified: true })),
				);

				expect(context.subject.id).toBe(member.id);
				expect(await readBinding(source, 'alice')).toMatchObject({ provenance: 'claim-match' });
			});

			it('provisions a person for a new machine client on a source that invents its email', async () => {
				const source = await seedSource(inventsEmail);

				const context = expectOk(await service.identify(verified(source, machineToken)));

				const person = (await people.findByEmail('client-a@m2m.invalid'))!;
				expect(person.kind).toBe('person');
				expect(context.subject).toMatchObject({ id: person.id, type: 'person' });
				expect(context.clientId).toBe('client-a');
				expect(await readBinding(source, machineToken.sub)).toMatchObject({ provenance: 'jit' });
			});
		});
	});

	describe('service account provisioning', () => {
		const FLAG = 'N8N_ENV_FEAT_SERVICE_ACCOUNTS';
		const PROVISIONED = 'trusted-source-service-account-provisioned';
		const isMachine = '{{ $claims.gty === "client-credentials" }}';
		const machineToken = {
			sub: 'client-a@clients',
			gty: 'client-credentials',
			jti: 'token-1',
		};

		type RoleMappingInput = Partial<TrustedSourceIdentity['roleMapping']>;

		const instanceRule = (role: string, expression = isMachine): RoleMappingRule => ({
			id: 'r1',
			expression,
			role,
			enabled: true,
		});

		/** A source that provisions service accounts. People get no account from it by default. */
		const provisioningSource = async (
			roleMapping: RoleMappingInput = {},
			identity: Partial<TrustedSourceIdentity> = {},
		) =>
			await seedSource({
				provision: { person: 'off', service: 'jit' },
				roleMapping: {
					mode: 'on-provision',
					fallbackInstanceRole: 'global:member',
					instanceRoleRules: [],
					projectRoleRules: [],
					...roleMapping,
				},
				...identity,
			});

		/** Everything that provisioning writes. The suite keeps projects between tests, so compare snapshots. */
		const counts = async () => {
			const { manager } = Container.get(DataSource);
			return {
				accounts: await manager.count(ServiceAccount),
				details: await manager.count(ServiceAccountDetails),
				projects: await manager.count(Project),
				relations: await manager.count(ProjectRelation),
				links: await bindings.count(),
				clients: await manager.count(OAuthClient),
			};
		};

		const accountOf = async (id: string) =>
			(await Container.get(ServiceAccountRepository).findStandaloneAccountById(id))!;
		const roleOf = async (userId: string) => (await users.findByIdWithRole(userId))?.role.slug;
		const provisionedEvents = () =>
			emit.mock.calls.filter(([name]) => String(name) === PROVISIONED);

		beforeEach(() => {
			vi.stubEnv(FLAG, 'true');
		});

		afterEach(() => {
			vi.unstubAllEnvs();
		});

		it('creates a service account with a personal project and a jit binding, and runs the request as it', async () => {
			const team = await createTeamProject();
			const source = await provisioningSource({
				projectRoleRules: [
					{
						id: 'p1',
						expression: isMachine,
						role: 'project:editor',
						projectId: team.id,
						enabled: true,
					},
				],
			});

			const context = expectOk(
				await service.identify(verified(source, { ...machineToken, name: 'Deploy bot' })),
			);

			const account = await accountOf(context.subject.id);
			expect(account).toMatchObject({
				kind: 'service',
				disabled: false,
				role: { slug: 'global:member' },
				details: { name: 'Deploy bot', createdById: null },
			});
			expect(context).toMatchObject({
				subject: { id: account.id, type: 'service', role: { slug: 'global:member' } },
				subIdentityId: 'token-1',
			});
			expect(
				await Container.get(ProjectRepository).getPersonalProjectForUser(account.id),
			).toMatchObject({ name: 'Deploy bot' });
			const relations = await Container.get(ProjectRelationRepository).find({
				where: { userId: account.id },
				relations: { role: true },
			});
			expect(relations.map(({ projectId, role }) => ({ projectId, role: role.slug }))).toEqual(
				expect.arrayContaining([
					{ projectId: team.id, role: 'project:editor' },
					expect.objectContaining({ role: 'project:personalOwner' }),
				]),
			);
			expect(relations).toHaveLength(2);
			expect(await readBinding(source, machineToken.sub)).toMatchObject({
				provenance: 'jit',
				status: 'active',
				userId: account.id,
			});
			// The account cannot log in at the token endpoint of n8n.
			expect(
				await Container.get(DataSource).manager.countBy(OAuthClient, {
					serviceAccountId: account.id,
				}),
			).toBe(0);
		});

		it('names the trusted source, the subject, the account and its role in the event, and no person', async () => {
			const source = await provisioningSource();

			const context = expectOk(
				await service.identify(verified(source, { ...machineToken, name: 'Deploy bot' })),
			);

			expect(emit).toHaveBeenCalledWith(PROVISIONED, {
				serviceAccountId: context.subject.id,
				serviceAccountName: 'Deploy bot',
				role: 'global:member',
				sourceId: source.id,
				issuer: source.issuer,
				subject: machineToken.sub,
			});
		});

		it('resolves a later token of the subject to the same account and creates nothing', async () => {
			const source = await provisioningSource();
			const first = expectOk(await service.identify(verified(source, machineToken)));
			const before = await counts();

			const second = expectOk(
				await service.identify(verified(source, { ...machineToken, jti: 'token-2' })),
			);

			expect(second.subject.id).toBe(first.subject.id);
			expect(await counts()).toEqual(before);
			expect(provisionedEvents()).toHaveLength(1);
		});

		it.each([
			['the display name', { name: 'Deploy bot', client_id: 'client-a' }, 'Deploy bot'],
			['the client id when the token has no display name', { client_id: 'client-a' }, 'client-a'],
			['the subject when the token has neither', {}, machineToken.sub],
			[
				'the client id when the display name holds only format characters',
				{ name: '‮​', client_id: 'client-a' },
				'client-a',
			],
			[
				'the client id when the display name holds only an invisible filler',
				{ name: 'ㅤ', client_id: 'client-a' },
				'client-a',
			],
			[
				'the display name without its control and format characters',
				{ name: 'De ploy\u0000 bot‮' },
				'Deploy bot',
			],
			[
				'the first 128 characters of a long display name',
				{ name: 'a'.repeat(200) },
				'a'.repeat(128),
			],
		])('names the account after %s', async (_label, claims, name) => {
			const source = await provisioningSource();

			const context = expectOk(
				await service.identify(verified(source, { ...machineToken, ...claims })),
			);

			expect((await accountOf(context.subject.id)).details.name).toBe(name);
		});

		it('gives the account a visible name when no claim holds a visible character', async () => {
			const source = await provisioningSource();

			const context = expectOk(
				await service.identify(verified(source, { ...machineToken, sub: 'ㅤ' })),
			);

			const { name } = (await accountOf(context.subject.id)).details;
			expect(name).toMatch(/[\p{L}\p{N}]/u);
			expect(name).not.toContain('ㅤ');
		});

		it.each<[string, () => Promise<RoleMappingInput>]>([
			[
				'a rule gives the admin role',
				async () => ({ instanceRoleRules: [instanceRule('global:admin')] }),
			],
			[
				'the fallback role is the admin role',
				async () => ({ fallbackInstanceRole: 'global:admin' }),
			],
			[
				'a rule gives a custom role with a scope that a service account cannot have',
				async () => {
					const role = await createCustomRoleWithScopeSlugs(['tag:read', 'user:create'], {
						roleType: 'global',
					});
					return { instanceRoleRules: [instanceRule(role.slug)] };
				},
			],
			[
				'a rule gives block access',
				async () => ({ instanceRoleRules: [instanceRule(BLOCK_ACCESS_ASSIGNMENT)] }),
			],
			[
				'the fallback is block access',
				async () => ({ fallbackInstanceRole: BLOCK_ACCESS_ASSIGNMENT }),
			],
		])('refuses the token and creates nothing when %s', async (_label, roleMapping) => {
			const source = await provisioningSource(await roleMapping());
			const before = await counts();

			const result = await service.identify(verified(source, machineToken));

			expect(rejectReason(result)).toBe('no-role');
			expect(await counts()).toEqual(before);
			expect(provisionedEvents()).toHaveLength(0);
		});

		it('gives the account a custom role that holds only scopes a service account can have', async () => {
			const role = await createCustomRoleWithScopeSlugs(['tag:read', 'variable:read'], {
				roleType: 'global',
			});
			const source = await provisioningSource({ instanceRoleRules: [instanceRule(role.slug)] });

			const context = expectOk(await service.identify(verified(source, machineToken)));

			expect(await roleOf(context.subject.id)).toBe(role.slug);
			// The first request must already hold the scopes of the role.
			expect(context.subject.role.scopes.map(({ slug }) => slug).sort()).toEqual([
				'tag:read',
				'variable:read',
			]);
			expect(emit).toHaveBeenCalledWith(PROVISIONED, expect.objectContaining({ role: role.slug }));
		});

		it('lets a role rule read the kind of the token', async () => {
			const source = await provisioningSource(
				{
					instanceRoleRules: [instanceRule(BLOCK_ACCESS_ASSIGNMENT, '{{ $kind === "service" }}')],
				},
				{ provision: { person: 'jit', service: 'jit' } },
			);
			const before = await counts();

			const machine = await service.identify(verified(source, machineToken));
			const person = expectOk(
				await service.identify(
					verified(source, { sub: 'alice', email: 'alice@example.com', email_verified: true }),
				),
			);

			expect(rejectReason(machine)).toBe('no-role');
			expect((await counts()).accounts).toBe(before.accounts);
			expect(person.subject.type).toBe('person');
		});

		describe('with continuous role mapping', () => {
			const inGroup = '{{ $claims.groups.includes("ops") }}';
			const token = { ...machineToken, groups: ['ops'] };

			const boundAccount = async (roleMapping: RoleMappingInput) => {
				const source = await provisioningSource({ mode: 'continuous', ...roleMapping });
				const account = await createUser({ kind: 'service' });
				await bind(source, machineToken.sub, account.id, { provenance: 'jit' });
				return { source, account };
			};

			it.each<[string, () => Promise<string>]>([
				['the admin role', async () => 'global:admin'],
				[
					'a custom role with a scope that a service account cannot have',
					async () =>
						(
							await createCustomRoleWithScopeSlugs(['tag:read', 'user:create'], {
								roleType: 'global',
							})
						).slug,
				],
			])(
				'refuses a token whose rules give the account %s and leaves its role',
				async (_label, role) => {
					const { source, account } = await boundAccount({
						instanceRoleRules: [instanceRule(await role(), inGroup)],
					});

					const result = await service.identify(verified(source, token));

					expect(rejectReason(result)).toBe('no-role');
					expect(await roleOf(account.id)).toBe('global:member');
					expect(emit).not.toHaveBeenCalledWith(
						'sso-user-instance-role-updated',
						expect.anything(),
					);
				},
			);

			it('changes nothing for a token without a sub-identity on a source that requires one', async () => {
				const team = await createTeamProject();
				const role = await createCustomRoleWithScopeSlugs(['tag:read'], { roleType: 'global' });
				const source = await provisioningSource(
					{
						mode: 'continuous',
						instanceRoleRules: [instanceRule(role.slug, inGroup)],
						projectRoleRules: [
							{
								id: 'p1',
								expression: inGroup,
								role: 'project:editor',
								projectId: team.id,
								enabled: true,
							},
						],
					},
					{ missingSubIdentity: 'refuse' },
				);
				const account = await createUser({ kind: 'service' });
				const lastSeenAt = secondsAgo(7 * 86400);
				await bind(source, machineToken.sub, account.id, { provenance: 'jit', lastSeenAt });
				const before = await counts();
				const { jti: _jti, ...withoutTokenId } = token;

				const result = await service.identify(verified(source, withoutTokenId));

				expect(rejectReason(result)).toBe('not-an-access-token');
				// A refused request must leave the account as it was.
				expect(await roleOf(account.id)).toBe('global:member');
				expect(await counts()).toEqual(before);
				expect((await readBinding(source, machineToken.sub)).lastSeenAt?.getTime()).toBe(
					lastSeenAt.getTime(),
				);
				expect(emit).not.toHaveBeenCalledWith('sso-user-instance-role-updated', expect.anything());
			});

			it('writes a mapped role that a service account can have', async () => {
				const role = await createCustomRoleWithScopeSlugs(['tag:read'], { roleType: 'global' });
				const { source, account } = await boundAccount({
					instanceRoleRules: [instanceRule(role.slug, inGroup)],
				});

				const context = expectOk(await service.identify(verified(source, token)));

				expect(context.subject.role.slug).toBe(role.slug);
				expect(await roleOf(account.id)).toBe(role.slug);
			});

			// With the kind read, the request is refused for its kind. Without it, the role limit must hold alone.
			it.each([
				['read', 'true', 'invalid-kind'],
				['not read', '', 'no-role'],
			])(
				'keeps a person role away from a service account that a concurrent first request bound, with the kind %s',
				async (_label, flag, reason) => {
					vi.stubEnv(FLAG, flag);
					const email = 'alice@example.com';
					const source = await provisioningSource(
						{ mode: 'continuous', instanceRoleRules: [instanceRule('global:admin', inGroup)] },
						{ linkByEmail: 'verified-only' },
					);
					await createUser({ email });
					const account = await createUser({ kind: 'service' });
					// The row of the other request lands in the same transaction, as in the link-by-email race.
					const repository = Container.get(TrustedSourceIdentityRepository);
					const original = repository.insertIfAbsent.bind(repository);
					vi.spyOn(repository, 'insertIfAbsent').mockImplementationOnce(async (row, ctx) => {
						await original({ ...row, userId: account.id, provenance: 'jit' }, ctx);
						await original(row, ctx);
					});

					const result = await service.identify(
						verified(source, { sub: 'shared', email, email_verified: true, groups: ['ops'] }),
					);

					expect(rejectReason(result)).toBe(reason);
					expect(await roleOf(account.id)).toBe('global:member');
				},
			);
		});

		it('refuses a person token for a subject that is linked to a service account, and logs the source', async () => {
			const source = await provisioningSource();
			const account = expectOk(await service.identify(verified(source, machineToken))).subject;
			const lastSeenAt = secondsAgo(7 * 86400);
			await bindings.update({ sourceId: source.id, subject: machineToken.sub }, { lastSeenAt });
			const warn = vi.spyOn(Logger.prototype, 'warn');

			// The same subject, with no claim that marks a machine.
			const result = await service.identify(verified(source, { sub: machineToken.sub, jti: 't2' }));

			expect(result).toEqual({
				ok: false,
				reason: 'invalid-kind',
				detail: 'a person token cannot act as a service account',
			});
			// The exact metadata: the line must hold nothing from the token.
			expect(warn).toHaveBeenCalledWith(expect.any(String), {
				sourceId: source.id,
				userId: account.id,
			});
			expect((await readBinding(source, machineToken.sub)).lastSeenAt?.getTime()).toBe(
				lastSeenAt.getTime(),
			);
		});

		it('provisions a service account for the subject after its person account is deleted', async () => {
			const source = await provisioningSource();
			const member = await createMember();
			await bind(source, machineToken.sub, member.id, { provenance: 'jit' });
			expect(rejectReason(await service.identify(verified(source, machineToken)))).toBe(
				'invalid-kind',
			);

			// The deletion of the account removes its link, so the subject is free again.
			await users.delete({ id: member.id });
			const context = expectOk(await service.identify(verified(source, machineToken)));

			expect(context.subject.type).toBe('service');
			expect(await readBinding(source, machineToken.sub)).toMatchObject({
				userId: context.subject.id,
				provenance: 'jit',
			});
		});

		it('refuses a first token without a sub-identity on a source that requires one, and creates nothing', async () => {
			const source = await provisioningSource({}, { missingSubIdentity: 'refuse' });
			const before = await counts();
			const { jti: _jti, ...withoutTokenId } = machineToken;

			const result = await service.identify(verified(source, withoutTokenId));

			expect(rejectReason(result)).toBe('not-an-access-token');
			expect(await counts()).toEqual(before);
		});

		// Guards: a refusal is also the result before provisioning exists.
		it.each([
			['is longer than 255 characters', 'a'.repeat(256)],
			['holds a control character', 'client\u0000a'],
			['holds a format character', 'client‮a'],
		])('creates no account for a subject that %s', async (_label, sub) => {
			const source = await provisioningSource();
			const before = await counts();

			const result = await service.identify(verified(source, { ...machineToken, sub }));

			expect(rejectReason(result)).toBe('provision-refused');
			expect(await counts()).toEqual(before);
		});

		it('provisions an account for a subject of 255 characters', async () => {
			const source = await provisioningSource();
			const sub = 'a'.repeat(255);

			const context = expectOk(await service.identify(verified(source, { ...machineToken, sub })));

			expect(await readBinding(source, sub)).toMatchObject({ userId: context.subject.id });
		});

		it('applies the subject limits to service tokens only', async () => {
			const source = await provisioningSource();
			const member = await createMember();
			const sub = 'a'.repeat(256);
			await bind(source, sub, member.id);

			const context = expectOk(await service.identify(verified(source, { sub })));

			expect(context.subject.id).toBe(member.id);
		});

		it('creates no service account for a person token', async () => {
			const source = await provisioningSource();
			const before = await counts();

			const result = await service.identify(
				verified(source, { sub: 'alice', email: 'alice@example.com', email_verified: true }),
			);

			expect(rejectReason(result)).toBe('provision-refused');
			expect(await counts()).toEqual(before);
		});

		it('provisions nothing when the service accounts feature is off', async () => {
			vi.stubEnv(FLAG, '');
			const source = await provisioningSource();
			const before = await counts();

			const result = await service.identify(verified(source, machineToken));

			expect(rejectReason(result)).toBe('provision-refused');
			expect(await counts()).toEqual(before);
		});

		it('refuses a token of a provisioned account that an admin disabled', async () => {
			const source = await provisioningSource();
			const first = expectOk(await service.identify(verified(source, machineToken)));
			await Container.get(ServiceAccountRepository).setDisabled(first.subject.id, true);
			const before = await counts();

			const result = await service.identify(verified(source, machineToken));

			expect(rejectReason(result)).toBe('user-disabled');
			expect(await counts()).toEqual(before);
		});

		it('does not run a request again after an error that is not a lost race', async () => {
			const source = await provisioningSource();
			const before = await counts();
			const findBySubject = vi
				.spyOn(Container.get(TrustedSourceIdentityRepository), 'findBySubject')
				.mockRejectedValueOnce(new Error('connection lost'));

			await expect(service.identify(verified(source, machineToken))).rejects.toThrow(
				'connection lost',
			);

			expect(findBySubject).toHaveBeenCalledTimes(1);
			expect(await counts()).toEqual(before);
		});

		it('provisions one time when a unique conflict is not a link of another request', async () => {
			const source = await provisioningSource();
			const before = await counts();
			const conflict = new QueryFailedError(
				'INSERT',
				[],
				Object.assign(new Error('duplicate key value'), { code: '23505' }),
			);
			const create = vi
				.spyOn(Container.get(TrustedSourceIdentityRepository), 'createServiceAccountWithBinding')
				.mockRejectedValueOnce(conflict);

			await expect(service.identify(verified(source, machineToken))).rejects.toBe(conflict);

			expect(create).toHaveBeenCalledTimes(1);
			expect(await counts()).toEqual(before);
			expect(provisionedEvents()).toHaveLength(0);
		});

		it('does not run the request of a person again after it loses a race on the email', async () => {
			const email = 'alice@example.com';
			const source = await provisioningSource(
				{},
				{ linkByEmail: 'verified-only', provision: { person: 'jit', service: 'jit' } },
			);
			await createUser({ email });
			// This request finds no person, as if the other request had not committed yet.
			const findUserByEmail = vi
				.spyOn(Container.get(TrustedSourceIdentityRepository), 'findUserByEmail')
				.mockResolvedValueOnce(null);

			await expect(
				service.identify(verified(source, { sub: 'alice', email, email_verified: true })),
			).rejects.toThrow();

			expect(findUserByEmail).toHaveBeenCalledTimes(1);
			expect(await bindings.count()).toBe(0);
		});

		it('resolves to the account of a concurrent first request and keeps no second account', async () => {
			const source = await provisioningSource();
			const first = expectOk(await service.identify(verified(source, machineToken)));
			const before = await counts();
			// This request reads no binding, as if the first request had not committed yet.
			const findBySubject = vi
				.spyOn(Container.get(TrustedSourceIdentityRepository), 'findBySubject')
				.mockResolvedValueOnce(null);

			const second = expectOk(
				await service.identify(verified(source, { ...machineToken, jti: 'token-2' })),
			);

			expect(second.subject.id).toBe(first.subject.id);
			expect(findBySubject).toHaveBeenCalledTimes(2);
			expect(await counts()).toEqual(before);
			expect(provisionedEvents()).toHaveLength(1);
		});
	});
});
