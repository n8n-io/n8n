import type {
	CustomFieldOptionValue,
	CustomFieldValueRef,
	CustomFieldValuesInput,
	CustomFieldValuesResponse,
} from '@n8n/api-types';
import {
	type CustomFieldDefinition,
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
import { WorkflowCustomFieldValueRepository } from './workflow-custom-field-value.repository';

/** Keeps the IN lists of the batched read below the parameter limit of SQLite. */
const READ_BATCH_SIZE = 500;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const appliesToWorkflows = (definition: CustomFieldDefinition) =>
	definition.appliesTo.includes('workflow');

const toUserValue = ({ id, firstName, lastName, email }: Person) => ({
	id,
	name: [firstName, lastName].filter(Boolean).join(' '),
	email,
});

/**
 * Reads and writes the custom field values of workflows. This service does no scope
 * checks. Its callers must authorize the request on the workflow.
 */
@Service()
export class CustomFieldValuesService {
	constructor(
		private readonly definitionRepository: CustomFieldDefinitionRepository,
		private readonly valueRepository: WorkflowCustomFieldValueRepository,
		private readonly customFieldsService: CustomFieldsService,
		private readonly transactionRunner: TransactionRunner,
	) {}

	/** Returns the values of each workflow, with a constant number of queries. */
	async getForWorkflows(
		workflowIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, CustomFieldValuesResponse>> {
		const result = new Map<string, CustomFieldValuesResponse>(workflowIds.map((id) => [id, {}]));
		const rows = [];
		for (let i = 0; i < workflowIds.length; i += READ_BATCH_SIZE) {
			const batch = workflowIds.slice(i, i + READ_BATCH_SIZE);
			rows.push(...(await this.valueRepository.findByWorkflowIds(batch, ctx)));
		}

		const userIds = [...new Set(rows.flatMap((row) => (row.userId ? [row.userId] : [])))];
		const people = await this.valueRepository.findPeople(userIds, ctx);
		const personById = new Map(people.map((person) => [person.id, person]));

		rows.sort((a, b) => (a.option?.position ?? 0) - (b.option?.position ?? 0));
		for (const { workflowId, definition, option, userId } of rows) {
			const values = result.get(workflowId);
			if (!values || !appliesToWorkflows(definition)) continue;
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
	 * Applies a partial map of values to a workflow. Keys that are not in the map stay
	 * unchanged. Pass the `ctx` of the workflow write, so that both writes are in one
	 * transaction. Rejects a write that clears a required custom field.
	 *
	 * A disabled user is accepted when the user is already the stored value, or when
	 * `isNewWorkflow` is true. A duplicate sends the values of its source workflow
	 * through create, and create has no link to the source workflow.
	 */
	async setForWorkflow(
		workflowId: string,
		input: CustomFieldValuesInput,
		ctx: OperationContext,
		{ isNewWorkflow = false }: { isNewWorkflow?: boolean } = {},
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
					if (!definition || !appliesToWorkflows(definition)) {
						throw new BadRequestError(`The custom field "${key}" does not exist for workflows`);
					}
					await this.setValue(workflowId, definition, value, isNewWorkflow, txCtx);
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

	private async setValue(
		workflowId: string,
		definition: CustomFieldDefinition,
		value: CustomFieldValuesInput[string],
		isNewWorkflow: boolean,
		ctx: OperationContext,
	) {
		const { id: definitionId, key, type } = definition;
		const refs = value === null ? [] : Array.isArray(value) ? value : [value];

		if (refs.length === 0) {
			if (definition.required) {
				throw new BadRequestError(`The custom field "${key}" is required and cannot be empty`);
			}
			await this.valueRepository.deleteValues(workflowId, definitionId, ctx);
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
			const storedUserId = isNewWorkflow
				? undefined
				: await this.valueRepository.findUserId(workflowId, definitionId, ctx);
			const userId = await this.resolveUserId(key, refs[0], ctx, (id) =>
				isNewWorkflow ? true : id === storedUserId,
			);
			await this.valueRepository.upsertSingleValue(workflowId, definitionId, { userId }, ctx);
			return;
		}

		const optionIds = await this.resolveOptionIds(definition, refs, ctx);
		if (type === 'single-select') {
			await this.valueRepository.upsertSingleValue(
				workflowId,
				definitionId,
				{ optionId: optionIds[0] },
				ctx,
			);
		} else {
			await this.valueRepository.replaceMultiValues(workflowId, definitionId, optionIds, ctx);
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
