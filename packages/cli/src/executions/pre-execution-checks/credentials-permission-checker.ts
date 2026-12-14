import type { Project } from '@n8n/db';
import { CredentialsRepository, SharedCredentialsRepository, UserRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { hasGlobalScope } from '@n8n/permissions';
import get from 'lodash/get';
import type {
	INode,
	INodeCredentialDescription,
	INodeParameters,
	INodeTypeDescription,
	NodePropertyTypes,
} from 'n8n-workflow';
import {
	displayParameter,
	getNodeParameters,
	isExpression,
	isResourceLocatorValue,
	UserError,
} from 'n8n-workflow';

<<<<<<< HEAD
=======
import {
	CredentialsFinderService,
	type CredentialUsabilityOptions,
	type UnusableCredential,
} from '@n8n/backend-services';
>>>>>>> 0a4714338 (fix(core): Show execution data to project viewers for project credentials (#47442))
import { NodeTypes } from '@/node-types';
import { CredentialsFinderService } from '@/credentials/credentials-finder.service';
import { OwnershipService } from '@/services/ownership.service';
import { ProjectService } from '@/services/project.service.ee';

class InvalidCredentialError extends UserError {
	override description = 'Please recreate the credential.';

	constructor(readonly node: INode) {
		super(`Node "${node.name}" uses invalid credential`);
	}
}

class InaccessibleCredentialForUserError extends UserError {
	override description =
		'This node uses a credential you do not have access to. Ask its owner to share it with you.';

	constructor(readonly node: INode) {
		super(`Node "${node.name}" uses a credential you do not have access to`);
	}
}

class InaccessibleCredentialError extends UserError {
	override description =
		this.project.type === 'personal'
			? 'Please recreate the credential or ask its owner to share it with you.'
			: `Please make sure that the credential is shared with the project "${this.project.name}"`;

	constructor(
		readonly node: INode,
		private readonly project: Project,
	) {
		super(`Node "${node.name}" does not have access to the credential`);
	}
}

const DISPLAY_METADATA_KEYS = new Set(['@version', '@tool']);

const DECLARED_VALUE_TYPES = new Set<NodePropertyTypes>(['boolean', 'number', 'string']);

function hasExpectedDisplayValueType(
	value: unknown,
	expectedTypes: Set<string>,
	allowArray: boolean,
	allowResourceLocator: boolean,
): boolean {
	if (value === undefined) return true;
	if (Array.isArray(value)) {
		return (
			allowArray &&
			value.every((item) => hasExpectedDisplayValueType(item, expectedTypes, false, false))
		);
	}
	if (isResourceLocatorValue(value) && value.__rl) {
		return (
			allowResourceLocator && hasExpectedDisplayValueType(value.value, expectedTypes, false, false)
		);
	}
	return value !== null && expectedTypes.has(typeof value);
}

const isEmptySelectorValue = (value: unknown) =>
	value === undefined || value === null || value === '';

// `displayParameter` matches strictly, so it cannot decide reliably for a value of another type.
function hasUnexpectedDisplayValueType(
	parameters: INodeParameters,
	credentialDescription: INodeCredentialDescription,
	nodeTypeDescription: INodeTypeDescription,
): boolean {
	const { show, hide } = credentialDescription.displayOptions ?? {};

	for (const rules of [show, hide]) {
		for (const [propertyName, conditions] of Object.entries(rules ?? {})) {
			if (DISPLAY_METADATA_KEYS.has(propertyName) || !conditions) continue;

			const conditionTypes = new Set<string>(conditions.map((condition) => typeof condition));
			if (conditionTypes.has('object')) return true;

			const propertyPath = propertyName.startsWith('/') ? propertyName.slice(1) : propertyName;
			const declared = (nodeTypeDescription.properties ?? []).filter(
				(property) => property.name === propertyPath,
			);
			const declaredTypes: string[] = declared.map((property) => property.type);
			let expectedTypes = conditionTypes;
			if (
				declared.length > 0 &&
				declared.every((property) => DECLARED_VALUE_TYPES.has(property.type))
			) {
				expectedTypes = new Set([...conditionTypes].filter((type) => declaredTypes.includes(type)));
			}
			const allowArray = declared.some((property) => property.type === 'multiOptions');
			const allowResourceLocator = declared.some((property) => property.type === 'resourceLocator');

			const value: unknown = get(parameters, propertyPath);

			if (!hasExpectedDisplayValueType(value, expectedTypes, allowArray, allowResourceLocator)) {
				return true;
			}
		}
	}

	return false;
}

@Service()
export class CredentialsPermissionChecker {
	constructor(
		private readonly sharedCredentialsRepository: SharedCredentialsRepository,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly ownershipService: OwnershipService,
		private readonly projectService: ProjectService,
		private readonly nodeTypes: NodeTypes,
		private readonly userRepository: UserRepository,
		private readonly credentialsFinderService: CredentialsFinderService,
	) {}

	/**
	 * Check that a specific user can use every credential referenced by the given
	 * nodes. Used for sub-workflows whose source is not a stored database workflow
	 * (inline/parameter, file, url): these carry no project of their own, so their
	 * credentials must be evaluated against the user triggering the run rather than
	 * against the parent workflow's project.
	 */
	async checkForUser(userId: string, nodes: INode[]) {
		const credIdsToNodes = this.mapCredIdsToNodes(nodes);
		const workflowCredIds = Object.keys(credIdsToNodes);

		if (workflowCredIds.length === 0) return;

		// Load the role relation (scopes are eager) so hasGlobalScope can resolve.
		const user = await this.userRepository.findOne({
			where: { id: userId },
			relations: ['role'],
		});
		if (!user) {
			// Cannot resolve the triggering user - fail closed.
			throw new InaccessibleCredentialForUserError(credIdsToNodes[workflowCredIds[0]][0]);
		}

		// A user with instance-wide credential listing can use any credential.
		if (hasGlobalScope(user, 'credential:list')) return;

<<<<<<< HEAD
		const accessibleCredentials = await this.credentialsFinderService.findCredentialsForUser(
=======
		throw new UnusableCredentialForUserError(credIdsToNodes[notGranted[0].id][0], notGranted[0]);
	}

	/**
	 * Non-throwing, named-credential check for publish validation: what a triggered
	 * run acting as the publisher could not use in this workflow (see
	 * {@link findUnusableInWorkflow}).
	 */
	async findInaccessibleForUser(
		userId: string,
		nodes: INode[],
		workflowId: string,
	): Promise<Array<{ id: string; name: string; exists: boolean }>> {
		const credIdsToNodes = this.mapCredIdsToNodes(nodes);
		const workflowCredIds = Object.keys(credIdsToNodes);

		if (workflowCredIds.length === 0) return [];

		const unusable = await this.findUnusableInWorkflow(workflowId, workflowCredIds, userId);

		return unusable.map(({ id, name, exists }) => ({
			id,
			// An entry the database could not name carries its id. This caller holds
			// the nodes, so it can do better: use the name the node remembers.
			name: name === id ? this.cachedCredentialName(id, credIdsToNodes) : name,
			exists,
		}));
	}

	/** Best-effort name for a credential id from the node's own cached reference, for when the credential row is gone. */
	private cachedCredentialName(
		credentialId: string,
		credIdsToNodes: { [id: string]: INode[] },
	): string {
		for (const cred of Object.values(credIdsToNodes[credentialId]?.[0]?.credentials ?? {})) {
			if (cred.id === credentialId) return cred.name;
		}
		return credentialId;
	}

	/**
	 * Everything among `credentialIds` that this run may not use: the
	 * instance-scoped provider connections no workflow may use at all, then
	 * whatever `user` personally cannot use of the rest.
	 *
	 * The one composition every entry point in this file needs, so they cannot
	 * answer the same question differently. A `null` user means the acting user
	 * could not be resolved: nothing is usable, and the credentials are still
	 * described as they are.
	 *
	 * Entries the database could not name carry the id as their name. A caller
	 * holding the nodes can do better, and {@link findInaccessibleForUser} does.
	 */
	private async findUnusable(
		user: User | null,
		credentialIds: string[],
		options: CredentialUsabilityOptions = {},
	): Promise<UnusableCredentials> {
		const { instanceScopedIds, projectScopedIds } = await this.partitionByUsageScope(credentialIds);

		// A provider connection is not something a workflow may use, whoever asks, so
		// there is no usability question to put — only a name to report, and it has
		// to be the stored one: a node's remembered name goes stale the moment the
		// connection is renamed.
		const instanceScoped = instanceScopedIds.length
			? await this.credentialsFinderService.describeCredentials(instanceScopedIds)
			: [];

		if (projectScopedIds.length === 0) return { instanceScoped, notGranted: [] };

		// Handles an unresolvable user too, and describes the credentials as they are
		// rather than guessing that they are gone.
		const notGranted = await this.credentialsFinderService.findUnusableCredentialsForUser(
>>>>>>> 0a4714338 (fix(core): Show execution data to project viewers for project credentials (#47442))
			user,
			['credential:read'],
			{ excludeSeeOnlyRoles: true },
		);
		const accessibleSet = new Set(accessibleCredentials.map((cred) => cred.id));

		for (const credentialsId of workflowCredIds) {
			if (!accessibleSet.has(credentialsId)) {
				throw new InaccessibleCredentialForUserError(credIdsToNodes[credentialsId][0]);
			}
		}
	}

	/**
	 * Check if a workflow has the ability to execute based on the projects it's apart of.
	 */
<<<<<<< HEAD
	async check(workflowId: string, nodes: INode[]) {
=======
	async resolveInaccessibleCredentialIdsForUserId(
		userId: string,
		credentialIds: string[],
		options: { ignoreGlobalUseScope?: boolean } = {},
	): Promise<string[]> {
		const unusable = CredentialsPermissionChecker.flatten(
			await this.findUnusable(await this.loadUserWithRole(userId), credentialIds, options),
		);
		return unusable.map((c) => c.id);
	}

	/**
	 * The ids among `credentialIds` that `user` personally cannot use, plus the ones
	 * no workflow may use at all. Ids only, for callers that do not need to name them
	 * in an error — redaction, which only has to decide whether to redact.
	 */
	async resolveInaccessibleCredentialIdsForUser(
		user: User,
		credentialIds: string[],
		options: CredentialUsabilityOptions = {},
	): Promise<string[]> {
		const unusable = CredentialsPermissionChecker.flatten(
			await this.findUnusable(user, credentialIds, options),
		);
		return unusable.map((c) => c.id);
	}

	/**
	 * The credentials that `user` can use through their own access: owned, shared
	 * with them, in a project they belong to, or global. An instance-wide
	 * `credential:use` does not count. Redaction asks the same question, so the
	 * n8n Assistant suggests only these.
	 */
	async filterUsableThroughOwnAccess<T extends { id: string }>(
		user: User,
		credentials: T[],
	): Promise<T[]> {
		if (credentials.length === 0) return credentials;

		const inaccessibleIds = new Set(
			await this.resolveInaccessibleCredentialIdsForUser(
				user,
				credentials.map((c) => c.id),
				{ ignoreGlobalUseScope: true },
			),
		);
		return credentials.filter((c) => !inaccessibleIds.has(c.id));
	}

	/**
	 * Whether `user` owns the personal project of the workflow and may use any credential
	 * on the instance. A run of such a workflow skips the credential check (see
	 * {@link findInaccessible}), so the user may also see the data its credentials produce.
	 * A workflow without an owner, for example a deleted one, returns false.
	 */
	async usesAnyCredentialInOwnWorkflow(user: User, workflowId: string): Promise<boolean> {
		if (!hasGlobalScope(user, 'credential:use')) return false;

		let homeProject: Project;
		try {
			homeProject = await this.ownershipService.getWorkflowProjectCached(workflowId);
		} catch (error) {
			if (isEntityNotFoundError(error)) return false;
			throw error;
		}
		if (homeProject.type !== 'personal') return false;

		const homeProjectOwner = await this.ownershipService.getPersonalProjectOwnerCached(
			homeProject.id,
		);
		return homeProjectOwner?.id === user.id;
	}

	/** Loads the role relation (scopes are eager) so `hasGlobalScope` can resolve. */
	private async loadUserWithRole(userId: string) {
		return await this.userRepository.findOne({ where: { id: userId }, relations: ['role'] });
	}

	/**
	 * Check if a workflow may run: every credential it references has to be
	 * reachable by the workflow's projects, or usable by whoever the run acts as.
	 *
	 * @param actingUserId - the session user on a manual run, the publishing user
	 * on a triggered one. Consulted only for credentials the project route already
	 * rejected, so a workflow whose credentials are all shared with its project
	 * never needs one.
	 * @returns for execution telemetry, how many credentials the run uses that the
	 * workflow's projects do not carry and that the acting user's personal space owns.
	 */
	async check(
		workflowId: string,
		nodes: INode[],
		actingUserId?: string,
	): Promise<{ personalCredentialsCount: number }> {
		const credIdsToNodes = this.mapCredIdsToNodes(nodes);

		const workflowCredIds = Object.keys(credIdsToNodes);

		if (workflowCredIds.length === 0) return { personalCredentialsCount: 0 };

		const { homeProject, inaccessibleIds, unusableForActingUser, personalRouteIds } =
			await this.findInaccessible(workflowId, workflowCredIds, actingUserId);

		if (inaccessibleIds.length === 0) {
			const personalCredentialsCount = await this.countOwnedByPersonalProjectOf(
				actingUserId,
				personalRouteIds,
			);
			return { personalCredentialsCount };
		}

		const unusable = unusableForActingUser.find((c) => c.id === inaccessibleIds[0]);
		const nodeToFlag = credIdsToNodes[inaccessibleIds[0]][0];
		throw unusable
			? new UnusableCredentialForUserError(nodeToFlag, unusable)
			: new InaccessibleCredentialError(nodeToFlag, homeProject);
	}

	/**
	 * How many of `credentialIds` the personal project of `userId` owns. The user
	 * route also accepts direct shares, other team memberships, and an instance-wide
	 * grant, which telemetry must not count as personal credentials.
	 */
	private async countOwnedByPersonalProjectOf(
		userId: string | undefined,
		credentialIds: string[],
	): Promise<number> {
		if (!userId || credentialIds.length === 0) return 0;

		const ownerProjects =
			await this.sharedCredentialsRepository.findOwnerProjectsByCredentialIds(credentialIds);
		const personalProjectIds = [...ownerProjects.values()]
			.filter((project) => project.type === 'personal')
			.map((project) => project.id);
		if (personalProjectIds.length === 0) return 0;

		const personalProjectOwners =
			await this.ownershipService.getPersonalProjectOwnersCached(personalProjectIds);

		return credentialIds.filter((id) => {
			const ownerProject = ownerProjects.get(id);
			return ownerProject && personalProjectOwners.get(ownerProject.id)?.id === userId;
		}).length;
	}

	/**
	 * The credentials among `credentialIds` that this run may not use, in the
	 * order the check finds them. The same rule as `check`, for a caller that has
	 * credential ids but no nodes.
	 *
	 * Two routes, in order. The project route asks whether the workflow's own
	 * projects carry the credential; whatever it accepts is settled and the
	 * acting user is never consulted for it, which is what keeps every workflow
	 * that runs today running. Only what the project route rejects goes to the
	 * acting user, who may still use a credential of their own that the project
	 * never received.
	 */
	async findInaccessible(
		workflowId: string,
		credentialIds: string[],
		actingUserId?: string,
	): Promise<{
		homeProject: Project;
		inaccessibleIds: string[];
		/** Details for the ids the acting user personally cannot use, to name them in an error. */
		unusableForActingUser: UnusableCredential[];
		/** Ids the project route rejected but the acting user may use through their own access. */
		personalRouteIds: string[];
	}> {
>>>>>>> 0a4714338 (fix(core): Show execution data to project viewers for project credentials (#47442))
		const homeProject = await this.ownershipService.getWorkflowProjectCached(workflowId);
		const homeProjectOwner = await this.ownershipService.getPersonalProjectOwnerCached(
			homeProject.id,
		);
		if (
			homeProject.type === 'personal' &&
			homeProjectOwner &&
			hasGlobalScope(homeProjectOwner, 'credential:list')
		) {
			// Workflow belongs to a project by a user with privileges
			// so all credentials are usable. Skip credential checks.
			return;
		}
		const projectIds = await this.projectService.findProjectsWorkflowIsIn(workflowId);
		const credIdsToNodes = this.mapCredIdsToNodes(nodes);

		const workflowCredIds = Object.keys(credIdsToNodes);

		if (workflowCredIds.length === 0) return;

		const accessible = await this.sharedCredentialsRepository.getFilteredAccessibleCredentials(
			projectIds,
			workflowCredIds,
		);

		const accessibleSet = await this.addGlobalCredentialsToAccessibleSet(accessible);

		for (const credentialsId of workflowCredIds) {
			if (!accessibleSet.has(credentialsId)) {
				const nodeToFlag = credIdsToNodes[credentialsId][0];
				throw new InaccessibleCredentialError(nodeToFlag, homeProject);
			}
		}
	}

	/**
	 * Adds global credentials (isGlobal: true) to the set of accessible credentials.
	 */
	private async addGlobalCredentialsToAccessibleSet(
		accessibleCredentialIds: string[],
	): Promise<Set<string>> {
		const accessibleSet = new Set(accessibleCredentialIds);
		const globalCredentials = await this.credentialsRepository.find({
			where: { isGlobal: true },
			select: ['id'],
		});
		for (const globalCred of globalCredentials) {
			accessibleSet.add(globalCred.id);
		}
		return accessibleSet;
	}

	private mapCredIdsToNodes(nodes: INode[]) {
		return nodes.reduce<{ [credentialId: string]: INode[] }>((map, node) => {
			if (node.disabled === true || !node.credentials) return map;

			const activeCredTypes = this.getActiveCredentialTypes(node);

			for (const [credType, cred] of Object.entries(node.credentials)) {
				if (!cred.id) throw new InvalidCredentialError(node);

				// Skip credentials that are not actively used by the node's current configuration
				if (activeCredTypes !== null && !activeCredTypes.has(credType)) continue;

				map[cred.id] = map[cred.id] ? [...map[cred.id], node] : [node];
			}

			return map;
		}, {});
	}

	/**
	 * Determines which credential types are actively used by a node based on its
	 * current configuration. Returns null if the node type cannot be resolved, its
	 * display options cannot be evaluated, or a credential-type parameter holds an
	 * expression or a value other than a string, null or undefined; then all
	 * credentials are checked.
	 */
	private getActiveCredentialTypes(node: INode): Set<string> | null {
		try {
			const nodeType = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
			const { description } = nodeType;

			// Saved nodes drop parameters that hold their default value, but the Workflow
			// constructor restores those defaults before a node reads its credentials.
			// Resolve the same defaults here so the credential display options evaluate
			// what execution evaluates. Resolved values win, and raw values fill in only
			// the parameters the node type does not declare.
			const resolved =
				getNodeParameters(
					description.properties ?? [],
					node.parameters,
					true,
					true,
					node,
					description,
				) ?? {};
			const declaredNames = new Set((description.properties ?? []).map((p) => p.name));
			const parameters: INodeParameters = { ...resolved };
			for (const name of Object.keys(node.parameters)) {
				if (!declaredNames.has(name)) parameters[name] = node.parameters[name];
			}

			const activeTypes = new Set<string>();

			// Check credentials defined in the node type description with display options
			for (const credDef of description.credentials ?? []) {
				if (
					displayParameter(parameters, credDef, node, description) ||
					hasUnexpectedDisplayValueType(parameters, credDef, description)
				) {
					activeTypes.add(credDef.name);
				}
			}

			// For nodes using predefined credential type (e.g., HTTP Request node),
			// the active credential is specified by the nodeCredentialType parameter
			const { nodeCredentialType } = parameters;
			if (!isEmptySelectorValue(nodeCredentialType)) {
				// Neither an expression nor a non-string value can be matched to a credential
				// type here, so check all referenced credentials.
				if (typeof nodeCredentialType !== 'string' || isExpression(nodeCredentialType)) return null;
				activeTypes.add(nodeCredentialType);
			}

			// For nodes using generic credential types (e.g., HTTP Request with
			// authentication=genericCredentialType), the active credential type is
			// specified by the genericAuthType parameter
			const { genericAuthType } = parameters;
			if (!isEmptySelectorValue(genericAuthType)) {
				if (typeof genericAuthType !== 'string' || isExpression(genericAuthType)) return null;
				activeTypes.add(genericAuthType);
			}

			return activeTypes;
		} catch {
			// If the node type or its display options can't be evaluated, check all credentials
			return null;
		}
	}
}
