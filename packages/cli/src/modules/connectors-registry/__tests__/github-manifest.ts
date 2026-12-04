import {
	type ApiKeyAuthMethod,
	isApiKeyAuthMethod,
	manifestSchema,
	type Manifest,
} from '@n8n/connectors-manifest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const GITHUB_MANIFEST_PATH = path.resolve(
	__dirname,
	'../../../../../@n8n/connectors-registry/integrations/github/manifest.json',
);

/** The GitHub manifest of the n8n Connectors registry. */
export function loadGithubManifest(): Manifest {
	return manifestSchema.parse(JSON.parse(readFileSync(GITHUB_MANIFEST_PATH, 'utf8')));
}

/** The personal access token method of the GitHub manifest. */
export function githubPat(manifest: Manifest): ApiKeyAuthMethod {
	const method = manifest.auth[0];
	if (!isApiKeyAuthMethod(method)) throw new Error('The GitHub manifest has no API key method');
	return method;
}
