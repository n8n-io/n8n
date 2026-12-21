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
	/** The descriptions of each version of a node, by node name. */
	nodes: Map<string, INodeTypeDescription[]>;
	credentials: Map<string, ICredentialType>;
	/**
	 * The credential types that the nodes use and that the package does not declare. n8n can add
	 * a `Custom API Call` option for them, and only the instance knows these types.
	 */
	externalCredentials: Array<{ node: string; credential: string }>;
};

/**
 * Loads the compiled node and credential types that `package.json` lists in `n8n.nodes` and
 * `n8n.credentials`. The descriptions are the same as the descriptions that n8n serves: n8n adds
 * parameters and options when it loads the types, and so does this function.
 */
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
