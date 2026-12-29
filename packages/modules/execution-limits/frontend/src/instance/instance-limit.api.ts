import type { InstanceExecutionLimitDto, PutInstanceExecutionLimitDto } from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';

export async function getInstanceLimit(
	context: IRestApiContext,
): Promise<InstanceExecutionLimitDto> {
	return await makeRestApiRequest(context, 'GET', '/execution-limits/instance');
}

export async function putInstanceLimit(
	context: IRestApiContext,
	body: PutInstanceExecutionLimitDto,
): Promise<InstanceExecutionLimitDto> {
	return await makeRestApiRequest(context, 'PUT', '/execution-limits/instance', body);
}
