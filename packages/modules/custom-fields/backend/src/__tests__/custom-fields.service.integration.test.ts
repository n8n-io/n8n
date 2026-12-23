import { EventService } from '@n8n/backend-services';
import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import { CustomFieldOption, WorkflowCustomFieldValue } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { CustomFieldsService } from '../custom-fields.service';

const actor = { id: 'user-1' };

describe('CustomFieldsService (database)', () => {
	let service: CustomFieldsService;

	const options = () => Container.get(DataSource).getRepository(CustomFieldOption);
	const workflowValues = () => Container.get(DataSource).getRepository(WorkflowCustomFieldValue);
	const emit = () => vi.spyOn(Container.get(EventService), 'emit');

	beforeAll(async () => {
		await testDb.init();
		service = Container.get(CustomFieldsService);
	});

	beforeEach(async () => {
		await testDb.truncate(['CustomFieldDefinition', 'WorkflowEntity']);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	const createSelect = async (key = 'department', optionLabels = ['Finance', 'Sales']) =>
		await service.create(
			actor,
			{
				key,
				label: 'Department',
				type: 'multi-select',
				required: false,
				appliesTo: ['workflow'],
				options: optionLabels,
			},
			{},
		);

	const insertValue = async (definitionId: string, optionId: string) => {
		const workflow = await createWorkflow();
		await workflowValues().insert({
			definitionType: 'multi-select',
			definitionId: Number(definitionId),
			workflowId: workflow.id,
			optionId: Number(optionId),
			userId: null,
		});
	};

	const labelsOf = async (id: string) => (await service.get(id)).options.map((o) => o.label);

	describe('create', () => {
		it('returns definition and option IDs as strings', async () => {
			const created = await createSelect();
			expect(created.id).toMatch(/^[1-9]\d*$/);
			expect(created.options[0].id).toMatch(/^[1-9]\d*$/);
		});

		it('refuses the 51st definition', async () => {
			for (let i = 0; i < 50; i++) await createSelect(`key_${i}`, []);

			await expect(createSelect('one_more', [])).rejects.toThrow(
				'An instance can have a maximum of 50 custom fields',
			);
			expect(await service.list()).toHaveLength(50);
		});

		it('permits a deleted key to be used again', async () => {
			const first = await createSelect('team');
			await service.delete(actor, first.id, {});

			await expect(createSelect('team')).resolves.toMatchObject({ key: 'team' });
		});
	});

	describe('update', () => {
		it('renames options, adds options at the end and reports the change', async () => {
			const created = await createSelect();
			const [finance] = created.options;
			const emitSpy = emit();

			const updated = await service.update(
				actor,
				created.id,
				{ options: [{ id: finance.id, label: 'Finance team' }, { label: 'Legal' }] },
				{},
			);

			expect(updated.options.map(({ label, position }) => [label, position])).toEqual([
				['Finance team', 0],
				['Sales', 1],
				['Legal', 2],
			]);
			expect(emitSpy).toHaveBeenCalledWith('custom-field-updated', {
				userId: 'user-1',
				definitionId: created.id,
				type: 'multi-select',
				appliesTo: ['workflow'],
				required: false,
				optionCount: 3,
				changedFields: ['options'],
				optionsAdded: 1,
				optionsRenamed: 1,
				optionsDeleted: 0,
			});
		});

		it('permits two options to swap labels', async () => {
			const created = await createSelect();
			const [finance, sales] = created.options;

			await service.update(
				actor,
				created.id,
				{
					options: [
						{ id: finance.id, label: 'Sales' },
						{ id: sales.id, label: 'Finance' },
					],
				},
				{},
			);

			expect(await labelsOf(created.id)).toEqual(['Sales', 'Finance']);
		});

		it('swaps labels when another option has a label like an option id', async () => {
			const created = await createSelect();
			const [finance, sales] = created.options;
			await service.update(
				actor,
				created.id,
				{ options: [...created.options, { label: `#${finance.id}` }] },
				{},
			);

			await service.update(
				actor,
				created.id,
				{
					options: [
						{ id: finance.id, label: 'Sales' },
						{ id: sales.id, label: 'Finance' },
					],
				},
				{},
			);

			expect(await labelsOf(created.id)).toEqual(['Sales', 'Finance', `#${finance.id}`]);
		});

		it('saves and reports nothing for an update that changes nothing', async () => {
			const created = await createSelect();
			const emitSpy = emit();

			const updated = await service.update(
				actor,
				created.id,
				{ key: 'department', type: 'multi-select', label: 'Department', appliesTo: ['workflow'] },
				{},
			);

			expect(updated.updatedAt).toBe(created.updatedAt);
			expect(emitSpy).not.toHaveBeenCalled();
		});

		it.each([
			['a different key', { key: 'team' }, 'The key of a custom field cannot change'],
			['a different type', { type: 'user' as const }, 'The type of a custom field cannot change'],
			[
				'a new option with the label of an existing one',
				{ options: [{ label: 'SALES' }] },
				'occurs more than once',
			],
			[
				'an option id of another definition',
				{ options: [{ id: 'other', label: 'X' }] },
				'is not an option',
			],
		])('refuses %s', async (_, dto, message) => {
			const created = await createSelect();

			await expect(service.update(actor, created.id, dto, {})).rejects.toThrow(message);
			expect(await labelsOf(created.id)).toEqual(['Finance', 'Sales']);
		});

		it('refuses a rename to the label of another option', async () => {
			const created = await createSelect();

			await expect(
				service.update(
					actor,
					created.id,
					{ options: [{ id: created.options[0].id, label: 'sales' }] },
					{},
				),
			).rejects.toThrow('occurs more than once');
			expect(await labelsOf(created.id)).toEqual(['Finance', 'Sales']);
		});
	});

	describe('delete', () => {
		it('deletes the options and the values of a definition with the definition', async () => {
			const definition = await createSelect();
			await insertValue(definition.id, definition.options[0].id);
			const emitSpy = emit();

			await service.delete(actor, definition.id, {});

			expect(await options().countBy({ definitionId: Number(definition.id) })).toBe(0);
			expect(await workflowValues().countBy({ definitionId: Number(definition.id) })).toBe(0);
			await expect(service.get(definition.id)).rejects.toThrow('Could not find');
			expect(emitSpy).toHaveBeenCalledWith('custom-field-deleted', {
				userId: 'user-1',
				definitionId: definition.id,
				type: 'multi-select',
				appliesTo: ['workflow'],
				required: false,
				optionCount: 2,
			});
		});

		it('deletes the values of an option with the option and reports an update', async () => {
			const definition = await createSelect();
			const [finance, sales] = definition.options;
			await insertValue(definition.id, finance.id);
			await insertValue(definition.id, sales.id);
			const emitSpy = emit();

			const updated = await service.deleteOption(actor, definition.id, finance.id, {});

			expect(updated.options.map((option) => option.id)).toEqual([sales.id]);
			const remaining = await workflowValues().findBy({ definitionId: Number(definition.id) });
			expect(remaining.map((value) => value.optionId)).toEqual([Number(sales.id)]);
			expect(emitSpy).toHaveBeenCalledWith(
				'custom-field-updated',
				expect.objectContaining({ optionCount: 1, changedFields: ['options'], optionsDeleted: 1 }),
			);
		});
	});

	describe('findOrCreateOptions', () => {
		it('finds options without regard to case and creates the missing ones at the end', async () => {
			const definition = await createSelect();

			const result = await service.findOrCreateOptions(
				Number(definition.id),
				['SALES', ' Legal ', 'legal'],
				{},
			);

			expect(result.map(({ label, position }) => [label, position])).toEqual([
				['Sales', 1],
				['Legal', 2],
			]);
			expect(await options().countBy({ definitionId: Number(definition.id) })).toBe(3);

			const again = await service.findOrCreateOptions(Number(definition.id), ['legal'], {});
			expect(again[0].id).toBe(result[1].id);
			expect(await options().countBy({ definitionId: Number(definition.id) })).toBe(3);
		});

		it.each([
			['a blank label', ['  '], 'An option label must have 1 to 128 characters'],
			['a label that is too long in lowercase', ['İ'.repeat(128)], 'characters in lowercase'],
		])('refuses %s', async (_, labels, message) => {
			const definition = await createSelect();

			await expect(service.findOrCreateOptions(Number(definition.id), labels, {})).rejects.toThrow(
				message,
			);
		});

		it('refuses a definition of the user type', async () => {
			const user = await service.create(
				actor,
				{ key: 'owner', label: 'Owner', type: 'user', required: false, appliesTo: ['workflow'] },
				{},
			);

			await expect(service.findOrCreateOptions(Number(user.id), ['Ada'], {})).rejects.toThrow(
				'A custom field of type "user" cannot have options',
			);
		});

		it('refuses an unknown definition', async () => {
			await expect(service.findOrCreateOptions(99999, ['Legal'], {})).rejects.toThrow(
				'Could not find the custom field "99999"',
			);
		});
	});
});
