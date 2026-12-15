import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { Cipher } from 'n8n-core';
import type { IDataObject, IRunExecutionData, ISecureArtifacts } from 'n8n-workflow';
import { isSafeObjectProperty, toSecureArtifacts } from 'n8n-workflow';

import { RuntimeCredentialProvider } from '@n8n/backend-services';

import { RuntimeCredentialsService, toJsonValue } from './runtime-credentials.service';

@Service()
export class RuntimeCredentialsAccessService implements RuntimeCredentialProvider {
	// Each set reads, changes and writes the complete encrypted artifacts. The sets of
	// one execution run one after the other, because two at the same time lose an alias
	// (the HTTP Request node calls `authenticate` for all its items at the same time).
	private readonly pendingSets = new WeakMap<IRunExecutionData, Promise<void>>();

	constructor(
		private readonly cipher: Cipher,
		private readonly runtimeCredentialsService: RuntimeCredentialsService,
	) {}

	async getRuntimeCredential(
		runExecutionData: IRunExecutionData,
		alias: string,
	): Promise<IDataObject[string] | undefined> {
		// A get that starts while a set is in progress must see the value of that set.
		await this.pendingSets.get(runExecutionData)?.catch(() => {});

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
		if (alias === '' || !isSafeObjectProperty(alias)) {
			throw new UserError(`"${alias}" is not a valid runtime credential alias`);
		}
		// A value from the trigger identifies the caller. Later nodes must be able to trust it.
		if (this.runtimeCredentialsService.hasRule(alias)) {
			throw new UserError(`The runtime credential alias "${alias}" is reserved for a trigger rule`);
		}
		const jsonValue = toJsonValue(value);
		if (jsonValue === undefined) {
			throw new UserError(`The runtime credential "${alias}" must be a JSON value`);
		}

		// Only a workflow execution has runtime data. Without it (e.g. in a credential
		// test) no later reader exists, so there is nothing to keep.
		const runtimeData = runExecutionData.executionData?.runtimeData;
		if (!runtimeData) return;

		const previousSet = this.pendingSets.get(runExecutionData) ?? Promise.resolve();
		const thisSet = previousSet
			.catch(() => {})
			.then(async () => {
				const secureArtifacts: ISecureArtifacts =
					typeof runtimeData.secureArtifacts === 'string'
						? toSecureArtifacts(await this.cipher.decryptV2(runtimeData.secureArtifacts))
						: { version: 1, artifacts: {} };
				secureArtifacts.artifacts[alias] = jsonValue;
				runtimeData.secureArtifacts = await this.cipher.encryptV2(secureArtifacts);
			});
		this.pendingSets.set(runExecutionData, thisSet);
		await thisSet;
	}
}
