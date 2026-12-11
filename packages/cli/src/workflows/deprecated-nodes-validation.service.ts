import { POLICY_VIOLATION_KIND, POLICY_VIOLATION_SUBJECT_TYPE } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { NodesConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import isEqual from 'lodash/isEqual';
import type { INode, INodeTypeDescription } from 'n8n-workflow';
import { NodeHelpers, normalizeNodeShape } from 'n8n-workflow';

import { DeprecatedNodesError } from '@/errors/response-errors/deprecated-nodes.error';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import type { SoftExcludeReason } from '@/node-soft-exclude/node-soft-exclude.types';
import { NodeTypes } from '@/node-types';

type DeprecatedNodeViolation = {
	kind: 'added' | 'edited';
	nodeName: string;
	nodeType: string;
	/** From the description of the node's own version, which may differ from the latest one. */
	replacedByNodeType?: string;
	/** Set when soft exclude blocks the node. */
	softExcludeReason?: SoftExcludeReason;
};

/**
 * Refuses adding a deprecated node or changing one in place. Removing a
 * deprecated node, or moving it to a non-deprecated type or version, is allowed.
 * When `N8N_DEPRECATED_NODES_BLOCK` is off, it checks only the nodes that soft exclude blocks.
 */
@Service()
export class DeprecatedNodesValidationService {
	constructor(
		private readonly logger: Logger,
		private readonly nodesConfig: NodesConfig,
		private readonly nodeTypes: NodeTypes,
		private readonly nodeSoftExclude: NodeSoftExcludeService,
	) {}

	/** Throws if any node is deprecated. Use where there is no stored version to compare with. */
	validateOnCreate(nodes: INode[], workflowId?: string): void {
		const violations: DeprecatedNodeViolation[] = [];
		for (const node of nodes) {
			const description = this.deprecatedDescription(node);
			if (description) {
				violations.push({
					kind: 'added',
					nodeName: node.name,
					nodeType: node.type,
					replacedByNodeType: description.replacedByNodeType,
					softExcludeReason: this.softExcludeReason(node),
				});
			}
		}

		this.throwIfViolations(violations, workflowId);
	}

	/** Throws if an agent tool runs a deprecated node. The message is worded for agents. */
	validateAgentTool(node: INode): void {
		const description = this.deprecatedDescription(node);
		if (!description) return;

		const refusal = `The "${description.displayName}" node is deprecated, so agents cannot run it.`;
		const replacement = this.getReplacementDisplayName(description.replacedByNodeType);
		throw new UserError(
			replacement
				? `${refusal} Use the "${replacement}" node instead.`
				: `${refusal} Remove this tool from the agent.`,
		);
	}

	/**
	 * Throws if a deprecated node is new, or differs from the stored node with the
	 * same id other than in position.
	 */
	validateOnUpdate(incomingNodes: INode[], existingNodes: INode[], workflowId?: string): void {
		this.throwIfViolations(this.collectUpdateViolations(incomingNodes, existingNodes), workflowId);
	}

	/**
	 * Throws if publishing a version adds or changes a deprecated node. A deprecated node passes
	 * when it is unchanged from one of `baselines`, for example the draft or the live version.
	 */
	validateOnPublish(versionNodes: INode[], baselines: INode[][], workflowId?: string): void {
		const [first, ...others] = baselines.map((baseline) =>
			this.collectUpdateViolations(versionNodes, baseline),
		);
		// A node is a violation only when it differs from every baseline.
		const violations = (first ?? []).filter(({ nodeName }) =>
			others.every((list) => list.some((violation) => violation.nodeName === nodeName)),
		);
		this.throwIfViolations(violations, workflowId);
	}

	private collectUpdateViolations(
		incomingNodes: INode[],
		existingNodes: INode[],
	): DeprecatedNodeViolation[] {
		const existingById = new Map(existingNodes.map((n) => [n.id, n]));
		const violations: DeprecatedNodeViolation[] = [];

		for (const incoming of incomingNodes) {
			const description = this.deprecatedDescription(incoming);
			if (!description) continue;

			const violation = {
				nodeName: incoming.name,
				nodeType: incoming.type,
				replacedByNodeType: description.replacedByNodeType,
				softExcludeReason: this.softExcludeReason(incoming),
			};
			const before = existingById.get(incoming.id);
			// A stored node that was not deprecated counts as adding one, so a node cannot be moved back onto a deprecated version.
			if (!before || !this.deprecatedDescription(before)) {
				violations.push({ kind: 'added', ...violation });
				continue;
			}

			if (
				!isEqual(this.frozenFields(before, description), this.frozenFields(incoming, description))
			) {
				violations.push({ kind: 'edited', ...violation });
			}
		}

		return violations;
	}

	/** Puts a node in the shape the editor saves, so a re-save of an untouched node compares equal. */
	private frozenFields(node: INode, description: INodeTypeDescription) {
		const {
			position: _position,
			notes,
			onError,
			continueOnFail,
			disabled,
			credentials,
			parameters,
			...rest
		} = normalizeNodeShape(node);

		return {
			...rest,
			parameters:
				NodeHelpers.getNodeParameters(
					description.properties,
					parameters,
					false,
					false,
					node,
					description,
				) ?? {},
			credentials: credentials ?? {},
			disabled: disabled === true,
			continueOnFail: continueOnFail === true,
			onError: onError ?? 'stopWorkflow',
			notes: notes ?? '',
		};
	}

	private throwIfViolations(violations: DeprecatedNodeViolation[], workflowId?: string) {
		if (violations.length === 0) return;

		this.logger.warn('Rejected deprecated nodes', {
			workflowId,
			violations: violations.map(({ kind, nodeType }) => ({ kind, nodeType })),
		});

		const policyViolations = violations.map((v) => ({
			kind: POLICY_VIOLATION_KIND.nodeTypeDeprecated,
			checkId: 'deprecated-nodes',
			message: this.formatMessage(v),
			subject: v.nodeType,
			subjectType: POLICY_VIOLATION_SUBJECT_TYPE.nodeType,
		}));

		throw new DeprecatedNodesError(policyViolations.map(({ message }) => message).join(' '), {
			violations: policyViolations,
		});
	}

	private softExcludeReason(node: INode): SoftExcludeReason | undefined {
		return this.nodeSoftExclude.getBlockReason(node.type, node.typeVersion);
	}

	private deprecatedDescription(node: INode): INodeTypeDescription | undefined {
		// Soft exclude blocks a node for a security reason, so the flag does not turn its block off.
		if (!this.nodesConfig.blockDeprecated && !this.softExcludeReason(node)) return undefined;

		try {
			const { description } = this.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
			return description.deprecated === true ? description : undefined;
		} catch {
			// Unknown node types can't be deprecated by us; they're handled elsewhere.
			return undefined;
		}
	}

	private formatMessage(v: DeprecatedNodeViolation): string {
		const verb = v.kind === 'added' ? 'use a' : 'modify a';
		if (v.softExcludeReason) {
			const { message, link } = v.softExcludeReason;
			return `Cannot ${verb} "${v.nodeType}" node ("${v.nodeName}"): ${message}${link ? ` See ${link}.` : ''} Remove it from the workflow.`;
		}
		const replacement = this.getReplacementDisplayName(v.replacedByNodeType);
		const fix = replacement
			? `Replace it with the ${replacement} node or remove it from the workflow.`
			: 'Replace it with a supported alternative or remove it from the workflow.';
		return `Cannot ${verb} "${v.nodeType}" node ("${v.nodeName}"): this node type is deprecated. ${fix}`;
	}

	private getReplacementDisplayName(replacementType: string | undefined): string | undefined {
		if (!replacementType) return undefined;
		try {
			return this.nodeTypes.getByNameAndVersion(replacementType)?.description?.displayName;
		} catch {
			return undefined;
		}
	}
}
