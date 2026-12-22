import { BLOCK_ACCESS_ASSIGNMENT } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, RoleService } from '@n8n/backend-services';
import {
	RoleMappingProxyService,
	type ResolvedRoles,
	type RoleMappingProvider,
} from '@n8n/backend-services/auth';
import { Time } from '@n8n/constants';
import {
	isUniqueConstraintError,
	isValidEmail,
	type OperationContext,
	principalFromUser,
	type Role,
	TransactionRunner,
	type User,
	UserRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import {
	type ExternalIdentity,
	IdentityService,
	type Reject,
	type Result,
	type TrustedSource,
	type Verified,
} from '@n8n/inbound-auth';
import {
	checkServiceAccountRole,
	GLOBAL_OWNER_ROLE_SLUG,
	isReservedGlobalRole,
	type PrincipalType,
	type Principal,
	type SecurityContext,
} from '@n8n/permissions';
import { UnexpectedError } from '@n8n/errors';

import { isServiceAccountsFeatureEnabled } from '@/services/service-accounts-flag';

import type { TrustedSourceIdentityEntity } from '../database/entities/trusted-source-identity.entity';
import {
	type InsertTrustedSourceIdentityRow,
	TrustedSourceIdentityRepository,
} from '../database/repositories/trusted-source-identity.repository';
import { translateClaims } from './external-identity';

const UNLINKED_SERVICE_DETAIL = 'no account is linked to this service identity';
const UNUSABLE_SUBJECT_DETAIL = 'the subject of this service identity is not usable';
const PERSON_AS_SERVICE_DETAIL = 'a person token cannot act as a service account';
const SERVICE_AS_PERSON_DETAIL = 'a service token cannot act as a person';

// Stamp at most once a day so a busy caller does not write on every request.
function isStale(lastSeenAt: Date | null): boolean {
	return lastSeenAt === null || Date.now() - lastSeenAt.getTime() > Time.days.toMilliseconds;
}

const NO_SUB_IDENTITY: Reject = {
	ok: false,
	reason: 'not-an-access-token',
	detail: 'the token has no usable sub-identity',
};
/** True when the source refuses a service account token that names no login. */
const lacksRequiredSubIdentity = (source: TrustedSource, external: ExternalIdentity) =>
	source.config.identity.missingSubIdentity === 'refuse' && external.subIdentity === undefined;

const MAX_SUBJECT_LENGTH = 255;
// Control and format characters. Postgres refuses a NUL in a query parameter.
const isUsableSubject = (subject: string) =>
	subject.length <= MAX_SUBJECT_LENGTH && !/\p{C}/u.test(subject);

const MAX_ACCOUNT_NAME_LENGTH = 128;
const INVISIBLE = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
const FALLBACK_ACCOUNT_NAME = 'Service account';

function accountName({ displayName, clientId, subject }: ExternalIdentity): string {
	for (const candidate of [displayName, clientId, subject]) {
		const name = [...(candidate ?? '').replace(INVISIBLE, '').trim()]
			.slice(0, MAX_ACCOUNT_NAME_LENGTH)
			.join('');
		if (name !== '') return name;
	}
	return FALLBACK_ACCOUNT_NAME;
}

// A null password makes `User.computeIsPending` report a JIT user as pending, because it has no `AuthIdentity` row.
// The placeholder is not a bcrypt hash, so it never matches a login.
const PLACEHOLDER_PASSWORD = '!trusted-source-no-password';
// Matches the `firstName`/`lastName` column length on `User`.
const MAX_NAME_LENGTH = 32;

/**
 * A resolved principal plus the work to run once the transaction committed.
 * `onCommit` returns a principal when the work changed the role the transaction read.
 */
type Resolved = Result<{
	principal: Principal;
	onCommit?: () => Promise<Principal | undefined>;
}>;

function buildContext(
	verified: Verified,
	external: ExternalIdentity,
	subject: Principal,
	actor?: Principal,
): SecurityContext {
	return {
		...(actor ? { actor } : {}),
		subject,
		authMethod: 'oauth-access-token',
		subjectClaim: {
			sourceId: verified.source.id,
			issuer: verified.source.issuer,
			subject: external.subject,
		},
		// The token of a person can hold the same claim, so the claim alone does not decide.
		...(subject.type === 'service' &&
			external.subIdentity !== undefined && { subIdentityId: external.subIdentity }),
		clientId: external.clientId,
		tokenScopes: external.scopes,
		resource: verified.resource,
		grant: verified.grant,
		assurance: external.assurance,
	};
}

type MappedRoles = {
	instanceRole: string;
	projectRoles: { projectId: string; role: string }[];
	resolved: ResolvedRoles;
	managed: { instanceRole: boolean; projectRoles: boolean };
	provider: RoleMappingProvider;
	role?: Role;
};

/** Resolves the verified caller to an n8n user through the trusted-source binding table. */
@Service()
export class TrustedSourceIdentityService extends IdentityService {
	constructor(
		private readonly logger: Logger,
		private readonly identities: TrustedSourceIdentityRepository,
		private readonly users: UserRepository,
		private readonly txRunner: TransactionRunner,
		private readonly eventService: EventService,
		private readonly roleService: RoleService,
		private readonly roleMapping: RoleMappingProxyService,
	) {
		super();
	}

	// Runs inside the identity transaction: every read carries the context, because the pool may hold one connection.
	private async mapRoles(
		source: TrustedSource,
		external: ExternalIdentity,
		target: PrincipalType,
		ctx: OperationContext,
	): Promise<Result<MappedRoles>> {
		// No provider means the provisioning module did not load, for example because it is not licensed.
		const provider = this.roleMapping.getProvider();
		if (provider === null) return { ok: false, reason: 'no-role' };

		const { instanceRoleRules, projectRoleRules, fallbackInstanceRole } =
			source.config.identity.roleMapping;

		const resolved = await provider.resolveRoles(
			{ instanceRoleRules, projectRoleRules, fallbackInstanceRole: fallbackInstanceRole ?? '' },
			{
				$claims: external.raw,
				// `oauth2` labels the trusted-source protocol, so SSO rules copy over unchanged.
				$provider: 'oauth2',
				...(external.kind !== undefined && { $kind: external.kind }),
			},
			ctx,
		);

		const instanceRole = resolved.instanceRole.role;

		if (
			instanceRole === BLOCK_ACCESS_ASSIGNMENT ||
			!(await this.isAssignableInstanceRole(instanceRole, ctx))
		) {
			return { ok: false, reason: 'no-role' };
		}

		// A service account gets the role with its scopes, so that its first request holds them.
		let role: Role | undefined;
		if (target === 'service') {
			const found = await this.identities.findGlobalRole(instanceRole, ctx);
			const scopes = found?.scopes.map((scope) => scope.slug) ?? [];
			if (!found || !checkServiceAccountRole({ slug: found.slug, scopes }).ok) {
				return { ok: false, reason: 'no-role' };
			}
			role = found;
		}

		const projectRoles = [...resolved.projectRoles.values()].map(({ projectId, role }) => ({
			projectId,
			role,
		}));

		if (
			!(await this.identities.projectRolesExist(
				projectRoles.map(({ role }) => role),
				ctx,
			))
		) {
			return { ok: false, reason: 'no-role' };
		}

		return {
			ok: true,
			value: {
				instanceRole,
				role,
				projectRoles,
				resolved,
				managed: {
					instanceRole: instanceRoleRules.some((rule) => rule.enabled),
					projectRoles: projectRoleRules.some((rule) => rule.enabled),
				},
				provider,
			},
		};
	}

	// Returns no roles when the mode is not `continuous`, so callers need one branch for both modes.
	private async mapIfContinuous(
		source: TrustedSource,
		external: ExternalIdentity,
		target: PrincipalType,
		ctx: OperationContext,
	): Promise<Result<MappedRoles | undefined>> {
		if (source.config.identity.roleMapping.mode !== 'continuous') {
			return { ok: true, value: undefined };
		}
		return await this.mapRoles(source, external, target, ctx);
	}

	/**
	 * The kind of the token must equal the kind of the account, and the kind of an account never
	 * changes. An identity provider can give a client and a user the same subject, and a person
	 * account can stand in for a machine client from before service accounts. Returns the refusal,
	 * or nothing when the kinds agree or the kind was not read.
	 */
	private refuseOtherKind(
		source: TrustedSource,
		external: ExternalIdentity,
		account: User,
	): Reject | undefined {
		if (external.kind === undefined || external.kind === account.kind) return undefined;
		const machine = external.kind === 'service';
		this.logger.warn('Token kind differs from the kind of its account', {
			sourceId: source.id,
			userId: account.id,
			// An admin finds the account that stands in for the machine by its subject. The subject of
			// a service token passed the subject check or is an account id. The line holds nothing
			// else from the token.
			...(machine && { subject: external.subject }),
		});
		return {
			ok: false,
			reason: 'invalid-kind',
			detail: machine ? SERVICE_AS_PERSON_DETAIL : PERSON_AS_SERVICE_DETAIL,
		};
	}

	private async resolveByUserId(
		source: TrustedSource,
		external: ExternalIdentity,
	): Promise<Result<Principal>> {
		const user = await this.users.findByIdWithRole(external.subject);
		if (user === null) return { ok: false, reason: 'unknown-subject' };
		if (user.disabled) return { ok: false, reason: 'user-disabled' };
		return (
			this.refuseOtherKind(source, external, user) ?? { ok: true, value: principalFromUser(user) }
		);
	}

	private async acceptBinding(
		source: TrustedSource,
		binding: TrustedSourceIdentityEntity,
		external: ExternalIdentity,
		ctx: OperationContext,
		mapped?: MappedRoles,
	): Promise<Resolved> {
		if (binding.status !== 'active') return { ok: false, reason: 'binding-inactive' };
		if (binding.user.disabled) return { ok: false, reason: 'user-disabled' };

		const target = binding.user.kind;

		// Before any write: a refusal does not roll the transaction back.
		const otherKind = this.refuseOtherKind(source, external, binding.user);
		if (otherKind !== undefined) return otherKind;
		// The role mapping below writes roles after the commit, so a token that the source refuses
		// must stop here.
		if (target === 'service' && lacksRequiredSubIdentity(source, external)) return NO_SUB_IDENTITY;

		// Roles that `linkPerson` mapped are for a person. A service account gets its own mapping, with its limit.
		// A caller that already evaluated the rules passes the result, so the row is not evaluated twice.
		let mappedRoles = target === 'service' ? undefined : mapped;
		if (mappedRoles === undefined) {
			const result = await this.mapIfContinuous(source, external, target, ctx);
			if (!result.ok) return result;
			mappedRoles = result.value;
		}

		if (isStale(binding.lastSeenAt)) {
			await this.identities.touchLastSeen(binding.sourceId, binding.subject, new Date(), ctx);
		}

		// Holds the roles to write, so the closure below sees a narrowed value.
		const continuous =
			mappedRoles !== undefined &&
			binding.provenance === 'jit' &&
			binding.user.role.slug !== GLOBAL_OWNER_ROLE_SLUG
				? mappedRoles
				: undefined;

		return {
			ok: true,
			value: {
				principal: principalFromUser(binding.user),
				// Role writes run after the commit, because `changeUserRole` opens its own transaction.
				...(continuous && {
					onCommit: async () => {
						await continuous.provider.applyResolvedRoles(
							binding.user,
							continuous.resolved,
							continuous.managed,
						);
						// The request that changed the role must run with the new role, so re-read it.
						if (
							!continuous.managed.instanceRole ||
							binding.user.role.slug === continuous.instanceRole
						)
							return;
						const user = await this.users.findByIdWithRole(binding.user.id);
						return user === null ? undefined : principalFromUser(user);
					},
				}),
			},
		};
	}

	private async linkPerson(
		source: TrustedSource,
		external: ExternalIdentity,
		user: User,
		ctx: OperationContext,
	): Promise<Resolved> {
		const row: InsertTrustedSourceIdentityRow = {
			sourceId: source.id,
			subject: external.subject,
			userId: user.id,
			provenance: 'claim-match',
			status: 'active',
		};

		const mapped = await this.mapIfContinuous(source, external, 'person', ctx);
		if (!mapped.ok) return mapped;

		// Every policy check runs before the write, because a `Reject` does not roll the transaction back.
		await this.identities.insertIfAbsent(row, ctx);

		const binding = await this.identities.findBySubject(source.id, external.subject, ctx);
		if (binding === null) throw new UnexpectedError('Binding missing after insert');

		const accepted = await this.acceptBinding(source, binding, external, ctx, mapped.value);

		if (accepted.ok && binding.user.id === user.id) {
			return {
				ok: true,
				value: {
					principal: accepted.value.principal,
					onCommit: async () => {
						const refreshed = await accepted.value.onCommit?.();
						this.eventService.emit('trusted-source-identity-linked', {
							userId: user.id,
							sourceId: source.id,
							subject: external.subject,
							issuer: source.issuer,
							provenance: 'claim-match',
						});
						return refreshed;
					},
				},
			};
		}
		return accepted;
	}

	private async provisionService(
		source: TrustedSource,
		external: ExternalIdentity,
		ctx: OperationContext,
	): Promise<Resolved> {
		const identity = source.config.identity;
		if (identity.provision.service !== 'jit') {
			return { ok: false, reason: 'provision-refused', detail: UNLINKED_SERVICE_DETAIL };
		}
		// The config schema refuses this. It guards the type only.
		if (identity.roleMapping.mode === 'off') return { ok: false, reason: 'no-role' };
		if (lacksRequiredSubIdentity(source, external)) return NO_SUB_IDENTITY;

		const mapped = await this.mapRoles(source, external, 'service', ctx);
		if (!mapped.ok) return mapped;
		const { role, projectRoles } = mapped.value;
		if (role === undefined) throw new UnexpectedError('Role missing after mapping');

		const name = accountName(external);
		const account = await this.identities.createServiceAccountWithBinding(
			ctx,
			{ name, role },
			{ sourceId: source.id, subject: external.subject, provenance: 'jit', status: 'active' },
			projectRoles,
		);

		return {
			ok: true,
			value: {
				principal: principalFromUser(account),
				onCommit: async () => {
					this.eventService.emit('trusted-source-service-account-provisioned', {
						serviceAccountId: account.id,
						serviceAccountName: name,
						role: role.slug,
						sourceId: source.id,
						issuer: source.issuer,
						subject: external.subject,
					});
					return undefined;
				},
			},
		};
	}

	private async provisionPerson(
		source: TrustedSource,
		external: ExternalIdentity,
		ctx: OperationContext,
	): Promise<Resolved> {
		const { provision } = source.config.identity;

		if (provision.person === 'off') return { ok: false, reason: 'provision-refused' };

		const email = external.email;

		if (email === undefined || !isValidEmail(email))
			return { ok: false, reason: 'provision-refused' };

		// The config schema rejects jit provisioning without a role-mapping mode. This guards the type only.
		if (source.config.identity.roleMapping.mode === 'off') return { ok: false, reason: 'no-role' };

		const mapped = await this.mapRoles(source, external, 'person', ctx);
		if (!mapped.ok) return mapped;
		const { instanceRole: role, projectRoles } = mapped.value;

		const [firstName = '', ...rest] = (external.displayName ?? '').trim().split(/\s+/);

		const user = await this.identities.createUserWithBinding(
			ctx,
			{
				email,
				firstName: firstName.slice(0, MAX_NAME_LENGTH),
				lastName: rest.join(' ').slice(0, MAX_NAME_LENGTH),
				role: {
					slug: role,
				},
				password: PLACEHOLDER_PASSWORD,
			},
			{
				sourceId: source.id,
				subject: external.subject,
				provenance: 'jit',
				status: 'active',
			},
			projectRoles,
		);

		return {
			ok: true,
			value: {
				principal: principalFromUser(user),
				onCommit: async () => {
					this.eventService.emit('trusted-source-user-provisioned', {
						userId: user.id,
						sourceId: source.id,
						subject: external.subject,
						issuer: source.issuer,
						role,
					});
					return undefined;
				},
			},
		};
	}

	private async isAssignableInstanceRole(slug: string, ctx: OperationContext): Promise<boolean> {
		if (isReservedGlobalRole(slug)) return false;
		if (!(await this.identities.globalRoleExists(slug, ctx))) return false;
		return this.roleService.isRoleLicensed(slug);
	}

	private async linkOrProvisionPerson(
		source: TrustedSource,
		external: ExternalIdentity,
		ctx: OperationContext,
	): Promise<Resolved> {
		const { linkByEmail } = source.config.identity;

		if (linkByEmail === 'off') return { ok: false, reason: 'link-refused' };

		// The link rule decides which email claims identify a person, for linking and for provisioning alike.
		const mayUseEmail =
			linkByEmail === 'any' || (linkByEmail === 'verified-only' && external.emailVerified === true);
		const email = mayUseEmail ? external.email : undefined;

		if (email !== undefined) {
			const user = await this.identities.findUserByEmail(email, ctx);
			if (user !== null) {
				if (user.disabled) return { ok: false, reason: 'user-disabled' };
				if (user.role.slug === GLOBAL_OWNER_ROLE_SLUG) return { ok: false, reason: 'link-refused' };

				return await this.linkPerson(source, external, user, ctx);
			}
		}
		return await this.provisionPerson(source, { ...external, email }, ctx);
	}

	private async resolveOnce(source: TrustedSource, external: ExternalIdentity): Promise<Resolved> {
		return await this.txRunner.run({}, async (ctx): Promise<Resolved> => {
			const binding = await this.identities.findBySubject(source.id, external.subject, ctx);
			if (binding !== null) return await this.acceptBinding(source, binding, external, ctx);
			// A machine identity never becomes a person: no email link, and no person is created.
			if (external.kind === 'service') return await this.provisionService(source, external, ctx);
			return await this.linkOrProvisionPerson(source, external, ctx);
		});
	}

	private async resolveBinding(
		source: TrustedSource,
		external: ExternalIdentity,
	): Promise<Result<Principal>> {
		if (external.kind === 'service' && !isUsableSubject(external.subject)) {
			return { ok: false, reason: 'provision-refused', detail: UNUSABLE_SUBJECT_DETAIL };
		}
		let result: Resolved;
		try {
			result = await this.resolveOnce(source, external);
		} catch (error) {
			if (external.kind !== 'service' || !isUniqueConstraintError(error)) throw error;
			// The conflict is a lost race only when another first request committed a link for this
			// subject. That link resolves now. Without one, the error stands: nothing is provisioned twice.
			result = await this.txRunner.run({}, async (ctx): Promise<Resolved> => {
				const binding = await this.identities.findBySubject(source.id, external.subject, ctx);
				if (binding === null) throw error;
				return await this.acceptBinding(source, binding, external, ctx);
			});
		}
		if (result.ok) {
			const refreshed = await result.value.onCommit?.();
			return { ok: true, value: refreshed ?? result.value.principal };
		}

		return result;
	}

	async identify(verified: Verified): Promise<Result<SecurityContext>> {
		const { source } = verified;
		const identity = source.config.identity;
		// A surface can identify the user with another claim than the rest of the source.
		const subject = source.config.surfaces[verified.surface]?.subjectClaim;
		const claimMapping = subject ? { ...identity.claimMapping, subject } : identity.claimMapping;

		// The flag is read on each request, not once at start.
		const translated = await translateClaims(
			verified.claims,
			claimMapping,
			this.logger,
			isServiceAccountsFeatureEnabled(),
		);

		if (!translated.ok) return translated;

		const externalIdentity = translated.value;

		const resolved =
			identity.subject === 'n8n-user-id'
				? await this.resolveByUserId(source, externalIdentity)
				: await this.resolveBinding(source, externalIdentity);

		if (!resolved.ok) return resolved;

		if (resolved.value.type === 'service' && externalIdentity.subIdentity === undefined) {
			if (identity.missingSubIdentity === 'refuse') return NO_SUB_IDENTITY;
			// Audit events of this request cannot name the login. The line holds nothing from the token.
			this.logger.warn('Service account token has no usable sub-identity', {
				sourceId: source.id,
				userId: resolved.value.id,
			});
		}

		return {
			ok: true,
			value: buildContext(verified, externalIdentity, resolved.value),
		};
	}
}
