import type { McpServerApp, McpServerChangeset, McpServerDetailResponse } from '@n8n/api-types';

type AppChange = NonNullable<McpServerChangeset['appChanges']>[number];
type Role = 'entry' | 'shared' | 'appOnly';
type Access = Role | 'otherShared' | 'otherAppOnly' | 'modelOnly' | 'unlinked';

function rolesByTool(links: AppChange['before']) {
	const roles = new Map<string, Role>();
	if (!links) return roles;
	for (const role of ['appOnly', 'shared', 'entry'] as const) {
		for (const key of links[role]) roles.set(key, role);
	}
	return roles;
}

/** The draft uses stable tool IDs. The publish review uses the names in each version. */
export function appToolRoles(app: McpServerApp) {
	return rolesByTool({
		entry: app.entryToolIds,
		shared: app.sharedToolIds,
		appOnly: app.appOnlyToolIds,
	});
}

/** An entry or shared link in any app makes the tool visible to the model. */
export function serverToolRoles(links: Array<Map<string, Role>>) {
	const visible = new Map<string, 'shared' | 'appOnly'>();
	for (const app of links) {
		for (const [key, role] of app) {
			if (role === 'appOnly' && visible.has(key)) continue;
			visible.set(key, role === 'appOnly' ? 'appOnly' : 'shared');
		}
	}
	return visible;
}

/** An unchanged app can keep a tool visible after another app drops its link. */
export function reviewAppChanges(changeset: McpServerChangeset, draft?: McpServerDetailResponse) {
	const changes = changeset.appChanges ?? [];
	const changed = new Set(changes.map(({ id }) => id));
	const unchanged = serverToolRoles(
		draft?.apps?.filter(({ id }) => !changed.has(id)).map(appToolRoles) ?? [],
	);
	const before = serverToolRoles(changes.map((app) => rolesByTool(app.before)));
	const after = serverToolRoles(changes.map((app) => rolesByTool(app.after)));
	const previousNames = new Map(
		changeset.capabilities.map(({ key, previousName }) => [key, previousName]),
	);
	const draftNames = new Set<string>();
	const publishedNames = new Set(
		changeset.capabilities.flatMap(({ previousName }) => (previousName ? [previousName] : [])),
	);
	for (const { id, toolName } of draft?.tools ?? []) {
		draftNames.add(toolName);
		if (!previousNames.has(id)) publishedNames.add(toolName);
		const role = unchanged.get(id);
		if (!role) continue;
		const previous = previousNames.get(id) ?? toolName;
		if (!before.has(previous) || role === 'shared') before.set(previous, role);
		if (!after.has(toolName) || role === 'shared') after.set(toolName, role);
	}

	function access(
		name: string,
		link: Role | undefined,
		roles: typeof before,
		names: Set<string>,
	): Access {
		if (link === 'entry') return link;
		const role = roles.get(name);
		if (link) return role ?? link;
		if (role) return role === 'shared' ? 'otherShared' : 'otherAppOnly';
		return draft && names.has(name) ? 'modelOnly' : 'unlinked';
	}

	return changes.map((app) => {
		const from = rolesByTool(app.before);
		const to = rolesByTool(app.after);
		const tools = Array.from(new Set([...from.keys(), ...to.keys()]), (name) => ({
			name,
			before: access(name, from.get(name), before, publishedNames),
			after: access(name, to.get(name), after, draftNames),
		}));
		return { ...app, tools };
	});
}
