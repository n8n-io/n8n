import type { CredentialsEntity, User } from '@n8n/db';
import { Credentials } from 'n8n-core';
import { UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { CredentialsFinderService } from '@n8n/backend-services';

import type { CredentialTypes } from '@/credential-types';

import { CapturingWriter } from '../../../io/__tests__/utils/capturing-writer';
import { CredentialExporter } from '../credential.exporter';
import { CredentialSerializer } from '../credential.serializer';
import { postgresLikeCredentialType } from './postgres-like-credential-type';

// Simulates a bug in the selection: the exporter picks a value that the rule does not allow.
vi.mock('../credential-shareable-values', async (importOriginal) => ({
	...(await importOriginal<typeof import('../credential-shareable-values')>()),
	isShareablePlainValue: () => true,
}));

it('stops the export when a selected value breaks the rule, and writes no file', async () => {
	const credentials = new Credentials({ id: 'cred_1', name: 'Postgres' }, 'postgres');
	await credentials.setData({ host: 'db.internal', ssl: 'require' });

	const finder = mock<CredentialsFinderService>();
	finder.findReadableCredentialsByIdsForUser.mockResolvedValue([
		mock<CredentialsEntity>({
			id: 'cred_1',
			name: 'Postgres',
			type: 'postgres',
			data: credentials.getDataToSave().data,
			description: null,
			shared: [],
		}),
	]);
	finder.findCredentialIdsWithScopeForUser.mockResolvedValue(new Set(['cred_1']));
	const credentialTypes = mock<CredentialTypes>();
	credentialTypes.recognizes.mockReturnValue(true);
	credentialTypes.getProperties.mockReturnValue(postgresLikeCredentialType.properties);
	const writer = new CapturingWriter();

	const exportOnce = async () =>
		await new CredentialExporter(finder, new CredentialSerializer(), credentialTypes).export({
			user: mock<User>(),
			requirements: [
				{
					workflowId: 'wf-1',
					credentialId: 'cred_1',
					credentialName: 'Postgres',
					credentialType: 'postgres',
				},
			],
			writer,
			credentialExportPolicy: 'expressions-and-settings',
		});

	const error: unknown = await exportOnce().catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(UnexpectedError);
	expect(error).toHaveProperty(
		'message',
		'Credential "cred_1" has values that cannot travel in a package: host',
	);
	expect(writer.files).toEqual([]);
});
