import type {
	CreateExecutionLimitPolicyDto,
	DuplicateExecutionLimitPolicyDto,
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

export async function createLimitPolicy(
	context: IRestApiContext,
	body: CreateExecutionLimitPolicyDto,
): Promise<ExecutionLimitPolicyDto> {
	return await makeRestApiRequest(context, 'POST', '/execution-limits/policies', body);
}

export async function duplicateLimitPolicy(
	context: IRestApiContext,
	policyId: string,
	body: DuplicateExecutionLimitPolicyDto,
): Promise<ExecutionLimitPolicyDto> {
	return await makeRestApiRequest(context, 'POST', `${policyPath(policyId)}/duplicate`, body);
}

export async function deleteLimitPolicy(context: IRestApiContext, policyId: string): Promise<void> {
	await makeRestApiRequest(context, 'DELETE', policyPath(policyId));
}

function policyPath(policyId: string) {
	return `/execution-limits/policies/${encodeURIComponent(policyId)}`;
}
