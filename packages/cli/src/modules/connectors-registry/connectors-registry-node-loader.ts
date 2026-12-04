import type { Logger } from '@n8n/backend-common';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { UnrecognizedCredentialTypeError, UnrecognizedNodeTypeError } from 'n8n-core';
import type {
	ICredentialType,
	ICredentialTypeData,
	INodeType,
	INodeTypeData,
	INodeTypeDescription,
	IVersionedNodeType,
	KnownNodesAndCredentials,
	LoadedClass,
	NodeLoader,
} from 'n8n-workflow';

import {
	CONNECTORS_PACKAGE_NAME,
	hasN8nNode,
	manifestToCredentialTypes,
	manifestToNodeType,
	type ConnectorsIntegration,
} from './connectors-node-transform';

/**
 * Synthetic node loader: turns each integration manifest of the Connectors
 * registries into a declarative node and one credential type per auth method.
 */
export class ConnectorsRegistryNodeLoader implements NodeLoader {
	packageName = CONNECTORS_PACKAGE_NAME;

	known: KnownNodesAndCredentials = { nodes: {}, credentials: {} };

	types: { nodes: INodeTypeDescription[]; credentials: ICredentialType[] } = {
		nodes: [],
		credentials: [],
	};

	private nodeTypes: INodeTypeData = {};

	private credentialTypes: ICredentialTypeData = {};

	private typesReleased = true;

	private integrations: ConnectorsIntegration[] = [];

	constructor(private readonly logger: Logger) {}

	setIntegrations(integrations: ConnectorsIntegration[]): void {
		this.integrations = integrations;
	}

	getIntegrations(): ConnectorsIntegration[] {
		return this.integrations;
	}

	async loadAll(): Promise<void> {
		this.reset();
		this.typesReleased = false;

		for (const integration of this.integrations) {
			try {
				this.loadIntegration(integration);
			} catch (error) {
				this.logger.warn(
					`Failed to generate the n8n node for Connectors integration "${integration.manifest.slug}"`,
					{ error: ensureError(error) },
				);
			}
		}
	}

	private loadIntegration(integration: ConnectorsIntegration) {
		if (!hasN8nNode(integration)) return;
		const nodeType = manifestToNodeType(integration);
		const credentialTypes = manifestToCredentialTypes(integration);
		const description = nodeType.description;
		const nodeName = description.name;

		this.types.nodes.push(description);
		this.nodeTypes[nodeName] = { type: nodeType, sourcePath: '' };
		this.known.nodes[nodeName] = { className: 'ConnectorsNode', sourcePath: '' };

		for (const credentialType of credentialTypes) {
			this.types.credentials.push(credentialType);
			this.credentialTypes[credentialType.name] = { type: credentialType, sourcePath: '' };
			this.known.credentials[credentialType.name] = {
				className: 'ConnectorsCredential',
				sourcePath: '',
				supportedNodes: [nodeName],
			};
		}
	}

	getNode(nodeType: string): LoadedClass<INodeType | IVersionedNodeType> {
		const entry = this.nodeTypes[nodeType];
		if (!entry) throw new UnrecognizedNodeTypeError(this.packageName, nodeType);
		return entry;
	}

	getCredential(credentialType: string): LoadedClass<ICredentialType> {
		const entry = this.credentialTypes[credentialType];
		if (!entry) throw new UnrecognizedCredentialTypeError(credentialType);
		return entry;
	}

	reset() {
		this.known = { nodes: {}, credentials: {} };
		this.types = { nodes: [], credentials: [] };
		this.nodeTypes = {};
		this.credentialTypes = {};
		this.typesReleased = true;
	}

	releaseTypes() {
		this.types = { nodes: [], credentials: [] };
		this.typesReleased = true;
	}

	async ensureTypesLoaded(): Promise<void> {
		if (this.typesReleased) await this.loadAll();
	}

	resolveSourcePath(sourcePath: string) {
		return sourcePath;
	}
}
