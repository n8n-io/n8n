import type { ExecutionLimitPolicyListDto, ExecutionLimitPolicyPageQueryDto } from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';

export async function getLimitPolicies(
	context: IRestApiContext,
	query?: Partial<ExecutionLimitPolicyPageQueryDto>,
): Promise<ExecutionLimitPolicyListDto> {
	return await makeRestApiRequest(context, 'GET', '/execution-limits/policies', query);
}
