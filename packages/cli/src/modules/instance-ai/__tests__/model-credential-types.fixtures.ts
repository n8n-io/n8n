import { Aws } from 'n8n-nodes-base/credentials/Aws.credentials';
import { AwsAssumeRole } from 'n8n-nodes-base/credentials/AwsAssumeRole.credentials';
import { GoogleApi } from 'n8n-nodes-base/credentials/GoogleApi.credentials';
import type { ICredentialType } from 'n8n-workflow';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import { CredentialTypes } from '@/credential-types';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

// The langchain package exports no credential classes, so the built file is loaded
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GoogleVertexAiApi } = require(
	path.resolve(
		__dirname,
		'../../../../../@n8n/nodes-langchain/dist/credentials/GoogleVertexAiApi.credentials.js',
	),
) as { GoogleVertexAiApi: new () => ICredentialType };

/** Model credential types with their real classes, so parent types and defaults apply as in n8n. */
export function modelCredentialTypes(): CredentialTypes {
	const types = new Map<string, ICredentialType>([
		['aws', new Aws()],
		['awsAssumeRole', new AwsAssumeRole()],
		['googleApi', new GoogleApi()],
		['googleVertexAiApi', new GoogleVertexAiApi()],
	]);
	return new CredentialTypes(
		mock<LoadNodesAndCredentials>({
			getCredential: (name) => {
				const type = types.get(name);
				if (!type) throw new Error(`Unknown credential type ${name}`);
				return { type, sourcePath: '' };
			},
		}),
	);
}
