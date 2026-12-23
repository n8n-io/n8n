import type { PolicyViolation } from '@n8n/api-types';
import { Service } from '@n8n/di';

import type { RestrictedNodeTypesProvider } from '@n8n/backend-services';

import { NODE_TYPES_KIND } from './constants';
import { SaveTypeRestrictions } from './save-type-restrictions';
import { NODE_TYPE_CHECK_ID, NODE_TYPE_SUBJECT } from './type-violation';

@Service()
export class NodeTypePolicyRestrictedTypesProvider implements RestrictedNodeTypesProvider {
	constructor(private readonly saveTypeRestrictions: SaveTypeRestrictions) {}

	async getNodeTypeRestrictions(
		projectId: string | null,
		names: readonly string[],
	): Promise<ReadonlyMap<string, PolicyViolation>> {
		return await this.saveTypeRestrictions.read(
			NODE_TYPES_KIND,
			NODE_TYPE_CHECK_ID,
			NODE_TYPE_SUBJECT,
			projectId,
			names,
		);
	}
}
