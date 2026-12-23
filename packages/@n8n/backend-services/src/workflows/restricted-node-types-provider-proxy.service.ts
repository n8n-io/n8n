import type { PolicyViolation } from '@n8n/api-types';
import { Service } from '@n8n/di';

export interface RestrictedNodeTypesProvider {
	getNodeTypeRestrictions(
		projectId: string | null,
		names: readonly string[],
	): Promise<ReadonlyMap<string, PolicyViolation>>;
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
	): Promise<ReadonlyMap<string, PolicyViolation>> {
		return (await this.provider?.getNodeTypeRestrictions(projectId, names)) ?? new Map();
	}
}
