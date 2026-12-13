import { Aws } from 'n8n-nodes-base/credentials/Aws.credentials';
import { AwsAssumeRole } from 'n8n-nodes-base/credentials/AwsAssumeRole.credentials';
import { GoogleApi } from 'n8n-nodes-base/credentials/GoogleApi.credentials';
import { OAuth2Api } from 'n8n-nodes-base/credentials/OAuth2Api.credentials';
import type { ICredentialType } from 'n8n-workflow';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import { CredentialTypes } from '@/credential-types';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

// The langchain package exports no credential classes, so the built files are loaded
function langchainCredential(name: string): ICredentialType {
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const module = require(
		path.resolve(
			__dirname,
			`../../../../../@n8n/nodes-langchain/dist/credentials/${name}.credentials.js`,
		),
	) as Record<string, new () => ICredentialType>;
	return new module[name]();
}

/** Model credential types with their real classes, so parent types and defaults apply as in n8n. */
export function modelCredentialTypes(): CredentialTypes {
	const types = new Map<string, ICredentialType>([
		['aws', new Aws()],
		['awsAssumeRole', new AwsAssumeRole()],
		['googleApi', new GoogleApi()],
		['googleVertexAiApi', langchainCredential('GoogleVertexAiApi')],
		['oAuth2Api', new OAuth2Api()],
		['azureOpenAiApi', langchainCredential('AzureOpenAiApi')],
		[
			'azureEntraCognitiveServicesOAuth2Api',
			langchainCredential('AzureEntraCognitiveServicesOAuth2Api'),
		],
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
