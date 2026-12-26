import {
	applySpecialNodeParameters,
	injectCustomApiCallOptions,
	injectDomainRestrictionFields,
} from 'n8n-workflow';
import type {
	ICredentialType,
	INodeType,
	INodeTypeDescription,
	IVersionedNodeType,
} from 'n8n-workflow';
import { createRequire } from 'node:module';
import path from 'node:path';

import { getPackageJson } from '../utils/package';

export type PackageTypes = {
	nodes: Map<string, INodeTypeDescription[]>;
	credentials: Map<string, ICredentialType>;
	/** Credential types from other packages. Only n8n knows if it adds `Custom API Call` for them. */
	externalCredentials: Array<{ node: string; credential: string }>;
};

/** Makes the same changes as n8n makes when it loads the types, so the descriptions match. */
export async function loadPackageTypes(packageDir: string): Promise<PackageTypes> {
	const packageJson = await getPackageJson(packageDir);
	const requireFromPackage = createRequire(path.resolve(packageDir, 'package.json'));

	const nodes = new Map<string, INodeTypeDescription[]>();
	for (const filePath of packageJson?.n8n?.nodes ?? []) {
		const nodeType = loadClass<INodeType | IVersionedNodeType>(
			requireFromPackage,
			packageDir,
			filePath,
		);
		nodes.set(nodeType.description.name, getVersionDescriptions(nodeType));
	}

	const credentials = new Map<string, ICredentialType>();
	for (const filePath of packageJson?.n8n?.credentials ?? []) {
		const credentialType = loadClass<ICredentialType>(requireFromPackage, packageDir, filePath);
		credentialType.properties = injectDomainRestrictionFields(credentialType);
		credentials.set(credentialType.name, credentialType);
	}

	const externalCredentials: PackageTypes['externalCredentials'] = [];
	injectCustomApiCallOptions([...nodes.values()].flat(), [...credentials.values()], (node, name) =>
		externalCredentials.push({ node: node.name, credential: name }),
	);

	return { nodes, credentials, externalCredentials };
}

/** n8n takes the class name from the file name, for example `Example` for `Example.node.js`. */
function loadClass<T>(requireFromPackage: NodeJS.Require, packageDir: string, filePath: string) {
	const [className] = path.basename(filePath).split('.');

	let exports: Record<string, unknown>;
	try {
		exports = requireFromPackage(path.resolve(packageDir, filePath)) as Record<string, unknown>;
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`Cannot load ${filePath}: ${reason}`);
	}

	const Class = exports[className];
	if (typeof Class !== 'function') {
		throw new Error(`${filePath} has no class "${className}"`);
	}

	return new (Class as new () => T)();
}

/** The same versions as `getVersionedNodeTypeAll` of the n8n loader: newest first, each once. */
function getVersionDescriptions(nodeType: INodeType | IVersionedNodeType): INodeTypeDescription[] {
	if (!('nodeVersions' in nodeType)) {
		applySpecialNodeParameters(nodeType);
		return [nodeType.description];
	}

	const versions = Object.values(nodeType.nodeVersions);
	for (const version of versions) applySpecialNodeParameters(version);

	const descriptions = new Map<string, INodeTypeDescription>();
	for (const { description } of versions.reverse()) {
		const key = Array.isArray(description.version)
			? description.version.join(',')
			: description.version.toString();
		if (descriptions.has(key)) continue;

		description.name = nodeType.description.name;
		descriptions.set(key, description);
	}

	return [...descriptions.values()];
}
