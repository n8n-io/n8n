import { OwnerSetupRequestDto } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	CacheService,
	EventService,
	PROJECT_OWNER_CACHE_KEY,
	WorkflowProjectService,
	PasswordUtility,
} from '@n8n/backend-services';
import type { ListQueryDb, UserKind } from '@n8n/db';
import {
	GLOBAL_OWNER_ROLE,
	isPerson,
	Person,
	Project,
	User,
	ProjectRelationRepository,
	ProjectRepository,
	UserRepository,
	PersonRepository,
	Role,
	ServiceAccount,
	ServiceAccountDetails,
	SettingsRepository,
	Scope,
} from '@n8n/db';
import { Service } from '@n8n/di';

import config from '@/config';
import { BadRequestError } from '@n8n/errors';

import { type AccountProject, ServiceAccountProjects } from './service-account-projects';

@Service()
export class OwnershipService {
	constructor(
		private cacheService: CacheService,
		private eventService: EventService,
		private logger: Logger,
		private passwordUtility: PasswordUtility,
		private projectRelationRepository: ProjectRelationRepository,
		private projectRepository: ProjectRepository,
		private workflowProjectService: WorkflowProjectService,
		private userRepository: UserRepository,
		private personRepository: PersonRepository,
		private settingsRepository: SettingsRepository,
		private serviceAccountProjects: ServiceAccountProjects,
	) {}

	// To make use of the cache service we should store POJOs, these
	// methods should be used to create copies of the entities
	// converting them into plain JavaScript objects
	// Ideally our data entities wouldn't be classes, but plain
	// interfaces and therefore pojos adhering to these interfaces
	copyProject(project: Project): Partial<Project> {
		return {
			...project,
		};
	}

	reconstructProject(project: Partial<Project>): Project | undefined {
		if (typeof project?.id !== 'string') {
			return undefined;
		}
		return Object.assign(new Project(), project);
	}
	copyUser(user: User): Partial<User> {
		return {
			...user,
			role: { ...user.role, scopes: [...user.role.scopes] },
		};
	}

	/** Rebuilds the child class that `kind` names, so the account guards work on a cached copy. */
	private reconstructAccount(cachedUser: Partial<User>): User {
		if (cachedUser.kind !== 'service') return Object.assign(new Person(), cachedUser);

		const serviceAccount = Object.assign(new ServiceAccount(), cachedUser);
		if ('details' in cachedUser && cachedUser.details && typeof cachedUser.details === 'object') {
			serviceAccount.details = Object.assign(new ServiceAccountDetails(), cachedUser.details);
		}
		return serviceAccount;
	}

	reconstructUser(cachedUser: Partial<User>): User | undefined {
		if (typeof cachedUser !== 'object' || cachedUser === null) {
			// performing runtime checks here, because the data is originating from
			// an external system our cache
			return undefined;
		}
		const user = this.reconstructAccount(cachedUser);
		if ('role' in cachedUser && cachedUser.role && typeof cachedUser.role === 'object') {
			user.role = Object.assign(new Role(), cachedUser.role);
			if ('scopes' in cachedUser.role && Array.isArray(cachedUser.role.scopes)) {
				user.role.scopes = cachedUser.role.scopes.map((scope) => {
					const x = Object.assign(new Scope(), scope);
					return x;
				});
			}
			return user;
		}
		// we need the role on the user, if this is missing, we should invalidate the cache and reload
		return undefined;
	}

	/**
	 * Retrieve the project that owns the workflow. The result is cached. Workflow
	 * ownership can change in bulk (e.g. when a user is deleted and their resources
	 * are transferred), so any bulk owner change must invalidate this cache via
	 * {@link invalidateWorkflowProjectCacheByIds} afterwards.
	 */
	async getWorkflowProjectCached(workflowId: string): Promise<Project> {
		return await this.workflowProjectService.getWorkflowProjectCached(workflowId);
	}

	async setWorkflowProjectCacheEntry(workflowId: string, project: Project): Promise<Project> {
		return await this.workflowProjectService.setWorkflowProjectCacheEntry(workflowId, project);
	}

	/**
	 * Retrieve the user who owns the personal project, or `null` if non-personal project.
	 * Personal project ownership is **immutable**.
	 */
	async getPersonalProjectOwnerCached(projectId: string): Promise<User | null> {
		const owners = await this.getPersonalProjectOwnersCached([projectId]);
		return owners.get(projectId) ?? null;
	}

