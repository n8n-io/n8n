import {
	CreatePolicyDocumentDto,
	GetInstanceNodeTypeAccessQueryDto,
	PutInstancePolicyDto,
	ReplaceAttachmentsDto,
	SetInstanceTypeAccessDto,
	TypeProjectAccessQueryDto,
	UpdatePolicyDocumentDto,
	type InstanceTypeAccessResponse,
	type InstanceTypeAccessWriteResult,
	type NodeTypeUsageResponse,
	type TypeProjectAccessResponse,
	type TypeProjectPoliciesResponse,
} from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import { AuthenticatedRequest, type User } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	GlobalScope,
	Licensed,
	Param,
	Patch,
	Post,
	Put,
	Query,
	RestController,
} from '@n8n/decorators';
import type { Response } from 'express';

import { NotFoundError } from '@n8n/errors';

import { NodeTypes } from '@/node-types';

import { UninstalledCommunityNodes, withUninstalledCommunityTypes } from './community-node-types';
import { NODE_TYPES_KIND } from './constants';
import { ListedNodeTypes } from './listed-node-types';
import { NodeTypeUsageService } from './node-type-usage.service';
import {
	TypeAvailabilityPolicyService,
	type AccessWritePolicy,
} from './type-availability-policy.service';

/**
 * Instance-scope REST surface for node type availability policies. Every route requires
 * `LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES` and `nodeTypePolicy:manage` (owner-only, per
 * IAM-1327). The flag name is a placeholder pending a final SKU decision (see IAM-1332);
 * renaming it later is a one-line change here.
 */
@RestController('/node-type-policies')
export class TypeAvailabilityPolicyInstanceController {
	constructor(
		private readonly service: TypeAvailabilityPolicyService,
		private readonly nodeTypes: NodeTypes,
		private readonly nodeTypeUsageService: NodeTypeUsageService,
		private readonly listedNodeTypes: ListedNodeTypes,
		private readonly uninstalledCommunityNodes: UninstalledCommunityNodes,
	) {}

	@Get('/instance')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async getInstancePolicy() {
		const effective = await this.service.getEffectivePolicyWithWarnings(NODE_TYPES_KIND, null);

		return {
			scopeId: effective.scopeId,
			rules: effective.rules,
			defaultAction: effective.defaultAction,
			version: effective.version,
			warnings: effective.warnings,
		};
	}

	@Get('/instance/access')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async getInstanceAccess(
		req: AuthenticatedRequest,
		_res: Response,
		@Query query: GetInstanceNodeTypeAccessQueryDto,
	): Promise<InstanceTypeAccessResponse> {
		const { typeNames, listTypes, catalogNodes } = await this.accessInputs(req.user, query);
		const access = await this.service.getInstanceAccess(NODE_TYPES_KIND, typeNames, listTypes);

		return withUninstalledCommunityTypes(access, catalogNodes);
	}

	/** One evaluation covers both lists, so that the `version` of the access holds for each row. */
	private async accessInputs(user: User, query: GetInstanceNodeTypeAccessQueryDto) {
		const installedNames = Object.keys(this.nodeTypes.getKnownTypes());
		const [catalogNodes, listTypes] = await Promise.all([
			query.includeUninstalledCommunityTypes
				? this.uninstalledCommunityNodes.list(new Set(installedNames))
				: [],
			this.listedNodeTypes.filter(user),
		]);

		return {
			typeNames: [...installedNames, ...catalogNodes.map((node) => node.name)],
			listTypes,
			catalogNodes,
		};
	}

	@Get('/project-access')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async getTypeProjectAccess(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: TypeProjectAccessQueryDto,
	): Promise<TypeProjectAccessResponse> {
		return await this.service.getTypeProjectAccess(NODE_TYPES_KIND, query.name);
	}

