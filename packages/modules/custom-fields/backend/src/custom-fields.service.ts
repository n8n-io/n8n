import './custom-fields-events';

import {
	CUSTOM_FIELD_LABEL_MAX_LENGTH,
	CUSTOM_FIELD_SELECT_TYPES,
	type CreateCustomFieldDefinitionDto,
	type CustomFieldDefinitionResponse,
	type CustomFieldOptionResponse,
	MAX_CUSTOM_FIELD_DEFINITIONS,
	type UpdateCustomFieldDefinitionDto,
} from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import {
	type CustomFieldDefinition,
	type CustomFieldOption,
	type CustomFieldResourceType,
	type CustomFieldType,
	isUniqueConstraintError,
	type OperationContext,
	TransactionRunner,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ConflictError, NotFoundError, UnexpectedError } from '@n8n/errors';

import type { CustomFieldUpdatedField } from './custom-fields-events';
import {
	type CustomFieldDefinitionChanges,
	CustomFieldDefinitionRepository,
} from './custom-field-definition.repository';
import { CustomFieldOptionRepository } from './custom-field-option.repository';

export type CustomFieldActor = { id: string };

function parseDefinitionId(id: string) {
	if (!/^[1-9]\d*$/.test(id) || Number(id) > 2_147_483_647) {
		throw new NotFoundError(`Could not find the custom field "${id}"`);
	}
	return Number(id);
}

const selectTypes: ReadonlySet<CustomFieldType> = new Set(CUSTOM_FIELD_SELECT_TYPES);

const isSelectType = (type: CustomFieldType) => selectTypes.has(type);

/**
 * Option labels are unique without regard to case. Lowercase can make a label
 * longer (`İ` becomes two characters), so the key must also fit in `labelKey`.
 */
function toLabelKey(label: string) {
	const labelKey = label.toLowerCase();
	if (labelKey.length > CUSTOM_FIELD_LABEL_MAX_LENGTH) {
		throw new BadRequestError(
			`The option "${label}" is too long. An option label must have a maximum of ${CUSTOM_FIELD_LABEL_MAX_LENGTH} characters in lowercase.`,
		);
	}
	return labelKey;
}

const sameResourceTypes = (a: CustomFieldResourceType[], b: CustomFieldResourceType[]) =>
	a.length === b.length && a.every((type) => b.includes(type));

function assertUniqueLabels(labels: string[]) {
	const seen = new Set<string>();
	for (const label of labels) {
		const labelKey = toLabelKey(label);
		if (seen.has(labelKey)) {
			throw new BadRequestError(
				`The option "${label}" occurs more than once. Option labels must be unique, without regard to case.`,
			);
		}
		seen.add(labelKey);
	}
}

function assertUniqueResourceTypes(appliesTo: CustomFieldResourceType[]) {
	if (new Set(appliesTo).size !== appliesTo.length) {
		throw new BadRequestError('Each resource type can occur only one time in "appliesTo"');
	}
}

function assertOptionsAllowed(type: CustomFieldType, options: unknown[] | undefined) {
	if (options && options.length > 0 && !isSelectType(type)) {
		throw new BadRequestError(`A custom field of type "${type}" cannot have options`);
	}
}

const toOptionResponse = ({
	id,
	label,
	position,
}: CustomFieldOption): CustomFieldOptionResponse => ({ id: String(id), label, position });

function toDefinitionResponse(definition: CustomFieldDefinition): CustomFieldDefinitionResponse {
	return {
		id: String(definition.id),
		key: definition.key,
		label: definition.label,
		type: definition.type,
		required: definition.required,
		appliesTo: definition.appliesTo,
		options: (definition.options ?? [])
			.toSorted((a, b) => a.position - b.position)
			.map(toOptionResponse),
		createdAt: definition.createdAt.toISOString(),
		updatedAt: definition.updatedAt.toISOString(),
	};
}

/** This service does no scope checks. Its callers must authorize the request. */
@Service()
export class CustomFieldsService {
	constructor(
		private readonly definitionRepository: CustomFieldDefinitionRepository,
		private readonly optionRepository: CustomFieldOptionRepository,
		private readonly transactionRunner: TransactionRunner,
		private readonly eventService: EventService,
	) {}

