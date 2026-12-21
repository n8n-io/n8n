import type { CustomFieldValuesInput, CustomFieldValuesResponse } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import type { OperationContext } from '@n8n/db';
import { Container, Service } from '@n8n/di';

/**
 * Reads and writes the custom field values of workflows through the custom fields module.
 * When the module is not active or its feature flag is off, reads add nothing and writes do nothing.
 */
@Service()
export class WorkflowCustomFieldsService {
	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	private async valuesService() {
		if (!this.moduleRegistry.isActive('custom-fields')) return null;
		const { CustomFieldValuesService, isCustomFieldsFeatureEnabled } = await import(
			'@n8n/backend-module-custom-fields'
		);
		return isCustomFieldsFeatureEnabled() ? Container.get(CustomFieldValuesService) : null;
	}

	/** Adds `customFields` to each workflow, with one batched read for all of them. */
	async addTo<T extends { id: string }>(
		workflows: T[],
	): Promise<Array<T & { customFields?: CustomFieldValuesResponse }>> {
		const service = workflows.length > 0 ? await this.valuesService() : null;
		if (!service) return workflows;
		const values = await service.getForWorkflows(workflows.map((workflow) => workflow.id));
		return workflows.map((workflow) => ({
			...workflow,
			customFields: values.get(workflow.id) ?? {},
		}));
	}

	/** Pass the `ctx` of the workflow write, so that both writes are in one transaction. */
	async write(
		workflowId: string,
		customFields: CustomFieldValuesInput,
		ctx: OperationContext,
		options?: { isNewWorkflow?: boolean },
	) {
		const service = await this.valuesService();
		await service?.setForWorkflow(workflowId, customFields, ctx, options);
	}
}
