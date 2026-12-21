import type { McpServerApp, McpServerChangeset, McpServerDetailResponse } from '@n8n/api-types';

type AppChange = NonNullable<McpServerChangeset['appChanges']>[number];
type Role = 'entry' | 'shared' | 'appOnly';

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
	for (const { id, toolName } of draft?.tools ?? []) {
		const role = unchanged.get(id);
		if (!role) continue;
		const previous = previousNames.get(id) ?? toolName;
		if (!before.has(previous) || role === 'shared') before.set(previous, role);
		if (!after.has(toolName) || role === 'shared') after.set(toolName, role);
	}

	function access(name: string, link: Role | undefined, roles: typeof before) {
		if (link === 'entry') return link;
		const role = roles.get(name);
		if (link) return role ?? link;
		if (role) return role === 'shared' ? 'otherShared' : 'otherAppOnly';
		// A new, removed, or renamed tool may not exist under this name on both sides.
		if (
			!draft ||
			changeset.capabilities.some((tool) => tool.name === name || tool.previousName === name)
		) {
			return 'unlinked';
		}
		return 'modelOnly';
	}

	return changes.map((app) => {
		const from = rolesByTool(app.before);
		const to = rolesByTool(app.after);
		const tools = Array.from(new Set([...from.keys(), ...to.keys()]), (name) => ({
			name,
			before: access(name, from.get(name), before),
			after: access(name, to.get(name), after),
		}));
		return { ...app, tools };
	});
}