	/** The key that makes an option label unique without regard to case. */
	labelKey(label: string) {
		return toLabelKey(label);
	}

	async list(ctx: OperationContext = {}): Promise<CustomFieldDefinitionResponse[]> {
		const definitions = await this.definitionRepository.findAllWithOptions(ctx);
		return definitions.map(toDefinitionResponse);
	}

	async get(id: string, ctx: OperationContext = {}): Promise<CustomFieldDefinitionResponse> {
		const definition = await this.definitionRepository.findByIdWithOptions(
			parseDefinitionId(id),
			ctx,
		);
		if (!definition) throw new NotFoundError(`Could not find the custom field "${id}"`);
		return toDefinitionResponse(definition);
	}

	async create(
		actor: CustomFieldActor,
		{ key, label, type, required, appliesTo, options = [] }: CreateCustomFieldDefinitionDto,
		ctx: OperationContext,
	): Promise<CustomFieldDefinitionResponse> {
		assertUniqueResourceTypes(appliesTo);
		assertOptionsAllowed(type, options);
		assertUniqueLabels(options);

		const definition = await this.transactionRunner.run(ctx, async (txCtx) => {
			// Soft limit: no lock protects the count, so two creates at the same time
			// can go past the maximum.
			const count = await this.definitionRepository.countAll(txCtx);
			if (count >= MAX_CUSTOM_FIELD_DEFINITIONS) {
				throw new BadRequestError(
					`An instance can have a maximum of ${MAX_CUSTOM_FIELD_DEFINITIONS} custom fields. Delete a custom field before you create a new one.`,
				);
			}

			if (await this.definitionRepository.existsByKey(key, txCtx)) {
				throw new ConflictError(`A custom field with the key "${key}" already exists`);
			}

			// A create at the same time can insert the same key after the check above.
			const created = await this.definitionRepository
				.insertRow({ key, label, type, required, appliesTo }, txCtx)
				.catch((error: unknown) => {
					if (isUniqueConstraintError(error)) {
						throw new ConflictError(`A custom field with the key "${key}" already exists`);
					}
					throw error;
				});
			await this.optionRepository.insertRows(
				options.map((optionLabel, position) => ({
					definitionId: created.id,
					label: optionLabel,
					labelKey: toLabelKey(optionLabel),
					position,
				})),
				txCtx,
			);
			return created;
		});

		this.eventService.emit('custom-field-created', {
			userId: actor.id,
			definitionId: String(definition.id),
			type,
			appliesTo,
			required,
			optionCount: options.length,
		});

		return await this.get(String(definition.id), ctx);
	}

