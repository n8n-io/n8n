import type { CustomFieldValuesInput, CustomFieldValuesResponse } from '@n8n/api-types';
import { isEnvFeatureEnabled, ModuleRegistry } from '@n8n/backend-common';
import type { CustomFieldResourceType, OperationContext } from '@n8n/db';
import { Container, Service } from '@n8n/di';

/**
 * Reads and writes the custom field values of workflows and agents through the custom
 * fields module. When the module is not active or its feature flag is off, reads add
 * nothing and writes do nothing.
 */
@Service()
export class CustomFieldValuesProxyService {
	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	/** Whether the module is active and its feature flag is on. */
	isEnabled() {
		return (
			this.moduleRegistry.isActive('custom-fields') &&
			isEnvFeatureEnabled('N8N_ENV_FEAT_CUSTOM_FIELDS')
		);
	}

	private async valuesService() {
		if (!this.isEnabled()) return null;
		const { CustomFieldValuesService } = await import('@n8n/backend-module-custom-fields');
		return Container.get(CustomFieldValuesService);
	}

	/** The service of the custom field definitions, or `null` when the feature is off. */
	async definitionsService() {
		if (!this.isEnabled()) return null;
		const { CustomFieldsService } = await import('@n8n/backend-module-custom-fields');
		return Container.get(CustomFieldsService);
	}

	/** Adds `customFields` to each item, with one batched read for all of them. */
	async addTo<T extends { id: string }>(
		resource: CustomFieldResourceType,
		items: T[],
	): Promise<Array<T & { customFields?: CustomFieldValuesResponse }>> {
		if (items.length === 0) return items;
		const values = await this.read(
			resource,
			items.map((item) => item.id),
		);
		if (!values) return items;
		return items.map((item) => ({ ...item, customFields: values.get(item.id) ?? {} }));
	}

	async addToOne<T extends { id: string }>(
		resource: CustomFieldResourceType,
		item: T,
	): Promise<T & { customFields?: CustomFieldValuesResponse }> {
		const values = await this.read(resource, [item.id]);
		if (!values) return item;
		return { ...item, customFields: values.get(item.id) ?? {} };
	}

	/** The values of each resource, or `null` when the feature is off. */
	async read(resource: CustomFieldResourceType, resourceIds: string[]) {
		const service = await this.valuesService();
		return service ? await service.getFor(resource, resourceIds) : null;
	}

	/** The user ids by lowercase email. Empty when the feature is off. */
	async findUserIdsByEmail(emails: string[], ctx?: OperationContext) {
		const service = emails.length > 0 ? await this.valuesService() : null;
		return service ? await service.findUserIdsByEmail(emails, ctx) : new Map<string, string>();
	}

	async listFilter<F extends { customFields?: unknown }>(filter: F | undefined) {
		if (filter?.customFields === undefined || (await this.valuesService())) return filter;
		const { customFields: _, ...rest } = filter;
		return rest as F;
	}

	/** Pass the `ctx` of the resource write, so that both writes are in one transaction. */
	async write(
		resource: CustomFieldResourceType,
		resourceId: string,
		customFields: CustomFieldValuesInput,
		ctx: OperationContext,
		options?: { isNew?: boolean; fromImport?: boolean },
	) {
		const service = await this.valuesService();
		await service?.setFor(resource, resourceId, customFields, ctx, options);
	}
}
