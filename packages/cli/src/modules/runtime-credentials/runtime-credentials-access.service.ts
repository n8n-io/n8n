import { Service } from '@n8n/di';
import { Cipher } from 'n8n-core';
import type { IDataObject, IRunExecutionData, ISecureArtifacts } from 'n8n-workflow';
import { toSecureArtifacts, UserError } from 'n8n-workflow';

import { RuntimeCredentialProvider } from '@n8n/backend-services';

@Service()
export class RuntimeCredentialsAccessService implements RuntimeCredentialProvider {
	constructor(private readonly cipher: Cipher) {}

	async getRuntimeCredential(
		runExecutionData: IRunExecutionData,
		alias: string,
	): Promise<IDataObject[string] | undefined> {
		const secureArtifacts = runExecutionData.executionData?.runtimeData?.secureArtifacts;

		if (typeof secureArtifacts === 'string') {
			const decryptedSecureArtifacts = await this.cipher.decryptV2(secureArtifacts);
			const parsedSecureArtifacts = toSecureArtifacts(decryptedSecureArtifacts);

			return parsedSecureArtifacts.artifacts[alias];
		}
		return undefined;
	}

	async setRuntimeCredential(
		runExecutionData: IRunExecutionData,
		alias: string,
		value: IDataObject[string],
	): Promise<void> {
		if (alias.length === 0) throw new UserError('A runtime credential needs an alias');

		const runtimeData = runExecutionData.executionData?.runtimeData;
		if (!runtimeData) {
			throw new UserError('This execution has no context to store a runtime credential in');
		}

		const current: ISecureArtifacts =
			typeof runtimeData.secureArtifacts === 'string'
				? toSecureArtifacts(await this.cipher.decryptV2(runtimeData.secureArtifacts))
				: { version: 1, artifacts: {} };

		const updated = toSecureArtifacts({
			...current,
			artifacts: { ...current.artifacts, [alias]: value },
		});

		runtimeData.secureArtifacts = await this.cipher.encryptV2(JSON.stringify(updated));
	}
}
