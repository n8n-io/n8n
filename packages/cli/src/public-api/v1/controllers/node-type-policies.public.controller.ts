import {
	CreatePolicyDocumentDto,
	ListNodeTypePolicyDocumentsQueryDto,
	PolicyAttachmentsPublicDto,
	PolicyDocumentListPublicDto,
	PolicyDocumentPublicDto,
	PolicyDocumentWriteResultPublicDto,
	PolicyEffectivePublicDto,
	PolicyEffectiveWriteResultPublicDto,
	PutInstancePolicyDto,
	PutProjectPolicyDto,
	ReplaceAttachmentsDto,
	UpdatePolicyDocumentDto,
	isNodeTypePolicyRule,
	nodeTypePolicyIdParamSchema,
	type NodeTypePolicyRule,
	type PolicyRule,
	nodeTypePolicyScopeIdParamSchema,
	projectIdParamSchema,
} from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	ApiDescription,
	ApiErrorResponse,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Body,
	Delete,
	Get,
	GlobalScope,
	Licensed,
	Param,
	Post,
	ProjectScope,
	PublicApiController,
	Put,
	Query,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { Response } from 'express';

import { NotFoundError, ServiceUnavailableError, UnexpectedError } from '@n8n/errors';
import { NODE_TYPES_KIND } from '@/modules/type-availability-policies/constants';
import type { TypeAvailabilityPolicy } from '@/modules/type-availability-policies/database/entities/type-availability-policy.entity';
import type { ScopeAttachments } from '@/modules/type-availability-policies/type-availability-policy.service';
import {
	encodeNextCursor,
	resolveOffsetPagination,
} from '@/public-api/v1/shared/services/pagination.service';

const tags = ['NodeTypePolicy'];

/** Every write rejects an `extends` rule for this kind, so meeting one here is a bug. */
function toNodeTypeRules(rules: readonly PolicyRule[]): NodeTypePolicyRule[] {
	if (!rules.every(isNodeTypePolicyRule)) {
		throw new UnexpectedError('A node type policy holds an extends rule');
	}
	return [...rules];
}

function toPublicDocument(policy: TypeAvailabilityPolicy): PolicyDocumentPublicDto {
	return {
		id: policy.id,
		kind: policy.kind,
		rules: toNodeTypeRules(policy.rules),
		version: policy.version,
		updatedBy: policy.updatedBy,
		createdAt: policy.createdAt.toISOString(),
		updatedAt: policy.updatedAt.toISOString(),
	};
}

function toPublicAttachments(result: ScopeAttachments): PolicyAttachmentsPublicDto {
	return {
		attachments: result.attachments.map((attachment) => ({
			policyId: attachment.policyId,
			rules: toNodeTypeRules(attachment.rules),
			priority: attachment.priority,
			isFloor: attachment.isFloor,
		})),
		version: result.version,
	};
}

/**
 * Public API surface for node type availability policies. Every route delegates to the same
 * `TypeAvailabilityPolicyService` methods as the internal `/rest` controllers and reuses their
 * request DTOs, so validation, RBAC, and audit events are identical on both surfaces. Only the
 * response shapes differ, as public allowlists.
 */
@PublicApiController('/node-type-policies')
export class NodeTypePoliciesPublicController {
	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	private async service() {
		if (!this.moduleRegistry.isActive('type-availability-policies')) {
			throw new ServiceUnavailableError('Node type policies module is not enabled');
		}
		const { TypeAvailabilityPolicyService } = await import(
			'@/modules/type-availability-policies/type-availability-policy.service.js'
		);
		return Container.get(TypeAvailabilityPolicyService);
	}

