import { isAllowedUrl } from './hosts';
import type { Action, AuthMethod, Manifest } from './schema';
import { TemplateError, collectRefs } from './template';

function acceptedAuthMethods(manifest: Manifest, ids: string[] | undefined): AuthMethod[] {
	if (!ids) return manifest.auth;
	return manifest.auth.filter((method) => ids.includes(method.id));
}

function checkRefs(
	value: unknown,
	where: string,
	inputNames: Set<string> | undefined,
	authMethods: AuthMethod[],
	issues: string[],
) {
	let refs: ReturnType<typeof collectRefs>;
	try {
		refs = collectRefs(value);
	} catch (error) {
		if (error instanceof TemplateError) {
			issues.push(`${where}: ${error.message}`);
			return;
		}
		throw error;
	}

	for (const ref of refs) {
		const [name] = ref.path;
		if (ref.root === 'input') {
			if (!inputNames) issues.push(`${where}: {{input.${name}}} is not allowed here`);
			else if (!inputNames.has(name)) issues.push(`${where}: unknown input "${name}"`);
		} else {
			for (const method of authMethods) {
				if (!method.fields.some((field) => field.name === name)) {
					issues.push(`${where}: auth method "${method.id}" has no field "${name}"`);
				}
			}
		}
	}
}

function validateAction(manifest: Manifest, action: Action, issues: string[]) {
	const where = `action "${action.name}"`;
	const inputNames = new Set(Object.keys(action.input.properties));

	for (const name of action.input.required ?? []) {
		if (!inputNames.has(name)) issues.push(`${where}: required input "${name}" is not defined`);
	}
	for (const id of action.auth ?? []) {
		if (!manifest.auth.some((method) => method.id === id)) {
			issues.push(`${where}: unknown auth method "${id}"`);
		}
	}

	const methods = acceptedAuthMethods(manifest, action.auth);
	checkRefs(action.request.path, `${where} path`, inputNames, methods, issues);
	checkRefs(action.request.query, `${where} query`, inputNames, methods, issues);
	checkRefs(action.request.headers, `${where} headers`, inputNames, methods, issues);
	checkRefs(action.request.body, `${where} body`, inputNames, methods, issues);
}

/**
 * Checks the rules that the Zod schema cannot express: references, unique
 * names and allowed hosts. Returns a list of issues. An empty list means valid.
 */
export function validateManifest(manifest: Manifest): string[] {
	const issues: string[] = [];

	if (!isAllowedUrl(manifest.baseUrl, manifest.allowedHosts)) {
		issues.push('baseUrl host is not in allowedHosts');
	}

	const authIds = new Set<string>();
	for (const method of manifest.auth) {
		if (authIds.has(method.id)) issues.push(`duplicate auth method "${method.id}"`);
		authIds.add(method.id);

		const fieldNames = new Set<string>();
		for (const field of method.fields) {
			if (fieldNames.has(field.name)) {
				issues.push(`auth method "${method.id}": duplicate field "${field.name}"`);
			}
			fieldNames.add(field.name);
		}
		if (method.fields.filter((field) => field.overrides === 'baseUrl').length > 1) {
			issues.push(`auth method "${method.id}": only one field can override baseUrl`);
		}

		checkRefs(method.inject, `auth method "${method.id}" inject`, undefined, [method], issues);
		if (method.test) {
			checkRefs(method.test.path, `auth method "${method.id}" test`, undefined, [method], issues);
		}
	}

	const actionNames = new Set<string>();
	for (const action of manifest.actions) {
		if (actionNames.has(action.name)) issues.push(`duplicate action "${action.name}"`);
		actionNames.add(action.name);
		validateAction(manifest, action, issues);
	}

	if (manifest.mcp) {
		if (!isAllowedUrl(manifest.mcp.url, manifest.allowedHosts)) {
			issues.push('mcp url host is not in allowedHosts');
		}
		for (const id of manifest.mcp.auth) {
			if (!authIds.has(id)) issues.push(`mcp: unknown auth method "${id}"`);
		}
	}

	return issues;
}
