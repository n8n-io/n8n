import type { CustomFieldValuesInput, CustomFieldValuesResponse } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import type { OperationContext } from '@n8n/db';
import { Container, Service } from '@n8n/di';

type CustomFieldResource = 'workflow' | 'agent';

/**
 * Reads and writes the custom field values of workflows and agents through the custom
 * fields module. When the module is not active or its feature flag is off, reads add
 * nothing and writes do nothing.
 */
@Service()
export class CustomFieldValuesProxyService {
	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	private async valuesService() {
		if (!this.moduleRegistry.isActive('custom-fields')) return null;
		const { CustomFieldValuesService, isCustomFieldsFeatureEnabled } = await import(
			'@n8n/backend-module-custom-fields'
		);
		return isCustomFieldsFeatureEnabled() ? Container.get(CustomFieldValuesService) : null;
	}

	/** Adds `customFields` to each item, with one batched read for all of them. */
	async addTo<T extends { id: string }>(
		resource: CustomFieldResource,
		items: T[],
	): Promise<Array<T & { customFields?: CustomFieldValuesResponse }>> {
		const service = items.length > 0 ? await this.valuesService() : null;
		if (!service) return items;
		const values = await service.getFor(
			resource,
			items.map((item) => item.id),
		);
		return items.map((item) => ({ ...item, customFields: values.get(item.id) ?? {} }));
	}

	/** Removes the `customFields` list filter when the values are hidden, so that the list ignores it. */
	async listFilter<F extends { customFields?: unknown }>(filter: F | undefined) {
		if (filter?.customFields === undefined || (await this.valuesService())) return filter;
		const { customFields: _, ...rest } = filter;
		return rest as F;
	}

	/** Pass the `ctx` of the resource write, so that both writes are in one transaction. */
	async write(
		resource: CustomFieldResource,
		resourceId: string,
		customFields: CustomFieldValuesInput,
		ctx: OperationContext,
		options?: { isNew?: boolean },
	) {
		const service = await this.valuesService();
		await service?.setFor(resource, resourceId, customFields, ctx, options);
	}
}