	async update(
		actor: CustomFieldActor,
		id: string,
		dto: UpdateCustomFieldDefinitionDto,
		ctx: OperationContext,
	): Promise<CustomFieldDefinitionResponse> {
		if (dto.appliesTo) assertUniqueResourceTypes(dto.appliesTo);

		const result = await this.transactionRunner.run(ctx, async (txCtx) => {
			const definition = await this.definitionRepository.findByIdWithOptions(
				parseDefinitionId(id),
				txCtx,
			);
			if (!definition) throw new NotFoundError(`Could not find the custom field "${id}"`);

			if (dto.key !== undefined && dto.key !== definition.key) {
				throw new BadRequestError('The key of a custom field cannot change');
			}
			if (dto.type !== undefined && dto.type !== definition.type) {
				throw new BadRequestError('The type of a custom field cannot change');
			}
			assertOptionsAllowed(definition.type, dto.options);

			const changes: CustomFieldDefinitionChanges = {};
			const changedFields: CustomFieldUpdatedField[] = [];
			if (dto.label !== undefined && dto.label !== definition.label) {
				changes.label = dto.label;
				changedFields.push('label');
			}
			if (dto.required !== undefined && dto.required !== definition.required) {
				changes.required = dto.required;
				changedFields.push('required');
			}
			if (dto.appliesTo !== undefined && !sameResourceTypes(dto.appliesTo, definition.appliesTo)) {
				changes.appliesTo = dto.appliesTo;
				changedFields.push('applies_to');
			}

			// An update at the same time can add the same option label after the check.
			const { optionsAdded, optionsRenamed } = await this.applyOptionChanges(
				definition,
				dto.options ?? [],
				txCtx,
			).catch((error: unknown) => {
				if (isUniqueConstraintError(error)) {
					throw new ConflictError(
						'Another change added an option with the same label. Reload the custom field and try again.',
					);
				}
				throw error;
			});
			if (optionsAdded + optionsRenamed > 0) changedFields.push('options');

			if (changedFields.length === 0) return null;

			await this.definitionRepository.updateById(definition.id, changes, txCtx);
			return {
				changedFields,
				optionsAdded,
				optionsRenamed,
				definition: { ...definition, ...changes },
				optionCount: definition.options.length + optionsAdded,
			};
		});

		if (result) {
			const { definition, changedFields, optionsAdded, optionsRenamed, optionCount } = result;
			this.eventService.emit('custom-field-updated', {
				userId: actor.id,
				definitionId: id,
				type: definition.type,
				appliesTo: definition.appliesTo,
				required: definition.required,
				optionCount,
				changedFields,
				optionsAdded,
				optionsRenamed,
				optionsDeleted: 0,
			});
		}

		return await this.get(id, ctx);
	}

	async delete(actor: CustomFieldActor, id: string, ctx: OperationContext): Promise<void> {
		const definition = await this.transactionRunner.run(ctx, async (txCtx) => {
			const found = await this.definitionRepository.findByIdWithOptions(
				parseDefinitionId(id),
				txCtx,
			);
			if (!found) throw new NotFoundError(`Could not find the custom field "${id}"`);
			await this.definitionRepository.deleteById(found.id, txCtx);
			return found;
		});

		this.eventService.emit('custom-field-deleted', {
			userId: actor.id,
			definitionId: id,
			type: definition.type,
			appliesTo: definition.appliesTo,
			required: definition.required,
			optionCount: definition.options.length,
		});
	}

	async deleteOption(
		actor: CustomFieldActor,
		id: string,
		optionId: string,
		ctx: OperationContext,
	): Promise<CustomFieldDefinitionResponse> {
		const definition = await this.transactionRunner.run(ctx, async (txCtx) => {
			const found = await this.definitionRepository.findByIdWithOptions(
				parseDefinitionId(id),
				txCtx,
			);
			if (!found) throw new NotFoundError(`Could not find the custom field "${id}"`);
			if (!found.options.some((option) => String(option.id) === optionId)) {
				throw new NotFoundError(
					`Could not find the option "${optionId}" in the custom field "${id}"`,
				);
			}
			await this.optionRepository.deleteById(Number(optionId), txCtx);
			await this.definitionRepository.updateById(found.id, {}, txCtx);
			return found;
		});

		this.eventService.emit('custom-field-updated', {
			userId: actor.id,
			definitionId: id,
			type: definition.type,
			appliesTo: definition.appliesTo,
			required: definition.required,
			optionCount: definition.options.length - 1,
			changedFields: ['options'],
			optionsAdded: 0,
			optionsRenamed: 0,
			optionsDeleted: 1,
		});

		return await this.get(id, ctx);
	}

