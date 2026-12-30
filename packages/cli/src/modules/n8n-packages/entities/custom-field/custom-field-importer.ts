import {
	CUSTOM_FIELD_LABEL_MAX_LENGTH,
	type CustomFieldDefinitionResponse,
	MAX_CUSTOM_FIELD_DEFINITIONS,
} from '@n8n/api-types';
import { Service } from '@n8n/di';
import { hasGlobalScope } from '@n8n/permissions';

import { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';

import type {
	CustomFieldDropReason,
	CustomFieldImportPlan,
	CustomFieldValueSource,
	CustomFieldValueWrite,
	ImportCustomFieldSummary,
} from './custom-field.types';
import type { ImportContext } from '../../n8n-packages.types';
import type { PackageCustomFieldRequirement } from '../../spec/requirements.schema';
import type { PersistedAgentOutcome } from '../agent/agent-import.types';
import type { PersistedWorkflowOutcome } from '../workflow/workflow-import.types';

type Definition = Pick<CustomFieldDefinitionResponse, 'type' | 'appliesTo'>;

const sourceKey = (kind: string, sourceId: string) => `${kind}:${sourceId}`;

/** Returns the trimmed label, or `undefined` when the option row cannot hold it. */
const toOptionLabel = (rawLabel: string, labelKey: (label: string) => string) => {
	const label = rawLabel.trim();
	if (label.length === 0 || label.length > CUSTOM_FIELD_LABEL_MAX_LENGTH) return undefined;
	try {
		labelKey(label);
		return label;
	} catch {
		return undefined;
	}
};

export const emptyCustomFieldPlan = (enabled = false): CustomFieldImportPlan => ({
	enabled,
	creations: [],
	options: new Map(),
	writes: [],
	dropped: [],
});

export function toCustomFieldSummary(
	plans: Array<CustomFieldImportPlan | undefined>,
): ImportCustomFieldSummary | undefined {
	const enabled = plans.filter((plan): plan is CustomFieldImportPlan => !!plan?.enabled);
	if (enabled.length === 0) return undefined;
	return {
		created: [...new Set(enabled.flatMap(({ creations }) => creations.map(({ key }) => key)))],
		dropped: enabled.flatMap(({ dropped }) => dropped),
	};
}

/**
 * Matches custom field values by definition key, option label and user email. The import
 * never blocks on a value: it drops the value and lists it.
 */
@Service()
export class CustomFieldImporter {
	constructor(private readonly proxy: CustomFieldValuesProxyService) {}

	/**
	 * Plans the values of the resources that the import writes. Give only non-skipped resources.
	 * `reservedKeys` holds the keys to create. Share it between the plans of one package, so that
	 * all plans together stay within the definition limit.
	 */
	async plan(
		context: Pick<ImportContext, 'user' | 'ctx'> & { apiKeyScopes?: string[] },
		requirements: PackageCustomFieldRequirement[] | undefined,
		sources: CustomFieldValueSource[],
		reservedKeys = new Set<string>(),
	): Promise<CustomFieldImportPlan> {
		const service = await this.proxy.definitionsService();
		if (!service) return emptyCustomFieldPlan();
		const plan = emptyCustomFieldPlan(true);
		const withValues = sources.filter(({ customFields }) => customFields);
		if (withValues.length === 0) return plan;

		const definitions = new Map<string, Definition>(
			(await service.list(context.ctx)).map((definition) => [definition.key, definition]),
		);
		const requirementByKey = new Map((requirements ?? []).map((field) => [field.key, field]));
		// A missing scope does not block the import. The import drops the values of the missing definitions.
		const canCreate =
			hasGlobalScope(context.user, 'customField:create') &&
			(context.apiKeyScopes?.includes('customField:create') ?? true);
		const overLimit = new Set<string>();
		const typeOf = (key: string) => (definitions.get(key) ?? requirementByKey.get(key))?.type;

		const emails = withValues.flatMap(({ customFields = {} }) =>
			Object.entries(customFields).flatMap(([key, values]) =>
				typeOf(key) === 'user' ? values : [],
			),
		);
		const userIds = await this.proxy.findUserIdsByEmail(emails, context.ctx);

		for (const { kind, sourceId, customFields = {} } of withValues) {
			for (const [key, values] of Object.entries(customFields)) {
				const drop = (reason: CustomFieldDropReason, listEmpty = false) => {
					if (values.length > 0 || listEmpty)
						plan.dropped.push({ kind, sourceId, key, values, reason });
				};
				const target = definitions.get(key);
				const requirement = requirementByKey.get(key);
				if (!target && values.length === 0) continue;
				const definition = target ?? (canCreate ? requirement : undefined);
				if (!definition) {
					drop('missing-definition');
					continue;
				}
				// A clear has no values to check, so it needs a source type that is equal to the target type.
				if (requirement ? requirement.type !== definition.type : values.length === 0) {
					drop('type-mismatch', true);
					continue;
				}
				if (!definition.appliesTo.includes(kind)) {
					drop('not-applicable');
					continue;
				}
				if (definition.type !== 'multi-select' && values.length > 1) {
					drop('type-mismatch');
					continue;
				}
				if (!target && requirement && !plan.creations.includes(requirement)) {
					if (
						!reservedKeys.has(key) &&
						definitions.size + reservedKeys.size >= MAX_CUSTOM_FIELD_DEFINITIONS
					) {
						overLimit.add(key);
					} else {
						reservedKeys.add(key);
						plan.creations.push(requirement);
						// The preset options come first. The labels of the values follow.
						if (requirement.options.length > 0) plan.options.set(key, [...requirement.options]);
					}
				}
				if (overLimit.has(key)) {
					drop('definition-limit');
					continue;
				}

				const write = { kind, sourceId, key, values };
				if (values.length === 0) {
					plan.writes.push({ ...write, input: null });
				} else if (definition.type === 'user') {
					const userId = userIds.get(values[0].toLowerCase());
					if (userId) plan.writes.push({ ...write, input: { id: userId } });
					else drop('unknown-user');
				} else {
					const labels = values.map((label) => toOptionLabel(label, (l) => service.labelKey(l)));
					const invalid = values.filter((_, index) => labels[index] === undefined);
					const valid = labels.filter((label): label is string => label !== undefined);
					if (invalid.length > 0) {
						plan.dropped.push({ kind, sourceId, key, values: invalid, reason: 'invalid-label' });
					}
					if (valid.length === 0) continue;
					plan.options.set(key, [...(plan.options.get(key) ?? []), ...valid]);
					const refs = valid.map((label) => ({ label }));
					plan.writes.push({
						...write,
						input: definition.type === 'multi-select' ? refs : refs[0],
					});
				}
			}
		}
		return plan;
	}

	/** Creates the missing definitions and options. Call it before the resources are written. */
	async apply(context: Pick<ImportContext, 'user' | 'ctx'>, plan: CustomFieldImportPlan) {
		const service = plan.enabled ? await this.proxy.definitionsService() : null;
		if (!service || (plan.creations.length === 0 && plan.options.size === 0)) return;
		const ctx = context.ctx ?? {};

		const definitions = new Map(
			(await service.list(ctx)).map((definition) => [definition.key, definition]),
		);
		// Another scope of the same package can create the definition first.
		for (const { key, label, type, required, appliesTo } of plan.creations) {
			if (definitions.has(key)) continue;
			const actor = { id: context.user.id };
			definitions.set(
				key,
				await service.create(actor, { key, label, type, required, appliesTo, options: [] }, ctx),
			);
		}
		for (const [key, labels] of plan.options) {
			const definition = definitions.get(key);
			if (definition) await service.findOrCreateOptions(Number(definition.id), labels, ctx);
		}
	}

	/** Writes the values to the created and updated resources. Omitted keys stay unchanged. */
	async writeValues(
		context: Pick<ImportContext, 'ctx'>,
		plan: CustomFieldImportPlan | undefined,
		outcomes: Array<PersistedWorkflowOutcome | PersistedAgentOutcome>,
	) {
		if (!plan?.enabled || plan.writes.length === 0) return;
		const targets = new Map<string, { id: string; isNew: boolean }>();
		for (const outcome of outcomes) {
			if (outcome.status === 'skipped') continue;
			const [kind, sourceId, id] =
				'workflow' in outcome
					? ['workflow', outcome.sourceWorkflowId, outcome.workflow.id]
					: ['agent', outcome.sourceAgentId, outcome.agent.id];
			targets.set(sourceKey(kind, sourceId), { id, isNew: outcome.status === 'created' });
		}

		const inputs = new Map<string, Record<string, CustomFieldValueWrite['input']>>();
		for (const { kind, sourceId, key, input } of plan.writes) {
			const consumer = sourceKey(kind, sourceId);
			inputs.set(consumer, { ...inputs.get(consumer), [key]: input });
		}
		for (const { kind, sourceId } of plan.writes) {
			const consumer = sourceKey(kind, sourceId);
			const target = targets.get(consumer);
			const input = inputs.get(consumer);
			if (!target || !input) continue;
			inputs.delete(consumer);
			await this.proxy.write(kind, target.id, input, context.ctx ?? {}, {
				isNew: target.isNew,
				fromImport: true,
			});
		}
	}
}
