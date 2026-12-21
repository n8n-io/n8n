import type { CustomFieldDefinitionResponse, CustomFieldValueResponse } from '@n8n/api-types';
import { Service } from '@n8n/di';

import { CustomFieldValuesProxyService } from '@/services/custom-field-values-proxy.service';

import type {
	CustomFieldResourceKind,
	CustomFieldUsage,
	PackageCustomFieldValues,
} from './custom-field.types';
import type { PackageCustomFieldRequirement } from '../../spec/requirements.schema';

export interface CustomFieldValuesExport {
	values: Map<string, PackageCustomFieldValues>;
	usages: CustomFieldUsage[];
}

const byLabelKey = (a: string, b: string) => {
	const [keyA, keyB] = [a.toLowerCase(), b.toLowerCase()];
	return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
};

/** Multi-select labels are sorted, so that the same value gives the same file on each instance. */
const toPackageValues = (value: CustomFieldValueResponse | undefined): string[] => {
	if (!value) return [];
	if (value.type === 'multi-select') return value.value.map(({ label }) => label).sort(byLabelKey);
	if (value.type === 'single-select') return [value.value.label];
	return value.value.email ? [value.value.email] : [];
};

/**
 * Writes custom field values into package files and their definitions into the requirements.
 * When the feature is off, it writes nothing.
 */
@Service()
export class CustomFieldExporter {
	constructor(private readonly proxy: CustomFieldValuesProxyService) {}

	/**
	 * The values of each resource by key. A key without a value gets `[]`, so that an import
	 * clears it. Each key gets a usage, so that the import can compare the definition types
	 * before it clears a value. `user` keys are in the result only when `includeUserValues` is true.
	 */
	async collect(
		kind: CustomFieldResourceKind,
		resourceIds: string[],
		includeUserValues: boolean,
	): Promise<CustomFieldValuesExport> {
		const result: CustomFieldValuesExport = { values: new Map(), usages: [] };
		const service = resourceIds.length > 0 ? await this.proxy.definitionsService() : null;
		if (!service) return result;

		const [definitions, valuesById] = await Promise.all([
			service.list(),
			this.proxy.read(kind, resourceIds),
		]);
		const exported = definitions.filter(
			({ appliesTo, type }) => appliesTo.includes(kind) && (includeUserValues || type !== 'user'),
		);
		if (exported.length === 0) return result;

		for (const id of resourceIds) {
			const current = valuesById?.get(id) ?? {};
			const values: PackageCustomFieldValues = {};
			for (const { key, type } of exported) {
				const resourceValues = toPackageValues(
					Object.hasOwn(current, key) ? current[key] : undefined,
				);
				values[key] = resourceValues;
				const labels = type === 'user' ? [] : resourceValues;
				result.usages.push({ key, labels, consumer: { kind, id } });
			}
			result.values.set(id, values);
		}
		return result;
	}

	/**
	 * One requirement for each key that a packaged resource has, also when its value is empty.
	 * `options` holds all options of the definition.
	 */
	async export(usages: CustomFieldUsage[]): Promise<PackageCustomFieldRequirement[]> {
		const service = usages.length > 0 ? await this.proxy.definitionsService() : null;
		if (!service) return [];

		const definitions = new Map<string, CustomFieldDefinitionResponse>(
			(await service.list()).map((definition) => [definition.key, definition]),
		);
		const requirements = new Map<string, PackageCustomFieldRequirement>();
		for (const { key, labels, consumer } of usages) {
			const definition = definitions.get(key);
			if (!definition) continue;
			let requirement = requirements.get(key);
			if (!requirement) {
				requirement = {
					key,
					label: definition.label,
					type: definition.type,
					required: definition.required,
					appliesTo: definition.appliesTo,
					options: definition.options.map(({ label }) => label),
					usedBy: [],
				};
				requirements.set(key, requirement);
			}
			for (const label of labels) {
				const labelKey = service.labelKey(label);
				if (!requirement.options.some((option) => service.labelKey(option) === labelKey)) {
					requirement.options.push(label);
				}
			}
			if (
				!requirement.usedBy.some(({ kind, id }) => kind === consumer.kind && id === consumer.id)
			) {
				requirement.usedBy.push(consumer);
			}
		}
		return [...requirements.values()].sort((a, b) => a.key.localeCompare(b.key));
	}
}