	async getPersonalProjectOwnersCached(projectIds: string[]): Promise<Map<string, User>> {
		const ownerByProjectId = new Map<string, User>();
		const cacheResults = await Promise.all(
			[...new Set(projectIds)].map(async (projectId) => {
				const cachedValue = await this.cacheService.getHashValue<Partial<User>>(
					PROJECT_OWNER_CACHE_KEY,
					projectId,
				);
				return {
					projectId,
					owner: cachedValue ? this.reconstructUser(cachedValue) : undefined,
				};
			}),
		);
		for (const { projectId, owner } of cacheResults) {
			if (owner) ownerByProjectId.set(projectId, owner);
		}
		const projectIdsToFetch = cacheResults
			.filter(({ owner }) => !owner)
			.map(({ projectId }) => projectId);

		if (projectIdsToFetch.length === 0) return ownerByProjectId;

		const ownerRelations =
			await this.projectRelationRepository.getPersonalProjectOwners(projectIdsToFetch);
		const ownersToCache: Record<string, Partial<User>> = {};
		for (const { projectId, user } of ownerRelations) {
			ownerByProjectId.set(projectId, user);
			ownersToCache[projectId] = this.copyUser(user);
		}
		if (Object.keys(ownersToCache).length > 0) {
			void this.cacheService.setHash(PROJECT_OWNER_CACHE_KEY, ownersToCache);
		}

		return ownerByProjectId;
	}

	async invalidateProjectOwnerCacheByUserId(userId: string) {
		const personalProject = await this.projectRepository.getPersonalProjectForUser(userId);
		if (personalProject) {
			await this.cacheService.deleteFromHash(PROJECT_OWNER_CACHE_KEY, personalProject.id);
		}
	}

	async invalidateWorkflowProjectCacheForProject(projectId: string): Promise<void> {
		await this.workflowProjectService.invalidateWorkflowProjectCacheForProject(projectId);
	}

	/**
	 * Invalidate the cached project for specific workflows. Use after a bulk
	 * ownership change where the workflow IDs are already known and their
	 * `workflow:owner` rows have moved to a different project.
	 */
	async invalidateWorkflowProjectCacheByIds(workflowIds: string[]): Promise<void> {
		await this.workflowProjectService.invalidateWorkflowProjectCacheByIds(workflowIds);
	}

	addOwnedByAndSharedWith(
		rawWorkflow: ListQueryDb.Workflow.WithSharing,
	): ListQueryDb.Workflow.WithOwnedByAndSharedWith;
	addOwnedByAndSharedWith(
		rawCredential: ListQueryDb.Credentials.WithSharing,
	): ListQueryDb.Credentials.WithOwnedByAndSharedWith;
	addOwnedByAndSharedWith(
		rawEntity: ListQueryDb.Workflow.WithSharing | ListQueryDb.Credentials.WithSharing,
	):
		| ListQueryDb.Workflow.WithOwnedByAndSharedWith
		| ListQueryDb.Credentials.WithOwnedByAndSharedWith {
		return this.toOwnedByAndSharedWith(rawEntity);
	}

	private toOwnedByAndSharedWith(
		rawEntity: ListQueryDb.Workflow.WithSharing | ListQueryDb.Credentials.WithSharing,
	):
		| ListQueryDb.Workflow.WithOwnedByAndSharedWith
		| ListQueryDb.Credentials.WithOwnedByAndSharedWith {
		const shared = rawEntity.shared;
		const entity = rawEntity as
			| ListQueryDb.Workflow.WithOwnedByAndSharedWith
			| ListQueryDb.Credentials.WithOwnedByAndSharedWith;

		Object.assign(entity, {
			homeProject: null,
			sharedWithProjects: [],
		});

		if (shared === undefined) {
			return entity;
		}

		for (const sharedEntity of shared) {
			const { project, role } = sharedEntity;

			if (role === 'credential:owner' || role === 'workflow:owner') {
				entity.homeProject = {
					id: project.id,
					type: project.type,
					name: project.name,
					icon: project.icon,
				};
			} else {
				entity.sharedWithProjects.push({
					id: project.id,
					type: project.type,
					name: project.name,
					icon: project.icon,
				});
			}
		}

		return entity;
	}

