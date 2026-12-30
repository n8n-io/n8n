import { UpdateCustomFieldDefinitionDto } from '../update-custom-field-definition.dto';

describe('UpdateCustomFieldDefinitionDto', () => {
	test('accepts key, type and options to rename or add, and trims the labels', () => {
		const result = UpdateCustomFieldDefinitionDto.safeParse({
			key: 'department',
			type: 'multi-select',
			label: ' Team ',
			options: [{ id: 'opt1', label: ' Finance ' }, { label: 'Sales' }],
		});

		expect(result.data).toEqual({
			key: 'department',
			type: 'multi-select',
			label: 'Team',
			options: [{ id: 'opt1', label: 'Finance' }, { label: 'Sales' }],
		});
	});

	test.each([
		['an uppercase key', { key: 'Department' }],
		['an empty appliesTo', { appliesTo: [] }],
		['an option without a label', { options: [{ id: 'opt1' }] }],
		['an option with a blank label', { options: [{ label: '  ' }] }],
	])('refuses %s', (_, body) => {
		expect(UpdateCustomFieldDefinitionDto.safeParse(body).success).toBe(false);
	});
});
