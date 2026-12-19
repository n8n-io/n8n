import { CredentialsFinderService } from '@n8n/backend-services';
import { SharedCredentialsRepository, type CredentialsEntity, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ForbiddenError } from '@n8n/errors';

/**
 * Decides which credentials of a project a user can promote on their own. A project owns a
 * credential when it holds the `credential:owner` sharing. A credential that only shares into the
 * project and an instance credential are not selectable. A credential with no values is: a package
 * never carries a secret, so Promote sends its name, type and description either way.
 */
@Service()
export class PromotionCredentialSelectionService {
	constructor(
		private readonly sharedCredentialsRepository: SharedCredentialsRepository,
		private readonly credentialsFinder: CredentialsFinderService,
	) {}

	/** The ids of the credentials that the user can select in this project, in a stable order. */
	async findSelectableIds(user: User, projectId: string): Promise<string[]> {
		return await this.findSelectableIdsInProjects(user, [projectId]);
	}

	/** The ids of the credentials that the user can select in any of these projects, sorted. */
	async findSelectableIdsInProjects(user: User, projectIds: string[]): Promise<string[]> {
		if (projectIds.length === 0) return [];
		const owned = await this.findOwned(projectIds);
		const readable = await this.credentialsFinder.findCredentialIdsWithScopeForUser(
			owned.map(({ id }) => id),
			user,
			['credential:read'],
		);
		return owned
			.map(({ id }) => id)
			.filter((id) => readable.has(id))
			.sort();
	}

	/**
	 * Stops a Promote that names a credential the user cannot select. An id that the project does not
	 * own is a bad request. An owned credential that the user cannot read is forbidden.
	 */
	async assertSelectable(user: User, projectId: string, credentialIds: string[]): Promise<void> {
		if (credentialIds.length === 0) return;

		const owned = new Set((await this.findOwned([projectId])).map(({ id }) => id));
		const notOwned = credentialIds.filter((id) => !owned.has(id));
		if (notOwned.length > 0) {
			throw new BadRequestError(
				`The following credentials are not selectable in this project: ${notOwned.join(', ')}`,
			);
		}

		const readable = await this.credentialsFinder.findCredentialIdsWithScopeForUser(
			credentialIds,
			user,
			['credential:read'],
		);
		if (credentialIds.some((id) => !readable.has(id))) {
			throw new ForbiddenError('You cannot read one of the selected credentials');
		}
	}

	/**
	 * Stops a Promote that writes a credential the user cannot update. The export writes such a
	 * credential without its values, so the branch copy would lose them.
	 */
	async assertUpdatable(user: User, credentials: Array<{ id: string; name: string }>) {
		if (credentials.length === 0) return;

		const updatable = await this.credentialsFinder.findCredentialIdsWithScopeForUser(
			credentials.map(({ id }) => id),
			user,
			['credential:read', 'credential:update'],
		);
		const names = credentials.filter(({ id }) => !updatable.has(id)).map(({ name }) => name);
		if (names.length > 0) {
			throw new ForbiddenError(
				`You need permission to update these credentials to promote them: ${names.join(', ')}`,
			);
		}
	}

	/**
	 * The credentials of the project that the user cannot read. The Apply preview hides them, and
	 * Apply refuses to select them.
	 */
	async findUnreadableOwnedIds(
		user: User,
		projectId: string,
		credentialIds?: readonly string[],
	): Promise<Set<string>> {
		const filter = credentialIds ? new Set(credentialIds) : undefined;
		const ids = (await this.findOwned([projectId]))
			.map(({ id }) => id)
			.filter((id) => filter === undefined || filter.has(id));
		if (ids.length === 0) return new Set();
		const readable = await this.credentialsFinder.findCredentialIdsWithScopeForUser(ids, user, [
			'credential:read',
		]);
		return new Set(ids.filter((id) => !readable.has(id)));
	}

	/** Credentials that these projects own and that only their owner project can use. */
	private async findOwned(projectIds: string[]): Promise<CredentialsEntity[]> {
		const owned = await this.sharedCredentialsRepository.findOwnedCredentialsByProjects(projectIds);
		return owned.filter(({ usageScope }) => usageScope !== 'instance');
	}
}
