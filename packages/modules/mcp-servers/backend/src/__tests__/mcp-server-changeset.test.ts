import { diffApps } from '../utils/mcp-server-changeset';

it('shows the tool names of both versions and detects source-only changes without exposing HTML', () => {
	const app = {
		id: 'tasks',
		name: 'Tasks',
		entryToolIds: ['list'],
		sharedToolIds: [],
		appOnlyToolIds: ['write'],
		html: '<p>Task list</p>',
		samples: {},
	};
	const tools = [
		{ key: 'list', toolName: 'list' },
		{ key: 'write', toolName: 'close_task' },
	];
	const access = { entry: ['list'], shared: [], appOnly: ['close_task'] };
	expect(diffApps([app], tools, [{ ...app, html: 'old' }], tools)).toEqual([
		{
			id: 'tasks',
			name: 'Tasks',
			change: 'changed',
			before: access,
			after: access,
			sourceChanged: true,
		},
	]);
	expect(diffApps([app], tools, [{ ...app, samples: { list: { data: [] } } }], tools)).toEqual([
		{
			id: 'tasks',
			name: 'Tasks',
			change: 'changed',
			before: access,
			after: access,
			samplesChanged: true,
		},
	]);
	expect(diffApps([app], tools, [app], tools)).toEqual([]);
	expect(diffApps([], [], [app], tools)).toEqual([
		{ id: 'tasks', name: 'Tasks', change: 'removed', before: access },
	]);
});
