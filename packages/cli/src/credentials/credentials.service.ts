import type { CreateCredentialDto, CredentialConnectionStatus } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	CredentialRestrictionsProviderProxy,
	CredentialsFinderService,
	EventService,
	loginOf,
	RoleService,
} from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import {
	Project,
	TransactionRunner,
	CredentialIdConflictError,
	CredentialsEntity,
	DbLock,
	DbLockService,
	SharedCredentials,
	CredentialsRepository,
	InstanceCredentialAssignmentRepository,
	ProjectRepository,
	SharedCredentialsRepository,
	UserRepository,
} from '@n8n/db';
import type {
	CredentialUsageScope,
	ListQueryDb,
	SlimProject,
	User,
	ICredentialsDb,
	ScopesField,
	OperationContext,
	CredentialSharingRelation,
	ProjectRelation,
} from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { hasGlobalScope, type Scope } from '@n8n/permissions';
import { In, type EntityManager } from '@n8n/typeorm';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import cloneDeep from 'lodash/cloneDeep';
import isEqual from 'lodash/isEqual';
import {
	CredentialDataError,
	Credentials,
	ErrorReporter,
	UnrecognizedCredentialTypeError,
} from 'n8n-core';
import type {
	CredentialInformation,
	ICredentialDataDecryptedObject,
	ICredentialsDecrypted,
	ICredentialType,
	IDataObject,
	INodeParameters,
	INodeProperties,
	INodePropertyCollection,
} from 'n8n-workflow';
import {
	CREDENTIAL_BLANKING_VALUE,
	CREDENTIAL_EMPTY_VALUE,
	deepCopy,
	displayParameter,
	isCredentialDataEmpty,
	isExpression,
	isINodePropertyCollection,
	jsonParse,
	jsonStringify,
	NodeHelpers,
} from 'n8n-workflow';

import { CredentialTypes } from '@/credential-types';
import { createCredentialsFromCredentialsEntity, CredentialsHelper } from '@/credentials-helper';
import { CredentialsOverwrites } from '@/credentials-overwrites';
import { CredentialNotFoundError } from '@/errors/credential-not-found.error';
import { ManagedAppUnavailableError } from '@/errors/managed-app-unavailable.error';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks/credentials-permission-checker';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { ExternalHooks } from '@/external-hooks';
import { validateEntity } from '@/generic-helpers';
import { getChangedSharedFields } from '@/modules/dynamic-credentials.ee/services/shared-fields';
import { ExternalSecretsConfig } from '@/modules/external-secrets.ee/external-secrets.config';
import { SecretsProviderAccessCheckService } from '@/modules/external-secrets.ee/secret-provider-access-check.service.ee';
import { DCR_MANAGED_CREDENTIAL_FIELDS } from '@/oauth/dcr-managed-fields';
import { validateOAuthUrl } from '@/oauth/validate-oauth-url';
import { userHasScopes } from '@/permissions.ee/check-access';
import type { PolicyActor } from '@/policy/policy-enforcement-backend';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import type { CredentialRequest, ListQuery } from '@/requests';
import {
	type ConnectionTestOutcome,
	CredentialsTester,
} from '@/services/credentials-tester.service';
import { OwnershipService } from '@/services/ownership.service';
import { ProjectService } from '@/services/project.service.ee';

import { CredentialConnectionStatusProxy } from './credential-connection-status-proxy';
import {
	CredentialDependencyService,
	type CredentialDependencyFilter,
} from './credential-dependency.service';
import { getExternalSecretExpressionPaths } from './external-secrets.utils';
import { InstanceCredentialUseRegistry } from './instance-credential-use.registry';
import {
	parseCredentialDescription,
	validateAccessToReferencedSecretProviders,
	validateExternalSecretsPermissions,
} from './validation';

/** Sentinel placed at every leaf of a redacted httpCustomAuth JSON shape */
const CUSTOM_AUTH_JSON_REDACTED_VALUE = '***';

const CLIENT_CREDENTIALS_GRANT_TYPE = 'clientCredentials';

/**
 * Fields the authorization server reads to mint a client-credentials token. A
 * change to any of them makes the stored token the previous client's.
 */
const CLIENT_CREDENTIALS_TOKEN_FIELDS = [
	'grantType',
	'clientId',
	'clientCredentialType',
	'clientSecret',
	'privateKey',
	'certificate',
	'accessTokenUrl',
	'scope',
	'additionalBodyProperties',
] as const;

/**
 * Normalizes a credential field for comparison. The editor omits a displayed
 * field holding its default, so an absent, null and empty value all read as
 * "the user left it empty".
 */
function comparableCredentialField(value: unknown): string {
	if (value === undefined || value === null) return '';
	return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function parseHttpUrl(value: unknown): URL | undefined {
	if (typeof value !== 'string') return undefined;
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
	} catch {
		return undefined;
	}
}

export type CredentialsGetSharedOptions =
	| { allowGlobalScope: true; globalScope: Scope }
	| { allowGlobalScope: false };

type PrepareUpdateDataOptions = {
	/**
	 * When true, the existing oauthTokenData is NOT carried forward into the
	 * updated credential blob. Used on Static→Private toggle.
	 */
	clearOauthTokenData?: boolean;
	operationContext?: OperationContext;
	/**
	 * How to combine incoming `data` with the stored decrypted blob:
	 * - `unredact` (default): replace `***` redacted values from stored data
	 * - `replace`: use incoming data as-is
	 * - `partial`: merge stored + incoming, then unredact
	 */
	dataMerge?: 'unredact' | 'replace' | 'partial';
};

type GetManyOptions = {
	listQueryOptions?: ListQuery.Options & {
		relations?: CredentialSharingRelation[];
	};
	includeScopes?: boolean;
	includeData?: boolean;
	onlySharedWithMe?: boolean;
	includeGlobal?: boolean;
	includeRestrictions?: boolean;
	filters?: {
		externalSecretsStore?: string;
	};
};

type UpdateOptions = {
	/** When true, delete all per-user entries for this credential (Private→Static toggle). */
	deleteUserEntries?: boolean;
	/** Existing instance credential whose hook-mutated payload must be revalidated. */
	instanceCredential?: Pick<CredentialsEntity, 'id' | 'type'>;
	/** When provided, the returned entity is enriched with `connectedByMe` for this user. */
	user?: User;
};

type CreateCredentialOptions = CreateCredentialDto & {
	isManaged: boolean;
};

/**
 * How long a credential created for an OAuth popup may stay unauthorized before
 * the cleanup task deletes it. Well above the editor's own flow timeout, so only
 * flows the editor could not finish (reload, closed tab) reach the sweep.
 */
export const PENDING_AUTHORIZATION_GRACE_MS = 1 * Time.hours.toMilliseconds;

type InstanceCredentialWriteOptions = {
	/** Set when the caller already ran the external hooks before its transaction. */
	skipExternalHooks?: boolean;
	/** Carries hook mutations into the transaction. */
	encryptedData?: ICredentialsDb;
};

type InstanceCredentialHookPayload = ICredentialsDb &
	Partial<
		Pick<
			CredentialsEntity,
			| 'isGlobal'
			| 'isManaged'
			| 'isResolvable'
			| 'resolvableAllowFallback'
			| 'resolverId'
			| 'usageScope'
		>
	>;

type GetManyCredentialsOptions = {
	listQueryOptions: ListQuery.Options;
	includeGlobal: boolean;
	includeData: boolean;
	onlySharedWithMe: boolean;
	filters?: {
		dependency?: CredentialDependencyFilter;
	};
};

export type DecryptedCredentialListItem = ICredentialsDecrypted<ICredentialDataDecryptedObject> & {
	needsSetup?: boolean;
};

type CredentialsWithCount<T = CredentialsEntity> = {
	credentials: T[];
	count: number;
};

type WorkflowCredentialResult = {
	id: string;
	name: string;
	type: string;
	description?: string | null;
	createdAt: string;
	updatedAt: string;
	scopes: Scope[];
	isManaged: boolean;
	isGlobal: boolean;
	isResolvable: boolean;
	homeProject: SlimProject | null;
	sharedWithProjects: SlimProject[];
	currentUserHasAccess: boolean;
	sharedRoute: 'project' | 'personal';
} & CredentialConnectionStatus;

function resolveSharedRoute(isProjectRoute: boolean): 'project' | 'personal' {
	return isProjectRoute ? 'project' : 'personal';
}

/** Codes an auth probe must not treat as rejection, stored as a JSON array in the credential. */
function parseAcceptedStatusCodes(raw: unknown): number[] | undefined {
	if (typeof raw !== 'string' || raw.trim() === '') return undefined;
	const parsed = jsonParse<unknown>(raw, { fallbackValue: null });
	if (!Array.isArray(parsed)) return undefined;
	const codes = parsed.filter((code): code is number => Number.isInteger(code));
	return codes.length > 0 ? codes : undefined;
}

function isUnsetValue(value: unknown) {
	return value === undefined || value === null || value === '';
}

@Service()
export class CredentialsService {
	constructor(
		private readonly credentialsRepository: CredentialsRepository,
		private readonly credentialDependencyService: CredentialDependencyService,
		private readonly sharedCredentialsRepository: SharedCredentialsRepository,
		private readonly ownershipService: OwnershipService,
		private readonly logger: Logger,
		private readonly errorReporter: ErrorReporter,
		private readonly credentialsTester: CredentialsTester,
		private readonly externalHooks: ExternalHooks,
		private readonly credentialTypes: CredentialTypes,
		private readonly projectRepository: ProjectRepository,
		private readonly projectService: ProjectService,
		private readonly roleService: RoleService,
		private readonly userRepository: UserRepository,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly credentialsHelper: CredentialsHelper,
		private readonly credentialsOverwrites: CredentialsOverwrites,
		private readonly externalSecretsConfig: ExternalSecretsConfig,
		private readonly externalSecretsProviderAccessCheckService: SecretsProviderAccessCheckService,
		private readonly connectionStatusProxy: CredentialConnectionStatusProxy,
		private readonly instanceCredentialAssignmentRepository: InstanceCredentialAssignmentRepository,
		private readonly instanceCredentialUseRegistry: InstanceCredentialUseRegistry,
		private readonly dbLockService: DbLockService,
		private readonly eventService: EventService,
		private readonly transactionRunner: TransactionRunner,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly credentialsPermissionChecker: CredentialsPermissionChecker,
		private readonly credentialRestrictions: CredentialRestrictionsProviderProxy,
	) {}

	async countConnectedUsers(credentialId: string): Promise<number> {
		return await this.connectionStatusProxy.countConnectedUsers(credentialId);
	}

	/**
	 * Sets `connectedByMe` and `connectedAccountIdentifier` on every resolvable
	 * credential in `credentials`, using a single bulk lookup against the per-user
	 * storage. Static (non-resolvable) credentials are left untouched.
	 *
	 * Mutates in place; callers may pass entities, decrypted DTOs, or plain
	 * object literals — any shape that carries `id` and `isResolvable`.
	 */
	async populateConnectedByMe<T extends { id: string; isResolvable?: boolean }>(
		credentials: T[],
		user: User,
	): Promise<void> {
		const resolvable = credentials.filter((c) => c.isResolvable === true);
		if (resolvable.length === 0) return;

		const connections = await this.connectionStatusProxy.findMyConnections(
			user.id,
			resolvable.map((c) => c.id),
		);

		for (const c of resolvable) {
			const connection = connections.get(c.id);
			const enriched = c as T & CredentialConnectionStatus;
			enriched.connectedByMe = connection !== undefined;
			// The account the caller's own connection authenticates as. Only ever
			// their own — a connection is never labelled with someone else's account.
			enriched.connectedAccountIdentifier = connection?.accountIdentifier;
		}
	}

	async getMany(
		user: User,
		options: GetManyOptions & { includeData: true },
	): Promise<DecryptedCredentialListItem[]>;
	async getMany(user: User, options?: GetManyOptions): Promise<CredentialsEntity[]>;
	async getMany(
		user: User,
		options: GetManyOptions = {},
	): Promise<DecryptedCredentialListItem[] | CredentialsEntity[]> {
		const { credentials } = await this.getManyAndCount(user, options);
		return credentials;
	}

