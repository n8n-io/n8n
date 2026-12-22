import type { User } from '@n8n/db';

import { createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;

const testServer = utils.setupTestServer({
	endpointGroups: ['custom-fields'],
	modules: ['custom-fields'],
});

let owner: User;

beforeAll(async () => {
	owner = await createOwner();
});

test('with the feature flag off, the routes do not exist', async () => {
	await testServer.authAgentFor(owner).get('/custom-fields').expect(404);
	await testServer
		.authAgentFor(owner)
		.post('/custom-fields')
		.send({ key: 'department', label: 'Department', type: 'user', appliesTo: ['workflow'] })
		.expect(404);
});
