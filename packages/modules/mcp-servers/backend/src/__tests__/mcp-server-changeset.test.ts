import { diffApps, diffModelVisibility } from '../utils/mcp-server-changeset';

describe('diffModelVisibility', () => {
	const app = {
		id: 'tasks',
		name: 'Tasks',
		entryToolIds: ['list'],
		sharedToolIds: [],
		appOnlyToolIds: ['write'],
		html: '',
		samples: {},
	};
	const tools = [
		{ key: 'list', toolName: 'list' },
		{ key: 'write', toolName: 'close_task' },
	];

	it('names the tools that the publish hides from the model or shows to it again', () => {
		expect(diffModelVisibility([app], tools, [], tools)).toEqual({
			hidden: ['close_task'],
			shown: [],
		});
		expect(diffModelVisibility([], tools, [app], tools)).toEqual({
			hidden: [],
			shown: ['close_task'],
		});
		expect(diffModelVisibility([app], tools, [app], tools)).toBeUndefined();
	});

	it('does not name an app-only tool that another app shares with the model', () => {
		const other = { ...app, id: 'other', appOnlyToolIds: [], sharedToolIds: ['write'] };
		expect(diffModelVisibility([app, other], tools, [], tools)).toBeUndefined();
	});
});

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
