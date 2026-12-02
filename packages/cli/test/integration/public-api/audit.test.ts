import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import nock from 'nock';
import { randomUUID } from 'node:crypto';

import { createOwnerWithApiKey } from '../shared/db/users';
import { simulateUpToDateInstance } from '../security-audit/utils';
import * as utils from '../shared/utils';
import { publicApiEndpoints } from '@test-integration/endpoint-groups/public-api';

const testServer = utils.setupTestServer({
	endpointGroups: [publicApiEndpoints],
	modules: ['community-packages'],
});

let scopedOwner: User;
let unscopedOwner: User;

beforeAll(async () => {
	scopedOwner = await createOwnerWithApiKey({ scopes: ['securityAudit:generate'] });
	unscopedOwner = await createOwnerWithApiKey({ scopes: ['workflow:list'] });
});

beforeEach(async () => {
	await testDb.truncate(['WorkflowEntity']);
	nock.cleanAll();
});

describe('POST /audit', () => {
	test('returns the requested security audit reports', async () => {
		await createWorkflow({
			nodes: [
				{
					id: randomUUID(),
					name: 'Spreadsheet File',
					type: 'n8n-nodes-base.spreadsheetFile',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
		});

		const response = await testServer
			.publicApiAgentFor(scopedOwner)
			.post('/audit')
			.send({ additionalOptions: { categories: ['filesystem'] } })
			.expect(200);

		expect(response.body).toEqual({
			'Filesystem Risk Report': {
				risk: 'filesystem',
				sections: [
					expect.objectContaining({
						title: 'Nodes that interact with the filesystem',
						location: [
							expect.objectContaining({
								kind: 'node',
								nodeName: 'Spreadsheet File',
								nodeType: 'n8n-nodes-base.spreadsheetFile',
							}),
						],
					}),
				],
			},
		});
	});

	test('returns an empty array when the audit finds no risks', async () => {
		const response = await testServer
			.publicApiAgentFor(scopedOwner)
			.post('/audit')
			.send({ additionalOptions: { categories: ['filesystem'] } })
			.expect(200);

		expect(response.body).toEqual([]);
	});

	test('generates the default audit when no body is sent', async () => {
		simulateUpToDateInstance();

		const response = await testServer.publicApiAgentFor(scopedOwner).post('/audit').expect(200);

		expect(response.body).toEqual({
			'Instance Risk Report': {
				risk: 'instance',
				sections: [expect.objectContaining({ title: 'Security settings' })],
			},
		});
	});

	test('accepts a zero daysAbandonedWorkflow', async () => {
		const response = await testServer
			.publicApiAgentFor(scopedOwner)
			.post('/audit')
			.send({ additionalOptions: { daysAbandonedWorkflow: 0, categories: ['filesystem'] } })
			.expect(200);

		expect(response.body).toEqual([]);
	});

	test('ignores an unknown request field', async () => {
		simulateUpToDateInstance();

		const response = await testServer
			.publicApiAgentFor(scopedOwner)
			.post('/audit')
			.send({ unknown: true })
			.expect(200);

		expect(response.body).toEqual({
			'Instance Risk Report': {
				risk: 'instance',
				sections: [expect.objectContaining({ title: 'Security settings' })],
			},
		});
	});

	test('rejects an API key without the securityAudit:generate scope', async () => {
		const response = await testServer
			.publicApiAgentFor(unscopedOwner)
			.post('/audit')
			.send({})
			.expect(403);

		expect(response.body).toEqual({ message: 'Forbidden' });
	});
});