	async getManyAndCount(
		user: User,
		options: GetManyOptions & { includeData: true },
	): Promise<CredentialsWithCount<DecryptedCredentialListItem>>;
	async getManyAndCount(user: User, options?: GetManyOptions): Promise<CredentialsWithCount>;
	async getManyAndCount(
		user: User,
		{
			listQueryOptions = {},
			includeScopes = false,
			includeData = false,
			onlySharedWithMe = false,
			includeGlobal = false,
			includeRestrictions = false,
			filters = {},
		}: GetManyOptions = {},
	): Promise<CredentialsWithCount<DecryptedCredentialListItem | CredentialsEntity>> {
		const { externalSecretsStore } = filters;
		const returnAll = hasGlobalScope(user, 'credential:list');
		const isDefaultSelect = !listQueryOptions.select;
		const dependencyFilter = externalSecretsStore
			? await this.credentialDependencyService.resolveExternalSecretsStoreDependencyFilter(
					externalSecretsStore,
				)
			: undefined;

		if (externalSecretsStore && !dependencyFilter) {
			return { credentials: [], count: 0 };
		}

		// Auto-enable includeScopes when includeData is requested
		if (includeData) {
			includeScopes = true;
		}

		const fetchOptions: GetManyCredentialsOptions = {
			listQueryOptions,
			includeGlobal,
			includeData,
			onlySharedWithMe,
			filters: { dependency: dependencyFilter },
		};

		const { credentials, count } = returnAll
			? await this.getManyForAdminUser(user, fetchOptions)
			: await this.getManyForMemberUser(user, fetchOptions);

		const enriched = await this.enrichCredentials(
			credentials,
			user,
			isDefaultSelect,
			includeScopes,
			includeData,
			listQueryOptions,
			onlySharedWithMe,
		);
		// A custom select can leave out the home project, so the verdicts would be wrong.
		if (includeRestrictions && isDefaultSelect) {
			const { projectId } = listQueryOptions.filter ?? {};
			await this.addRestrictions(enriched, typeof projectId === 'string' ? projectId : undefined);
		}

		return { credentials: enriched, count };
	}

	/**
	 * Workflows of the listed project use its credentials, shared ones too, so a project list is
	 * judged by that project. Other lists judge each credential by its home project.
	 */
	private async addRestrictions(
		credentials: Array<{ type: string; homeProject?: { id: string } | null }>,
		listedProjectId?: string,
	): Promise<void> {
		try {
			const restrictions = await this.credentialRestrictions.findRestrictions(
				credentials.map(({ type, homeProject }) => ({
					type,
					projectId: listedProjectId ?? homeProject?.id ?? null,
				})),
			);
			credentials.forEach((credential, index) => {
				const restriction = restrictions[index];
				if (restriction) Object.assign(credential, { restriction });
			});
		} catch (error) {
			this.logger.warn('Failed to resolve credential restrictions for the credentials list', {
				error: ensureError(error),
			});
		}
	}

	private async getManyForAdminUser(
		user: User,
		{
			listQueryOptions,
			includeGlobal,
			includeData,
			onlySharedWithMe,
			filters,
		}: GetManyCredentialsOptions,
	): Promise<CredentialsWithCount> {
		const { dependency: dependencyFilter } = filters ?? {};

		// If onlySharedWithMe or dependency filtering is requested, use subquery approach.
		if (onlySharedWithMe || dependencyFilter) {
			const sharingOptions = {
				...(onlySharedWithMe ? { onlySharedWithMe: true } : {}),
			};
			return await this.credentialsRepository.getManyAndCountWithSharingSubquery(
				user,
				sharingOptions,
				{
					...listQueryOptions,
					...(includeData ? { includeData: true } : {}),
					...(includeGlobal ? { includeGlobal: true } : {}),
					filters: {
						dependency: dependencyFilter,
					},
				},
			);
		}

		await this.applyPersonalProjectFilter(listQueryOptions);

		const [credentials, count] = await this.credentialsRepository.findManyAndCount({
			...listQueryOptions,
			...(includeData ? { includeData: true } : {}),
			...(includeGlobal ? { includeGlobal: true } : {}),
		});

		return { credentials, count };
	}

	private async getManyForMemberUser(
		user: User,
		{
			listQueryOptions,
			includeGlobal,
			includeData,
			onlySharedWithMe,
			filters,
		}: GetManyCredentialsOptions,
	): Promise<CredentialsWithCount> {
		const { dependency: dependencyFilter } = filters ?? {};

		let isPersonalProject = false;
		let personalProjectOwnerId: string | null = null;

		// Check if filtering by personal project
		if (listQueryOptions.filter?.projectId) {
			const project = await this.projectRepository.findOneBy({
				id: listQueryOptions.filter.projectId as string,
			});
			if (!project) {
				return { credentials: [], count: 0 };
			}
			isPersonalProject = project.type === 'personal';
			personalProjectOwnerId = project.creatorId;
		}

		// Prepare sharing options for the subquery
		const sharingOptions: {
			scopes?: Scope[];
			projectRoles?: string[];
			credentialRoles?: string[];
			isPersonalProject?: boolean;
			personalProjectOwnerId?: string;
			onlySharedWithMe?: boolean;
		} = {};

		if (isPersonalProject && personalProjectOwnerId) {
			// Prevent users from accessing another user's personal project credentials
			if (personalProjectOwnerId !== user.id && !hasGlobalScope(user, 'credential:read')) {
				return { credentials: [], count: 0 };
			}
			sharingOptions.isPersonalProject = true;
			sharingOptions.personalProjectOwnerId = personalProjectOwnerId;
		} else if (onlySharedWithMe) {
			sharingOptions.onlySharedWithMe = true;
		} else {
			// Get roles from scopes
			const projectRoles = await this.roleService.rolesWithScope('project', ['credential:read']);
			const credentialRoles = await this.roleService.rolesWithScope('credential', [
				'credential:read',
			]);
			sharingOptions.scopes = ['credential:read'];
			sharingOptions.projectRoles = projectRoles;
			sharingOptions.credentialRoles = credentialRoles;
		}

		return await this.credentialsRepository.getManyAndCountWithSharingSubquery(
			user,
			sharingOptions,
			{
				...listQueryOptions,
				...(includeData ? { includeData: true } : {}),
				...(includeGlobal ? { includeGlobal: true } : {}),
				filters: {
					dependency: dependencyFilter,
				},
			},
		);
	}

	private async applyPersonalProjectFilter(listQueryOptions: ListQuery.Options): Promise<void> {
		const projectId =
			typeof listQueryOptions.filter?.projectId === 'string'
				? listQueryOptions.filter.projectId
				: undefined;

		if (!projectId) {
			return;
		}

		let project: Project | undefined;
		try {
			project = await this.projectService.getProject(projectId);
		} catch {}

		if (project?.type === 'personal') {
			listQueryOptions.filter = {
				...listQueryOptions.filter,
				withRole: 'credential:owner',
			};
		}
	}

	private async enrichCredentials(
		credentials: CredentialsEntity[],
		user: User,
		isDefaultSelect: boolean,
		includeScopes: boolean,
		includeData: boolean,
		listQueryOptions: ListQuery.Options,
		onlySharedWithMe: boolean,
	): Promise<DecryptedCredentialListItem[] | CredentialsEntity[]> {
		if (isDefaultSelect) {
			// Since we're filtering using project ID as part of the relation,
			// we end up filtering out all the other relations, meaning that if
			// it's shared to a project, it won't be able to find the home project.
			// To solve this, we have to get all the relation now, even though
			// we're deleting them later.
			credentials = await this.populateSharedRelations(
				credentials,
				listQueryOptions,
				onlySharedWithMe,
			);
		}

		if (includeScopes) {
			credentials = await this.addScopesToCredentials(credentials, user);
		}

		if (includeData) {
			const decrypted = await this.addDecryptedDataToCredentials(credentials);
			await this.populateConnectedByMe(decrypted, user);
			return decrypted;
		}

		await this.populateConnectedByMe(credentials, user);
		return credentials;
	}

	private async populateSharedRelations(
		credentials: CredentialsEntity[],
		listQueryOptions: ListQuery.Options,
		onlySharedWithMe: boolean,
	): Promise<CredentialsEntity[]> {
		const needsRelations =
			listQueryOptions.filter?.shared &&
			typeof listQueryOptions.filter.shared === 'object' &&
			'projectId' in listQueryOptions.filter.shared
				? listQueryOptions.filter.shared.projectId
				: onlySharedWithMe;

		if (needsRelations) {
			const relations = await this.sharedCredentialsRepository.getAllRelationsForCredentials(
				credentials.map((c) => c.id),
			);
			credentials.forEach((c) => {
				c.shared = relations.filter((r) => r.credentialsId === c.id);
			});
		}

		return credentials.map((c) => this.ownershipService.addOwnedByAndSharedWith(c));
	}

	private async addScopesToCredentials(
		credentials: CredentialsEntity[],
		user: User,
	): Promise<CredentialsEntity[]> {
		const projectRelations = await this.projectService.getProjectRelationsForUser(user);
		return credentials.map((c) => this.roleService.addScopes(c, user, projectRelations));
	}

	private async addDecryptedDataToCredentials(
		credentials: CredentialsEntity[],
	): Promise<DecryptedCredentialListItem[]> {
		return await Promise.all(
			credentials.map(async (c: CredentialsEntity & ScopesField) => {
				if (!c.scopes.includes('credential:update')) {
					return { ...c, data: undefined } satisfies DecryptedCredentialListItem;
				}

				const { data, needsSetup } = await this.readListData(c);

				// We never want to expose the oauthTokenData to the frontend, but it
				// expects it to check if the credential is already connected.
				if (data.oauthTokenData) {
					data.oauthTokenData = true;
				}

				return { ...c, data, needsSetup } satisfies DecryptedCredentialListItem;
			}),
		);
	}

	/** Judges "needs setup" on the raw data, because the redacted data shows an empty password as set. */
	private async readListData(
		credential: CredentialsEntity,
	): Promise<{ data: ICredentialDataDecryptedObject; needsSetup: boolean }> {
		let raw: ICredentialDataDecryptedObject;
		try {
			raw = await this.decryptOrFail(credential);
		} catch (error) {
			if (error instanceof CredentialDataError) {
				this.reportUnreadableData(error, credential);
				return { data: {}, needsSetup: !credential.isResolvable };
			}
			throw error;
		}

		// Stored JSON can decrypt to a value that is not an object, which `redact` cannot read.
		if (!isRecord(raw)) return { data: {}, needsSetup: !credential.isResolvable };

		let needsSetup = false;
		if (!credential.isResolvable) {
			try {
				needsSetup = this.hasNoDecryptedData(credential.type, raw);
			} catch (error) {
				// One credential with a broken type must not stop the whole list from loading.
				this.errorReporter.error(error, {
					extra: { credentialId: credential.id },
					tags: { credentialType: credential.type },
				});
				needsSetup = isCredentialDataEmpty(raw);
			}
		}

		return { data: this.redact(raw, credential), needsSetup };
	}

	/** The usage scope of each credential in `ids` that exists. Does not check access. */
	async findUsageScopes(ids: string[]): Promise<Map<string, CredentialUsageScope>> {
		if (ids.length === 0) return new Map();
		const [existingIds, nonProject] = await Promise.all([
			this.credentialsRepository.findExistingIds(ids),
			this.credentialsRepository.findNonProjectCredentialsByIds(ids),
		]);
		const instanceIds = new Set(nonProject.map(({ id }) => id));
		return new Map(existingIds.map((id) => [id, instanceIds.has(id) ? 'instance' : 'project']));
	}

