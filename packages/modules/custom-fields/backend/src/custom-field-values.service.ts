import type {
	CustomFieldOptionValue,
	CustomFieldValueRef,
	CustomFieldValuesInput,
	CustomFieldValuesResponse,
} from '@n8n/api-types';
import {
	type CustomFieldDefinition,
	type CustomFieldResourceType,
	isForeignKeyConstraintError,
	isUniqueConstraintError,
	type OperationContext,
	type Person,
	TransactionRunner,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ConflictError } from '@n8n/errors';

import { CustomFieldDefinitionRepository } from './custom-field-definition.repository';
import { CustomFieldsService } from './custom-fields.service';
import {
	CustomFieldValueRepository,
	type CustomFieldValueRow,
} from './custom-field-value.repository';

/** Keeps the IN lists of the batched read below the parameter limit of SQLite. */
const READ_BATCH_SIZE = 500;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const toUserValue = ({ id, firstName, lastName, email }: Person) => ({
	id,
	name: [firstName, lastName].filter(Boolean).join(' '),
	email,
});

/**
 * Reads and writes the custom field values of workflows and agents. This service does
 * no scope checks. Its callers must authorize the request on the workflow or agent.
 */
@Service()
export class CustomFieldValuesService {
	constructor(
		private readonly definitionRepository: CustomFieldDefinitionRepository,
		private readonly valueRepository: CustomFieldValueRepository,
		private readonly customFieldsService: CustomFieldsService,
		private readonly transactionRunner: TransactionRunner,
	) {}

