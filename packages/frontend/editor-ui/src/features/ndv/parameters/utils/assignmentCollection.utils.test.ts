import { inputDataToAssignments } from './assignmentCollection.utils';

describe('inputDataToAssignments', () => {
	it('should keep the destination names and generate valid source paths', () => {
		const input = {
			id: 1,
			'first name': 'Ann',
			'user-id': 7,
			address: { 'zip code': '12345' },
			"it's": true,
			tags: ['x'],
			'': { value: 1 },
			'a.b': 7,
		};
		const assignments = inputDataToAssignments(input).map(({ name, value, type }) => ({
			name,
			value,
			type,
		}));

		expect(assignments).toEqual([
			{ name: 'id', value: '={{ $json.id }}', type: 'number' },
			{ name: 'first name', value: "={{ $json['first name'] }}", type: 'string' },
			{ name: 'user-id', value: "={{ $json['user-id'] }}", type: 'number' },
			{ name: 'address.zip code', value: "={{ $json.address['zip code'] }}", type: 'string' },
			{ name: "it's", value: "={{ $json['it\\'s'] }}", type: 'boolean' },
			{ name: 'tags[0]', value: '={{ $json.tags[0] }}', type: 'string' },
			{ name: '.value', value: "={{ $json[''].value }}", type: 'number' },
			{ name: 'a.b', value: "={{ $json['a.b'] }}", type: 'number' },
		]);
	});
});