	/**
	 * Returns credentials the user can use in this workflow or project: shared
	 * with it directly, global, or owned by the user's own personal project while
	 * the user also belongs to it (the personal route). A credential shared with
	 * the project but not with the requesting user, and not reachable via either
	 * of those routes, is excluded.
	 * @param user The user making the request
	 * @param options.workflowId The workflow that is being edited
	 * @param options.projectId The project owning the workflow This is useful
	 * for workflows that have not been saved yet.
	 * @param options.excludePersonalRoute Skip the personal route, which lets a
	 * user bring their own personal credentials into a team project they are a
	 * member of. Skill sources set this. The instance-wide shortcut for owners
	 * and admins in their personal project stays in place.
	 * @param options.excludeResolvable Skip credentials that need an end-user identity.
	 */
	async getCredentialsAUserCanUseInAWorkflow(
		user: User,
		options: ({ workflowId: string } | { projectId: string }) & {
			excludePersonalRoute?: boolean;
			excludeResolvable?: boolean;
		},
	): Promise<WorkflowCredentialResult[]> {
		const [projectRelations, allCredentials, workflowCredentials] = await Promise.all([
			// necessary to get the scopes
			this.projectService.getProjectRelationsForUser(user),
			// get all credentials the user has access to (including global credentials)
			this.credentialsFinderService.findCredentialsForUser(user, ['credential:read']),
			// get all credentials the workflow or project has access to
			'workflowId' in options
				? this.findAllCredentialIdsForWorkflow(options.workflowId)
				: this.findAllCredentialIdsForProject(options.projectId),
		]);
		const credentialIdsForWorkflow = new Set(workflowCredentials.map((c) => c.id));

		const personalRouteCredentialIds = options.excludePersonalRoute
			? new Set<string>()
			: await this.findPersonalRouteCredentialIds(user, allCredentials, projectRelations, options);

		// the union of all three is every credential the user can use in this
		// workflow or project
		const usableCredentials = allCredentials.filter(
			(c) =>
				(!options.excludeResolvable || !c.isResolvable) &&
				(credentialIdsForWorkflow.has(c.id) || personalRouteCredentialIds.has(c.id) || c.isGlobal),
		);

		if (usableCredentials.length > 0) {
			const relations = await this.sharedCredentialsRepository.getAllRelationsForCredentials(
				usableCredentials.map((c) => c.id),
			);
			const relationsByCredentialId = new Map<string, SharedCredentials[]>();
			for (const relation of relations) {
				const credentialRelations = relationsByCredentialId.get(relation.credentialsId);
				if (credentialRelations) credentialRelations.push(relation);
				else relationsByCredentialId.set(relation.credentialsId, [relation]);
			}
			usableCredentials.forEach((c) => {
				c.shared = relationsByCredentialId.get(c.id) ?? [];
			});
		}

		const enriched = usableCredentials
			.map((c) => this.ownershipService.addOwnedByAndSharedWith(c))
			.map((c) => this.roleService.addScopes(c, user, projectRelations)) as Array<
			ListQueryDb.Credentials.WithOwnedByAndSharedWith & ScopesField
		>;

		const result = enriched.map((c) => ({
			id: c.id,
			name: c.name,
			type: c.type,
			description: c.description,
			createdAt: c.createdAt.toISOString(),
			updatedAt: c.updatedAt.toISOString(),
			scopes: c.scopes,
			isManaged: c.isManaged,
			isGlobal: c.isGlobal,
			isResolvable: c.isResolvable,
			homeProject: c.homeProject,
			sharedWithProjects: c.sharedWithProjects,
			currentUserHasAccess: true,
			sharedRoute: resolveSharedRoute(credentialIdsForWorkflow.has(c.id) || c.isGlobal),
		}));

		await this.populateConnectedByMe(result, user);
		return result;
	}

	/**
	 * Credentials in `credentialIds` that this user can use in the project only
	 * through the personal route. A credential the project or the instance
	 * carries is not returned. Resolvable and pending-authorization credentials
	 * are excluded.
	 *
	 * Queries only `credentialIds` instead of loading all credentials for the
	 * user and project, because execution hot paths call this per request.
	 */
	async findPersonalRouteCredentials(
		userId: string,
		projectId: string,
		credentialIds: string[],
	): Promise<Array<{ id: string; name: string; type: string }>> {
		if (credentialIds.length === 0) return [];
		const user = await this.userRepository.findOne({
			where: { id: userId },
			relations: ['role'],
		});
		if (!user) return [];

		const [projectRelations, personalProject] = await Promise.all([
			this.projectService.getProjectRelationsForUser(user),
			this.projectService.getPersonalProject(user),
		]);
		if (
			!personalProject ||
			personalProject.id === projectId ||
			!projectRelations.some((relation) => relation.projectId === projectId)
		) {
			return [];
		}

		const readableIds = await this.credentialsFinderService.findCredentialIdsWithScopeForUser(
			credentialIds,
			user,
			['credential:read'],
		);
		if (readableIds.size === 0) return [];

		const credentials = await this.credentialsRepository.getManyByIds([...readableIds], {
			withSharings: true,
		});
		return credentials
			.filter(
				(credential) =>
					!credential.isResolvable &&
					!credential.isGlobal &&
					!credential.pendingAuthorizationExpiresAt &&
					credential.shared.some((share) => share.projectId === personalProject.id) &&
					!credential.shared.some((share) => share.projectId === projectId),
			)
			.map((credential) => ({
				id: credential.id,
				name: credential.name,
				type: credential.type,
			}));
	}

	/**
	 * The credentials the user can use in this workflow or project through their
	 * own access. The n8n Assistant offers only these.
	 */
	async getCredentialsAUserCanUseThemselves(
		user: User,
		options: Parameters<CredentialsService['getCredentialsAUserCanUseInAWorkflow']>[1],
	): Promise<WorkflowCredentialResult[]> {
		return await this.credentialsPermissionChecker.filterUsableThroughOwnAccess(
			user,
			await this.getCredentialsAUserCanUseInAWorkflow(user, options),
		);
	}

	/**
	 * The ids, among `candidateCredentials`, that the user can use here only
	 * via the personal route: granted to the user's own personal project (owned
	 * by it, or shared with it directly), where the user also belongs to the
	 * workflow's/project's project(s).
	 */
	private async findPersonalRouteCredentialIds(
		user: User,
		candidateCredentials: CredentialsEntity[],
		userProjectRelations: ProjectRelation[],
		options: { workflowId: string } | { projectId: string },
	): Promise<Set<string>> {
		const personalProject = await this.projectService.getPersonalProject(user);
		if (!personalProject) return new Set();

		const personalGrantCredentialIds = new Set(
			candidateCredentials
				.filter((c) => c.shared.some((s) => s.projectId === personalProject.id))
				.map((c) => c.id),
		);
		if (personalGrantCredentialIds.size === 0) return personalGrantCredentialIds;

		const targetProjectIds =
			'workflowId' in options
				? await this.projectService.findProjectsWorkflowIsIn(options.workflowId)
				: [options.projectId];

		const userIsMemberOfTargetProject = userProjectRelations.some((relation) =>
			targetProjectIds.includes(relation.projectId),
		);

		return userIsMemberOfTargetProject ? personalGrantCredentialIds : new Set();
	}

	async findAllGlobalCredentialIds(includeData: boolean = false): Promise<CredentialsEntity[]> {
		const globalCredentials = await this.credentialsRepository.findAllGlobalCredentials({
			includeData,
		});
		return globalCredentials;
	}

	async findAllCredentialIdsForWorkflow(workflowId: string): Promise<CredentialsEntity[]> {
		// If the workflow is owned by a personal project and the owner of the project
		// may use any credential on the instance, it can use all personal credentials.
		// Keyed on the personal-project owner, not the requester.
		const user = await this.userRepository.findPersonalOwnerForWorkflow(workflowId);
		if (user && hasGlobalScope(user, 'credential:use')) {
			return await this.credentialsRepository.findAllPersonalCredentials();
		}

		// Otherwise the workflow can only use credentials from projects it's part
		// of.
		return await this.credentialsRepository.findAllCredentialsForWorkflow(workflowId);
	}

	async findAllCredentialIdsForProject(projectId: string): Promise<CredentialsEntity[]> {
		// If this is a personal project and the owner of the project may use any
		// credential on the instance, then all workflows in that project can use all
		// credentials of all personal projects.
		const user = await this.userRepository.findPersonalOwnerForProject(projectId);
		if (user && hasGlobalScope(user, 'credential:use')) {
			return await this.credentialsRepository.findAllPersonalCredentials();
		}

		// Otherwise only the credentials in this project can be used.
		return await this.credentialsRepository.findAllCredentialsForProject(projectId);
	}

	/**
	 * Find one credential that an agent in this project can use, without loading
	 * every credential. Every agent turn resolves its model credential, and the
	 * full lists grow with the instance.
	 *
	 * The credential belongs to the project or is global, and needs no end-user
	 * identity. With a request user, the user must also be able to read it.
	 * Otherwise the personal route applies: the request user's own credential, or
	 * without a request user the acting user's (the publisher of a published run),
	 * in a project that user belongs to.
	 *
	 * For one ID this gives the same result as `getCredentialsAUserCanUseInAWorkflow`
	 * (with `excludeResolvable`) for a request user, and as the project and global
	 * lists followed by `findPersonalRouteCredentials` without one. One exception:
	 * without a request user, the project and global lists keep credentials that
	 * still wait for OAuth authorization. They have no token yet, so this drops them.
	 */
	async findCredentialAnAgentCanUse(
		credentialId: string,
		projectId: string,
		user?: User,
		actingUserId?: string,
	): Promise<Pick<CredentialsEntity, 'id' | 'name' | 'type'> | null> {
		const inProject = await this.findProjectCredentialAnAgentCanUse(credentialId, projectId, user);
		if (inProject) return inProject;
		const personalRouteUserId = user?.id ?? actingUserId;
		if (!personalRouteUserId) return null;
		const [personal] = await this.findPersonalRouteCredentials(personalRouteUserId, projectId, [
			credentialId,
		]);
		return personal ?? null;
	}

	/** A project or global credential that an agent can use, and the user can read when given. */
	private async findProjectCredentialAnAgentCanUse(
		credentialId: string,
		projectId: string,
		user?: User,
	): Promise<Pick<CredentialsEntity, 'id' | 'name' | 'type'> | null> {
		const personalOwner = await this.userRepository.findPersonalOwnerForProject(projectId);
		const credential = await this.credentialsRepository.findCredentialUsableInProject(
			credentialId,
			projectId,
			{
				anyPersonalCredential:
					personalOwner !== null && hasGlobalScope(personalOwner, 'credential:use'),
			},
		);
		if (!credential || credential.isResolvable) return null;

		if (user) {
			const readable = await this.credentialsFinderService.findCredentialForUser(
				credentialId,
				user,
				['credential:read'],
			);
			if (!readable) return null;
		}

		return { id: credential.id, name: credential.name, type: credential.type };
	}

	private applyDataMerge(
		incomingData: ICredentialDataDecryptedObject,
		decryptedData: ICredentialDataDecryptedObject,
		credentialType: string,
		dataMerge: NonNullable<PrepareUpdateDataOptions['dataMerge']>,
	): ICredentialDataDecryptedObject {
		if (dataMerge === 'replace') {
			return incomingData;
		}
		const dataToUnredact =
			dataMerge === 'partial' ? { ...decryptedData, ...incomingData } : incomingData;
		return this.unredact(
			dataToUnredact,
			decryptedData,
			this.getCredentialTypeProperties(credentialType),
		);
	}

	async prepareUpdateData(
		user: User,
		data: CredentialRequest.CredentialProperties,
		existingCredential: CredentialsEntity,
		options?: PrepareUpdateDataOptions,
	): Promise<CredentialsEntity> {
		const decryptedData = await this.decrypt(existingCredential, true);
		const dataMerge = options?.dataMerge ?? 'unredact';

		const mergedData = deepCopy(data);
		if (mergedData.description !== undefined) {
			mergedData.description = parseCredentialDescription(mergedData.description);
		}
		if (mergedData.data) {
			mergedData.data = this.applyDataMerge(
				mergedData.data,
				decryptedData,
				existingCredential.type,
				dataMerge,
			);
		}
		if (existingCredential.usageScope === 'instance') {
			await this.validateInstanceCredentialUpdate(
				existingCredential,
				mergedData.data ?? decryptedData,
				undefined,
				options?.operationContext,
			);
		} else {
			const projectOwningCredential = existingCredential.shared?.find(
				(shared) => shared.role === 'credential:owner',
			);
			if (!projectOwningCredential) {
				throw new NotFoundError(`Could not find owner for credential "${existingCredential.id}"`);
			}

			await validateExternalSecretsPermissions({
				user,
				projectId: projectOwningCredential.projectId,
				dataToSave: data.data,
				decryptedExistingData: decryptedData,
			});

			if (this.externalSecretsConfig.externalSecretsForProjects && data.data) {
				await validateAccessToReferencedSecretProviders(
					projectOwningCredential.projectId,
					data.data,
					this.externalSecretsProviderAccessCheckService,
					'update',
				);
			}
		}

		// This saves us a merge but requires some type casting. These
		// types are compatible for this case.
		const updateData = this.credentialsRepository.create(mergedData as ICredentialsDb);

		await validateEntity(updateData);

		// Keep oauth / DCR fields unless the caller replaces the blob or clears the token
		// (e.g. Static→Private toggle).
		if (dataMerge !== 'replace' && !options?.clearOauthTokenData) {
			// Runs before the token decision, so a DCR-owned field the UI never showed
			// counts as unchanged rather than as the user re-pointing the credential.
			this.restoreHiddenDcrFields(
				existingCredential.type,
				updateData.data as unknown as ICredentialDataDecryptedObject,
				decryptedData,
			);
			const dataToSave = updateData.data as unknown as ICredentialDataDecryptedObject;
			if (
				decryptedData.oauthTokenData &&
				!this.reissuesClientCredentialsToken(dataToSave, decryptedData) &&
				!this.changesOAuthApp(dataToSave, decryptedData)
			) {
				// @ts-expect-error data is typed as encrypted string
				updateData.data.oauthTokenData = decryptedData.oauthTokenData;
			}
		}

		if (updateData.data) {
			this.validateOAuthCredentialUrls(
				updateData.type,
				updateData.data as unknown as ICredentialDataDecryptedObject,
			);
		}
		return updateData;
	}

