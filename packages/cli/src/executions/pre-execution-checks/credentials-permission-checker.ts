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

		const accessibleCredentials = await this.credentialsFinderService.findCredentialsForUser(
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
	async check(workflowId: string, nodes: INode[]) {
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
