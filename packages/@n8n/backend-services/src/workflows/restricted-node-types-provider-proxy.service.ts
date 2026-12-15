import type { WorkflowIdsQuery } from '@n8n/db';
import { Service } from '@n8n/di';

export interface RestrictedNodeTypesProvider {
	getNodeTypeRestrictions(
		projectId: string | null,
		names: readonly string[],
	): Promise<ReadonlyMap<string, string>>;
	findRestrictedWorkflowIds(): Promise<WorkflowIdsQuery | null>;
}

@Service()
export class RestrictedNodeTypesProviderProxy implements RestrictedNodeTypesProvider {
	private provider: RestrictedNodeTypesProvider | null = null;

	registerProvider(provider: RestrictedNodeTypesProvider): void {
		this.provider = provider;
	}

	async getNodeTypeRestrictions(
		projectId: string | null,
		names: readonly string[],
	): Promise<ReadonlyMap<string, string>> {
		return (await this.provider?.getNodeTypeRestrictions(projectId, names)) ?? new Map();
	}

	async findRestrictedWorkflowIds(): Promise<WorkflowIdsQuery | null> {
		return (await this.provider?.findRestrictedWorkflowIds()) ?? null;
	}
}