	@Patch('/instance/access')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async setInstanceAccess(
		req: AuthenticatedRequest,
		_res: Response,
		@Body dto: SetInstanceTypeAccessDto,
		@Query query: GetInstanceNodeTypeAccessQueryDto,
	): Promise<AccessWritePolicy & InstanceTypeAccessWriteResult> {
		const { typeNames, listTypes, catalogNodes } = await this.accessInputs(req.user, query);
		const result = await this.service.setInstanceTypeAccess(
			NODE_TYPES_KIND,
			dto.changes,
			dto.version,
			req.user.id,
			typeNames,
			listTypes,
		);

		return {
			scopeId: result.scopeId,
			rules: result.rules,
			defaultAction: result.defaultAction,
			version: result.version,
			warnings: result.warnings,
			access: withUninstalledCommunityTypes(result.access, catalogNodes),
		};
	}

	@Get('/usage')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async getUsage(): Promise<NodeTypeUsageResponse> {
		return await this.nodeTypeUsageService.getUsage(null);
	}

	@Get('/projects')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async getProjectPoliciesByType(req: AuthenticatedRequest): Promise<TypeProjectPoliciesResponse> {
		return await this.service.getProjectPoliciesByType(
			NODE_TYPES_KIND,
			Object.keys(this.nodeTypes.getKnownTypes()),
			await this.listedNodeTypes.filter(req.user),
		);
	}

	@Put('/instance')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async putInstancePolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Body dto: PutInstancePolicyDto,
	) {
		const result = await this.service.setEffectivePolicy(
			NODE_TYPES_KIND,
			null,
			{ rules: dto.rules, defaultAction: dto.defaultAction },
			dto.version,
			req.user.id,
		);

		return {
			scopeId: result.scopeId,
			rules: result.rules,
			defaultAction: result.defaultAction,
			version: result.version,
			warnings: result.warnings,
		};
	}

	@Post('/policies')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async createPolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Body dto: CreatePolicyDocumentDto,
	) {
		const { policy, warnings } = await this.service.createPolicyDocument(
			NODE_TYPES_KIND,
			dto.rules,
			req.user.id,
		);

		return { policy, warnings };
	}

	@Get('/policies')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async listPolicies() {
		return await this.service.listPolicyDocuments(NODE_TYPES_KIND);
	}

	@Get('/policies/:policyId')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async getPolicy(_req: AuthenticatedRequest, _res: Response, @Param('policyId') policyId: string) {
		const policy = await this.service.getPolicyDocument(NODE_TYPES_KIND, policyId);
		if (!policy) {
			throw new NotFoundError(`Policy document not found: ${policyId}`);
		}

		return policy;
	}

	@Patch('/policies/:policyId')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async updatePolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId') policyId: string,
		@Body dto: UpdatePolicyDocumentDto,
	) {
		const { policy, warnings } = await this.service.updatePolicyDocument(
			NODE_TYPES_KIND,
			policyId,
			dto.rules,
			dto.version,
			req.user.id,
		);

		return { policy, warnings };
	}

	@Delete('/policies/:policyId')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async deletePolicy(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('policyId') policyId: string,
	) {
		await this.service.deletePolicyDocument(NODE_TYPES_KIND, policyId, req.user.id);

		return { success: true };
	}

	@Get('/scopes/:scopeId/attachments')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async getAttachments(
		_req: AuthenticatedRequest,
		_res: Response,
		@Param('scopeId') scopeId: string,
	) {
		return await this.service.getAttachments(NODE_TYPES_KIND, scopeId);
	}

	@Put('/scopes/:scopeId/attachments')
	@Licensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES)
	@GlobalScope('nodeTypePolicy:manage')
	async replaceAttachments(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('scopeId') scopeId: string,
		@Body dto: ReplaceAttachmentsDto,
	) {
		return await this.service.replaceAttachments(
			NODE_TYPES_KIND,
			scopeId,
			dto.attachments,
			dto.version,
			req.user.id,
		);
	}
}
