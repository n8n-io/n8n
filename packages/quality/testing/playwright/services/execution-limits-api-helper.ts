import type {
	InstanceExecutionLimitDto,
	InstanceExecutionLimitStatusDto,
	ProjectExecutionLimitDto,
	ProjectExecutionLimitStatusDto,
	PutInstanceExecutionLimitDto,
	PutProjectExecutionLimitDto,
} from '@n8n/api-types';

import type { ApiHelpers } from './api-helper';
import { TestError } from '../Types';

const BASE_PATH = '/api/v1/execution-limits';

export class ExecutionLimitsApiHelper {
	constructor(
		private readonly api: ApiHelpers,
		private readonly publicApiKey?: string,
	) {}

	viaPublicApi(apiKey: string): ExecutionLimitsApiHelper {
		return new ExecutionLimitsApiHelper(this.api, apiKey);
	}

	async setInstanceLimit(input: PutInstanceExecutionLimitDto): Promise<InstanceExecutionLimitDto> {
		return await this.send('PUT', '/instance', input);
	}

	async getInstanceStatus(): Promise<InstanceExecutionLimitStatusDto> {
		return await this.send('GET', '/instance/status');
	}

	async setProjectLimit(
		projectId: string,
		input: PutProjectExecutionLimitDto,
	): Promise<ProjectExecutionLimitDto> {
		return await this.send('PUT', `/projects/${projectId}`, input);
	}

	async getProjectStatus(projectId: string): Promise<ProjectExecutionLimitStatusDto> {
		return await this.send('GET', `/projects/${projectId}/status`);
	}

	private async send<T>(method: 'GET' | 'PUT', path: string, data?: object): Promise<T> {
		if (!this.publicApiKey) {
			throw new TestError(
				'ExecutionLimitsApiHelper needs an API key. Call viaPublicApi(apiKey) first.',
			);
		}
		return await this.api.publicApi.sendWithApiKey<T>(
			this.publicApiKey,
			method,
			`${BASE_PATH}${path}`,
			data,
		);
	}
}