	/** Returns the values of each workflow or agent, with a constant number of queries. */
	async getFor(
		resource: CustomFieldResourceType,
		resourceIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, CustomFieldValuesResponse>> {
		const result = new Map<string, CustomFieldValuesResponse>(resourceIds.map((id) => [id, {}]));
		const rows: CustomFieldValueRow[] = [];
		for (let i = 0; i < resourceIds.length; i += READ_BATCH_SIZE) {
			const batch = resourceIds.slice(i, i + READ_BATCH_SIZE);
			rows.push(...(await this.valueRepository.findByResourceIds(resource, batch, ctx)));
		}

		const userIds = [...new Set(rows.flatMap((row) => (row.userId ? [row.userId] : [])))];
		const people = await this.valueRepository.findPeople(userIds, ctx);
		const personById = new Map(people.map((person) => [person.id, person]));

		rows.sort((a, b) => (a.option?.position ?? 0) - (b.option?.position ?? 0));
		for (const { resourceId, definition, option, userId } of rows) {
			const values = result.get(resourceId);
			if (!values || !definition.appliesTo.includes(resource)) continue;
			const person = userId ? personById.get(userId) : undefined;
			const optionValue: CustomFieldOptionValue | undefined = option
				? { id: String(option.id), label: option.label }
				: undefined;

			if (definition.type === 'multi-select' && optionValue) {
				const entry = values[definition.key];
				if (entry?.type === 'multi-select') entry.value.push(optionValue);
				else values[definition.key] = { type: 'multi-select', value: [optionValue] };
			} else if (definition.type === 'single-select' && optionValue) {
				values[definition.key] = { type: 'single-select', value: optionValue };
			} else if (definition.type === 'user' && person) {
				values[definition.key] = { type: 'user', value: toUserValue(person) };
			}
		}
		return result;
	}

	/**
	 * Applies a partial map of values to a workflow or agent. Keys that are not in the map
	 * stay unchanged. Pass the `ctx` of the resource write, so that both writes are in one
	 * transaction. Rejects a write that clears a required custom field.
	 *
	 * A disabled user is accepted when the user is already the stored value, or when
	 * `isNew` is true. A duplicate sends the values of its source through create, and
	 * create has no link to the source.
	 *
	 * `fromImport` skips the required check and accepts a disabled user, so that a package
	 * import always finishes.
	 */
	async setFor(
		resource: CustomFieldResourceType,
		resourceId: string,
		input: CustomFieldValuesInput,
		ctx: OperationContext,
		{ isNew = false, fromImport = false }: { isNew?: boolean; fromImport?: boolean } = {},
	): Promise<void> {
		const keys = Object.keys(input);
		if (keys.length === 0) return;

		await this.transactionRunner
			.run(ctx, async (txCtx) => {
				const definitions = await this.definitionRepository.findByKeysWithOptions(keys, txCtx);
				const definitionByKey = new Map(
					definitions.map((definition) => [definition.key, definition]),
				);

				for (const [key, value] of Object.entries(input)) {
					const definition = definitionByKey.get(key);
					if (!definition?.appliesTo.includes(resource)) {
						throw new BadRequestError(`The custom field "${key}" does not exist for ${resource}s`);
					}
					await this.setValue(
						resource,
						resourceId,
						definition,
						value,
						{ isNew, fromImport },
						txCtx,
					);
				}
			})
			.catch((error: unknown) => {
				if (isForeignKeyConstraintError(error)) {
					throw new BadRequestError(
						'An option or a user of a custom field was deleted during the request. Reload and try again.',
					);
				}
				if (isUniqueConstraintError(error)) {
					throw new ConflictError(
						'Another change set the same custom field value. Reload and try again.',
					);
				}
				throw error;
			});
	}

	/** The user ids by lowercase email. Emails without a person are not in the map. */
	async findUserIdsByEmail(emails: string[], ctx: OperationContext = {}) {
		const people = await this.valueRepository.findPeopleByEmails(emails, ctx);
		return new Map(people.map((person) => [person.email.toLowerCase(), person.id]));
	}

	private async setValue(
		resource: CustomFieldResourceType,
		resourceId: string,
		definition: CustomFieldDefinition,
		value: CustomFieldValuesInput[string],
		{ isNew, fromImport }: { isNew: boolean; fromImport: boolean },
		ctx: OperationContext,
	) {
		const { id: definitionId, key, type } = definition;
		const refs = value === null ? [] : Array.isArray(value) ? value : [value];

		if (refs.length === 0) {
			if (definition.required && !fromImport) {
				throw new BadRequestError(`The custom field "${key}" is required and cannot be empty`);
			}
			await this.valueRepository.deleteValues(resource, resourceId, definitionId, ctx);
			return;
		}

		if ((type === 'multi-select') !== Array.isArray(value)) {
			throw new BadRequestError(
				type === 'multi-select'
					? `The custom field "${key}" takes an array of options`
					: `The custom field "${key}" takes one value, not an array`,
			);
		}

		if (type === 'user') {
			const acceptAll = isNew || fromImport;
			const storedUserId = acceptAll
				? undefined
				: await this.valueRepository.findUserId(resource, resourceId, definitionId, ctx);
			const userId = await this.resolveUserId(key, refs[0], ctx, (id) =>
				acceptAll ? true : id === storedUserId,
			);
			await this.valueRepository.upsertSingleValue(
				resource,
				resourceId,
				definitionId,
				{ userId },
				ctx,
			);
			return;
		}

		const optionIds = await this.resolveOptionIds(definition, refs, ctx);
		if (type === 'single-select') {
			await this.valueRepository.upsertSingleValue(
				resource,
				resourceId,
				definitionId,
				{ optionId: optionIds[0] },
				ctx,
			);
		} else {
			await this.valueRepository.replaceMultiValues(
				resource,
				resourceId,
				definitionId,
				optionIds,
				ctx,
			);
		}
	}

	/** Creates the options of the given labels when they do not exist. */
	private async resolveOptionIds(
		definition: CustomFieldDefinition,
		refs: CustomFieldValueRef[],
		ctx: OperationContext,
	): Promise<number[]> {
		const optionIds = new Set<number>();
		const labels: string[] = [];
		for (const ref of refs) {
			if ('label' in ref) {
				labels.push(ref.label);
			} else if (definition.options.some((option) => String(option.id) === ref.id)) {
				optionIds.add(Number(ref.id));
			} else {
				throw new BadRequestError(
					`The option "${ref.id}" is not an option of the custom field "${definition.key}"`,
				);
			}
		}
		const created = await this.customFieldsService.findOrCreateOptions(definition.id, labels, ctx);
		for (const option of created) optionIds.add(option.id);
		return [...optionIds];
	}

	private async resolveUserId(
		key: string,
		ref: CustomFieldValueRef,
		ctx: OperationContext,
		acceptDisabled: (userId: string) => boolean,
	) {
		const userId = 'id' in ref ? ref.id : undefined;
		const [person] =
			userId && UUID_REGEX.test(userId) ? await this.valueRepository.findPeople([userId], ctx) : [];
		if (!person || (person.disabled && !acceptDisabled(person.id))) {
			throw new BadRequestError(`The custom field "${key}" takes the id of an active member`);
		}
		return person.id;
	}
}
