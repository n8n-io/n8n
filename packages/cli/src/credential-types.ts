import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { NodeHelpers } from 'n8n-workflow';
import type { ICredentialType, ICredentialTypes, INodeProperties } from 'n8n-workflow';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

@Service()
export class CredentialTypes implements ICredentialTypes {
	constructor(private loadNodesAndCredentials: LoadNodesAndCredentials) {}

	recognizes(type: string) {
		const { loadedCredentials, knownCredentials } = this.loadNodesAndCredentials;
		return type in knownCredentials || type in loadedCredentials;
	}

	getByName(credentialType: string): ICredentialType {
		return this.loadNodesAndCredentials.getCredential(credentialType).type;
	}

	/**
	 * All the properties of a credential type, with the properties of its parent types (`extends`).
	 * A property of the type replaces a parent property of the same name. Throws for an unknown type.
	 */
	getProperties(typeName: string): INodeProperties[] {
		return this.collectProperties(typeName, []);
	}

	private collectProperties(typeName: string, ancestors: readonly string[]): INodeProperties[] {
		const type = this.getByName(typeName);

		if (type === undefined) {
			throw new UnexpectedError('Unknown credential type', { tags: { credentialType: typeName } });
		}

		if (type.extends === undefined) {
			// Manually add the special OAuth parameter which stores
			// data like access- and refresh-token
			if (['oAuth1Api', 'oAuth2Api'].includes(typeName)) {
				return [
					...type.properties,
					{
						displayName: 'oauthTokenData',
						name: 'oauthTokenData',
						type: 'json',
						required: false,
						default: {},
					},
				];
			}

			return type.properties;
		}

		const combined: INodeProperties[] = [];
		for (const parentName of type.extends) {
			// A cycle in `extends` ends here instead of recursing for ever.
			if (parentName === typeName || ancestors.includes(parentName)) continue;
			NodeHelpers.mergeNodeProperties(
				combined,
				this.collectProperties(parentName, [...ancestors, typeName]),
			);
		}

		// The properties defined on the parent credentials take precedence
		NodeHelpers.mergeNodeProperties(combined, type.properties);

		return combined;
	}

	getKnownTypes() {
		return this.loadNodesAndCredentials.knownCredentials;
	}

	getSupportedNodes(type: string): string[] {
		return this.loadNodesAndCredentials.knownCredentials[type]?.supportedNodes ?? [];
	}

	/**
	 * Returns all parent types of the given credential type
	 */
	getParentTypes(typeName: string): string[] {
		const extendsArr = this.loadNodesAndCredentials.knownCredentials[typeName]?.extends ?? [];

		if (extendsArr.length === 0) return [];

		const extendsArrCopy = [...extendsArr];

		for (const type of extendsArrCopy) {
			extendsArrCopy.push(...this.getParentTypes(type));
		}

		return extendsArrCopy;
	}
}