	/**
	 * Adds the owner and the shares, plus the account kind of each project.
	 * Use it for responses that show each share target, such as a share modal.
	 * Lists show only a share count, so they use the sync method.
	 */
	async addSharingWithAccountKinds(
		rawWorkflow: ListQueryDb.Workflow.WithSharing,
	): Promise<ListQueryDb.Workflow.WithOwnedByAndSharedWith>;
	async addSharingWithAccountKinds(
		rawCredential: ListQueryDb.Credentials.WithSharing,
	): Promise<ListQueryDb.Credentials.WithOwnedByAndSharedWith>;
	async addSharingWithAccountKinds(
		rawEntity: ListQueryDb.Workflow.WithSharing | ListQueryDb.Credentials.WithSharing,
	): Promise<
		ListQueryDb.Workflow.WithOwnedByAndSharedWith | ListQueryDb.Credentials.WithOwnedByAndSharedWith
	> {
		const entity = this.toOwnedByAndSharedWith(rawEntity);
		await this.addAccountKinds([entity.homeProject, ...entity.sharedWithProjects]);
		return entity;
	}

	/**
	 * Sets `accountKind` on each personal project, so the UI can show the
	 * personal project of a service account as that account, not as a person.
	 * For a service account, also sets the project that the account acts for,
	 * so users can tell two accounts with the same name apart.
	 */
	async addAccountKinds<
		T extends { id: string; type: string; accountKind?: UserKind; accountProject?: AccountProject },
	>(projects: Array<T | null | undefined>): Promise<void> {
		const personalProjects = projects.filter(
			(project): project is T => project?.type === 'personal',
		);
		if (personalProjects.length === 0) return;

		const accountByProject = await this.projectRepository.findServiceAccountIdsByProject(
			personalProjects.map((project) => project.id),
		);
		const projectOfAccount = await this.serviceAccountProjects.findProjectsOfAccounts([
			...new Set(accountByProject.values()),
		]);

		for (const project of personalProjects) {
			const accountId = accountByProject.get(project.id);
			project.accountKind = accountId ? 'service' : 'person';
			const accountProject = accountId ? projectOfAccount.get(accountId) : undefined;
			if (accountProject) project.accountProject = accountProject;
		}
	}

	async getInstanceOwner() {
		return await this.userRepository.findOneOrFail({
			where: { role: { slug: GLOBAL_OWNER_ROLE.slug } },
			// Permission checks read `user.role`. Without it, they show the owner
			// less than they should, and report no error.
			relations: ['role'],
		});
	}

	async hasInstanceOwner() {
		return await this.personRepository.hasClaimedInstanceOwner();
	}

	async setupOwner(
		payload: OwnerSetupRequestDto,
		options?: { overwriteExisting?: boolean; passwordIsHashed?: boolean },
	) {
		const { email, firstName, lastName, password } = payload;

		if (!options?.overwriteExisting && (await this.hasInstanceOwner())) {
			this.logger.debug(
				'Request to claim instance ownership failed because instance owner already exists',
			);
			throw new BadRequestError('Instance owner already setup');
		}

		const shellUser = await this.userRepository.findOne({
			where: { role: { slug: GLOBAL_OWNER_ROLE.slug } },
			relations: ['role'],
		});

		// The owner is always a person.
		if (!shellUser || !isPerson(shellUser)) {
			this.logger.error('Could not find shell user with global:owner role');
			throw new BadRequestError('Instance owner shell user not found');
		}

		shellUser.email = email.toLowerCase();
		shellUser.firstName = firstName;
		shellUser.lastName = lastName;
		shellUser.lastActiveAt = new Date();
		shellUser.password = options?.passwordIsHashed
			? password
			: await this.passwordUtility.hash(password);

		// `save` updates the instance in place.
		await this.userRepository.save(shellUser, { transaction: false });

		this.logger.info('Owner was set up successfully');
		this.eventService.emit('instance-owner-setup', { userId: shellUser.id });

		// The next block needs to be deleted and is temporary for now
		// See packages/cli/src/config/schema.ts for more info
		// We update the SettingsRepository so when we "startup" next time
		// the config state is restored.
		// #region Delete me
		await this.settingsRepository.update(
			{ key: 'userManagement.isInstanceOwnerSetUp' },
			{ value: JSON.stringify(true) },
		);
		config.set('userManagement.isInstanceOwnerSetUp', true);
		// #endregion

		return shellUser;
	}
}
