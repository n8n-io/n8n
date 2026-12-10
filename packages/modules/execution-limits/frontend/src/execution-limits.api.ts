import type {
	AssignExecutionLimitPolicyProjectsDto,
	CreateExecutionLimitPolicyDto,
	DuplicateExecutionLimitPolicyDto,
	ExecutionLimitPolicyAssignableScope,
	ExecutionLimitPolicyDto,
	ExecutionLimitPolicyListDto,
	ExecutionLimitPolicyPageQueryDto,
	ExecutionLimitPolicyProjectListDto,
	ExecutionLimitScopePolicyDto,
	InstanceExecutionLimitDto,
	ProjectExecutionLimitDto,
	PutExecutionLimitScopePolicyDto,
	PutInstanceExecutionLimitDto,
	PutProjectExecutionLimitDto,
	UpdateExecutionLimitPolicyDto,
} from '@n8n/api-types';
import { makeRestApiRequest, type IRestApiContext } from '@n8n/rest-api-client';

const INSTANCE_PATH = '/execution-limits/instance';
const POLICIES_PATH = '/execution-limits/policies';

const policyPath = (policyId: string) => `${POLICIES_PATH}/${encodeURIComponent(policyId)}`;
const projectPath = (projectId: string) =>
	`/execution-limits/projects/${encodeURIComponent(projectId)}`;
const scopePath = (scope: ExecutionLimitPolicyAssignableScope) =>
	`/execution-limits/scopes/${encodeURIComponent(scope)}`;

export async function getInstanceExecutionLimit(
	context: IRestApiContext,
): Promise<InstanceExecutionLimitDto> {
	return await makeRestApiRequest(context, 'GET', INSTANCE_PATH);
}

export async function putInstanceExecutionLimit(
	context: IRestApiContext,
	payload: PutInstanceExecutionLimitDto,
): Promise<InstanceExecutionLimitDto> {
	return await makeRestApiRequest(context, 'PUT', INSTANCE_PATH, payload);
}

export async function listExecutionLimitPolicies(
	context: IRestApiContext,
	query?: Partial<ExecutionLimitPolicyPageQueryDto>,
): Promise<ExecutionLimitPolicyListDto> {
	return query
		? await makeRestApiRequest(context, 'GET', POLICIES_PATH, query)
		: await makeRestApiRequest(context, 'GET', POLICIES_PATH);
}

export async function createExecutionLimitPolicy(
	context: IRestApiContext,
	payload: CreateExecutionLimitPolicyDto,
): Promise<ExecutionLimitPolicyDto> {
	return await makeRestApiRequest(context, 'POST', POLICIES_PATH, payload);
}

export async function getExecutionLimitPolicy(
	context: IRestApiContext,
	policyId: string,
): Promise<ExecutionLimitPolicyDto> {
	return await makeRestApiRequest(context, 'GET', policyPath(policyId));
}

export async function updateExecutionLimitPolicy(
	context: IRestApiContext,
	policyId: string,
	payload: UpdateExecutionLimitPolicyDto,
): Promise<ExecutionLimitPolicyDto> {
	return await makeRestApiRequest(context, 'PATCH', policyPath(policyId), payload);
}

export async function deleteExecutionLimitPolicy(
	context: IRestApiContext,
	policyId: string,
): Promise<void> {
	await makeRestApiRequest(context, 'DELETE', policyPath(policyId));
}

export async function duplicateExecutionLimitPolicy(
	context: IRestApiContext,
	policyId: string,
	payload: DuplicateExecutionLimitPolicyDto,
): Promise<ExecutionLimitPolicyDto> {
	return await makeRestApiRequest(context, 'POST', `${policyPath(policyId)}/duplicate`, payload);
}

export async function listExecutionLimitPolicyProjects(
	context: IRestApiContext,
	policyId: string,
	query?: Partial<ExecutionLimitPolicyPageQueryDto>,
): Promise<ExecutionLimitPolicyProjectListDto> {
	const path = `${policyPath(policyId)}/projects`;
	return query
		? await makeRestApiRequest(context, 'GET', path, query)
		: await makeRestApiRequest(context, 'GET', path);
}

export async function assignExecutionLimitPolicyProjects(
	context: IRestApiContext,
	policyId: string,
	payload: AssignExecutionLimitPolicyProjectsDto,
): Promise<void> {
	await makeRestApiRequest(context, 'POST', `${policyPath(policyId)}/projects`, payload);
}

export async function unassignExecutionLimitPolicyProjects(
	context: IRestApiContext,
	policyId: string,
	projectIds: string[],
): Promise<void> {
	if (projectIds.length === 0) return;

	await makeRestApiRequest(context, 'DELETE', `${policyPath(policyId)}/projects`, {
		projectIds: projectIds.join(','),
	});
}

export async function getProjectExecutionLimit(
	context: IRestApiContext,
	projectId: string,
): Promise<ProjectExecutionLimitDto> {
	return await makeRestApiRequest(context, 'GET', projectPath(projectId));
}

export async function putProjectExecutionLimit(
	context: IRestApiContext,
	projectId: string,
	payload: PutProjectExecutionLimitDto,
): Promise<ProjectExecutionLimitDto> {
	return await makeRestApiRequest(context, 'PUT', projectPath(projectId), payload);
}

export async function deleteProjectExecutionLimit(
	context: IRestApiContext,
	projectId: string,
): Promise<void> {
	await makeRestApiRequest(context, 'DELETE', projectPath(projectId));
}

export async function getExecutionLimitScopePolicy(
	context: IRestApiContext,
	scope: ExecutionLimitPolicyAssignableScope,
): Promise<ExecutionLimitScopePolicyDto> {
	return await makeRestApiRequest(context, 'GET', scopePath(scope));
}

export async function putExecutionLimitScopePolicy(
	context: IRestApiContext,
	scope: ExecutionLimitPolicyAssignableScope,
	payload: PutExecutionLimitScopePolicyDto,
): Promise<ExecutionLimitScopePolicyDto> {
	return await makeRestApiRequest(context, 'PUT', scopePath(scope), payload);
}