	/**
	 * Returns the options with the given labels, without regard to case, and
	 * creates the missing ones. Pass the `ctx` of the value write, so that the
	 * new options are in the same transaction.
	 */
	async findOrCreateOptions(
		definitionId: number,
		labels: string[],
		ctx: OperationContext,
	): Promise<CustomFieldOption[]> {
		const labelByKey = new Map<string, string>();
		for (const rawLabel of labels) {
			const label = rawLabel.trim();
			if (label.length === 0 || label.length > CUSTOM_FIELD_LABEL_MAX_LENGTH) {
				throw new BadRequestError(
					`An option label must have 1 to ${CUSTOM_FIELD_LABEL_MAX_LENGTH} characters`,
				);
			}
			const labelKey = toLabelKey(label);
			if (!labelByKey.has(labelKey)) labelByKey.set(labelKey, label);
		}
		if (labelByKey.size === 0) return [];

		const labelKeys = [...labelByKey.keys()];

		const options = await this.transactionRunner.run(ctx, async (txCtx) => {
			const definition = await this.definitionRepository.findById(definitionId, txCtx);
			if (!definition) {
				throw new NotFoundError(`Could not find the custom field "${definitionId}"`);
			}
			assertOptionsAllowed(definition.type, labels);

			const existing = await this.optionRepository.findByDefinitionIdAndLabelKeys(
				definitionId,
				labelKeys,
				txCtx,
			);
			const existingKeys = new Set(existing.map((option) => option.labelKey));
			const missingKeys = labelKeys.filter((labelKey) => !existingKeys.has(labelKey));
			if (missingKeys.length === 0) return existing;

			const maxPosition = await this.optionRepository.findMaxPosition(definitionId, txCtx);
			await this.optionRepository.insertRowsIfAbsent(
				missingKeys.map((labelKey, index) => ({
					definitionId,
					label: labelByKey.get(labelKey) ?? labelKey,
					labelKey,
					position: maxPosition + 1 + index,
				})),
				txCtx,
			);

			const found = await this.optionRepository.findByDefinitionIdAndLabelKeys(
				definitionId,
				labelKeys,
				txCtx,
			);
			if (found.length !== labelKeys.length) {
				throw new UnexpectedError('Could not create the options of the custom field', {
					extra: { definitionId },
				});
			}
			return found;
		});

		const optionByKey = new Map(options.map((option) => [option.labelKey, option]));
		return labelKeys.map((labelKey) => {
			const option = optionByKey.get(labelKey);
			if (!option) throw new UnexpectedError('An option of the custom field is missing');
			return option;
		});
	}

	private async applyOptionChanges(
		definition: CustomFieldDefinition,
		requested: NonNullable<UpdateCustomFieldDefinitionDto['options']>,
		ctx: OperationContext,
	): Promise<{ optionsAdded: number; optionsRenamed: number }> {
		if (requested.length === 0) return { optionsAdded: 0, optionsRenamed: 0 };

		const currentById = new Map(definition.options.map((option) => [option.id, option]));
		const renames = new Map<number, string>();
		const seenIds = new Set<string>();
		const additions: string[] = [];

		for (const { id, label } of requested) {
			if (id === undefined) {
				additions.push(label);
				continue;
			}
			const current = currentById.get(Number(id));
			if (!current || String(current.id) !== id) {
				throw new BadRequestError(
					`The option "${id}" is not an option of the custom field "${definition.id}"`,
				);
			}
			if (seenIds.has(id)) {
				throw new BadRequestError(`The option "${id}" occurs more than once`);
			}
			seenIds.add(id);
			if (current.label !== label) renames.set(current.id, label);
		}

		assertUniqueLabels([
			...definition.options.map((option) => renames.get(option.id) ?? option.label),
			...additions,
		]);

		// Move the renamed options to temporary keys first, so that two options
		// can swap labels without a conflict on the unique index. A temporary key
		// starts with an uppercase letter, so it never equals a lowercase label key.
		if (renames.size > 1) {
			for (const optionId of renames.keys()) {
				const current = currentById.get(optionId);
				if (!current) continue;
				await this.optionRepository.updateLabel(
					optionId,
					{ label: current.label, labelKey: `RENAME#${optionId}` },
					ctx,
				);
			}
		}
		for (const [optionId, label] of renames) {
			await this.optionRepository.updateLabel(
				optionId,
				{ label, labelKey: toLabelKey(label) },
				ctx,
			);
		}

		if (additions.length > 0) {
			const maxPosition = await this.optionRepository.findMaxPosition(definition.id, ctx);
			await this.optionRepository.insertRows(
				additions.map((label, index) => ({
					definitionId: definition.id,
					label,
					labelKey: toLabelKey(label),
					position: maxPosition + 1 + index,
				})),
				ctx,
			);
		}

		return { optionsAdded: additions.length, optionsRenamed: renames.size };
	}
}