	/**
	 * Whether the update points a client-credentials grant at a different OAuth
	 * client, which makes the stored token belong to the previous one. Carrying it
	 * forward would keep every later request on the old client, because the grant
	 * only fetches a token when none is stored. Dropping it is free for this grant:
	 * the next execution mints a fresh token without any user action.
	 *
	 * A grant type that moves in or out of `clientCredentials` counts as a change
	 * too, since a token from one grant never applies to the other.
	 */
	private reissuesClientCredentialsToken(
		dataToSave: ICredentialDataDecryptedObject,
		storedData: ICredentialDataDecryptedObject,
	): boolean {
		if (
			dataToSave.grantType !== CLIENT_CREDENTIALS_GRANT_TYPE &&
			storedData.grantType !== CLIENT_CREDENTIALS_GRANT_TYPE
		) {
			return false;
		}

		return CLIENT_CREDENTIALS_TOKEN_FIELDS.some(
			(field) =>
				comparableCredentialField(dataToSave[field]) !==
				comparableCredentialField(storedData[field]),
		);
	}

	/**
	 * Whether the update points the credential at another OAuth app, for example
	 * from a custom app to the managed one. The stored token does not refresh with
	 * another app, so the user must connect again. A new secret alone keeps the app.
	 */
	private changesOAuthApp(
		dataToSave: ICredentialDataDecryptedObject,
		storedData: ICredentialDataDecryptedObject,
	): boolean {
		return (
			comparableCredentialField(dataToSave.clientId) !==
			comparableCredentialField(storedData.clientId)
		);
	}

	/**
	 * The frontend sends only displayed fields holding a non-default value, so a
	 * save would drop what dynamic client registration negotiated and leave the
	 * stored token unable to refresh. A displayed field stays the user's: its
	 * absence means they chose its default.
	 */
	private restoreHiddenDcrFields(
		credentialType: string,
		dataToSave: ICredentialDataDecryptedObject,
		storedData: ICredentialDataDecryptedObject,
	): void {
		let properties: INodeProperties[] | undefined;
		try {
			properties = this.credentialsHelper.getCredentialsProperties(credentialType);
		} catch {
			return;
		}
		if (!properties?.length) return;

		// Display rules read `useDynamicClientRegistration`, a hidden property that
		// is usually not stored, so defaults have to be filled in.
		const storedWithDefaults =
			NodeHelpers.getNodeParameters(
				properties,
				storedData as unknown as INodeParameters,
				true,
				true,
				null,
				null,
			) ?? {};

		for (const field of DCR_MANAGED_CREDENTIAL_FIELDS) {
			if (field in dataToSave || !(field in storedData)) continue;

			// An undeclared field has no way of being shown, so it is never the user's.
			const property = properties.find((candidate) => candidate.name === field);
			if (property && displayParameter(storedWithDefaults, property, null, null)) continue;

			dataToSave[field] = storedData[field];
		}
	}

	async createEncryptedData(credential: {
		id: string | null;
		name: string;
		type: string;
		data: ICredentialDataDecryptedObject;
	}): Promise<ICredentialsDb> {
		const credentials = new Credentials(
			{ id: credential.id, name: credential.name },
			credential.type,
		);

		await credentials.setData(credential.data);

		const newCredentialData = credentials.getDataToSave() as ICredentialsDb;

		// Add special database related data
		newCredentialData.updatedAt = new Date();

		return newCredentialData;
	}

	/**
	 * Clears a credential's stored OAuth token (and its derived account
	 * identifier), returning it to a disconnected state. The normal update path
	 * deliberately carries `oauthTokenData` forward, so a "Disconnect" action on a
	 * fixed OAuth credential needs this dedicated path.
	 */
	async clearOauthTokenData(credential: CredentialsEntity, actor: PolicyActor): Promise<void> {
		// Decrypt via the core credential so a decryption failure aborts the
		// disconnect. `this.decrypt` swallows CredentialDataError and returns `{}`,
		// which would otherwise overwrite the whole credential with empty data.
		const decryptedData = await createCredentialsFromCredentialsEntity(credential).getData();
		delete decryptedData.oauthTokenData;
		delete decryptedData.accountIdentifier;

		const newCredentialData = await this.createEncryptedData({
			id: credential.id,
			name: credential.name,
			type: credential.type,
			data: decryptedData,
		});

		await this.update(credential.id, newCredentialData, actor, decryptedData);
	}

	/**
	 * Decrypts a stored credential whose secret is about to leave n8n, such as a test call to its
	 * provider. Refuses what the credential policy blocks; `decrypt` stays for display and rewrite.
	 * Omit `projectId` to judge on the owning project. Pass `null` when the caller already found
	 * no owner: only instance policy applies, and the lookup is skipped.
	 */
	async decryptForUse(
		credential: CredentialsEntity,
		actor: PolicyActor,
		projectId?: string | null,
	): Promise<ICredentialDataDecryptedObject> {
		const judgedProjectId =
			projectId === undefined
				? ((await this.findCredentialOwningProject(credential.id))?.id ?? null)
				: projectId;
		await this.enforceCredentialUse(credential, actor, judgedProjectId);
		return await this.decrypt(credential, true);
	}

	async enforceCredentialUse(
		credential: Pick<ICredentialsDecrypted, 'id' | 'type'>,
		actor: PolicyActor,
		projectId: string | null,
	) {
		await this.policyEnforcementService.enforceCredentialDecrypt(
			{ credentialType: credential.type, credentialId: credential.id, consumer: null, projectId },
			actor,
		);
	}

	/**
	 * Decrypts the credentials data and redacts the content by default.
	 *
	 * If `includeRawData` is set to true it will not redact the data.
	 */
	async decrypt(credential: CredentialsEntity, includeRawData = false) {
		const coreCredential = createCredentialsFromCredentialsEntity(credential);
		try {
			const data = await coreCredential.getData();
			if (includeRawData) {
				return data;
			}
			return this.redact(data, credential);
		} catch (error) {
			if (error instanceof CredentialDataError) {
				this.reportUnreadableData(error, credential);
				return {};
			}
			throw error;
		}
	}

	private reportUnreadableData(error: CredentialDataError, credential: CredentialsEntity): void {
		this.errorReporter.error(error, {
			level: 'error',
			extra: { credentialId: credential.id },
			tags: { credentialType: credential.type },
		});
	}

	/**
	 * Decrypts the credentials data without redaction. Unlike `decrypt`, throws
	 * `CredentialDataError` when the stored data is missing or unreadable, for a caller that
	 * must not treat unreadable data as empty.
	 */
	async decryptOrFail(credential: CredentialsEntity): Promise<ICredentialDataDecryptedObject> {
		return await createCredentialsFromCredentialsEntity(credential).getData();
	}

	/**
	 * True when a credential has no data to connect with. Unreadable or malformed data counts as
	 * empty; the error is not reported here, because a caller such as the "Won't execute" filter
	 * would report it again on every request.
	 */
	async hasNoData(
		credential: CredentialsEntity,
		onUnreadable?: (error: CredentialDataError) => void,
	): Promise<boolean> {
		let data: ICredentialDataDecryptedObject;
		try {
			data = await this.decryptOrFail(credential);
		} catch (error) {
			if (error instanceof CredentialDataError) {
				onUnreadable?.(error);
				return true;
			}
			throw error;
		}
		return this.hasNoDecryptedData(credential.type, data);
	}

	private hasNoDecryptedData(
		credentialType: string,
		data: ICredentialDataDecryptedObject,
	): boolean {
		if (!isRecord(data)) return true;

		let properties: INodeProperties[];
		try {
			properties = this.credentialsHelper.getCredentialsProperties(credentialType);
		} catch (error) {
			// An uninstalled package can leave its credentials behind. Their properties, and so
			// their defaults, are not available; judge the stored data alone, rather than failing
			// the whole request for every other credential.
			if (error instanceof UnrecognizedCredentialTypeError) return isCredentialDataEmpty(data);
			throw error;
		}

		// Overwrites are never stored in the DB, and the editor strips them before saving; a run
		// fills them in, the same way `CredentialsHelper.applyDefaultsAndOverwrites` does.
		let filled: ICredentialDataDecryptedObject;
		try {
			// A copy, so the defaults filled in below never change the caller's data.
			filled = { ...this.credentialsOverwrites.applyOverwrite(credentialType, data) };
		} catch (error) {
			// Bound to a managed app the overwrites no longer hold: a run fails too, until the
			// credential is reconnected.
			if (error instanceof ManagedAppUnavailableError) return true;
			throw error;
		}

		// Fill in only a required field's own default, as a run would, so a credential left at
		// its defaults (Ollama's base URL) does not look empty. Most types mark no field required,
		// so the emptiness test below is their only check: filling an optional default, such as
		// GitHub's public server URL, would make an unset credential look filled.
		const required = properties.filter((property) => property.required);
		for (const property of required) {
			if (isUnsetValue(filled[property.name]) && !isUnsetValue(property.default)) {
				filled[property.name] = property.default as CredentialInformation;
			}
		}

		// Display rules read optional fields too, such as Azure OpenAI's `endpointType`, which is
		// not stored at its default; so visibility is judged with every default filled in.
		const withAllDefaults =
			NodeHelpers.getNodeParameters(
				properties,
				filled as unknown as INodeParameters,
				true,
				true,
				null,
				null,
			) ?? {};

		// One filled-in default is not enough: every required field a form would still show needs
		// a value, or FTP's defaulted port with no host would look ready to connect with.
		const hasUnmetRequiredField = required.some(
			(property) =>
				isUnsetValue(filled[property.name]) &&
				displayParameter(withAllDefaults, property, null, null),
		);

		return hasUnmetRequiredField || isCredentialDataEmpty(filled);
	}

	async updateDescription(
		user: User,
		credentialId: string,
		description: string | null,
		ctx: OperationContext = {},
	): Promise<void> {
		const normalizedDescription = parseCredentialDescription(description);
		const credential = await this.credentialsFinderService.findCredentialForUser(
			credentialId,
			user,
			['credential:update'],
			{ includeInstanceCredentials: true },
		);
		if (!credential) throw new CredentialNotFoundError(credentialId);

		const owningProject =
			await this.sharedCredentialsRepository.findCredentialOwningProject(credentialId);
		const policyCleared = await this.policyEnforcementService.enforceCredentialSave(
			{
				credential: { id: credentialId, type: credential.type },
				storedCredential: { id: credentialId, type: credential.type },
				projectId: owningProject?.id ?? null,
			},
			{ kind: 'user', user },
		);

		// Keep the encrypted hook contract without allowing a metadata edit to change other fields.
		const hookPayload: ICredentialsDb = {
			...cloneDeep(credential),
			description: normalizedDescription,
		};
		const baseline = { ...credential, description: undefined };
		await this.externalHooks.run('credentials.update', [hookPayload]);
		if (!isEqual({ ...hookPayload, description: undefined }, baseline)) {
			throw new BadRequestError(
				'Credential update hooks can only change the description for this operation',
			);
		}
		if (hookPayload.description === undefined) {
			throw new BadRequestError(
				'Credential update hooks must keep the description field. Use null to clear it.',
			);
		}
		const savedDescription = parseCredentialDescription(hookPayload.description);
		const updated = await this.credentialsRepository.updateDescription(
			credentialId,
			savedDescription,
			{ policyCleared },
		);
		if (!updated) throw new CredentialNotFoundError(credentialId);

		this.eventService.emit('credentials-updated', {
			user,
			credentialId,
			credentialName: credential.name,
			credentialType: credential.type,
			credentialDescriptionLength: savedDescription?.length ?? 0,
			isDynamic: credential.isResolvable,
			descriptionOnly: true,
			...loginOf(ctx),
		});
	}

