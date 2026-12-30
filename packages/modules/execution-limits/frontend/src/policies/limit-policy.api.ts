import type {
	ExecutionLimitPolicyDto,
	ExecutionLimitPolicyListDto,
	ExecutionLimitPolicyPageQueryDto,
	UpdateExecutionLimitPolicyDto,
} from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';

export async function getLimitPolicies(
	context: IRestApiContext,
	query?: Partial<ExecutionLimitPolicyPageQueryDto>,
): Promise<ExecutionLimitPolicyListDto> {
	return await makeRestApiRequest(context, 'GET', '/execution-limits/policies', query);
}

export async function getLimitPolicy(
	context: IRestApiContext,
	policyId: string,
): Promise<ExecutionLimitPolicyDto> {
	return await makeRestApiRequest(context, 'GET', policyPath(policyId));
}

export async function updateLimitPolicy(
	context: IRestApiContext,
	policyId: string,
	body: UpdateExecutionLimitPolicyDto,
): Promise<ExecutionLimitPolicyDto> {
	return await makeRestApiRequest(context, 'PATCH', policyPath(policyId), body);
}

function policyPath(policyId: string) {
	return `/execution-limits/policies/${encodeURIComponent(policyId)}`;
}