	@Get('/instance')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@GlobalScope('nodeTypePolicy:manage')
	@ApiSummary('Preview: Retrieve the instance node type policy')
	@ApiDescription(
		'**Preview** — breaking changes may still occur without major version bump.\n\nReturns the composed instance-scope policy: its default action and the rules of every attached policy document in evaluation order. An instance that was never configured reports `scopeId: null`, no rules, `defaultAction: allow`, and `version: 0`. `warnings` is the list that a `PUT` of the same rules returns.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PolicyEffectivePublicDto)
	@ApiErrorResponse(503)
	async getNodeTypeInstancePolicy(): Promise<PolicyEffectivePublicDto> {
		const effective = await (await this.service()).getEffectivePolicyWithWarnings(
			NODE_TYPES_KIND,
			null,
		);

		return {
			scopeId: effective.scopeId,
			rules: toNodeTypeRules(effective.rules),
			defaultAction: effective.defaultAction,
			version: effective.version,
			warnings: [...effective.warnings],
		};
	}

	@Put('/instance')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@GlobalScope('nodeTypePolicy:manage')
	@ApiSummary('Preview: Replace the instance node type policy')
	@ApiDescription(
		'**Preview** — breaking changes may still occur without major version bump.\n\nSets the instance default action and replaces the rules of its single policy document, creating both on first write. `version` must equal the version last read; a stale value is rejected with 409. Rule ids must be unique within the list.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PolicyEffectiveWriteResultPublicDto)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async putNodeTypeInstancePolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Body dto: PutInstancePolicyDto,
	): Promise<PolicyEffectiveWriteResultPublicDto> {
		const result = await (await this.service()).setEffectivePolicy(
			NODE_TYPES_KIND,
			null,
			{ rules: dto.rules, defaultAction: dto.defaultAction },
			dto.version,
			req.user.id,
			req.ctx,
		);

		return {
			scopeId: result.scopeId,
			rules: toNodeTypeRules(result.rules),
			defaultAction: result.defaultAction,
			version: result.version,
			warnings: [...result.warnings],
		};
	}

	@Get('/projects/:projectId')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@ProjectScope('nodeTypePolicy:manage')
	@ApiSummary("Preview: Retrieve a project's node type policy")
	@ApiDescription(
		"**Preview** — breaking changes may still occur without major version bump.\n\nReturns the project's own composed policy, not the result of combining it with the instance policy. A project that was never configured reports `scopeId: null`, no rules, `defaultAction: allow`, and `version: 0`. `warnings` is the list that a `PUT` of the same rules returns, computed from the current instance policy. It includes `blockedByInstance` for an `allow` rule that the instance policy denies. A policy document write never returns `blockedByInstance`.",
	)
	@ApiTags(tags)
	@ApiResponse(200, PolicyEffectivePublicDto)
	@ApiErrorResponse(503)
	async getNodeTypeProjectPolicy(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
	): Promise<PolicyEffectivePublicDto> {
		const effective = await (await this.service()).getEffectivePolicyWithWarnings(
			NODE_TYPES_KIND,
			projectId,
		);

		return {
			scopeId: effective.scopeId,
			rules: toNodeTypeRules(effective.rules),
			defaultAction: effective.defaultAction,
			version: effective.version,
			warnings: [...effective.warnings],
		};
	}

	@Put('/projects/:projectId')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@ProjectScope('nodeTypePolicy:manage')
	@ApiSummary("Preview: Replace a project's node type policy")
	@ApiDescription(
		"**Preview** — breaking changes may still occur without major version bump.\n\nSets the project's default action and replaces the rules of its single policy document, creating both on first write. Only a team project can have a policy; a personal project is rejected with 400. The `delegate` action is not accepted at project scope. `version` must equal the version last read; a stale value is rejected with 409, as is a project document that is shared with another scope.",
	)
	@ApiTags(tags)
	@ApiResponse(200, PolicyEffectiveWriteResultPublicDto)
	@ApiErrorResponse(400)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async putNodeTypeProjectPolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('projectId', projectIdParamSchema) projectId: string,
		@Body dto: PutProjectPolicyDto,
	): Promise<PolicyEffectiveWriteResultPublicDto> {
		const result = await (await this.service()).setEffectivePolicy(
			NODE_TYPES_KIND,
			projectId,
			{ rules: dto.rules, defaultAction: dto.defaultAction },
			dto.version,
			req.user.id,
			req.ctx,
		);

		return {
			scopeId: result.scopeId,
			rules: toNodeTypeRules(result.rules),
			defaultAction: result.defaultAction,
			version: result.version,
			warnings: [...result.warnings],
		};
	}