	async update(
		credentialId: string,
		newCredentialData: ICredentialsDb,
		actor: PolicyActor,
		decryptedCredentialData?: ICredentialDataDecryptedObject,
		options?: UpdateOptions,
	) {
		await this.externalHooks.run('credentials.update', [newCredentialData]);

		const cleared = await this.enforceCredentialUpdate(credentialId, newCredentialData.type, actor);
		if (cleared === null) return null;

		const persist = async (transactionManager: EntityManager, ctx: OperationContext) => {
			await this.credentialsRepository.updateContent(credentialId, newCredentialData, ctx);

			if (options?.deleteUserEntries) {
				await this.connectionStatusProxy.deleteAllUserEntries(credentialId, transactionManager);
			}

			if (decryptedCredentialData) {
				await this.credentialDependencyService.syncExternalSecretProviderDependenciesForCredential({
					credentialId,
					decryptedCredentialData,
					entityManager: transactionManager,
				});
			}

			// We sadly get nothing back from "update". Neither if it updated a record
			// nor the new value. So query now the updated entry.
			return await transactionManager.findOneBy(CredentialsEntity, { id: credentialId });
		};

		let result: CredentialsEntity | null;
		if (!options?.instanceCredential) {
			result = await this.credentialsRepository.runInTransaction(
				{ policyCleared: cleared },
				persist,
			);
		} else {
			const instanceCredential = options.instanceCredential;
			const hookedData = await this.getValidatedInstanceCredentialHookData(
				newCredentialData,
				instanceCredential.id,
				instanceCredential.type,
			);
			result = await this.dbLockService.withLock(
				DbLock.INSTANCE_AI_SETTINGS,
				async (transactionManager, ctx) => {
					await this.validateInstanceCredentialUpdate(
						instanceCredential,
						hookedData,
						undefined,
						ctx,
					);
					return await persist(transactionManager, { ...ctx, policyCleared: cleared });
				},
			);
		}

		// Reflect connections cleared above by deleteUserEntries, not a stale pre-update value.
		const enriched: (CredentialsEntity & CredentialConnectionStatus) | null = result;
		if (enriched && options?.user) {
			await this.populateConnectedByMe([enriched], options.user);
		}

		return enriched;
	}

	/**
	 * Runs external credential hooks with an encrypted snapshot of the payload.
	 * Transactional callers suppress hooks on the write and invoke this only
	 * after the transaction commits.
	 */
	async runInstanceCredentialHooks(
		event: 'create' | 'update',
		credential: {
			id: string | null;
			name: string;
			type: string;
			data: ICredentialDataDecryptedObject;
		},
	): Promise<ICredentialsDb> {
		const encrypted = await this.createEncryptedData(credential);
		await this.externalHooks.run(`credentials.${event}`, [encrypted]);
		return encrypted;
	}

	async updateInstanceCredential(
		user: User,
		credentialId: string,
		data: CredentialRequest.CredentialProperties,
		ctx: OperationContext,
		options: InstanceCredentialWriteOptions = {},
	): Promise<CredentialsEntity> {
		if (!hasGlobalScope(user, 'credential:manageInstance')) {
			throw new ForbiddenError('You do not have permission to update provider connections');
		}

		const credential = await this.credentialsRepository.findInstanceCredentialById(
			credentialId,
			ctx,
		);
		if (!credential) {
			throw new NotFoundError(`Credential with ID "${credentialId}" could not be found.`);
		}

		const prepared = await this.prepareUpdateData(user, data, credential, {
			operationContext: ctx,
		});
		if (prepared.type !== credential.type) {
			throw new BadRequestError(
				'Provider connection type cannot be changed. Create a new connection instead.',
			);
		}
		const decryptedData = prepared.data as unknown as ICredentialDataDecryptedObject;
		const encrypted =
			options.encryptedData ??
			(await this.createEncryptedData({
				id: credential.id,
				name: prepared.name,
				type: prepared.type,
				data: decryptedData,
			}));

		if (prepared.description !== undefined) {
			encrypted.description = prepared.description;
		}

		if (!options.skipExternalHooks) {
			await this.externalHooks.run('credentials.update', [encrypted]);
		}
		const hookedData = await this.getValidatedInstanceCredentialHookData(
			encrypted,
			credential.id,
			credential.type,
		);
		await this.validateInstanceCredentialUpdate(credential, hookedData, undefined, ctx);
		// The type cannot change here, so the check sees the same stored and new type.
		const cleared = await this.policyEnforcementService.enforceCredentialSave(
			{
				credential: { id: credential.id, type: credential.type },
				storedCredential: { id: credential.id, type: credential.type },
				projectId: null,
			},
			{ kind: 'user', user },
		);
		const updated = await this.credentialsRepository.updateInstanceCredential(
			credential.id,
			encrypted,
			{ ...ctx, policyCleared: cleared },
		);
		if (!updated) {
			throw new NotFoundError(`Credential with ID "${credentialId}" could not be found.`);
		}
		return updated;
	}

	private async resolveOwningProjectIdForNewCredential(
		user: User,
		projectId: string | undefined,
		entityManager?: EntityManager,
	): Promise<string> {
		if (projectId !== undefined) {
			return projectId;
		}
		const personalProject = await this.projectRepository.getPersonalProjectForUserOrFail(
			user.id,
			entityManager,
		);
		// Chat users are not allowed to create credentials even within their personal project,
		// so even though we found the project ensure it gets found via expected scope too.
		return personalProject.id;
	}

	async save(
		credential: CredentialsEntity,
		encryptedData: ICredentialsDb,
		user: User,
		projectId: string,
		decryptedCredentialData?: ICredentialDataDecryptedObject,
	) {
		// To avoid side effects
		const newCredential = new CredentialsEntity();
		Object.assign(newCredential, credential, encryptedData);

		await this.externalHooks.run('credentials.create', [encryptedData]);

		// Authorize first: a caller without access to the project must not learn its policy verdict.
		await this.assertCanCreateInProject(user, projectId);

		// Gate the save on policy before persisting, so the author learns about a blocked type
		// while setting the credential up rather than at run time. No stored credential: this one is new.
		const cleared = await this.enforceCredentialCreate(newCredential.type, projectId, user);

		const result = await this.credentialsRepository.runInTransaction(
			{ policyCleared: cleared },
			async (transactionManager, ctx) => {
				const savedCredential = await this.credentialsRepository.createContent(newCredential, ctx);

				savedCredential.data = newCredential.data;

				const newSharedCredential = this.sharedCredentialsRepository.create({
					role: 'credential:owner',
					credentials: savedCredential,
					projectId,
				});

				await transactionManager.save<SharedCredentials>(newSharedCredential);

				if (decryptedCredentialData) {
					await this.credentialDependencyService.upsertExternalSecretProviderDependenciesForCredential(
						{
							credentialId: savedCredential.id,
							decryptedCredentialData,
							entityManager: transactionManager,
						},
					);
				}

				return savedCredential;
			},
		);
		this.logger.debug('New credential created', {
			credentialId: newCredential.id,
			ownerId: user.id,
		});
		return result;
	}

	/**
	 * Gates an update on policy before persisting. The stored type comes from the database, so a
	 * check can grandfather an edit that keeps its type and still refuse a switch to a blocked one.
	 *
	 * @returns `null` when there is no such credential, which the caller reports as not found.
	 */
	private async enforceCredentialUpdate(
		credentialId: string,
		newType: string | undefined,
		actor: PolicyActor,
	): Promise<PolicyCleared<'credentialSave'> | null> {
		const stored = await this.credentialsRepository.findOneBy({ id: credentialId });
		if (!stored) return null;
		const owningProject =
			await this.sharedCredentialsRepository.findCredentialOwningProject(credentialId);

		return await this.policyEnforcementService.enforceCredentialSave(
			{
				credential: { id: credentialId, type: newType ?? stored.type },
				storedCredential: { id: credentialId, type: stored.type },
				projectId: owningProject?.id ?? null,
			},
			actor,
		);
	}

	async assertCanCreateInProject(user: User, projectId: string): Promise<void> {
		const project = await this.projectService.getProjectWithScope(user, projectId, [
			'credential:create',
		]);
		if (project !== null) return;
		if (!(await this.projectRepository.existsBy({ id: projectId }))) {
			throw new NotFoundError('Project not found');
		}
		throw new ForbiddenError(
			"You don't have the permissions to save the credential in this project.",
		);
	}

	/** A create binds to its type: the row has no committed id yet, whatever the payload claims. */
	private async enforceCredentialCreate(type: string, projectId: string | null, user: User) {
		return await this.policyEnforcementService.enforceCredentialSave(
			{ credential: { id: null, type }, storedCredential: null, projectId },
			{ kind: 'user', user },
		);
	}

	private async insertProjectCredential(
		credential: CredentialsEntity,
		encryptedData: ICredentialsDb,
		user: User,
		projectId: string,
		decryptedCredentialData: ICredentialDataDecryptedObject,
	) {
		const newCredential = this.credentialsRepository.create({ ...credential, ...encryptedData });
		await this.externalHooks.run('credentials.create', [encryptedData]);
		const externalSecretProviderIds =
			await this.credentialDependencyService.resolveProviderIdsFromCredentialData(
				decryptedCredentialData,
			);
		await this.assertCanCreateInProject(user, projectId);
		const cleared = await this.enforceCredentialCreate(newCredential.type, projectId, user);
		const saved = await this.transactionRunner.run({ policyCleared: cleared }, async (ctx) => {
			return await this.credentialsRepository.insertProjectCredentialWithOwner(
				newCredential,
				projectId,
				externalSecretProviderIds,
				ctx,
			);
		});
		return saved;
	}

	async findCredentialOwningProject(credentialId: string) {
		return await this.sharedCredentialsRepository.findCredentialOwningProject(credentialId);
	}

	/**
	 * Deletes a credential.
	 *
	 * If the user does not have permission to delete the credential this does
	 * nothing and returns `false`. Returns `true` when the credential was deleted.
	 */
	async delete(
		user: User,
		credentialId: string,
		options: { includeInstanceCredentials?: boolean } = {},
		ctx: OperationContext = {},
	): Promise<boolean> {
		const credential = await this.credentialsFinderService.findCredentialForUser(
			credentialId,
			user,
			['credential:delete'],
			options,
		);

		if (!credential) {
			return false;
		}

		// Read before the delete cascades away the `shared_credentials` rows that name it. An
		// instance-scoped credential has no such row and resolves to nothing, which is expected.
		let owningProject: Project | undefined;

		if (credential.isResolvable) {
			// The authorization check depends on the project, so a failed lookup has to fail the
			// delete — and with its own error, rather than a misleading permission one.
			owningProject =
				await this.sharedCredentialsRepository.findCredentialOwningProject(credentialId);
			await this.ensureCanManageEndUserCredential(user, owningProject?.id);
		} else {
			// Here it only attributes the activity entry, so recording must never be the reason a
			// delete fails. Without a project the entry is dropped, which is the right outcome.
			try {
				owningProject =
					await this.sharedCredentialsRepository.findCredentialOwningProject(credentialId);
			} catch (error) {
				this.logger.warn('Failed to resolve the project owning a credential', {
					credentialId,
					error,
				});
			}
		}
		await this.externalHooks.run('credentials.delete', [credentialId]);

		if (credential.usageScope === 'instance') {
			const result = await this.credentialsRepository.deleteInstanceCredentialIfUnassigned(
				credential.id,
			);
			if (result.status === 'assigned') {
				throw new BadRequestError(
					`This credential is assigned to credential use "${result.credentialUseIds.join(', ')}" and cannot be deleted`,
				);
			}
			if (result.status === 'deleted') {
				this.emitCredentialDeleted(user, credential, owningProject?.id, ctx);
			}
			return result.status === 'deleted';
		}

		await this.credentialsRepository.remove(credential);
		this.emitCredentialDeleted(user, credential, owningProject?.id, ctx);
		return true;
	}

