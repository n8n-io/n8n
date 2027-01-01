import type {
	FolderTransferPreview,
	FolderTransferResult,
	PolicyViolation,
	UnpublishedWorkflow,
	WorkflowTransferPreview,
	WorkflowTransferResult,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import type {
	CredentialUsedByWorkflow,
	ListQueryDb,
	OperationContext,
	User,
	WorkflowWithSharingsAndCredentials,
	WorkflowWithSharingsMetaDataAndCredentials,
} from '@n8n/db';
import {
	Folder,
	Project,
	SharedWorkflow,
	CredentialsRepository,
	FolderRepository,
	SharedWorkflowRepository,
	WorkflowRepository,
	WorkflowHistoryRepository,
	WorkflowEntity,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationReason,
	WorkflowPublishHistoryRepository,
} from '@n8n/db';
import type { PolicyDecision } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { hasGlobalScope } from '@n8n/permissions';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import { In, type EntityManager } from '@n8n/typeorm';
import isEqual from 'lodash/isEqual';
import omit from 'lodash/omit';
import pLimit from 'p-limit';
import type { INode, INodeTypeDescription, IWorkflowBase, WorkflowId } from 'n8n-workflow';
import {
	isExpression,
	isNodeWithWorkflowSelector,
	jsonParse,
	NodeHelpers,
	NodeOperationError,
	PROJECT_ROOT,
	WorkflowActivationError,
} from 'n8n-workflow';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import {
	CredentialsFinderService,
	EventService,
	WorkflowMutationHooksProxy,
	WorkflowPublishGuardProxy,
	loginOf,
} from '@n8n/backend-services';
import { CredentialsService } from '@/credentials/credentials.service';
import { EnterpriseCredentialsService } from '@/credentials/credentials.service.ee';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks/credentials-permission-checker';
import { FolderNotFoundError } from '@/errors/folder-not-found.error';
import type { RelayEventMap, WorkflowActionSource } from '@/events/maps/relay.event-map';
import { BadRequestError, ForbiddenError, NotFoundError, UserError } from '@n8n/errors';
import { TransferWorkflowError } from '@/errors/response-errors/transfer-workflow.error';
import { TriggerCredentialAccessError } from '@/errors/trigger-credential-access.error';
import { UninspectableSubworkflowSourceError } from '@/errors/uninspectable-subworkflow-source.error';
import { extractAgentCredentialIds } from '@/modules/agents/utils/extract-agent-credential-ids';
import { NodeTypes } from '@/node-types';
import {
	emptyDecision,
	hasCheckErrors,
	PolicyEnforcementService,
} from '@/policy/policy-enforcement.service';
import { findPolicyViolations } from '@/policy/policy-violation.error';
import { OwnershipService } from '@/services/ownership.service';
import type { PublicApiCaller } from '@/public-api/public-api-client';
import { ProjectService } from '@/services/project.service.ee';
import { stripToolSuffix } from '@/utils';

import { WorkflowPublicationNotifier } from './publication/workflow-publication-notifier';
import { WorkflowFinderService } from './workflow-finder.service';

/**
 * Database workflows use their own project permissions at runtime.
 * Parameter workflows can be inspected before saving when their JSON is fixed text.
 */
const INSPECTABLE_SUBWORKFLOW_SOURCES = new Set(['database', 'parameter']);

/** Exclude allowed edits and temporary editor state from the definition comparison. */
const FREELY_EDITABLE_NODE_FIELDS = ['name', 'position', 'disabled', 'color', 'issues', 'status'];

/** Tool and HITL tool variants use the same source rules as their base node. */
function isWorkflowSelectorNode(node: INode): boolean {
	if (typeof node.type !== 'string') return false;
	return isNodeWithWorkflowSelector({ ...node, type: stripToolSuffix(node.type) });
}

type CredentialReferences = {
	/** Resolvable credential ids. */
	ids: string[];
	/** A non-managed credential carrying no id, i.e. only a name. */
	hasUnresolved: boolean;
	/** A sub-workflow source whose content is not available at save time. */
	hasUninspectableSource: boolean;
};

type AllowedCredentials = { id: string }[] | ReadonlySet<string>;

function toCredentialIds(credentials: AllowedCredentials): ReadonlySet<string> {
	return Array.isArray(credentials) ? new Set(credentials.map(({ id }) => id)) : credentials;
}

export type CredentialGuardOptions = {
	/** Allow content loaded at runtime only for users who can use every credential. */
	allowUninspectableSource?: boolean;
	/** What happens when a read-only node has edits. `restore` keeps the stored node `reject` fails the save. */
	readOnlyNodeEdits?: 'restore' | 'reject';
	/** Node fields the caller's payload never carries. The credential guard strips these when comparing with a saved node. */
	unsentNodeFields?: readonly string[];
	/**
	 * Credential ids that a node can reference while this instance holds no credential with the
	 * id. A package import sets it for a credential that it leaves unresolved. The guard still
	 * refuses the id of a credential that exists and that the user cannot use.
	 */
	allowMissingCredentialIds?: ReadonlySet<string>;
};

const takePreparedUpdate = Symbol('takePreparedUpdate');

export type WorkflowTamperingBatch = {
	assertCurrentAccess(workflows: WorkflowEntity[]): Promise<void>;
	[takePreparedUpdate](
		workflowId: string,
		user: User,
		update: Pick<IWorkflowBase, 'nodes'>,
	): { stored: WorkflowEntity; credentialIds: ReadonlySet<string> } | undefined;
};

const EDITABLE_NODE_FIELDS = ['name', 'position', 'disabled'] as const;

const HISTORY_LOOKBACK_LIMIT = 20;

/** Bounded so a large folder does not flood the policy backend when the move dialog opens. */
const TRANSFER_PREVIEW_CONCURRENCY = 5;

/** One entry per restricted type, however many workflows in a folder use it. */
function restrictedTypeKey({ kind, subjectType, subject, message }: PolicyViolation): string {
	return JSON.stringify([kind, subjectType, subject ?? message]);
}

function isOwnedBy(workflow: WorkflowEntity, project: Project): boolean {
	return workflow.shared.find((s) => s.role === 'workflow:owner')?.project.id === project.id;
}

function publishedVersionChangedError(workflow: WorkflowEntity) {
	return new TransferWorkflowError(
		`The published version of workflow "${workflow.name}" changed during the move. Try again.`,
	);
}

/** A project move refuses workflows the destination already owns. The preview refuses them too. */
function assertNoneOwnedBy(workflows: WorkflowEntity[], destinationProject: Project) {
	for (const workflow of workflows) {
		const ownerSharing = workflow.shared.find((s) => s.role === 'workflow:owner');
		NotFoundError.isDefinedAndNotNull(
			ownerSharing,
			`Could not find owner for workflow "${workflow.id}"`,
		);
		if (ownerSharing.project.id === destinationProject.id) {
			throw new TransferWorkflowError(
				"You can't transfer a workflow into the project that's already owning it.",
			);
		}
	}
}

@Service()
export class EnterpriseWorkflowService {
	constructor(
		private readonly logger: Logger,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly credentialsRepository: CredentialsRepository,
		private readonly credentialsService: CredentialsService,
		private readonly ownershipService: OwnershipService,
		private readonly projectService: ProjectService,
		private readonly activeWorkflowManager: ActiveWorkflowManager,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly enterpriseCredentialsService: EnterpriseCredentialsService,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly folderRepository: FolderRepository,
		private readonly workflowPublishHistoryRepository: WorkflowPublishHistoryRepository,
		private readonly workflowMutationHooks: WorkflowMutationHooksProxy,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly nodeTypes: NodeTypes,
		private readonly credentialsPermissionChecker: CredentialsPermissionChecker,
		private readonly workflowHistoryRepository: WorkflowHistoryRepository,
		private readonly workflowPublishGuard: WorkflowPublishGuardProxy,
		private readonly eventService: EventService,
		private readonly globalConfig: GlobalConfig,
		private readonly outboxRepository: WorkflowPublicationOutboxRepository,
		private readonly workflowPublicationNotifier: WorkflowPublicationNotifier,
	) {}

	async shareWithProjects(
		workflowId: WorkflowId,
		shareWithIds: string[],
		entityManager: EntityManager,
	) {
		const em = entityManager ?? this.sharedWorkflowRepository.manager;

		let projects = await em.find(Project, {
			where: { id: In(shareWithIds), type: 'personal' },
			relations: { sharedWorkflows: true },
		});
		// filter out all projects that already own the workflow
		projects = projects.filter(
			(p) =>
				!p.sharedWorkflows.some(
					(swf) => swf.workflowId === workflowId && swf.role === 'workflow:owner',
				),
		);

		const newSharedWorkflows = projects
			// We filter by role === PROJECT_OWNER_ROLE_SLUG above and there should
			// always only be one owner.
			.map((project) =>
				this.sharedWorkflowRepository.create({
					workflowId,
					role: 'workflow:editor',
					projectId: project.id,
				}),
			);

		return await em.save(newSharedWorkflows);
	}

	addOwnerAndSharings(
		workflow: WorkflowWithSharingsAndCredentials,
	): WorkflowWithSharingsMetaDataAndCredentials {
		const workflowWithMetaData = this.ownershipService.addOwnedByAndSharedWith(workflow);
		return this.withoutShared(workflow, workflowWithMetaData);
	}

	/** Like `addOwnerAndSharings`, plus the account kind of each project, for the share modal. */
	async addOwnerSharingsAndAccountKinds(
		workflow: WorkflowWithSharingsAndCredentials,
	): Promise<WorkflowWithSharingsMetaDataAndCredentials> {
		const workflowWithMetaData = await this.ownershipService.addSharingWithAccountKinds(workflow);
		return this.withoutShared(workflow, workflowWithMetaData);
	}

	private withoutShared(
		workflow: WorkflowWithSharingsAndCredentials,
		workflowWithMetaData: ListQueryDb.Workflow.WithOwnedByAndSharedWith,
	): WorkflowWithSharingsMetaDataAndCredentials {
		const { shared: _shared, ...enrichedWorkflow } = { ...workflow, ...workflowWithMetaData };

		return {
			...enrichedWorkflow,
			usedCredentials: workflow.usedCredentials ?? [],
		};
	}

	async addCredentialsToWorkflow(
		workflow: WorkflowWithSharingsMetaDataAndCredentials,
		currentUser: User,
	): Promise<void> {
		workflow.usedCredentials = [];
		const credentialIdsUsedByWorkflow = new Set<string>();
		workflow.nodes.forEach((node) => {
			if (!node.credentials) {
				return;
			}
			Object.keys(node.credentials).forEach((credentialType) => {
				const credential = node.credentials?.[credentialType];
				if (!credential?.id) {
					return;
				}
				credentialIdsUsedByWorkflow.add(credential.id);
			});
		});
		const credentialIds = Array.from(credentialIdsUsedByWorkflow);
		const [workflowCredentials, usableCredentialIds] = await Promise.all([
			this.credentialsRepository.getManyByIds(credentialIds, { withSharings: true }),
			this.findUsableCredentialIds(currentUser, credentialIds, workflow.id),
		]);
		workflowCredentials.forEach((credential) => {
			const credentialId = credential.id;
			const filledCred = this.ownershipService.addOwnedByAndSharedWith(credential);
			workflow.usedCredentials?.push({
				id: credentialId,
				name: credential.name,
				type: credential.type,
				currentUserCanUse: usableCredentialIds.has(credentialId),
				homeProject: filledCred.homeProject,
				sharedWithProjects: filledCred.sharedWithProjects,
			});
		});
	}

	private async findUsableCredentialIds(
		user: User,
		credentialIds: string[],
		workflowId: WorkflowId,
	): Promise<ReadonlySet<string>> {
		if (credentialIds.length === 0) return new Set();

		// The rule a run acting as this user follows, so the editor blocks exactly
		// what the server refuses: what the project carries, plus the user's own
		// access without an Owner's or Admin's instance-wide grant.
		const unusable = await this.credentialsPermissionChecker.findUnusableInWorkflow(
			workflowId,
			credentialIds,
			user,
		);
		const unusableIds = new Set(unusable.map((c) => c.id));
		return new Set(credentialIds.filter((id) => !unusableIds.has(id)));
	}

	validateCredentialPermissionsToUser(
		workflow: IWorkflowBase,
		allowedCredentials: AllowedCredentials,
		options: CredentialGuardOptions = {},
	) {
		// Reuse the shared collector so inline sub-workflow credentials (Execute
		// Sub-workflow, Workflow Tool, Workflow Retriever) and unresolved name-only
		// references are inspected too, keeping this check aligned with the update path.
		const inaccessibleNodes = this.getNodesWithInaccessibleCreds(
			workflow,
			toCredentialIds(allowedCredentials),
			options,
		);
		if (inaccessibleNodes.length > 0) {
			const uninspectableNode = inaccessibleNodes.find((node) =>
				this.isBlockedByUninspectableSource(node, options),
			);
			if (uninspectableNode) throw new UninspectableSubworkflowSourceError(uninspectableNode);
			throw new UserError('The workflow contains credentials that you do not have access to');
		}
	}

	/** Use fresh stored versions with all their project shares for one batch of updates. */
	async prepareTamperingBatch(
		user: User,
		projectId: string,
		updates: readonly { stored: WorkflowEntity; update: Pick<IWorkflowBase, 'nodes'> }[],
	): Promise<WorkflowTamperingBatch> {
		// A workflow shared with another project can use a different set of credentials.
		const pending = new Map(
			updates
				.filter(
					({ stored }) =>
						stored.shared?.length === 1 &&
						stored.shared[0].role === 'workflow:owner' &&
						stored.shared[0].projectId === projectId &&
						Array.isArray(stored.nodes),
				)
				.map((item) => [item.stored.id, item]),
		);
		const credentials = pending.size
			? await this.credentialsService.getCredentialsAUserCanUseInAWorkflow(user, { projectId })
			: [];
		const credentialIds = toCredentialIds(credentials);
		const checked = new Set<string>();
		return {
			// A grant can change while the import prepares another workflow.
			assertCurrentAccess: async (workflows) => {
				if (!checked.size || !credentialIds.size) return;
				const used = new Set<string>();
				for (const workflow of workflows) {
					if (!checked.has(workflow.id)) continue;
					for (const id of this.collectCredentialReferences(workflow).ids) {
						if (credentialIds.has(id)) used.add(id);
					}
				}
				if (!used.size) return;
				const current = await this.credentialsService.getCredentialsAUserCanUseInAWorkflow(user, {
					projectId,
				});
				for (const { id } of current) used.delete(id);
				if (used.size)
					throw new ForbiddenError(
						"You don't have access to the credentials for this workflow. Try the import again.",
					);
			},
			[takePreparedUpdate](workflowId, caller, update) {
				const item = pending.get(workflowId);
				if (caller !== user || item?.update !== update) return;
				pending.delete(workflowId);
				checked.add(workflowId);
				return { stored: item.stored, credentialIds };
			},
		};
	}

	/**
	 * @param restoredNodes the nodes of the history version this update restores, if any.
	 */
	async preventTampering<T extends Pick<IWorkflowBase, 'nodes'>>(
		workflow: T,
		workflowId: string,
		user: User,
		restoredNodes: INode[] = [],
		{
			allowMissingCredentialIds,
			...guardOptions
		}: Pick<
			CredentialGuardOptions,
			'readOnlyNodeEdits' | 'unsentNodeFields' | 'allowMissingCredentialIds'
		> = {},
		batch?: WorkflowTamperingBatch,
	) {
		const prepared = allowMissingCredentialIds?.size
			? undefined
			: batch?.[takePreparedUpdate](workflowId, user, workflow);
		const previousVersion =
			prepared?.stored ?? (await this.workflowRepository.get({ id: workflowId }));

		if (!previousVersion) {
			throw new NotFoundError('Workflow not found');
		}

		const options = {
			allowUninspectableSource: this.canUseEveryCredential(user),
			...guardOptions,
		};
		let allowedCredentialIds = prepared?.credentialIds;
		if (!allowedCredentialIds) {
			const credentials = await this.credentialsService.getCredentialsAUserCanUseInAWorkflow(user, {
				workflowId,
			});
			const ids = new Set(credentials.map(({ id }) => id));
			for (const id of await this.findMissingCredentialIds(allowMissingCredentialIds)) ids.add(id);
			allowedCredentialIds = ids;
		} else if (
			this.getNodesWithInaccessibleCreds(workflow, allowedCredentialIds, options).length === 0
		) {
			return workflow;
		}

		// A node switched back to a credential the user cannot use is saved as the
		// version that last stored it did, the same as a restore of that version.
		const historyNodes = [
			...restoredNodes,
			...(await this.findNodesAsHistoryStoredThem(
				workflow,
				previousVersion,
				allowedCredentialIds,
				restoredNodes,
				options,
				workflowId,
			)),
		];

		try {
			return this.validateWorkflowCredentialUsage(
				workflow,
				previousVersion,
				allowedCredentialIds,
				historyNodes,
				options,
			);
		} catch (error) {
			if (error instanceof NodeOperationError) {
				throw new BadRequestError(error.message);
			}
			throw new BadRequestError(
				'Invalid workflow credentials - make sure you have access to all credentials and try again.',
			);
		}
	}

	/**
	 * The ids among `ids` that no credential on this instance has. A reference to such an id gives
	 * access to no credential.
	 */
	async findMissingCredentialIds(ids: Iterable<string> = []): Promise<string[]> {
		const candidates = [...new Set(ids)];
		if (candidates.length === 0) return [];
		const existing = new Set(await this.credentialsRepository.findExistingIds(candidates));
		return candidates.filter((id) => !existing.has(id));
	}

	private async findNodesAsHistoryStoredThem(
		workflow: Pick<IWorkflowBase, 'nodes'>,
		previousVersion: IWorkflowBase,
		allowedCredentialIds: ReadonlySet<string>,
		restoredNodes: INode[],
		options: CredentialGuardOptions,
		workflowId: string,
	): Promise<INode[]> {
		// Read-only and restored nodes are settled by the other rules; a node without
		// an id is new. None of them needs the history.
		const settledNodeIds = new Set([
			...this.getNodesWithInaccessibleCreds(previousVersion, allowedCredentialIds, options).map(
				(node) => node.id,
			),
			...restoredNodes.map((node) => node.id),
		]);
		const candidates = this.getNodesWithInaccessibleCreds(
			workflow,
			allowedCredentialIds,
			options,
		).filter((node) => {
			if (!node.id || settledNodeIds.has(node.id)) return false;
			const { ids, hasUnresolved } = this.getNodeCredentialRefs(node);
			return hasUnresolved || ids.some((id) => !allowedCredentialIds.has(id));
		});
		if (candidates.length === 0) return [];

		const versions = await this.workflowHistoryRepository.findNewestVersionNodes(
			workflowId,
			HISTORY_LOOKBACK_LIMIT,
		);
		const storedNodes = versions.flatMap((version) => version.nodes);
		return candidates.flatMap((candidate) => {
			const stored = storedNodes.find(
				(node) =>
					node.id === candidate.id && this.isSameNodeApartFromEditableFields(node, candidate),
			);
			return stored ? [stored] : [];
		});
	}

	private isSameNodeApartFromEditableFields(a: INode, b: INode): boolean {
		return isEqual(this.toComparableNode(a), this.toComparableNode(b));
	}

	private toComparableNode(node: INode) {
		const { credentials, ...rest } = omit(node, EDITABLE_NODE_FIELDS);
		if (!credentials) return rest;
		const credentialIdentities = Object.fromEntries(
			Object.entries(credentials).map(([type, credential]) => [
				type,
				credential?.id ?? credential?.name ?? null,
			]),
		);
		return { ...rest, credentials: credentialIdentities };
	}

	validateWorkflowCredentialUsage<T extends Pick<IWorkflowBase, 'nodes'>>(
		newWorkflowVersion: T,
		previousWorkflowVersion: IWorkflowBase,
		credentialsUserHasAccessTo: AllowedCredentials,
		historyNodes: INode[] = [],
		options: CredentialGuardOptions = {},
	) {
		const allowedCredentialIds = toCredentialIds(credentialsUserHasAccessTo);

		const nodesWithCredentialsUserDoesNotHaveAccessTo = new Set(
			this.getNodesWithInaccessibleCreds(newWorkflowVersion, allowedCredentialIds, options),
		);

		// If there are no nodes with credentials the user does not have access to we can skip the rest
		if (nodesWithCredentialsUserDoesNotHaveAccessTo.size === 0) {
			return newWorkflowVersion;
		}

		// A node the user could not use before stays read only and is restored, or the
		// save fails when the caller sets `readOnlyNodeEdits` to `reject`. A node the user could
		// edit that now carries a credential they cannot use fails the save like a new
		// node does; restoring it would drop the other edits silently.
		const readOnlyNodeIds = new Set(
			this.getNodesWithInaccessibleCreds(
				previousWorkflowVersion,
				allowedCredentialIds,
				options,
			).map((node) => node.id),
		);

		// Node ids are meant to be unique. Edge case: where stored data still repeats one, match the
		// first node.
		const previousNodesById = new Map<string, INode>();
		for (const node of previousWorkflowVersion.nodes) {
			if (!previousNodesById.has(node.id)) previousNodesById.set(node.id, node);
		}

		const submittedIdCounts = new Map<string, number>();
		for (const node of newWorkflowVersion.nodes) {
			submittedIdCounts.set(node.id, (submittedIdCounts.get(node.id) ?? 0) + 1);
		}

		const historyNodesById = new Map<string, INode>();
		for (const node of historyNodes) {
			if (!historyNodesById.has(node.id)) historyNodesById.set(node.id, node);
		}

		newWorkflowVersion.nodes = newWorkflowVersion.nodes.map((node) => {
			if (!nodesWithCredentialsUserDoesNotHaveAccessTo.has(node)) return node;

			// Only a node we can prove is the stored one may keep credentials the user cannot
			// access. A missing id means the node is new; a repeated id makes the match
			// ambiguous, and an ambiguous match is not a proof, so no claimant is trusted.
			const previousNode = previousNodesById.get(node.id);
			const idClaimedOnce = submittedIdCounts.get(node.id) === 1;
			const blockedBySource = this.isBlockedByUninspectableSource(node, options);

			const historyNode = historyNodesById.get(node.id);
			if (
				idClaimedOnce &&
				historyNode &&
				this.isSameNodeApartFromEditableFields(historyNode, node)
			) {
				return node;
			}

			if (!previousNode || !idClaimedOnce || !readOnlyNodeIds.has(node.id)) {
				this.logger.warn('Blocked workflow update due to tampering attempt', {
					nodeType: node.type,
					nodeName: node.name,
					nodeId: node.id,
					nodeCredentials: node.credentials,
				});

				if (blockedBySource) {
					throw new UninspectableSubworkflowSourceError(node);
				}
				throw this.inaccessibleCredentialsError(node);
			}

			const mustMatchStoredNode = blockedBySource || options.readOnlyNodeEdits === 'reject';

			// The caller cannot send these fields, so the stored value would always look like a change.
			const unsentNodeFields = options.unsentNodeFields ?? [];
			const definitionChanged = !isEqual(
				this.getNodeDefinition(node, unsentNodeFields),
				this.getNodeDefinition(previousNode, unsentNodeFields),
			);

			// Reject changes instead of silently discarding them when we restore the stored node.
			if (mustMatchStoredNode && definitionChanged) {
				if (blockedBySource) {
					throw new UninspectableSubworkflowSourceError(node);
				}
				throw this.inaccessibleCredentialsError(node);
			}

			this.logger.debug('Replacing node with previous version when saving updated workflow', {
				nodeType: node.type,
				nodeName: node.name,
				nodeId: node.id,
			});

			// Replace the whole node. Patching the previous fields over the submitted node
			// would keep every field the previous node does not have.
			// Allow changing only name, position and disabled status for read-only nodes
			const restoredNode = { ...previousNode };
			if ('name' in node) restoredNode.name = node.name;
			if ('position' in node) restoredNode.position = node.position;
			if ('disabled' in node) restoredNode.disabled = node.disabled;
			else delete restoredNode.disabled;
			return restoredNode;
		});

		return newWorkflowVersion;
	}

	/**
	 * Find nodes with inaccessible credentials, unresolved references, or blocked sources.
	 * Include credentials and sources in nested workflows and agents.
	 */
	getNodesWithInaccessibleCreds(
		workflow: Pick<IWorkflowBase, 'nodes'>,
		userCredIds: Iterable<string>,
		options: CredentialGuardOptions = {},
	) {
		if (!workflow.nodes) {
			return [];
		}
		const allowedCredentialIds = userCredIds instanceof Set ? userCredIds : new Set(userCredIds);
		return workflow.nodes.filter((node) => {
			const { ids, hasUnresolved, hasUninspectableSource } = this.getNodeCredentialRefs(node);
			return (
				hasUnresolved ||
				(hasUninspectableSource && !options.allowUninspectableSource) ||
				ids.some((credId) => !allowedCredentialIds.has(credId))
			);
		});
	}

	collectCredentialReferences(workflow: IWorkflowBase): {
		ids: Set<string>;
		hasUnresolved: boolean;
		hasUninspectableSource: boolean;
	} {
		const ids = new Set<string>();
		let hasUnresolved = false;
		let hasUninspectableSource = false;

		for (const node of workflow.nodes ?? []) {
			const references = this.getNodeCredentialRefs(node);
			for (const id of references.ids) ids.add(id);
			hasUnresolved ||= references.hasUnresolved;
			hasUninspectableSource ||= references.hasUninspectableSource;
		}

		return { ids, hasUnresolved, hasUninspectableSource };
	}

	canUseEveryCredential(user: User): boolean {
		return hasGlobalScope(user, 'credential:use');
	}

	private isBlockedByUninspectableSource(node: INode, options: CredentialGuardOptions): boolean {
		if (options.allowUninspectableSource) return false;
		return this.getNodeCredentialRefs(node).hasUninspectableSource;
	}

	private inaccessibleCredentialsError(node: INode): NodeOperationError {
		return new NodeOperationError(
			node,
			`You don't have access to the credentials in the '${node.name}' node. Ask the owner to share them with you.`,
		);
	}

	/**
	 * Compare node behavior without treating editor formatting or allowed edits as changes.
	 */
	private getNodeDefinition(
		node: INode,
		unsentNodeFields: readonly string[] = [],
	): Record<string, unknown> {
		const definition: Record<string, unknown> = omit(node, [
			...FREELY_EDITABLE_NODE_FIELDS,
			...unsentNodeFields,
		]);
		definition.parameters = this.getDisplayedParameters(node);

		const credentials = node.credentials ?? {};
		if (Object.keys(credentials).length === 0) delete definition.credentials;
		// The editor persists these only when they differ from their default.
		if (!node.continueOnFail) delete definition.continueOnFail;
		if (!node.onError || node.onError === 'stopWorkflow') delete definition.onError;
		if (!node.notes) delete definition.notes;

		return definition;
	}

	/**
	 * The editor omits default values and hidden parameters on save.
	 * Compare displayed parameters with defaults filled in so an unchanged node still matches.
	 */
	private getDisplayedParameters(node: INode) {
		const parameters = node.parameters ?? {};
		const description = this.getNodeTypeDescription(node);
		if (!description) return parameters;
		return (
			NodeHelpers.getNodeParameters(
				description.properties,
				parameters,
				true,
				false,
				node,
				description,
			) ?? {}
		);
	}

	private getNodeTypeDescription(node: INode): INodeTypeDescription | null {
		try {
			return this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion)?.description ?? null;
		} catch {
			return null;
		}
	}

	/**
	 * A missing source defaults to Database. Expressions are not resolved until runtime.
	 */
	private hasUninspectableSubworkflowSource(node: INode): boolean {
		const source = node.parameters?.source;
		if (source === undefined) return false;
		if (!(typeof source === 'string' && INSPECTABLE_SUBWORKFLOW_SOURCES.has(source))) return true;
		if (source !== 'parameter') return false;

		// A missing value falls back to the empty default. Runtime parsing turns an array into text.
		const workflowJson = node.parameters?.workflowJson;
		const isFixedText =
			workflowJson === undefined ||
			(typeof workflowJson === 'string' && !isExpression(workflowJson));
		return !isFixedText;
	}

	/**
	 * Inspect the node and its embedded workflows and agents at every nesting level.
	 * Report name-only credentials and runtime-loaded sources separately from known IDs;
	 * neither means the node uses no credentials. Managed Gateway credentials are exempt.
	 * Use a stack to avoid a call-stack limit. Serialized input bounds the nesting depth.
	 */
	private getNodeCredentialRefs(node: INode): CredentialReferences {
		const ids: string[] = [];
		let hasUnresolved = false;
		let hasUninspectableSource = false;
		const stack: INode[] = [node];

		while (stack.length > 0) {
			const current = stack.pop()!;

			if (current.credentials) {
				for (const nodeCred of Object.values(current.credentials)) {
					const id = nodeCred.id?.toString();
					if (id) {
						ids.push(id);
					} else if (nodeCred.__aiGatewayManaged && nodeCred.id === null) {
						// Managed credential, resolved at execution — exempt.
					} else if (nodeCred.id === null || nodeCred.id === '') {
						hasUnresolved = true;
					}
				}
			}

			if (isWorkflowSelectorNode(current)) {
				hasUninspectableSource ||= this.hasUninspectableSubworkflowSource(current);
				stack.push(...this.getInlineWorkflowNodes(current.parameters?.workflowJson));
			}

			const inlineAgent = this.parseInlineAgent(current.parameters?.inlineAgent);
			if (isRecord(inlineAgent)) {
				ids.push(...extractAgentCredentialIds(inlineAgent.config));
				stack.push(...this.getAgentToolNodes(inlineAgent));
			}
		}

		return { ids, hasUnresolved, hasUninspectableSource };
	}

	/**
	 * Read the agent config a node carries in its `inlineAgent` parameter instead
	 * of in `node.credentials`. Execution resolves the credential ids in the
	 * config in the workflow owner's project, so the guard must see them.
	 *
	 * The parameter name is the key, not the node type, so the agent node, its
	 * tool variant and any later node that embeds an agent config are covered.
	 * The value holds an object or JSON text, depending on the client.
	 * Unparseable text references nothing: the node fails at run time.
	 */
	private parseInlineAgent(inlineAgent: unknown): unknown {
		return typeof inlineAgent === 'string'
			? jsonParse<unknown>(inlineAgent, { fallbackValue: null })
			: inlineAgent;
	}

	/**
	 * An agent config embeds the node tools it runs as node definitions, which
	 * keep their own parameters — an inline sub-workflow, or another agent
	 * config. Those definitions use `nodeType`/`nodeParameters`, so map them to
	 * node shape and let the walk inspect them like any other node.
	 */
	private getAgentToolNodes(config: unknown): INode[] {
		if (Array.isArray(config)) return config.flatMap((entry) => this.getAgentToolNodes(entry));
		if (!isRecord(config)) return [];

		const nested = Object.values(config).flatMap((value) => this.getAgentToolNodes(value));
		if (typeof config.nodeType !== 'string') return nested;

		// Tool variants keep the base node's parameters.
		const type = stripToolSuffix(config.nodeType);
		const parameters = isRecord(config.nodeParameters) ? config.nodeParameters : {};

		return [...nested, { type, parameters } as INode];
	}

	/**
	 * Parse the nodes of an inline sub-workflow passed as the `workflowJson`
	 * parameter of a workflow-selector node. Unparseable text yields no nodes
	 * because the node fails at run time. Other values are uninspectable sources.
	 */
	private getInlineWorkflowNodes(workflowJson: unknown): INode[] {
		if (typeof workflowJson !== 'string') return [];

		let parsed: Partial<IWorkflowBase>;
		try {
			parsed = jsonParse<Partial<IWorkflowBase>>(workflowJson);
		} catch {
			return [];
		}
		if (!parsed || !Array.isArray(parsed.nodes)) return [];

		return parsed.nodes.filter((subNode): subNode is INode => Boolean(subNode));
	}

	/**
	 * Get workflow IDs that use at least one resolvable credential.
	 * Used to populate `hasResolvableCredentials` in workflow list responses.
	 */
	async getWorkflowIdsWithResolvableCredentials(workflowIds: string[]): Promise<Set<string>> {
		if (workflowIds.length === 0) {
			return new Set();
		}

		// Fetch workflows with just the nodes field
		const workflows = await this.workflowRepository.findByIds(workflowIds, {
			fields: ['id', 'nodes'],
		});

		// Extract all credential IDs from all workflows
		const credentialIdToWorkflowIds = new Map<string, string[]>();
		for (const workflow of workflows) {
			if (!workflow.nodes) continue;
			for (const node of workflow.nodes) {
				if (!node.credentials) continue;
				for (const credentialType of Object.keys(node.credentials)) {
					const credentialId = node.credentials[credentialType]?.id;
					if (credentialId) {
						const workflowIdsList = credentialIdToWorkflowIds.get(credentialId) ?? [];
						workflowIdsList.push(workflow.id);
						credentialIdToWorkflowIds.set(credentialId, workflowIdsList);
					}
				}
			}
		}

		if (credentialIdToWorkflowIds.size === 0) {
			return new Set();
		}

		// Query credentials that are resolvable
		const resolvableCredentials = await this.credentialsRepository.find({
			where: {
				id: In(Array.from(credentialIdToWorkflowIds.keys())),
				isResolvable: true,
				usageScope: 'project',
			},
			select: ['id'],
		});

		// Build set of workflow IDs that have resolvable credentials
		const workflowIdsWithResolvableCredentials = new Set<string>();
		for (const credential of resolvableCredentials) {
			const workflowIdsList = credentialIdToWorkflowIds.get(credential.id);
			if (workflowIdsList) {
				for (const workflowId of workflowIdsList) {
					workflowIdsWithResolvableCredentials.add(workflowId);
				}
			}
		}

		return workflowIdsWithResolvableCredentials;
	}

	async transferWorkflow(
		user: User,
		workflowId: string,
		destinationProjectId: string,
		shareCredentials: string[] = [],
		destinationParentFolderId?: string,
		options?: { publicApi?: PublicApiCaller; source?: WorkflowActionSource },
		ctx: OperationContext = {},
	): Promise<WorkflowTransferResult | undefined> {
		// 1. get workflow
		const workflow = await this.workflowFinderService.findWorkflowForUser(
			workflowId,
			user,
			['workflow:move'],
			{
				includeParentFolder: true,
			},
		);
		NotFoundError.isDefinedAndNotNull(
			workflow,
			`Could not find workflow with the id "${workflowId}". Make sure you have the permission to move it.`,
		);

		// 2. get owner-sharing
		const ownerSharing = workflow.shared.find((s) => s.role === 'workflow:owner')!;
		NotFoundError.isDefinedAndNotNull(
			ownerSharing,
			`Could not find owner for workflow "${workflow.id}"`,
		);

		// 3. get source project
		const sourceProject = ownerSharing.project;

		// 4. get destination project
		const destinationProject = await this.projectService.getProjectWithScope(
			user,
			destinationProjectId,
			['workflow:create'],
		);
		NotFoundError.isDefinedAndNotNull(
			destinationProject,
			`Could not find project with the id "${destinationProjectId}". Make sure you have the permission to create workflows in it.`,
		);

		// 5. checks
		if (
			sourceProject.id === destinationProject.id &&
			destinationParentFolderId === workflow.parentFolder?.id
		) {
			throw new TransferWorkflowError(
				"You can't transfer a workflow into the same destination it already belongs to.",
			);
		}

		let parentFolder = null;

		if (destinationParentFolderId) {
			try {
				parentFolder = await this.folderRepository.findOneOrFailFolderInProject(
					destinationParentFolderId,
					destinationProjectId,
					'workflow',
				);
			} catch {
				throw new TransferWorkflowError(
					`The destination folder with id "${destinationParentFolderId}" does not exist in the project "${destinationProject.name}".`,
				);
			}
		}

		const wasActive = this.isActiveWorkflow(workflow);

		// 6. deactivate workflow if necessary
		if (wasActive) {
			await this.activeWorkflowManager.remove(workflowId);
		}

		// 7. transfer the workflow
		const unpublishedWorkflowIds = await this.transferOwnershipWithReviewRule(
			user,
			[workflow],
			wasActive ? [workflowId] : [],
			destinationProject,
			{ publicApi: options?.publicApi ?? false, source: options?.source, ...loginOf(ctx) },
		);

		// 8. share credentials into the destination project
		await this.shareCredentialsWithProject(user, shareCredentials, destinationProject.id);

		// 9. Move workflow to the right folder if any
		await this.workflowRepository.update({ id: workflow.id }, { parentFolder });

		if (unpublishedWorkflowIds.has(workflowId)) return { reviewRequired: true };

		// 10. try to activate it again if it was active. The destination's policy can refuse
		// the republish, and then the move unpublishes the workflow.
		if (wasActive) {
			return await this.attemptWorkflowReactivation(workflowId, workflow.activeVersionId, user.id);
		}

		return;
	}

	/**
	 * What a move into `destinationProjectId` would restrict. Refuses what the move refuses for
	 * other reasons, so it never warns about a move that cannot happen.
	 */
	async previewWorkflowTransfer(
		user: User,
		workflowId: string,
		destinationProjectId: string,
	): Promise<WorkflowTransferPreview> {
		const workflow = await this.workflowFinderService.findWorkflowForUser(
			workflowId,
			user,
			['workflow:move'],
			{ includeActiveVersion: true },
		);
		NotFoundError.isDefinedAndNotNull(
			workflow,
			`Could not find workflow with the id "${workflowId}". Make sure you have the permission to move it.`,
		);

		const destinationProject = await this.getTransferDestination(user, destinationProjectId, {
			withFolders: false,
		});
		assertNoneOwnedBy([workflow], destinationProject);

		const { transfer, publish } = await this.evaluateTransferInto(workflow, destinationProject.id);
		const requiringReview = await this.findWorkflowsRequiringReviewForPreview(
			[workflow],
			destinationProject,
		);

		return {
			restricted: transfer.violations,
			unpublishReasons: publish.violations,
			...(publish.violations.length === 0 &&
				requiringReview?.has(workflow.id) && { reviewRequired: true }),
			checkFailed: hasCheckErrors(transfer) || hasCheckErrors(publish) || requiringReview === null,
		};
	}

	/**
	 * What moving a folder tree into `destinationProjectId` would restrict. Refuses what the
	 * move refuses for other reasons, so it never warns about a move that cannot happen.
	 */
	async previewFolderTransfer(
		user: User,
		sourceProjectId: string,
		sourceFolderId: string,
		destinationProjectId: string,
	): Promise<FolderTransferPreview> {
		try {
			await this.folderRepository.findOneOrFailFolderInProject(
				sourceFolderId,
				sourceProjectId,
				'workflow',
			);
		} catch {
			throw new FolderNotFoundError(sourceFolderId);
		}

		const destinationProject = await this.getTransferDestination(user, destinationProjectId, {
			withFolders: true,
		});

		const preview: FolderTransferPreview = {
			restricted: [],
			workflowsToUnpublish: [],
			checkFailed: false,
		};

		const checksAnything =
			this.policyEnforcementService.hasChecksFor('workflowTransfer') ||
			this.policyEnforcementService.hasChecksFor('workflowPublish');

		const childrenFolderIds = await this.folderRepository.getAllFolderIdsInHierarchy(
			sourceFolderId,
			sourceProjectId,
		);
		const workflows = await this.workflowRepository.findInFoldersForTransfer(
			[sourceFolderId, ...childrenFolderIds],
			{ withNodes: checksAnything },
		);

		await this.assertCanMoveAll(user, workflows);
		assertNoneOwnedBy(workflows, destinationProject);

		const requiringReview = await this.findWorkflowsRequiringReviewForPreview(
			workflows,
			destinationProject,
		);
		preview.checkFailed = requiringReview === null;

		const limit = pLimit(TRANSFER_PREVIEW_CONCURRENCY);
		const decisions = checksAnything
			? await Promise.all(
					workflows.map(
						async (workflow) =>
							await limit(
								async () => await this.evaluateTransferInto(workflow, destinationProject.id),
							),
					),
				)
			: [];

		const restricted = new Map<string, PolicyViolation>();
		for (const { transfer, publish } of decisions) {
			for (const violation of transfer.violations) {
				const key = restrictedTypeKey(violation);
				if (!restricted.has(key)) restricted.set(key, violation);
			}
			preview.checkFailed ||= hasCheckErrors(transfer) || hasCheckErrors(publish);
		}

		preview.restricted = [...restricted.values()];
		preview.workflowsToUnpublish = workflows.flatMap(({ id, name }, index) => {
			if (decisions[index]?.publish.violations.length) return [{ id, name }];
			return requiringReview?.has(id) ? [{ id, name, reviewRequired: true as const }] : [];
		});
		return preview;
	}

	private async findWorkflowsRequiringReviewForPreview(
		workflows: WorkflowEntity[],
		destinationProject: Project,
	): Promise<Set<string> | null> {
		try {
			return await this.workflowPublishGuard.findWorkflowsRequiringReviewAfterMove(
				workflows.flatMap(({ id, activeVersionId }) =>
					activeVersionId ? [{ workflowId: id, versionId: activeVersionId }] : [],
				),
				destinationProject,
			);
		} catch (error) {
			this.logger.error('Failed to check the review requirement of a move', { error });
			return null;
		}
	}

	/** A move republishes the published version, so that version is judged at the publish point. */
	private async evaluateTransferInto(
		workflow: WorkflowEntity,
		targetProjectId: string,
	): Promise<{ transfer: PolicyDecision; publish: PolicyDecision }> {
		const { activeVersion } = workflow;

		const [transfer, publish] = await Promise.all([
			this.policyEnforcementService.evaluateWorkflowTransfer({ workflow, targetProjectId }),
			activeVersion
				? this.policyEnforcementService.evaluateWorkflowPublish({
						workflow: { id: workflow.id, name: workflow.name, nodes: activeVersion.nodes },
						projectId: targetProjectId,
					})
				: emptyDecision(),
		]);

		return { transfer, publish };
	}

	/** Moving a folder moves its workflows, so the user needs `workflow:move` on each of them. */
	private async assertCanMoveAll(user: User, workflows: WorkflowEntity[]) {
		const movableWorkflowIds = await this.workflowFinderService.findWorkflowIdsWithScopeForUser(
			workflows.map((workflow) => workflow.id),
			user,
			['workflow:move'],
		);

		if (workflows.some((workflow) => !movableWorkflowIds.has(workflow.id))) {
			throw new ForbiddenError('You do not have permission to move every workflow in this folder.');
		}
	}

	/** A folder move also creates folders in the destination, so it needs `folder:create` there too. */
	private async getTransferDestination(
		user: User,
		destinationProjectId: string,
		{ withFolders }: { withFolders: boolean },
	) {
		const destinationProject = await this.projectService.getProjectWithScope(
			user,
			destinationProjectId,
			withFolders ? ['workflow:create', 'folder:create'] : ['workflow:create'],
		);
		NotFoundError.isDefinedAndNotNull(
			destinationProject,
			withFolders
				? `Could not find project with the id "${destinationProjectId}". Make sure you have the permission to create workflows and folders in it.`
				: `Could not find project with the id "${destinationProjectId}". Make sure you have the permission to create workflows in it.`,
		);

		return destinationProject;
	}

	async getFolderUsedCredentials(user: User, folderId: string, projectId: string) {
		try {
			await this.folderRepository.findOneOrFailFolderInProject(folderId, projectId, 'workflow');
		} catch {
			throw new FolderNotFoundError(folderId);
		}

		const { workflows } = await this.workflowFinderService.findWorkflowsForUser(
			user,
			['workflow:read'],
			{ filters: { folderId, projectId }, includeProjects: true },
		);

		const usedCredentials = new Map<string, CredentialUsedByWorkflow>();

		for (const workflow of workflows) {
			const workflowWithMetaData = this.addOwnerAndSharings(workflow);
			await this.addCredentialsToWorkflow(workflowWithMetaData, user);
			for (const credential of workflowWithMetaData?.usedCredentials ?? []) {
				usedCredentials.set(credential.id, credential);
			}
		}

		return [...usedCredentials.values()];
	}

	async transferFolder(
		user: User,
		sourceProjectId: string,
		sourceFolderId: string,
		destinationProjectId: string,
		destinationParentFolderId: string,
		shareCredentials: string[] = [],
	): Promise<FolderTransferResult> {
		// 1. Get all children folders

		const childrenFolderIds = await this.folderRepository.getAllFolderIdsInHierarchy(
			sourceFolderId,
			sourceProjectId,
		);

		// 2. Get all workflows in the nested folders

		const workflows = await this.workflowRepository.findInFoldersForTransfer(
			[...childrenFolderIds, sourceFolderId],
			{ withNodes: false },
		);

		const activeWorkflows = workflows.filter((x) => this.isActiveWorkflow(x));

		// 3. get destination project
		const destinationProject = await this.getTransferDestination(user, destinationProjectId, {
			withFolders: true,
		});

		// 4. checks

		try {
			if (destinationParentFolderId !== PROJECT_ROOT) {
				await this.folderRepository.findOneOrFailFolderInProject(
					destinationParentFolderId,
					destinationProjectId,
					'workflow',
				);
			}

			await this.folderRepository.findOneOrFailFolderInProject(
				sourceFolderId,
				sourceProjectId,
				'workflow',
			);
		} catch {
			throw new NotFoundError('Folder not found in the requested project');
		}

		await this.assertCanMoveAll(user, workflows);
		assertNoneOwnedBy(workflows, destinationProject);

		// 5. deactivate all workflows if necessary
		const deactivateWorkflowsPromises = activeWorkflows.map(
			async (workflow) => await this.activeWorkflowManager.remove(workflow.id),
		);

		await Promise.all(deactivateWorkflowsPromises);

		// 6. transfer the workflows
		const unpublishedWorkflowIds = await this.transferOwnershipWithReviewRule(
			user,
			workflows,
			activeWorkflows.map((workflow) => workflow.id),
			destinationProject,
			{ publicApi: false },
		);

		// 7. share credentials into the destination project
		await this.shareCredentialsWithProject(user, shareCredentials, destinationProject.id);

		// 8. Move all children folder to the destination project
		await this.moveFoldersToDestination(
			sourceFolderId,
			childrenFolderIds,
			destinationProjectId,
			destinationParentFolderId,
		);

		// 9. try to activate workflows again if they were active

		const unpublishedWorkflows: UnpublishedWorkflow[] = [];
		for (const workflow of activeWorkflows) {
			if (unpublishedWorkflowIds.has(workflow.id)) {
				unpublishedWorkflows.push({ id: workflow.id, name: workflow.name, reviewRequired: true });
				continue;
			}
			const result = await this.attemptWorkflowReactivation(
				workflow.id,
				workflow.activeVersionId,
				user.id,
			);
			if (result) unpublishedWorkflows.push({ id: workflow.id, name: workflow.name, ...result });
		}

		return { unpublishedWorkflows };
	}

	/** Returns a failed republish instead of throwing it, so one failure cannot stop a folder move. */
	private async attemptWorkflowReactivation(
		workflowId: string,
		versionId: string,
		userId: string,
	): Promise<WorkflowTransferResult | undefined> {
		try {
			await this.activeWorkflowManager.add(workflowId, 'update', undefined, {
				actor: { kind: 'user', user: { id: userId } },
			});

			return;
		} catch (error) {
			// Reactivation may have failed partway with triggers already registered,
			// in memory and as durable schedule jobs. Tear them down before the
			// rollback below so the active version is still resolvable, or they
			// keep firing a workflow marked inactive. A credential refusal registers
			// nothing, and the teardown would call the trigger nodes with the refused credentials.
			if (!(error instanceof TriggerCredentialAccessError)) {
				try {
					await this.activeWorkflowManager.remove(workflowId);
				} catch (cleanupError) {
					this.logger.error(
						`Failed to roll back partial reactivation of workflow "${workflowId}"`,
						{
							workflowId,
							error: cleanupError,
						},
					);
				}
			}

			try {
				await this.workflowRepository.updateActiveState(workflowId, false);

				// If reactivation failed we track deactivation of the workflow
				await this.workflowPublishHistoryRepository.addRecord({
					workflowId,
					versionId,
					event: 'deactivated',
					userId,
				});
			} catch (rollbackError) {
				this.logger.error(`Failed to mark workflow "${workflowId}" as unpublished after a move`, {
					workflowId,
					error: rollbackError,
				});
			}

			const unpublishReasons = findPolicyViolations(error);
			if (unpublishReasons) return { unpublishReasons };

			const { name, message } = ensureError(error);
			if (!(error instanceof WorkflowActivationError)) {
				this.logger.error(`Failed to republish workflow "${workflowId}" after a move`, {
					workflowId,
					error,
				});
			}

			return { error: { name, message } };
		}
	}

	private async transferOwnershipWithReviewRule(
		user: User,
		workflows: WorkflowEntity[],
		removedWorkflowIds: string[],
		destinationProject: Project,
		caller: Pick<
			RelayEventMap['workflow-deactivated'],
			'publicApi' | 'source' | 'loginId' | 'loginSourceId'
		>,
	): Promise<Set<string>> {
		const toUnpublish = new Map<string, WorkflowEntity>();
		try {
			const movedWorkflows = workflows.filter(
				(workflow) => !isOwnedBy(workflow, destinationProject),
			);
			const currentVersionIds = new Map(
				(
					await this.workflowRepository.findByIds(
						movedWorkflows.map((workflow) => workflow.id),
						{ fields: ['activeVersionId'] },
					)
				).map(({ id, activeVersionId }) => [id, activeVersionId]),
			);
			const requiringReview = await this.workflowPublishGuard.findWorkflowsRequiringReviewAfterMove(
				[...currentVersionIds].flatMap(([workflowId, versionId]) =>
					versionId ? [{ workflowId, versionId }] : [],
				),
				destinationProject,
			);

			for (const workflow of movedWorkflows) {
				if (!requiringReview.has(workflow.id)) continue;
				if (currentVersionIds.get(workflow.id) !== workflow.activeVersionId) {
					throw publishedVersionChangedError(workflow);
				}
			}

			for (const workflow of await this.workflowRepository.findByIds([...requiringReview])) {
				toUnpublish.set(workflow.id, workflow);
			}
			if (toUnpublish.size < requiringReview.size) {
				throw new TransferWorkflowError('A workflow changed during the move. Try again.');
			}

			await this.transferWorkflowOwnership(user, workflows, destinationProject, toUnpublish);
		} catch (error) {
			await this.restoreTriggersAfterFailedMove(removedWorkflowIds);
			throw error;
		}

		for (const workflow of toUnpublish.values()) {
			const deactivatedVersionId = workflow.activeVersionId;
			// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active field in sync for event consumers.
			workflow.active = false;
			workflow.activeVersionId = null;
			workflow.activeVersion = null;
			this.eventService.emit('workflow-deactivated', {
				user,
				workflowId: workflow.id,
				workflow,
				deactivatedVersionId,
				reason: 'review-required',
				projectId: destinationProject.id,
				...caller,
			});
		}

		return new Set(toUnpublish.keys());
	}

	private async restoreTriggersAfterFailedMove(workflowIds: string[]) {
		for (const workflowId of workflowIds) {
			try {
				await this.activeWorkflowManager.add(workflowId, 'update');
			} catch (error) {
				this.logger.error(
					`Failed to register the triggers of workflow "${workflowId}" again after a failed move`,
					{ workflowId, error },
				);
			}
		}
	}

	private async transferWorkflowOwnership(
		user: User,
		workflows: WorkflowEntity[],
		destinationProject: Project,
		toUnpublish: Map<string, WorkflowEntity> = new Map(),
	) {
		const movedWorkflowIds = workflows
			.filter((workflow) => !isOwnedBy(workflow, destinationProject))
			.map((workflow) => workflow.id);

		await this.workflowRepository.manager.transaction(async (trx) => {
			for (const workflow of workflows) {
				// Remove all sharings
				await trx.remove(workflow.shared);

				// Create new owner-sharing
				await trx.save(
					trx.create(SharedWorkflow, {
						workflowId: workflow.id,
						projectId: destinationProject.id,
						role: 'workflow:owner',
					}),
				);

				const loaded = toUnpublish.get(workflow.id);
				if (!loaded || !this.isActiveWorkflow(workflow)) continue;

				const { affected } = await trx.update(
					WorkflowEntity,
					{ id: workflow.id, activeVersionId: workflow.activeVersionId },
					{
						// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy active column in sync with publication state.
						active: false,
						activeVersionId: null,
						updatedAt: loaded.updatedAt,
					},
				);
				if (!affected) throw publishedVersionChangedError(workflow);
				await this.workflowPublishHistoryRepository.addRecord(
					{
						workflowId: workflow.id,
						versionId: workflow.activeVersionId,
						event: 'deactivated',
						userId: user.id,
					},
					trx,
				);
				if (this.globalConfig.workflows.useWorkflowPublicationService) {
					await this.outboxRepository.enqueue(
						workflow.id,
						workflow.activeVersionId,
						WorkflowPublicationReason.Publish,
						trx,
					);
				}
			}
		});
		if (toUnpublish.size > 0) this.workflowPublicationNotifier.requestDrain();

		// Update workflow project cache entries
		for (const workflow of workflows) {
			await this.ownershipService.setWorkflowProjectCacheEntry(workflow.id, destinationProject);
		}

		if (movedWorkflowIds.length > 0) {
			await this.workflowMutationHooks.afterWorkflowsTransferred(movedWorkflowIds, user.id);
		}
	}

	private async shareCredentialsWithProject(
		user: User,
		credentialIds: string[],
		projectId: string,
	) {
		await this.workflowRepository.runInTransaction({}, async (trx, ctx) => {
			let credentialIdsToShare: string[];

			if (hasGlobalScope(user, ['credential:share'], { mode: 'allOf' })) {
				credentialIdsToShare = credentialIds;
			} else {
				const accessibleIds = new Set(
					await this.credentialsFinderService.getCredentialIdsByUserAndRole(
						[user.id],
						{ scopes: ['credential:share'] },
						ctx,
					),
				);
				credentialIdsToShare = credentialIds.filter((id) => accessibleIds.has(id));
			}

			for (const credentialId of credentialIdsToShare) {
				await this.enterpriseCredentialsService.shareWithProjects(
					user,
					credentialId,
					[projectId],
					trx,
				);
			}
		});
	}

	private async moveFoldersToDestination(
		sourceFolderId: string,
		childrenFolderIds: string[],
		destinationProjectId: string,
		destinationParentFolderId: string,
	) {
		await this.folderRepository.manager.transaction(async (trx) => {
			// Move all children folders to the destination project
			await trx.update(
				Folder,
				{ id: In(childrenFolderIds) },
				{ homeProject: { id: destinationProjectId } },
			);

			// Move source folder to destination project and under destination folder if specified
			await trx.update(
				Folder,
				{ id: sourceFolderId },
				{
					homeProject: { id: destinationProjectId },
					parentFolder:
						destinationParentFolderId === PROJECT_ROOT ? null : { id: destinationParentFolderId },
				},
			);
		});
	}

	private isActiveWorkflow(
		workflow: WorkflowEntity,
	): workflow is WorkflowEntity & { activeVersionId: string } {
		return workflow.activeVersionId !== null;
	}
}
