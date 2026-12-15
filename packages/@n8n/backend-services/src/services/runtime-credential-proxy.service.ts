import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { IDataObject, IRunExecutionData } from 'n8n-workflow';

export interface RuntimeCredentialProvider {
	getRuntimeCredential(
		runExecutionData: IRunExecutionData,
		alias: string,
	): Promise<IDataObject[string] | undefined>;
	setRuntimeCredential(
		runExecutionData: IRunExecutionData,
		alias: string,
		value: IDataObject[string],
	): Promise<void>;
}

@Service()
export class RuntimeCredentialProxyService implements RuntimeCredentialProvider {
	private provider: RuntimeCredentialProvider | null = null;

	registerProvider(provider: RuntimeCredentialProvider): void {
		this.provider = provider;
	}

	async getRuntimeCredential(
		runExecutionData: IRunExecutionData,
		alias: string,
	): Promise<IDataObject[string] | undefined> {
		if (this.provider) {
			return await this.provider.getRuntimeCredential(runExecutionData, alias);
		}
		return undefined;
	}

	async setRuntimeCredential(
		runExecutionData: IRunExecutionData,
		alias: string,
		value: IDataObject[string],
	): Promise<void> {
		// A get can report a disabled feature as `undefined`. A set cannot, so it must fail.
		if (!this.provider) throw new UserError('Runtime credentials are not enabled');

		await this.provider.setRuntimeCredential(runExecutionData, alias, value);
	}
}