	/**
	 * Deletes a project credential that belongs to no project, which `delete()` cannot find.
	 * Does nothing if any project still owns it or has it shared.
	 */
	async deleteUnowned(user: User, credentialId: string) {
		if (!hasGlobalScope(user, 'credential:delete')) {
			throw new ForbiddenError('You do not have permission to delete credentials without an owner');
		}

		const credential =
			await this.credentialsRepository.findProjectCredentialWithoutOwner(credentialId);
		if (!credential) return;

		await this.externalHooks.run('credentials.delete', [credentialId]);
		// `delete()` rather than `remove()`: `remove()` clears the entity id, which the event needs.
		await this.credentialsRepository.delete({ id: credential.id });
		this.emitCredentialDeleted(user, credential, undefined);
	}

	private emitCredentialDeleted(
		user: User,
		credential: CredentialsEntity,
		projectId: string | undefined,
		ctx: OperationContext = {},
	) {
		this.eventService.emit('credentials-deleted', {
			user,
			credentialType: credential.type,
			credentialId: credential.id,
			credentialName: credential.name,
			projectId,
			...loginOf(ctx),
		});

		if (credential.isResolvable) {
			this.eventService.emit('private-credential-deleted', {
				user,
				credentialType: credential.type,
				credentialId: credential.id,
			});
		}
	}

	async test(userId: User['id'], credentials: ICredentialsDecrypted) {
		return await this.credentialsTester.testCredentials(userId, credentials.type, credentials);
	}

	/** Whether n8n can run a connection test for this credential type at all. */
	hasConnectionTest(credentialType: string): boolean {
		return this.credentialsTester.getCredentialTestFunction(credentialType) !== undefined;
	}

	/**
	 * Tests a stored credential by id. Takes the user rather than a user id: testing
	 * makes a live call with the secret, so it has to go through the finder, which
	 * requires `credential:use` for a caller who is not a member of the credential's
	 * project and drops project or sharing roles that only hold see-rights. The
	 * route's `credential:read` scope decorator cannot express either.
	 */
	async testById(user: User, credentialId: string) {
		const storedCredential = await this.findCredentialToTest(user, credentialId);
		const { credentials } = await this.prepareCredentialsForUse({ storedCredential, user });
		return await this.test(user.id, credentials);
	}

	/** Same access rules as `testById`, but reports what the test proves. */
	async testConnectionById(user: User, credentialId: string): Promise<ConnectionTestOutcome> {
		const storedCredential = await this.findCredentialToTest(user, credentialId);

		// The stored data is not the connection that a workflow uses for each user.
		if (storedCredential.isResolvable) {
			return { status: 'untestable', reason: 'end_user_connection' };
		}

		const { credentials } = await this.prepareCredentialsForUse({ storedCredential, user });
		return await this.credentialsTester.testConnection(user.id, credentials.type, credentials);
	}

	private async findCredentialToTest(user: User, credentialId: string): Promise<CredentialsEntity> {
		const storedCredential = await this.credentialsFinderService.findCredentialForUser(
			credentialId,
			user,
			['credential:read'],
			{ excludeSeeOnlyRoles: true },
		);

		// Dynamic-credential flows only; admins test instance credentials via testWithCredentials
		if (!storedCredential || storedCredential.usageScope !== 'project') {
			throw new CredentialNotFoundError(credentialId);
		}

		return storedCredential;
	}

	async testWithCredentials(user: User, credentials: ICredentialsDecrypted) {
		const storedCredential = await this.credentialsFinderService.findCredentialForUser(
			credentials.id,
			user,
			['credential:read'],
			{ includeInstanceCredentials: true, excludeSeeOnlyRoles: true },
		);

		if (!storedCredential) {
			if (credentials.id === '' && hasGlobalScope(user, 'credential:manageInstance')) {
				this.validateInstanceCredentialData(credentials.data ?? {});
				// Nothing stored is decrypted, but the test still calls the blocked type's provider.
				await this.enforceCredentialUse(credentials, { kind: 'user', user }, null);
				return await this.test(user.id, credentials);
			}
			throw new CredentialNotFoundError(credentials.id);
		}

		const { credentials: mergedCredentials } = await this.prepareCredentialsForUse({
			storedCredential,
			user,
			credentialsToUse: storedCredential.isManaged ? undefined : credentials,
		});

		return await this.test(user.id, mergedCredentials);
	}

	/**
	 * Auth-probe a stored credential against the test URL persisted in its own
	 * data (e.g. Templated Custom Auth, whose type declares no test of its own).
	 * The target is never caller-supplied, so a merely readable credential
	 * cannot be pointed at an arbitrary endpoint.
	 */
	async probeById(user: User, credentialId: string) {
		const storedCredential = await this.credentialsFinderService.findCredentialForUser(
			credentialId,
			user,
			['credential:read'],
			{ excludeSeeOnlyRoles: true },
		);

		if (!storedCredential) {
			throw new CredentialNotFoundError(credentialId);
		}

		const data = await this.decryptForUse(storedCredential, { kind: 'user', user });

		// Expressions and non-HTTP values are refused, not resolved.
		const testTarget = parseHttpUrl(data.testUrl);
		if (!testTarget) {
			throw new BadRequestError('The credential has no test URL to probe');
		}

		const storedOrigin = typeof data.serviceOrigin === 'string' ? data.serviceOrigin.trim() : '';
		const serviceOrigin = parseHttpUrl(storedOrigin);
		if (
			!serviceOrigin ||
			serviceOrigin.origin !== storedOrigin ||
			serviceOrigin.origin !== testTarget.origin
		) {
			throw new BadRequestError('The credential test URL is not bound to its service origin');
		}

		return await this.credentialsTester.probeCredentialAuth(
			user.id,
			storedCredential.type,
			{
				id: storedCredential.id,
				name: storedCredential.name,
				type: storedCredential.type,
				data,
			},
			testTarget.href,
			{
				acceptedStatusCodes: parseAcceptedStatusCodes(data.acceptedStatusCodes),
				allowedDomains: testTarget.hostname,
			},
		);
	}

	// Take data and replace all sensitive values with a sentinel value.
	// This will replace password fields and oauth data.
	redact(data: ICredentialDataDecryptedObject, credential: CredentialsEntity) {
		const copiedData = deepCopy(data);

		let credType: ICredentialType;
		try {
			credType = this.credentialTypes.getByName(credential.type);
		} catch {
			// This _should_ only happen when testing. If it does happen in
			// production it means it's either a mangled credential or a
			// credential for a removed community node. Either way, there's
			// no way to know what to redact.
			return data;
		}

		const getExtendedProps = (type: ICredentialType) => {
			const props: INodeProperties[] = [];
			for (const e of type.extends ?? []) {
				const extendsType = this.credentialTypes.getByName(e);
				const extendedProps = getExtendedProps(extendsType);
				NodeHelpers.mergeNodeProperties(props, extendedProps);
			}
			NodeHelpers.mergeNodeProperties(props, type.properties);
			return props;
		};
		const properties = getExtendedProps(credType);
		return this.redactValues(copiedData, properties);
	}

	private redactValues(
		data: ICredentialDataDecryptedObject,
		props: INodeProperties[],
	): ICredentialDataDecryptedObject {
		for (const dataKey of Object.keys(data)) {
			// The frontend only cares that this value isn't falsy.
			if (dataKey === 'oauthTokenData' || dataKey === 'csrfSecret') {
				if (String(data[dataKey] ?? '').length > 0) {
					data[dataKey] = CREDENTIAL_BLANKING_VALUE;
				} else {
					data[dataKey] = CREDENTIAL_EMPTY_VALUE;
				}
				continue;
			}

			const prop = props.find((v) => v.name === dataKey);
			if (!prop) {
				continue;
			}

			if (prop.type === 'fixedCollection' && prop.options?.length) {
				const dataObject = data[dataKey] as IDataObject;
				for (const option of prop.options) {
					if (isINodePropertyCollection(option)) {
						this.redactCollectionOption(dataObject, option);
					}
				}
			}

			if (
				prop.typeOptions?.password &&
				(!String(data[dataKey] ?? '').startsWith('={{') || prop.noDataExpression)
			) {
				if (String(data[dataKey] ?? '').length > 0) {
					data[dataKey] = CREDENTIAL_BLANKING_VALUE;
				} else {
					data[dataKey] = CREDENTIAL_EMPTY_VALUE;
				}
				continue;
			}

			if (prop.typeOptions?.redactJsonLeaves) {
				const jsonStr = String(data[dataKey] ?? '');
				if (!jsonStr) {
					data[dataKey] = CREDENTIAL_EMPTY_VALUE;
				} else {
					try {
						const parsed = jsonParse<unknown>(jsonStr);
						data[dataKey] = JSON.stringify(this.redactJsonLeaves(parsed), null, 2);
					} catch {
						// Not parseable (e.g. an expression) — leave as-is
					}
				}
			}
		}

		return data;
	}

	private redactCollectionOption(data: IDataObject, option: INodePropertyCollection) {
		const collectionValuesKey = option.name;
		const values = data?.[collectionValuesKey];
		if (Array.isArray(values)) {
			for (let i = 0; i < values.length; i++) {
				values[i] = this.redactValues(values[i] as ICredentialDataDecryptedObject, option.values);
			}
		} else if (typeof values === 'object' && values !== null) {
			data[collectionValuesKey] = this.redactValues(
				values as ICredentialDataDecryptedObject,
				option.values,
			);
		}
	}

	private redactJsonLeaves(obj: unknown): unknown {
		if (Array.isArray(obj)) return obj.map((item) => this.redactJsonLeaves(item));
		if (typeof obj === 'object' && obj !== null) {
			return Object.fromEntries(
				Object.entries(obj as Record<string, unknown>).map(([k, v]) => [
					k,
					this.redactJsonLeaves(v),
				]),
			);
		}
		// Expressions are references (e.g. external secrets), not secrets — keep
		// them visible and editable, mirroring the field-level password rule.
		if (typeof obj === 'string' && obj.startsWith('={{')) return obj;
		return CUSTOM_AUTH_JSON_REDACTED_VALUE;
	}

	private mergeRedactedJsonLeaves(newVal: unknown, savedVal: unknown): unknown {
		if (newVal === CUSTOM_AUTH_JSON_REDACTED_VALUE) return savedVal;
		if (Array.isArray(newVal) && Array.isArray(savedVal)) {
			return newVal.map((item, i) => this.mergeRedactedJsonLeaves(item, savedVal[i]));
		}
		// Type mismatch involving arrays: user made a structural change — preserve new value as-is
		if (Array.isArray(newVal) || Array.isArray(savedVal)) {
			return newVal;
		}
		if (
			typeof newVal === 'object' &&
			newVal !== null &&
			typeof savedVal === 'object' &&
			savedVal !== null
		) {
			return Object.fromEntries(
				Object.entries(newVal as Record<string, unknown>).map(([k, v]) => [
					k,
					this.mergeRedactedJsonLeaves(v, (savedVal as Record<string, unknown>)[k]),
				]),
			);
		}
		return newVal;
	}

	private unredactRestoreValues(unmerged: any, replacement: any) {
		// eslint-disable-next-line @typescript-eslint/no-unsafe-argument
		for (const [key, value] of Object.entries(unmerged)) {
			// Strip a leading `=`: switching a redacted field to expression mode
			// prepends it to the sentinel, which would otherwise defeat the match
			// and persist the sentinel as the real value.
			const sentinel = typeof value === 'string' && value.startsWith('=') ? value.slice(1) : value;
			if (sentinel === CREDENTIAL_BLANKING_VALUE || sentinel === CREDENTIAL_EMPTY_VALUE) {
				// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
				unmerged[key] = replacement[key];
			} else if (
				typeof value === 'object' &&
				value !== null &&
				key in replacement &&
				// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
				typeof replacement[key] === 'object' &&
				// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
				replacement[key] !== null
			) {
				// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
				this.unredactRestoreValues(value, replacement[key]);
			}
		}
	}

	getCredentialTypeProperties(credentialType: string): INodeProperties[] {
		try {
			return this.credentialTypes.getByName(credentialType).properties;
		} catch {
			return [];
		}
	}

