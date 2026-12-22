import { describe, expect, it } from 'vitest';

import { parseGoogleVertexServiceAccount } from '../google-vertex-service-account';

describe('parseGoogleVertexServiceAccount', () => {
	it('parses fields and normalizes escaped newlines in private_key', () => {
		const raw = JSON.stringify({
			project_id: ' my-project ',
			client_email: ' svc@my-project.iam.gserviceaccount.com ',
			private_key: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n',
			type: 'service_account',
		});

		expect(parseGoogleVertexServiceAccount(raw)).toEqual({
			projectId: 'my-project',
			clientEmail: 'svc@my-project.iam.gserviceaccount.com',
			privateKey: '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----',
			raw: {
				project_id: ' my-project ',
				client_email: ' svc@my-project.iam.gserviceaccount.com ',
				private_key: '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----\n',
				type: 'service_account',
			},
		});
	});

	it.each([undefined, '', '   ', 'not-json', '[]', '"str"', 'null', '42'])(
		'returns null for %j',
		(input) => {
			expect(parseGoogleVertexServiceAccount(input)).toBeNull();
		},
	);

	it('defaults missing or non-string fields to empty strings', () => {
		expect(parseGoogleVertexServiceAccount(JSON.stringify({ project_id: 123 }))).toEqual({
			projectId: '',
			clientEmail: '',
			privateKey: '',
			raw: { project_id: 123 },
		});
	});
});