	@Get('/policies')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@GlobalScope('nodeTypePolicy:manage')
	@ApiSummary('Preview: List node type policy documents')
	@ApiDescription(
		'**Preview** — breaking changes may still occur without major version bump.\n\nReturns a cursor-paginated list of reusable policy documents.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PolicyDocumentListPublicDto)
	@ApiErrorResponse(503)
	async listNodeTypePolicyDocuments(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: ListNodeTypePolicyDocumentsQueryDto,
	): Promise<PolicyDocumentListPublicDto> {
		const { offset, limit } = resolveOffsetPagination(query);

		const { items, count } = await (await this.service()).listPolicyDocumentsPage(
			NODE_TYPES_KIND,
			offset,
			limit,
		);

		return {
			data: items.map(toPublicDocument),
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}

	@Post('/policies')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@GlobalScope('nodeTypePolicy:manage')
	@ApiSummary('Preview: Create a node type policy document')
	@ApiDescription(
		'**Preview** — breaking changes may still occur without major version bump.\n\nCreates a reusable policy document that is not yet attached to any scope. Rule ids must be unique within the list. `warnings` lists rules that an earlier rule already shadows.',
	)
	@ApiTags(tags)
	@ApiResponse(201, PolicyDocumentWriteResultPublicDto)
	@ApiErrorResponse(503)
	async createNodeTypePolicyDocument(
		req: AuthenticatedRequest,
		_res: Response,
		@Body dto: CreatePolicyDocumentDto,
	): Promise<PolicyDocumentWriteResultPublicDto> {
		const { policy, warnings } = await (await this.service()).createPolicyDocument(
			NODE_TYPES_KIND,
			dto.rules,
			req.user.id,
			req.ctx,
		);

		return { policy: toPublicDocument(policy), warnings: [...warnings] };
	}

	@Get('/policies/:policyId')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@GlobalScope('nodeTypePolicy:manage')
	@ApiSummary('Preview: Retrieve a node type policy document')
	@ApiDescription('**Preview** — breaking changes may still occur without major version bump.')
	@ApiTags(tags)
	@ApiResponse(200, PolicyDocumentPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getNodeTypePolicyDocument(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId', nodeTypePolicyIdParamSchema) policyId: string,
	): Promise<PolicyDocumentPublicDto> {
		const policy = await (await this.service()).getPolicyDocument(NODE_TYPES_KIND, policyId);
		if (!policy) {
			throw new NotFoundError(`Policy document not found: ${policyId}`);
		}

		return toPublicDocument(policy);
	}

	@Put('/policies/:policyId')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@GlobalScope('nodeTypePolicy:manage')
	@ApiSummary('Preview: Replace the rules of a node type policy document')
	@ApiDescription(
		"**Preview** — breaking changes may still occur without major version bump.\n\nReplaces the document's whole rule list. `version` must equal the version last read; a stale value is rejected with 409. Every scope the document is attached to has its version bumped. A `delegate` rule is rejected when the document is attached to a project scope.",
	)
	@ApiTags(tags)
	@ApiResponse(200, PolicyDocumentWriteResultPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async updateNodeTypePolicyDocument(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId', nodeTypePolicyIdParamSchema) policyId: string,
		@Body dto: UpdatePolicyDocumentDto,
	): Promise<PolicyDocumentWriteResultPublicDto> {
		const { policy, warnings } = await (await this.service()).updatePolicyDocument(
			NODE_TYPES_KIND,
			policyId,
			dto.rules,
			dto.version,
			req.user.id,
			req.ctx,
		);

		return { policy: toPublicDocument(policy), warnings: [...warnings] };
	}

	@Delete('/policies/:policyId')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@GlobalScope('nodeTypePolicy:manage')
	@ApiSummary('Preview: Delete a node type policy document')
	@ApiDescription(
		'**Preview** — breaking changes may still occur without major version bump.\n\nDeletes a policy document. A document that is still attached to a scope is rejected with 409; detach it first.',
	)
	@ApiTags(tags)
	@ApiResponse(204)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async deleteNodeTypePolicyDocument(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId', nodeTypePolicyIdParamSchema) policyId: string,
	): Promise<void> {
		await (await this.service()).deletePolicyDocument(
			NODE_TYPES_KIND,
			policyId,
			req.user.id,
			req.ctx,
		);
	}

	@Get('/scopes/:scopeId/attachments')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@GlobalScope('nodeTypePolicy:manage')
	@ApiSummary("Preview: Retrieve a scope's attached policy documents")
	@ApiDescription(
		'**Preview** — breaking changes may still occur without major version bump.\n\nReturns every attached policy document and the scope version. Attachments use evaluation order: floor first, then priority ascending within each group. Use this version when replacing the attachments. `scopeId` comes from `GET /instance` or `GET /projects/{projectId}`, and is null until the scope is first written. This route needs instance-level access, also for a project scope.',
	)
	@ApiTags(tags)
	@ApiResponse(200, PolicyAttachmentsPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(503)
	async getNodeTypePolicyAttachments(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('scopeId', nodeTypePolicyScopeIdParamSchema) scopeId: string,
	): Promise<PolicyAttachmentsPublicDto> {
		const result = await (await this.service()).getAttachments(NODE_TYPES_KIND, scopeId);

		return toPublicAttachments(result);
	}

	@Put('/scopes/:scopeId/attachments')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@ApiKeyScope('nodeTypePolicy:manage')
	@GlobalScope('nodeTypePolicy:manage')
	@ApiSummary("Preview: Replace a scope's attached policy documents")
	@ApiDescription(
		"**Preview** — breaking changes may still occur without major version bump.\n\nReplaces every attachment on a scope. `scopeId` comes from the scope's `GET` response once it has been written. Each `policyId` and each `(isFloor, priority)` pair must be unique within the list. `version` must match the current scope version. A stale version returns 409 without changes. A successful write bumps the scope's version.",
	)
	@ApiTags(tags)
	@ApiResponse(200, PolicyAttachmentsPublicDto)
	@ApiErrorResponse(404)
	@ApiErrorResponse(409)
	@ApiErrorResponse(503)
	async replaceNodeTypePolicyAttachments(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('scopeId', nodeTypePolicyScopeIdParamSchema) scopeId: string,
		@Body dto: ReplaceAttachmentsDto,
	): Promise<PolicyAttachmentsPublicDto> {
		const result = await (await this.service()).replaceAttachments(
			NODE_TYPES_KIND,
			scopeId,
			dto.attachments,
			dto.version,
			req.user.id,
			req.ctx,
		);

		return toPublicAttachments(result);
	}
}
