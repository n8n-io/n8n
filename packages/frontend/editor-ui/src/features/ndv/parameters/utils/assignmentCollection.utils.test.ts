import { inputDataToAssignments } from './assignmentCollection.utils';

const toNameValueType = (input: Parameters<typeof inputDataToAssignments>[0]) =>
	inputDataToAssignments(input).map(({ name, value, type }) => ({ name, value, type }));

describe('inputDataToAssignments', () => {
	it('should use dot access for plain keys, nested objects and arrays', () => {
		expect(toNameValueType({ id: 1, user: { email: 'a@b.c' }, tags: ['x'] })).toEqual([
			{ name: 'id', value: '={{ $json.id }}', type: 'number' },
			{ name: 'user.email', value: '={{ $json.user.email }}', type: 'string' },
			{ name: 'tags[0]', value: '={{ $json.tags[0] }}', type: 'string' },
		]);
	});

	it('should use bracket access for keys that are not valid identifiers', () => {
		expect(
			toNameValueType({
				'first name': 'Ann',
				'user-id': 7,
				address: { 'zip code': '12345' },
				"it's": true,
			}),
		).toEqual([
			{ name: 'first name', value: "={{ $json['first name'] }}", type: 'string' },
			{ name: 'user-id', value: "={{ $json['user-id'] }}", type: 'number' },
			{ name: 'address.zip code', value: "={{ $json.address['zip code'] }}", type: 'string' },
			{ name: "it's", value: "={{ $json['it\\'s'] }}", type: 'boolean' },
		]);
	});

	it('should use bracket access for a key inside an array', () => {
		expect(toNameValueType({ items: [{ 'full name': 'x' }] })).toEqual([
			{ name: 'items[0].full name', value: "={{ $json.items[0]['full name'] }}", type: 'string' },
		]);
	});

	it('should use bracket access for a key with a dot', () => {
		expect(toNameValueType({ 'a.b': 1 })).toEqual([
			{ name: 'a.b', value: "={{ $json['a.b'] }}", type: 'number' },
		]);
	});

	it('should escape a backslash in a key', () => {
		expect(toNameValueType({ 'C:\\temp': 1 })).toEqual([
			{ name: 'C:\\temp', value: "={{ $json['C:\\\\temp'] }}", type: 'number' },
		]);
	});

	it('should keep an empty key in the field name', () => {
		expect(toNameValueType({ '': { value: 1 } })).toEqual([
			{ name: '.value', value: "={{ $json[''].value }}", type: 'number' },
		]);
	});
});