	/**
	 * All the properties of a credential type, including those of the types it extends.
	 * Empty for an unknown type.
	 */
	getCredentialTypePropertiesWithParents(credentialType: string): INodeProperties[] {
		try {
			return this.credentialTypes.getProperties(credentialType);
		} catch {
			return [];
		}
	}

	/**
	 * Shared (static, non-resolvable) fields whose value changed vs. the stored
	 * credential. `newData` must be un-redacted (see `prepareUpdateData`).
	 */
	async getChangedSharedFields(
		credential: CredentialsEntity,
		newData: ICredentialDataDecryptedObject,
	): Promise<string[]> {
		try {
			const credentialType = this.credentialTypes.getByName(credential.type);
			const oldData = await this.decrypt(credential, true);
			return getChangedSharedFields(credentialType, oldData, newData);
		} catch {
			// Unknown credential type or decrypt failure: fall back to leaving
			// connections untouched rather than blocking the update.
			return [];
		}
	}

	// Take redacted data (e.g. from the frontend) and merge it with saved data to produce a
	// fully unredacted version ready for saving or testing.
	unredact(
		redactedData: ICredentialDataDecryptedObject,
		savedData: ICredentialDataDecryptedObject,
		props: INodeProperties[] = [],
	) {
		// Replace field-level blank sentinels (CREDENTIAL_BLANKING_VALUE / CREDENTIAL_EMPTY_VALUE)
		const mergedData = deepCopy(redactedData);
		this.unredactRestoreValues(mergedData, savedData);

		// Merge leaf-level *** sentinels for fields marked with typeOptions.redactJsonLeaves
		for (const prop of props) {
			if (!prop.typeOptions?.redactJsonLeaves) continue;
			if (!(prop.name in mergedData) || !(prop.name in savedData)) continue;
			try {
				const newJson: unknown = jsonParse(String(mergedData[prop.name]));
				const savedJson: unknown = jsonParse(String(savedData[prop.name]));
				mergedData[prop.name] = jsonStringify(this.mergeRedactedJsonLeaves(newJson, savedJson));
			} catch {
				// Not parseable JSON — leave as-is
			}
		}

		return mergedData;
	}

	async getOne(
		user: User,
		credentialId: string,
		includeDecryptedData: boolean,
		options: { includeInstanceCredentials?: boolean } = {},
	) {
		if (options.includeInstanceCredentials && hasGlobalScope(user, 'credential:manageInstance')) {
			const instanceCredential = await this.credentialsRepository.findOneBy({
				id: credentialId,
				usageScope: 'instance',
			});
			if (instanceCredential) {
				const { data: _, ...rest } = instanceCredential;
				if (includeDecryptedData) {
					const decryptedData = await this.decrypt(instanceCredential);
					// We never want to expose the oauthTokenData to the frontend, but it
					// expects it to check if the credential is already connected.
					if (decryptedData.oauthTokenData) {
						decryptedData.oauthTokenData = true;
					}
					return { data: decryptedData, ...rest };
				}
				return { ...rest };
			}
		}

		// Resolve access with the same rules as the access middleware, the
		// credential list and the pre-execution check. Team project membership and
		// shares created while sharing was licensed stay valid after a downgrade.
		let decryptedData: ICredentialDataDecryptedObject | null = null;

		let credential = includeDecryptedData
			? await this.credentialsFinderService.findCredentialForUser(credentialId, user, [
					'credential:read',
					// Decryption needs edit rights, exactly as the enterprise path requires.
					// A see-only instance role holds read but not update, so it falls
					// through to the metadata-only lookup below.
					'credential:update',
					// TODO: Replace credential:update with credential:decrypt once the scope
					// exists and has been added to the global:owner role.
				])
			: null;

		if (credential) {
			decryptedData = await this.decrypt(credential);
		} else {
			// Metadata only: no `data` is returned on this branch, so seeing the
			// credential is enough.
			credential = await this.credentialsFinderService.findCredentialForUser(
				credentialId,
				user,
				['credential:read'],
				{ visibilityOnly: true },
			);
		}

		if (!credential) {
			throw new NotFoundError(`Credential with ID "${credentialId}" could not be found.`);
		}

		const { data: _, ...rest } = credential;

		const enriched: typeof rest & CredentialConnectionStatus = rest;
		await this.populateConnectedByMe([enriched], user);

		if (credential.isResolvable) {
			enriched.connectedUserCount = await this.countConnectedUsers(credential.id);
		}

		if (decryptedData) {
			// We never want to expose the oauthTokenData to the frontend, but it
			// expects it to check if the credential is already connected.
			if (credential.isResolvable) {
				// For resolvable credentials, the "connected" signal lives in the
				// per-user storage — mirror that into the existing oauthTokenData
				// flag the frontend banner already reads.
				if (enriched.connectedByMe) {
					decryptedData.oauthTokenData = true;
				} else {
					delete decryptedData.oauthTokenData;
				}
			} else if (decryptedData?.oauthTokenData) {
				decryptedData.oauthTokenData = true;
			}
			return { data: decryptedData, ...enriched };
		}
		return { ...enriched };
	}

	async getCredentialScopes(user: User, credentialId: string): Promise<Scope[]> {
		const userProjectRelations = await this.projectService.getProjectRelationsForUser(user);
		const projectIds = [...new Set(userProjectRelations.map((pr) => pr.projectId))];
		// Postgres rejects `IN ()`; SQLite tolerates it. Skip the query when there is no project scope.
		if (projectIds.length === 0) {
			return this.roleService.combineResourceScopes('credential', user, [], userProjectRelations);
		}
		const shared = await this.sharedCredentialsRepository.find({
			where: {
				projectId: In(projectIds),
				credentialsId: credentialId,
			},
		});
		return this.roleService.combineResourceScopes('credential', user, shared, userProjectRelations);
	}

	/**
	 * Transfers all credentials owned by a project to another one.
	 * This has only been tested for personal projects. It may need to be amended
	 * for team projects.
	 **/
	async transferAll(fromProjectId: string, toProjectId: string, trx?: EntityManager) {
		trx = trx ?? this.credentialsRepository.manager;

		// Get all shared credentials for both projects.
		const allSharedCredentials = await trx.findBy(SharedCredentials, {
			projectId: In([fromProjectId, toProjectId]),
		});

		const sharedCredentialsOfFromProject = allSharedCredentials.filter(
			(sc) => sc.projectId === fromProjectId,
		);

		// For all credentials that the from-project owns transfer the ownership
		// to the to-project.
		// This will override whatever relationship the to-project already has to
		// the resources at the moment.
		const ownedCredentialIds = sharedCredentialsOfFromProject
			.filter((sc) => sc.role === 'credential:owner')
			.map((sc) => sc.credentialsId);

		await this.sharedCredentialsRepository.makeOwner(ownedCredentialIds, toProjectId, trx);

		// Delete the relationship to the from-project.
		await this.sharedCredentialsRepository.deleteByIds(ownedCredentialIds, fromProjectId, trx);

		// Transfer relationships that are not `credential:owner`.
		// This will NOT override whatever relationship the to-project already has
		// to the resource at the moment.
		const sharedCredentialIdsOfTransferee = allSharedCredentials
			.filter((sc) => sc.projectId === toProjectId)
			.map((sc) => sc.credentialsId);

		// All resources that are shared with the from-project, but not with the
		// to-project.
		const sharedCredentialsToTransfer = sharedCredentialsOfFromProject.filter(
			(sc) =>
				sc.role !== 'credential:owner' &&
				!sharedCredentialIdsOfTransferee.includes(sc.credentialsId),
		);

		await trx.insert(
			SharedCredentials,
			sharedCredentialsToTransfer.map((sc) => ({
				credentialsId: sc.credentialsId,
				projectId: toProjectId,
				role: sc.role,
			})),
		);
	}

	async replaceCredentialContentsForSharee(
		user: User,
		credential: CredentialsEntity,
		decryptedData: ICredentialDataDecryptedObject,
		mergedCredentials: ICredentialsDecrypted,
	) {
		// We may want to change this to 'credential:decrypt' if that gets added, but this
		// works for now. The only time we wouldn't want to do this is if the user
		// could actually be testing the credential before saving it, so this should cover
		// the cases we need it for.
		if (
			!(await userHasScopes(user, ['credential:update'], false, { credentialId: credential.id }))
		) {
			mergedCredentials.data = decryptedData;
		}
	}

	/**
	 * Create a new credential in user's account and return it along the scopes
	 * If a projectId is send, then it also binds the credential to that specific project
	 */
	async createUnmanagedCredential(
		dto: CreateCredentialDto,
		user: User,
		options: { id?: string } = {},
	) {
		return await this.createCredential({ ...dto, isManaged: false }, user, options);
	}

	async createInstanceCredential(
		dto: CreateCredentialDto,
		user: User,
		ctx: OperationContext,
		options: InstanceCredentialWriteOptions = {},
	): Promise<CredentialsEntity> {
		if (dto.usageScope !== 'instance') {
			throw new BadRequestError('Provider connections must use instance usage scope');
		}
		return await this.persistInstanceCredential({ ...dto, isManaged: false }, user, ctx, options);
	}

	async createStubCredential(
		opts: {
			id?: string;
			name: string;
			type: string;
			projectId: string;
			data?: ICredentialDataDecryptedObject;
			description?: string | null;
		},
		user: User,
	): Promise<CredentialsEntity> {
		const data = opts.data ?? {};
		await this.validateStubCredentialData(data, user, opts.projectId);
		const encryptedCredential = await this.createEncryptedData({
			id: opts.id ?? null,
			name: opts.name,
			type: opts.type,
			data,
		});
		if (opts.description !== undefined) {
			encryptedCredential.description = parseCredentialDescription(opts.description);
		}

		const credentialEntity = this.credentialsRepository.create({
			...encryptedCredential,
			isManaged: false,
			isResolvable: false,
		});

		try {
			return await this.insertProjectCredential(
				credentialEntity,
				encryptedCredential,
				user,
				opts.projectId,
				data,
			);
		} catch (error) {
			if (error instanceof CredentialIdConflictError) {
				throw new BadRequestError(
					`Cannot create credential stub: a credential with id "${opts.id}" already exists`,
				);
			}
			throw error;
		}
	}

	async validateStubCredentialData(
		data: ICredentialDataDecryptedObject,
		user: User,
		projectId: string,
	): Promise<void> {
		await validateExternalSecretsPermissions({ user, projectId, dataToSave: data });
		if (this.externalSecretsConfig.externalSecretsForProjects) {
			await validateAccessToReferencedSecretProviders(
				projectId,
				data,
				this.externalSecretsProviderAccessCheckService,
				'create',
			);
		}
	}

	async checkCredentialData(
		type: string,
		data: ICredentialDataDecryptedObject,
		user: User,
		projectId: string,
	): Promise<void> {
		this.validateCredentialData(type, data);
		await validateExternalSecretsPermissions({ user, projectId, dataToSave: data });
	}

	private validateCredentialData(type: string, data: ICredentialDataDecryptedObject): void {
		// check mandatory fields are present
		const credentialProperties = this.credentialsHelper.getCredentialsProperties(type);
		for (const property of credentialProperties) {
			/*
			 * displayOpyions is possibly undefined, which causes displayParameter to default `true`, which is expected behavior for UI
			 * however, missing `displayOptions` should not default to true for validation purposes as credentials can be overridden
			 * without displayOptions being explicitly set on every credential definition
			 */
			if (
				property.required &&
				property.displayOptions !== undefined &&
				displayParameter(data, property, null, null)
			) {
				// Check if value is present in data, if not, check if default value exists
				const value = data[property.name];
				const hasDefault =
					property.default !== undefined && property.default !== null && property.default !== '';
				if ((value === undefined || value === null || value === '') && !hasDefault) {
					throw new BadRequestError(
						`The field "${property.name}" is mandatory for credentials of type "${type}"`,
					);
				}
			}
		}
		this.validateOAuthCredentialUrls(type, data);
	}

	/**
	 * Whether a credential type is OAuth1 or OAuth2, including types that extend
	 * them (e.g. `gmailOAuth2`).
	 */
	isOAuthCredentialType(type: string): boolean {
		const parentTypes = this.credentialTypes.getParentTypes(type) ?? [];
		return (
			type === 'oAuth1Api' ||
			type === 'oAuth2Api' ||
			parentTypes.includes('oAuth1Api') ||
			parentTypes.includes('oAuth2Api')
		);
	}

