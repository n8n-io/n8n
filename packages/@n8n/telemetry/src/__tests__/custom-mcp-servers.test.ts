import { TELEMETRY_EVENT } from '../telemetry-events';
import { getEventValidationError } from '../validate';

const events = TELEMETRY_EVENT.CUSTOM_MCP_SERVERS;
const builderEvents = [
	events.USER_CREATED_CUSTOM_MCP_SERVER,
	events.USER_ADDED_TOOL_TO_CUSTOM_MCP_SERVER,
	events.USER_DRAFTED_TOOL_OF_CUSTOM_MCP_SERVER,
	events.USER_BLOCKED_PERSON_FROM_CUSTOM_MCP_SERVER,
	events.USER_RESTORED_ACCESS_TO_CUSTOM_MCP_SERVER,
	events.USER_CHANGED_CUSTOM_MCP_SERVER_URL,
	events.USER_DELETED_CUSTOM_MCP_SERVER,
];
const clientEvents = [
	events.USER_CONNECTED_TO_CUSTOM_MCP_SERVER,
	events.USER_CALLED_CUSTOM_MCP_SERVER_TOOL,
	events.USER_READ_CUSTOM_MCP_SERVER_SKILL,
];
const backendEvents = [...builderEvents, ...clientEvents];
// The share page also works without a sign-in, so these events can have no `user_id`.
const sharePageEvents = [
	events.USER_VIEWED_MCP_SERVER_SHARE_PAGE,
	events.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE,
];
// The editor sends these, and the editor telemetry adds the user itself.
const editorEvents = [
	events.USER_STARTED_ADDING_TOOL_TO_CUSTOM_MCP_SERVER,
	events.USER_TOGGLED_CUSTOM_MCP_SERVERS,
];

describe('custom MCP server events', () => {
	it('has the backend events of the build spec, the skill read event, the draft event, the URL change event, the two share page events, the add start event, and the switch event', () => {
		expect(Object.values(events)).toEqual(
			expect.arrayContaining([...backendEvents, ...sharePageEvents, ...editorEvents]),
		);
		expect(Object.keys(events)).toHaveLength(14);
	});

	it('accepts the switch event with the resulting state', () => {
		for (const state of [true, false]) {
			expect(getEventValidationError(events.USER_TOGGLED_CUSTOM_MCP_SERVERS, { state })).toBeNull();
		}
	});

	it('accepts the start of an add from Set up and from Create workflow', () => {
		for (const method of ['setup', 'create_workflow']) {
			expect(
				getEventValidationError(events.USER_STARTED_ADDING_TOOL_TO_CUSTOM_MCP_SERVER, {
					server_id: 'server-1',
					tool_kind: 'workflow',
					method,
				}),
			).toBeNull();
		}
	});

	it.each(backendEvents.map((event) => [event.name, event]))(
		'%s needs the user id, because PostHog drops a backend event without it',
		(_name, event) => {
			const shape = event.properties.shape as Record<
				string,
				{ safeParse(v: unknown): { success: boolean } }
			>;
			expect(shape.user_id.safeParse(undefined).success).toBe(false);
		},
	);

	it.each(builderEvents.map((event) => [event.name, event]))(
		'%s says if the action came from the UI, the Assistant, or the n8n MCP',
		(_name, event) => {
			const shape = event.properties.shape as Record<
				string,
				{ safeParse(v: unknown): { success: boolean } }
			>;
			expect(shape.source.safeParse('ui').success).toBe(true);
			expect(shape.source.safeParse('assistant').success).toBe(true);
			expect(shape.source.safeParse('mcp').success).toBe(true);
			expect(shape.source.safeParse('api').success).toBe(false);
		},
	);

	it('records the draft of one input description', () => {
		const shape = events.USER_DRAFTED_TOOL_OF_CUSTOM_MCP_SERVER.properties.shape;
		expect(shape.field.safeParse('inputDescription').success).toBe(true);
		expect(shape.field.safeParse('both').success).toBe(true);
	});

	it.each(clientEvents.map((event) => [event.name, event]))(
		'%s has no source, because an AI client starts it',
		(_name, event) => {
			expect(Object.keys(event.properties.shape)).not.toContain('source');
		},
	);

	it('accepts a share page view without a sign-in', () => {
		expect(
			getEventValidationError(events.USER_VIEWED_MCP_SERVER_SHARE_PAGE, {
				server_id: 'server-1',
				signed_in: false,
				can_connect: false,
				result: 'found',
			}),
		).toBeNull();
	});

	it('accepts a share page view that finds no server, without a server id', () => {
		expect(
			getEventValidationError(events.USER_VIEWED_MCP_SERVER_SHARE_PAGE, {
				user_id: 'user-1',
				signed_in: true,
				can_connect: false,
				result: 'not_found',
			}),
		).toBeNull();
	});

	it('accepts a click from the Connect modal, and refuses an unknown method or surface', () => {
		const click = {
			server_id: 'server-1',
			client: 'cursor',
			method: 'deep_link',
			surface: 'connect_modal',
		};
		const event = events.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE;

		expect(getEventValidationError(event, click)).toBeNull();
		expect(getEventValidationError(event, { ...click, method: 'open' })).not.toBeNull();
		expect(getEventValidationError(event, { ...click, surface: 'menu' })).not.toBeNull();
	});

	it('accepts a draft for one field, and refuses an unknown status', () => {
		const draft = {
			server_id: 'server-1',
			user_id: 'user-1',
			field: 'toolName',
			status: 'drafted',
			source: 'ui',
		};

		expect(
			getEventValidationError(events.USER_DRAFTED_TOOL_OF_CUSTOM_MCP_SERVER, draft),
		).toBeNull();
		expect(
			getEventValidationError(events.USER_DRAFTED_TOOL_OF_CUSTOM_MCP_SERVER, {
				...draft,
				status: 'timeout',
			}),
		).not.toBeNull();
	});

	it('accepts a tool call from a client', () => {
		expect(
			getEventValidationError(events.USER_CALLED_CUSTOM_MCP_SERVER_TOOL, {
				server_id: 'server-1',
				user_id: 'user-1',
				client_name: 'Claude Code',
				tool_kind: 'workflow',
				status: 'error',
				duration_ms: 120,
			}),
		).toBeNull();
	});

	it('accepts a URL change with the connection count, and refuses a negative count', () => {
		const changed = {
			server_id: 'server-1',
			user_id: 'user-1',
			connection_count: 3,
			source: 'ui',
		};

		expect(getEventValidationError(events.USER_CHANGED_CUSTOM_MCP_SERVER_URL, changed)).toBeNull();
		expect(
			getEventValidationError(events.USER_CHANGED_CUSTOM_MCP_SERVER_URL, {
				...changed,
				connection_count: -1,
			}),
		).not.toBeNull();
	});
});
