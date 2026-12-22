import { ExecutionLimitPolicyPageQueryDto, type ExecutionLimitPolicyListDto } from '@n8n/api-types';
import { encodeNextCursor, resolveOffsetPagination } from '@n8n/backend-services';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest } from '@n8n/db';
import { Get, GlobalScope, Licensed, Query, RestController } from '@n8n/decorators';

import { ExecutionLimitPolicyService } from './execution-limit-policy.service';

@RestController('/execution-limits/policies')
export class ExecutionLimitPoliciesController {
	constructor(private readonly policyService: ExecutionLimitPolicyService) {}

	@Get('/')
	@Licensed(LICENSE_FEATURES.EXECUTION_LIMITS)
	@GlobalScope('executionLimit:read')
	async listPolicies(
		_req: AuthenticatedRequest,
		_res: unknown,
		@Query query: ExecutionLimitPolicyPageQueryDto,
	): Promise<ExecutionLimitPolicyListDto> {
		const { offset, limit } = resolveOffsetPagination(query);
		const { items, count } = await this.policyService.listPolicies({ offset, limit });

		return {
			data: items,
			nextCursor: encodeNextCursor({ offset, limit, numberOfTotalRecords: count }),
		};
	}
}
