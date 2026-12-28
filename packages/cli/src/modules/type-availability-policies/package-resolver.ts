import { TOOL_NODE_BASE_TYPES } from 'n8n-workflow';

import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import type { NodeTypes } from '@/node-types';

import { CREDENTIAL_TYPES_KIND, NODE_TYPES_KIND } from './constants';
import {
	nodeTypePackageResolver,
	type PackageResolver,
	type PolicedType,
} from './policy-evaluator';
import type { PolicySelector } from './policy-rule.types';

/**
 * A credential type name (e.g. `slackApi`) carries no package prefix, unlike a node type
 * (`n8n-nodes-base.slack`), so its package can only be learned from whichever loader actually
 * loaded it. Mirrors `LoadNodesAndCredentials.getCredential()`'s own lookup: find the loader
 * whose `known.credentials` names this type, and report its `packageName`.
 *
 * `Object.hasOwn`, not `in`: `in` also matches an inherited property, so a credential type
 * literally named `toString` or `constructor` would resolve through `Object.prototype`
 * instead of reporting `null`.
 *
 * When more than one loaded package registers the same credential type, this reports the
 * last one — the same loader `getCredential()` ends up serving, since its own lookup loop
 * keeps overwriting with each match instead of stopping at the first.
 */
function credentialTypePackageResolver(
	loadNodesAndCredentials: LoadNodesAndCredentials,
): PackageResolver {
	return (typeName) => {
		let packageName: string | null = null;

		for (const loader of Object.values(loadNodesAndCredentials.loaders)) {
			if (Object.hasOwn(loader.known.credentials, typeName)) {
				packageName = loader.packageName;
			}
		}

		return packageName;
	};
}

/**
 * The package resolver a policy `kind` evaluates and shadow-lints its `package` selectors
 * with — pass to `evaluateType`, `evaluateComposedType` and `lintRulesForShadowing`.
 */
export function packageResolverFor(
	kind: string,
	loadNodesAndCredentials: LoadNodesAndCredentials,
): PackageResolver {
	return kind === CREDENTIAL_TYPES_KIND
		? credentialTypePackageResolver(loadNodesAndCredentials)
		: nodeTypePackageResolver;
}

/**
 * Every type `typeName` is built on, walking `extends` breadth-first. The visited set keeps a
 * community package that declares a cycle from looping forever.
 */
function credentialTypeAncestors(
	loadNodesAndCredentials: LoadNodesAndCredentials,
	typeName: string,
): string[] {
	const { knownCredentials } = loadNodesAndCredentials;
	const parentsOf = (name: string) =>
		Object.hasOwn(knownCredentials, name) ? (knownCredentials[name].extends ?? []) : [];

	const seen = new Set<string>([typeName]);
	const queue = [...parentsOf(typeName)];

	for (let index = 0; index < queue.length; index++) {
		const parent = queue[index];
		if (seen.has(parent)) continue;
		seen.add(parent);
		queue.push(...parentsOf(parent));
	}

	seen.delete(typeName);
	return [...seen];
}

/**
 * The base node type that a `name` rule also matches a node type by: the node that a tool node
 * in `TOOL_NODE_BASE_TYPES` follows, or else the node that a generated `Tool` variant is made
 * from. Not `NodeTypes.resolveBaseName` alone: that decides which code runs, and a tool node
 * runs its own code.
 */
export function policedNodeBaseName(nodeTypes: NodeTypes, name: string): string {
	return TOOL_NODE_BASE_TYPES.get(name) ?? nodeTypes.resolveBaseName(name).baseName;
}

/**
 * The tool nodes in `TOOL_NODE_BASE_TYPES` that follow `name`. A `name` rule for `name` also
 * matches them, and they can be in another package. A generated tool variant is always in the
 * package of its base node, so it does not need this.
 */
export function toolNodesFollowing(name: string): string[] {
	return [...TOOL_NODE_BASE_TYPES].filter(([, base]) => base === name).map(([tool]) => tool);
}

export function policedTypeFor(
	kind: string,
	nodeTypes: NodeTypes,
	loadNodesAndCredentials: LoadNodesAndCredentials,
): (name: string) => PolicedType {
	if (kind === NODE_TYPES_KIND) {
		return (name) => ({ name, baseName: policedNodeBaseName(nodeTypes, name) });
	}

	return (name) => ({
		name,
		baseName: name,
		ancestors: credentialTypeAncestors(loadNodesAndCredentials, name),
	});
}

/** Whether a credential type is known, checked at write time for a rule's value. */
export function isCredentialTypeKnown(
	loadNodesAndCredentials: LoadNodesAndCredentials,
	typeName: string,
): boolean {
	return Object.hasOwn(loadNodesAndCredentials.knownCredentials, typeName);
}

/**
 * Whether `packageName` names a package this instance actually has loaded.
 *
 * `Object.hasOwn`, not `in`: `in` also matches an inherited property, so a rule naming
 * `toString` or `constructor` would pass this check through `Object.prototype` even though
 * no such package is loaded.
 */
export function isPackageInstalled(
	loadNodesAndCredentials: LoadNodesAndCredentials,
	packageName: string,
): boolean {
	return Object.hasOwn(loadNodesAndCredentials.loaders, packageName);
}

/**
 * Whether a selector names something this instance has loaded, for the write-time
 * `notLoaded` warning. A `name` rule on a synthetic tool variant checks its base node. A tool
 * node in `TOOL_NODE_BASE_TYPES` is a real node, so the check uses its own name.
 */
export function loadedCheckFor(
	kind: string,
	nodeTypes: NodeTypes,
	loadNodesAndCredentials: LoadNodesAndCredentials,
): (selector: PolicySelector) => boolean {
	const isNameKnown =
		kind === NODE_TYPES_KIND
			? (name: string) =>
					Object.hasOwn(
						loadNodesAndCredentials.knownNodes,
						nodeTypes.resolveBaseName(name).baseName,
					)
			: (name: string) => isCredentialTypeKnown(loadNodesAndCredentials, name);

	return (selector) => {
		switch (selector.kind) {
			case 'package':
				return isPackageInstalled(loadNodesAndCredentials, selector.value);
			case 'extends':
				return isCredentialTypeKnown(loadNodesAndCredentials, selector.value);
			case 'name':
				return isNameKnown(selector.value);
		}
	};
}

/** The names of every type of this kind that this instance has loaded. */
export function knownTypeNamesFor(
	kind: string,
	loadNodesAndCredentials: LoadNodesAndCredentials,
): string[] {
	return Object.keys(
		kind === CREDENTIAL_TYPES_KIND
			? loadNodesAndCredentials.knownCredentials
			: loadNodesAndCredentials.knownNodes,
	);
}
