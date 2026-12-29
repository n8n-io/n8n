import { LinearApi } from '../LinearApi.credentials';

describe('LinearApi Credential', () => {
	// IAM-2170: The credential dialog uses these flags to mark required fields.
	it('marks the API key as required and the signing secret as optional', () => {
		const { properties } = new LinearApi();
		const required = Object.fromEntries(
			properties.map((property) => [property.name, property.required ?? false]),
		);

		expect(required).toMatchObject({ apiKey: true, signingSecret: false });
	});
});
