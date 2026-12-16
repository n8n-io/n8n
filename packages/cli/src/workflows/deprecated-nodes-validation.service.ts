import {
	DEPRECATED_NODE_VERSION_CHECK_ID,
	POLICY_VIOLATION_KIND,
	POLICY_VIOLATION_SUBJECT_TYPE,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { NodesConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import isEqual from 'lodash/isEqual';
import type { INode, INodeTypeDescription } from 'n8n-workflow';
import { NodeHelpers, normalizeNodeShape } from 'n8n-workflow';

import { DeprecatedNodesError } from '@/errors/response-errors/deprecated-nodes.error';
import { NodeTypes } from '@/node-types';

const DEPRECATED_NODE_CHECK_ID = 'deprecated-nodes';

type DeprecatedNodeViolation = {
	kind: 'added' | 'edited';
	nodeName: string;
	nodeType: string;
	typeVersion: number;
	displayName: string;
	/** From the description of the node's own version, which may differ from the latest one. */
	replacedByNodeType?: string;
};

/**
 * Refuses adding a deprecated node or changing one in place. Removing a
 * deprecated node, or moving it to a non-deprecated type or version, is allowed.
 * Does nothing when `N8N_DEPRECATED_NODES_BLOCK` is off.
 */
@Service()
export class DeprecatedNodesValidationService {
	constructor(
		private readonly logger: Logger,
		private readonly nodesConfig: NodesConfig,
		private readonly nodeTypes: NodeTypes,
	) {}

	/** Throws if any node is deprecated. Use where there is no stored version to compare with. */
	validateOnCreate(nodes: INode[], workflowId?: string): void {
		if (!this.nodesConfig.blockDeprecated) return;

		const violations: DeprecatedNodeViolation[] = [];
		for (const node of nodes) {
			const description = this.deprecatedDescription(node);
			if (description) {
				violations.push({
					kind: 'added',
					nodeName: node.name,
					nodeType: node.type,
					typeVersion: node.typeVersion,
					displayName: description.displayName,
					replacedByNodeType: description.replacedByNodeType,
				});
			}
		}

		this.throwIfViolations(violations, workflowId);
	}

	/** Throws if an agent tool runs a deprecated node. The message is worded for agents. */
	validateAgentTool(node: INode): void {
		if (!this.nodesConfig.blockDeprecated) return;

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
		if (!this.nodesConfig.blockDeprecated) return;

		const existingById = new Map(existingNodes.map((n) => [n.id, n]));
		const violations: DeprecatedNodeViolation[] = [];

		for (const incoming of incomingNodes) {
			const description = this.deprecatedDescription(incoming);
			if (!description) continue;

			const violation = {
				nodeName: incoming.name,
				nodeType: incoming.type,
				typeVersion: incoming.typeVersion,
				displayName: description.displayName,
				replacedByNodeType: description.replacedByNodeType,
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

		this.throwIfViolations(violations, workflowId);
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

		const policyViolations = violations.map((v) => {
			const canMove = this.hasSupportedNewerVersion(v.nodeType, v.typeVersion);
			return {
				kind: POLICY_VIOLATION_KIND.nodeTypeDeprecated,
				checkId: canMove ? DEPRECATED_NODE_VERSION_CHECK_ID : DEPRECATED_NODE_CHECK_ID,
				message: canMove ? this.formatVersionMessage(v) : this.formatMessage(v),
				subject: v.nodeType,
				subjectType: POLICY_VIOLATION_SUBJECT_TYPE.nodeType,
			};
		});

		throw new DeprecatedNodesError(policyViolations.map(({ message }) => message).join(' '), {
			violations: policyViolations,
		});
	}

	/**
	 * True when the latest supported version is above `typeVersion`. Latest is the default
	 * version when it is visible and not deprecated, else the highest such version.
	 * Mirrors `getNodeVersionChoices` in the editor: keep the two rules in sync.
	 */
	private hasSupportedNewerVersion(nodeType: string, typeVersion: number): boolean {
		try {
			const { baseName } = this.nodeTypes.resolveBaseName(nodeType);
			const versions = this.nodeTypes.getSupportedVersions(nodeType) ?? [];
			const { defaultVersion } = this.nodeTypes.getByName(baseName).description;
			// A tool variant has the same deprecated flag as its base node, so the base name is enough.
			const supported = versions.filter((version) => {
				const { description } = this.nodeTypes.getByNameAndVersion(baseName, version);
				return description.deprecated !== true && description.hidden !== true;
			});
			const latest =
				defaultVersion !== undefined && supported.includes(defaultVersion)
					? defaultVersion
					: Math.max(...supported);
			return latest > typeVersion;
		} catch {
			return false;
		}
	}

	private deprecatedDescription(node: INode): INodeTypeDescription | undefined {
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
		const replacement = this.getReplacementDisplayName(v.replacedByNodeType);
		const fix = replacement
			? `Replace it with the ${replacement} node or remove it from the workflow.`
			: 'Replace it with a supported alternative or remove it from the workflow.';
		return `Cannot ${verb} "${v.nodeType}" node ("${v.nodeName}"): this node type is deprecated. ${fix}`;
	}

	private formatVersionMessage(v: DeprecatedNodeViolation): string {
		return `Version ${v.typeVersion} of the ${v.displayName} node is deprecated. Move "${v.nodeName}" to a supported version.`;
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