	/**
	 * Validates that OAuth credential URL fields (authUrl, accessTokenUrl, etc.) use http/https only.
	 * No-op if the credential type is not OAuth1 or OAuth2 (including extended types).
	 */
	private validateOAuthCredentialUrls(type: string, data: ICredentialDataDecryptedObject) {
		const parentTypes = this.credentialTypes.getParentTypes(type) ?? [];
		const isOAuth2 = type === 'oAuth2Api' || parentTypes.includes('oAuth2Api');
		const isOAuth1 = type === 'oAuth1Api' || parentTypes.includes('oAuth1Api');
		if (isOAuth2) {
			const oauthUrlFields = ['authUrl', 'accessTokenUrl', 'serverUrl'] as const;
			for (const field of oauthUrlFields) {
				const value = data[field];
				if (typeof value === 'string' && value.trim() !== '' && !isExpression(value)) {
					validateOAuthUrl(value);
				}
			}
		}
		if (isOAuth1) {
			const oauthUrlFields = ['authUrl', 'requestTokenUrl', 'accessTokenUrl'] as const;
			for (const field of oauthUrlFields) {
				const value = data[field];
				if (typeof value === 'string' && value.trim() !== '' && !isExpression(value)) {
					validateOAuthUrl(value);
				}
			}
		}
	}

	/**
	 * Create a new managed credential in user's account and return it along the scopes.
	 * Managed credentials are managed by n8n and cannot be edited by the user.
	 */
	async createManagedCredential(dto: CreateCredentialDto, user: User) {
		return await this.createCredential({ ...dto, isManaged: true }, user);
	}

	/**
	 * End-user credentials can only live in team projects: creating, switching
	 * to, or transferring one into a personal project is rejected for every
	 * role. Deleting or switching back to fixed stays allowed for cleanup.
	 */
	ensureEndUserCredentialAllowedInProject(project?: Pick<Project, 'type'> | null) {
		if (project?.type === 'personal') {
			throw new ForbiddenError('End-user credentials are not available in personal projects');
		}
	}

	/**
	 * The end-user (resolvable) credential lifecycle — creating one, switching a
	 * credential to or from end-user, deleting or transferring one — is limited
	 * to roles holding `credential:createEndUser` on the owning project
	 * (instance owners/admins, project admins, and personal project owners by
	 * default). These operations affect every user's own connection, not just
	 * the caller's, so they need more than the plain credential CRUD scopes.
	 */
	async ensureCanManageEndUserCredential(user: User, projectId?: string) {
		const allowed =
			projectId !== undefined &&
			(await userHasScopes(user, ['credential:createEndUser'], false, { projectId }));
		if (!allowed) {
			throw new ForbiddenError(
				'You do not have permission to manage end-user credentials in this project',
			);
		}
	}

	private async createCredential(
		opts: CreateCredentialOptions,
		user: User,
		options: { id?: string } = {},
	) {
		// The pending state ends when a token lands on the credential row. End-user
		// credentials store tokens per user and instance credentials take another
		// write path, so neither would ever leave it.
		if (opts.pendingAuthorization && (opts.isResolvable || opts.usageScope === 'instance')) {
			throw new BadRequestError(
				'Pending authorization is only supported for project-scoped, non-resolvable credentials',
			);
		}

		if (opts.usageScope === 'instance') {
			if (options.id !== undefined) {
				throw new BadRequestError('A supplied ID requires project usage scope');
			}
			const savedCredential = await this.persistInstanceCredential(opts, user, {});
			const scopes = await this.getCredentialScopes(user, savedCredential.id);
			const { shared, ...credential } = savedCredential;
			return { ...credential, scopes };
		}

		const targetProjectId = await this.resolveOwningProjectIdForNewCredential(user, opts.projectId);

		if (opts.isResolvable === true) {
			const targetProject = await this.projectRepository.findOneBy({ id: targetProjectId });
			this.ensureEndUserCredentialAllowedInProject(targetProject);
			await this.ensureCanManageEndUserCredential(user, targetProjectId);
		}

		await this.checkCredentialData(
			opts.type,
			opts.data as ICredentialDataDecryptedObject,
			user,
			targetProjectId,
		);
		if (this.externalSecretsConfig.externalSecretsForProjects) {
			await validateAccessToReferencedSecretProviders(
				targetProjectId,
				opts.data as ICredentialDataDecryptedObject,
				this.externalSecretsProviderAccessCheckService,
				'create',
			);
		}
		const encryptedCredential = await this.createEncryptedData({
			id: options.id ?? null,
			name: opts.name,
			type: opts.type,
			data: opts.data as ICredentialDataDecryptedObject,
		});

		encryptedCredential.description = parseCredentialDescription(opts.description);

		// Set isGlobal if provided in the payload and user has permission
		const isGlobal = opts.isGlobal;
		if (isGlobal === true) {
			const canShareGlobally = hasGlobalScope(user, 'credential:shareGlobally');
			if (!canShareGlobally) {
				throw new ForbiddenError(
					'You do not have permission to create globally shared credentials',
				);
			}
			encryptedCredential.isGlobal = isGlobal;
		}

		const credentialEntity = this.credentialsRepository.create({
			...encryptedCredential,
			isManaged: opts.isManaged,
			isResolvable: opts.isResolvable ?? false,
			pendingAuthorizationExpiresAt: opts.pendingAuthorization
				? new Date(Date.now() + PENDING_AUTHORIZATION_GRACE_MS)
				: null,
		});

		const persist =
			options.id === undefined ? this.save.bind(this) : this.insertProjectCredential.bind(this);
		const { shared, ...credential } = await persist(
			credentialEntity,
			encryptedCredential,
			user,
			targetProjectId,
			opts.data as ICredentialDataDecryptedObject,
		).catch((error: unknown) => {
			if (error instanceof CredentialIdConflictError) {
				throw new ConflictError('A credential with this ID already exists');
			}
			throw error;
		});

		const scopes = await this.getCredentialScopes(user, credential.id);

		return { ...credential, scopes };
	}

	private async persistInstanceCredential(
		opts: CreateCredentialOptions,
		user: User,
		ctx: OperationContext,
		options: InstanceCredentialWriteOptions = {},
	): Promise<CredentialsEntity> {
		if (!hasGlobalScope(user, 'credential:manageInstance')) {
			throw new ForbiddenError('You do not have permission to create provider connections');
		}
		if (opts.isGlobal === true) {
			throw new BadRequestError('Provider connections cannot be globally shared');
		}
		if (opts.isResolvable === true || opts.isManaged) {
			throw new BadRequestError('Provider connections cannot be end-user or managed credentials');
		}
		const data = opts.data as ICredentialDataDecryptedObject;
		this.validateInstanceCredentialData(data);

		this.validateCredentialData(opts.type, data);

		const encryptedCredential =
			options.encryptedData ??
			(await this.createEncryptedData({
				id: null,
				name: opts.name,
				type: opts.type,
				data,
			}));
		if (!options.skipExternalHooks) {
			await this.externalHooks.run('credentials.create', [encryptedCredential]);
		}
		const hookedData = await this.getValidatedInstanceCredentialHookData(
			encryptedCredential,
			null,
			opts.type,
		);
		this.validateInstanceCredentialData(hookedData);
		this.validateCredentialData(opts.type, hookedData);
		const credentialEntity = this.credentialsRepository.create({
			...encryptedCredential,
			description: parseCredentialDescription(opts.description),
			isManaged: false,
			isResolvable: false,
			usageScope: 'instance' as const,
		});

		// After the hooks ran: the type checked has to be the type written.
		const cleared = await this.enforceCredentialCreate(credentialEntity.type, null, user);
		const savedCredential = await this.credentialsRepository.saveInstanceCredential(
			credentialEntity,
			{ ...ctx, policyCleared: cleared },
		);

		this.logger.debug('New instance credential created', {
			credentialId: savedCredential.id,
			ownerId: user.id,
		});

		return savedCredential;
	}

	private async getValidatedInstanceCredentialHookData(
		credential: InstanceCredentialHookPayload,
		expectedId: string | null,
		expectedType: string,
	): Promise<ICredentialDataDecryptedObject> {
		if ((credential.id ?? null) !== expectedId) {
			throw new BadRequestError('Provider connection hooks cannot change the credential ID');
		}
		if (credential.type !== expectedType) {
			throw new BadRequestError('Provider connection hooks cannot change the credential type');
		}
		if (
			credential.isGlobal ||
			credential.isManaged ||
			credential.isResolvable ||
			credential.resolvableAllowFallback ||
			(credential.resolverId !== undefined && credential.resolverId !== null) ||
			(credential.usageScope !== undefined && credential.usageScope !== 'instance')
		) {
			throw new BadRequestError('Provider connection hooks cannot change the credential scope');
		}

		try {
			return await createCredentialsFromCredentialsEntity(credential).getData();
		} catch (error) {
			if (error instanceof CredentialDataError) {
				throw new BadRequestError('Provider connection hooks returned invalid credential data');
			}
			throw error;
		}
	}

	validateInstanceCredentialData(data: ICredentialDataDecryptedObject): void {
		if (getExternalSecretExpressionPaths(data).length > 0) {
			throw new BadRequestError(
				'Provider connections cannot reference project-scoped external secrets',
			);
		}
	}

	/** An assigned instance credential must keep satisfying every use's policy. */
	async validateInstanceCredentialUpdate(
		credential: Pick<CredentialsEntity, 'id' | 'type'>,
		data: ICredentialDataDecryptedObject,
		credentialUseIds?: string[],
		ctx: OperationContext = {},
	): Promise<void> {
		this.validateInstanceCredentialData(data);
		const assignedUseIds =
			credentialUseIds ??
			(await this.instanceCredentialAssignmentRepository.findCredentialUseIds(credential.id, ctx));

		for (const credentialUseId of assignedUseIds) {
			const credentialUse = this.instanceCredentialUseRegistry.get(credentialUseId);
			if (!credentialUse.credentialTypes.includes(credential.type)) {
				throw new BadRequestError(
					`Credential type "${credential.type}" is not valid for instance credential use "${credentialUseId}"`,
				);
			}
			credentialUse.validate?.({ type: credential.type, data });
		}
	}

	/**
	 * Prepare stored credentials for a provider request.
	 *
	 * - If `credentialsToUse` is not provided, uses stored decrypted credential data.
	 * - If `credentialsToUse` is provided, normalizes the draft:
	 *   - fills payload data for sharees when needed
	 *   - restores redacted values from stored decrypted data
	 */
	async prepareCredentialsForUse({
		storedCredential,
		user,
		credentialsToUse,
	}: {
		storedCredential: CredentialsEntity;
		user: User;
		credentialsToUse?: ICredentialsDecrypted;
	}): Promise<{ credentials: ICredentialsDecrypted; storedData: ICredentialDataDecryptedObject }> {
		// Provider callbacks must use the type that owns the stored secrets.
		if (credentialsToUse && credentialsToUse.type !== storedCredential.type) {
			throw new BadRequestError('The credential type does not match the stored credential');
		}

		// Find the owning project to prevent leakage of other project data.
		const owningProject = await this.findCredentialOwningProject(storedCredential.id);
		const decryptedData = await this.decryptForUse(
			storedCredential,
			{ kind: 'user', user },
			owningProject?.id ?? null,
		);
		const mergedCredentials: ICredentialsDecrypted = credentialsToUse
			? deepCopy(credentialsToUse)
			: {
					id: storedCredential.id,
					name: storedCredential.name,
					type: storedCredential.type,
					data: decryptedData,
				};

		if (!owningProject) {
			mergedCredentials.homeProject = undefined;
		} else {
			mergedCredentials.homeProject = {
				id: owningProject.id,
				name: owningProject.name,
				icon: owningProject.icon,
				type: owningProject.type,
				createdAt: owningProject.createdAt.toISOString(),
				updatedAt: owningProject.updatedAt.toISOString(),
			};
		}

		if (credentialsToUse) {
			await this.replaceCredentialContentsForSharee(
				user,
				storedCredential,
				decryptedData,
				mergedCredentials,
			);

			if (mergedCredentials.data) {
				mergedCredentials.data = this.unredact(
					mergedCredentials.data,
					decryptedData,
					this.getCredentialTypeProperties(storedCredential.type),
				);
			}
		}

		return { credentials: mergedCredentials, storedData: decryptedData };
	}
}
