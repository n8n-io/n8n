import { Container } from '@n8n/di';

import { CredentialTypes } from '@/credential-types';

import { modelCredentialTypes } from './model-credential-types.fixtures';
import { readSavedCredentialData } from '../saved-credential-data';

describe('readSavedCredentialData', () => {
	beforeEach(() => {
		Container.set(CredentialTypes, modelCredentialTypes());
	});

	it.each([
		[
			'aws',
			{ accessKeyId: 'AKIAKEY', secretAccessKey: 'secret' },
			{ region: 'us-east-1', accessKeyId: 'AKIAKEY', secretAccessKey: 'secret' },
		],
		[
			// The region is a field of the parent type `googleApi`
			'googleVertexAiApi',
			{ email: 'svc@acme.iam.gserviceaccount.com', privateKey: 'private-key', projectId: 'acme' },
			{
				region: 'global',
				project: '__custom__',
				email: 'svc@acme.iam.gserviceaccount.com',
				privateKey: 'private-key',
				projectId: 'acme',
			},
		],
	])('fills the defaults that a saved %s credential leaves out', (type, data, expected) => {
		expect(readSavedCredentialData(type, data)).toMatchObject(expected);
	});
});
