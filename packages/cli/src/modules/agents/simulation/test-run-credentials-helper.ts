import { UnexpectedError } from '@n8n/errors';
import { buildEvalMockCredentials } from 'n8n-core';
import type {
	ICredentialDataDecryptedObject,
	ICredentials,
	IHttpRequestHelper,
	IHttpRequestOptions,
	INode,
	INodeProperties,
	IRequestOptionsSimplified,
} from 'n8n-workflow';
import { ICredentialsHelper } from 'n8n-workflow';

/**
 * The credentials helper of a test run. Tools get credentials built from the credential type,
 * with placeholders for the secrets, so no real secret can reach a request the simulator sees.
 * Nothing is written back: a simulated token refresh must not change a stored credential.
 *
 * The test world can set values of its own, for example the secret it signs Slack events with.
 * A placeholder there would make the node reject each event of the world.
 */
export class TestRunCredentialsHelper extends ICredentialsHelper {
	constructor(
		private readonly inner: ICredentialsHelper,
		private readonly worldValues?: (
			credentialType: string,
		) => Promise<Record<string, string> | undefined>,
	) {
		super();
	}

	getParentTypes(name: string): string[] {
		return this.inner.getParentTypes(name);
	}

	isCredentialUsableByNode(credentialType: string, nodeType: string): boolean {
		return this.inner.isCredentialUsableByNode(credentialType, nodeType);
	}

	getCredentialsProperties(type: string): INodeProperties[] {
		return this.inner.getCredentialsProperties(type);
	}

	async getDecrypted(
		_additionalData: unknown,
		_nodeCredentials: unknown,
		type: string,
		..._rest: unknown[]
	): Promise<ICredentialDataDecryptedObject> {
		const properties = this.inner.getCredentialsProperties(type);
		const credentials = buildEvalMockCredentials(properties) as ICredentialDataDecryptedObject;
		const fromWorld = await this.valuesFromWorld(type);
		// The world sets only a field that the credential type has.
		for (const { name } of properties) {
			const value = fromWorld?.[name];
			if (typeof value === 'string') credentials[name] = value;
		}
		return credentials;
	}

	/** A world that cannot answer leaves the placeholders. The tool call itself then reports it. */
	private async valuesFromWorld(type: string): Promise<Record<string, string> | undefined> {
		try {
			return await this.worldValues?.(type);
		} catch {
			return undefined;
		}
	}

	async getCredentials(): Promise<ICredentials> {
		return await Promise.reject(
			new UnexpectedError('A test run does not read stored credentials.'),
		);
	}

	// The simulator answers before auth would apply, and there is no real secret to apply.
	async authenticate(
		_credentials: ICredentialDataDecryptedObject,
		_typeName: string,
		requestOptions: IHttpRequestOptions | IRequestOptionsSimplified,
	): Promise<IHttpRequestOptions> {
		return await Promise.resolve(requestOptions as IHttpRequestOptions);
	}

	async preAuthentication(
		_helpers: IHttpRequestHelper,
		credentials: ICredentialDataDecryptedObject,
		_typeName: string,
		_node: INode,
		_credentialsExpired: boolean,
	): Promise<ICredentialDataDecryptedObject | undefined> {
		return await Promise.resolve(credentials);
	}

	async runPreAuthentication(
		_helpers: IHttpRequestHelper,
		credentials: ICredentialDataDecryptedObject,
		_typeName?: string,
	): Promise<ICredentialDataDecryptedObject | undefined> {
		return await Promise.resolve(credentials);
	}

	async updateCredentials(): Promise<void> {}

	async updateCredentialsOauthTokenData(): Promise<void> {}
}
