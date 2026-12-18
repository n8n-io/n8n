import { z } from 'zod/v4';

import { TELEMETRY_EVENT } from '../telemetry-events';
import { getEventValidationError } from '../validate';

const events = TELEMETRY_EVENT.CUSTOM_MCP_SERVERS;
const builderEvents = [
	events.USER_CREATED_CUSTOM_MCP_SERVER,
	events.USER_UPDATED_CUSTOM_MCP_SERVER,
	events.USER_ADDED_TOOL_TO_CUSTOM_MCP_SERVER,
	events.USER_UPDATED_CUSTOM_MCP_SERVER_TOOL,
	events.USER_REMOVED_TOOL_FROM_CUSTOM_MCP_SERVER,
	events.USER_DRAFTED_TOOL_OF_CUSTOM_MCP_SERVER,
	events.USER_BLOCKED_PERSON_FROM_CUSTOM_MCP_SERVER,
	events.USER_RESTORED_ACCESS_TO_CUSTOM_MCP_SERVER,
	events.USER_CHANGED_CUSTOM_MCP_SERVER_URL,
	events.USER_PUBLISHED_CUSTOM_MCP_SERVER,
	events.USER_UNPUBLISHED_CUSTOM_MCP_SERVER,
	events.USER_DELETED_CUSTOM_MCP_SERVER,
	events.CUSTOM_MCP_SERVER_BUILDER_ACTION_FAILED,
];
const clientEvents = [
	events.USER_CONNECTED_TO_CUSTOM_MCP_SERVER,
	events.USER_CALLED_CUSTOM_MCP_SERVER_TOOL,
	events.USER_READ_CUSTOM_MCP_SERVER_SKILL,
	events.USER_READ_CUSTOM_MCP_SERVER_FILE,
	events.CUSTOM_MCP_SERVER_AGENT_RUN_STOPPED,
	events.CUSTOM_MCP_CLIENT_INITIALIZED,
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
	events.USER_VIEWED_CUSTOM_MCP_SERVERS_TAB,
	events.USER_COPIED_CUSTOM_MCP_SERVER_URL,
	events.USER_OPENED_ASSISTANT_ON_CUSTOM_MCP_SERVER_PAGE,
	events.USER_CLICKED_CLIENT_IN_CUSTOM_MCP_SERVER_CONNECT_MODAL,
];
// Instance-level events describe the instance, not a person (BigQuery only).
const instanceEvents = [
	events.CUSTOM_MCP_SERVERS_SNAPSHOT,
	events.CUSTOM_MCP_SERVER_REQUESTS_SUMMARY,
];

describe('custom MCP server events', () => {
	it('contains all registered custom MCP server events', () => {
		const all = [...backendEvents, ...sharePageEvents, ...editorEvents, ...instanceEvents];
		expect(Object.values(events)).toEqual(expect.arrayContaining(all));
		expect(Object.keys(events)).toHaveLength(all.length);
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
			const schemas =
				event.properties instanceof z.ZodUnion ? event.properties.options : [event.properties];
			for (const schema of schemas) {
				expect(schema.shape.user_id.safeParse(undefined).success).toBe(false);
			}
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
			const schemas =
				event.properties instanceof z.ZodUnion ? event.properties.options : [event.properties];
			for (const schema of schemas) {
				expect(Object.keys(schema.shape)).not.toContain('source');
			}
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

	it('accepts share page clicks (signed in or signed out) and Connect modal clicks separately', () => {
		const shareClick = {
			server_id: 'server-1',
			client: 'cursor',
			method: 'deep_link',
			signed_in: false,
		};
		expect(
			getEventValidationError(events.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE, shareClick),
		).toBeNull();
		expect(
			getEventValidationError(events.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE, {
				...shareClick,
				method: 'open',
			}),
		).not.toBeNull();

		expect(
			getEventValidationError(events.USER_CLICKED_CLIENT_IN_CUSTOM_MCP_SERVER_CONNECT_MODAL, {
				server_id: 'server-1',
				client: 'cursor',
				method: 'deep_link',
			}),
		).toBeNull();
	});

	it('accepts builder update, remove, delete, and draft events with new properties', () => {
		expect(
			getEventValidationError(events.USER_UPDATED_CUSTOM_MCP_SERVER, {
				server_id: 'server-1',
				user_id: 'user-1',
				fields: ['name', 'description'],
				source: 'ui',
			}),
		).toBeNull();

		expect(
			getEventValidationError(events.USER_UPDATED_CUSTOM_MCP_SERVER_TOOL, {
				server_id: 'server-1',
				user_id: 'user-1',
				tool_id: 'tool-1',
				tool_kind: 'workflow',
				fields: ['tool_name', 'inputs'],
				draft_source: 'edited',
				source: 'ui',
			}),
		).toBeNull();

		expect(
			getEventValidationError(events.USER_REMOVED_TOOL_FROM_CUSTOM_MCP_SERVER, {
				server_id: 'server-1',
				user_id: 'user-1',
				tool_id: 'tool-1',
				tool_kind: 'workflow',
				tool_age_seconds: 120,
				source: 'assistant',
				thread_id: 'thread-1',
			}),
		).toBeNull();

		expect(
			getEventValidationError(events.USER_DELETED_CUSTOM_MCP_SERVER, {
				server_id: 'server-1',
				project_id: 'project-1',
				user_id: 'user-1',
				server_age_seconds: 3600,
				tool_count: 4,
				source: 'ui',
			}),
		).toBeNull();

		const draft = {
			server_id: 'server-1',
			user_id: 'user-1',
			field: 'toolName',
			status: 'drafted',
			duration_ms: 420,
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

	it.each([
		{ target: 'published', version_number: 1, is_preview: false },
		{ target: 'preview', version_number: null, is_preview: true },
	])('accepts $target tool calls and connections', ({ target, version_number, is_preview }) => {
		expect(
			getEventValidationError(events.USER_CALLED_CUSTOM_MCP_SERVER_TOOL, {
				server_id: 'server-1',
				user_id: 'user-1',
				tool_id: 'tool-1',
				client_name: 'Claude Code',
				client_brand: 'claude',
				client_type: 'cli',
				is_creator: true,
				tool_kind: 'agent',
				version_number,
				is_preview,
				status: 'unfinished',
				error_reason: 'still_running',
				duration_ms: 50_000,
				result_bytes: 256,
			}),
		).toBeNull();

		expect(
			getEventValidationError(events.USER_CONNECTED_TO_CUSTOM_MCP_SERVER, {
				server_id: 'server-1',
				user_id: 'user-1',
				client_name: 'Cursor',
				client_brand: 'cursor',
				client_type: 'ide',
				is_creator: false,
				target,
			}),
		).toBeNull();
	});

	it.each([{ file_id: 'file-1' }, { collection_id: 'collection-1' }])(
		'accepts a file read from %o',
		(source) => {
			expect(
				getEventValidationError(events.USER_READ_CUSTOM_MCP_SERVER_FILE, {
					server_id: 'server-1',
					user_id: 'user-1',
					client_name: 'Claude Code',
					client_brand: 'claude',
					client_type: 'cli',
					...source,
					via: 'resource',
				}),
			).toBeNull();
		},
	);

	it('accepts skill read, agent hard stop, and client initialize events', () => {
		expect(
			getEventValidationError(events.USER_READ_CUSTOM_MCP_SERVER_SKILL, {
				server_id: 'server-1',
				user_id: 'user-1',
				client_name: 'Claude Code',
				client_brand: 'claude',
				client_type: 'cli',
				skill_id: 'skill-1',
			}),
		).toBeNull();

		expect(
			getEventValidationError(events.CUSTOM_MCP_SERVER_AGENT_RUN_STOPPED, {
				server_id: 'server-1',
				user_id: 'user-1',
				tool_id: 'tool-1',
				duration_ms: 300_000,
			}),
		).toBeNull();

		expect(
			getEventValidationError(events.CUSTOM_MCP_CLIENT_INITIALIZED, {
				server_id: 'server-1',
				user_id: 'user-1',
				client_name: 'Claude Code',
				client_brand: 'claude',
				client_type: 'cli',
				client_version: '1.2.3',
				protocol_version: '2025-06-18',
				capabilities: ['extensions', 'roots'],
				extensions: ['io.modelcontextprotocol/skills'],
			}),
		).toBeNull();
	});

	it('accepts the daily snapshot and hourly requests summary events', () => {
		expect(
			getEventValidationError(events.CUSTOM_MCP_SERVERS_SNAPSHOT, {
				enabled: true,
				server_count: 3,
				project_count: 2,
				servers_without_tools: 1,
				tool_count_by_kind: { workflow: 4, agent: 1, node: 0, skill: 2 },
				broken_tool_count_by_reason: { deleted: 1 },
				active_connection_count: 5,
				blocked_person_count: 1,
			}),
		).toBeNull();

		expect(
			getEventValidationError(events.CUSTOM_MCP_SERVER_REQUESTS_SUMMARY, {
				requests: JSON.stringify([
					{ method: 'tools/call', outcome: 'ok', count: 10 },
					{ method: 'tools/call', outcome: 'rpc_error', count: 2 },
				]),
				durations: JSON.stringify([
					{ method: 'tools/call', count: 12, p50: 120, p95: 450, max: 900 },
				]),
				oauth: JSON.stringify([{ step: 'consent', outcome: 'denied', count: 1 }]),
				server_count_with_requests: 2,
			}),
		).toBeNull();
	});

	it('marks the events that have no user_id on purpose', () => {
		expect(events.CUSTOM_MCP_SERVERS_SNAPSHOT.userIdOptional).toBe(true);
		expect(events.CUSTOM_MCP_SERVER_REQUESTS_SUMMARY.userIdOptional).toBe(true);
		expect(events.USER_VIEWED_MCP_SERVER_SHARE_PAGE.userIdOptional).toBe(true);
		expect(events.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE.userIdOptional).toBe(true);
		expect(
			(events.USER_CALLED_CUSTOM_MCP_SERVER_TOOL as { userIdOptional?: true }).userIdOptional,
		).toBeUndefined();
	});

	it('accepts a URL or share link copy with its source, and an old copy without one', () => {
		expect(
			getEventValidationError(events.USER_COPIED_CUSTOM_MCP_SERVER_URL, {
				server_id: 'server-1',
				link: 'share_link',
				source: 'list_card',
			}),
		).toBeNull();
		expect(
			getEventValidationError(events.USER_COPIED_CUSTOM_MCP_SERVER_URL, { server_id: 'server-1' }),
		).toBeNull();
		expect(
			getEventValidationError(events.USER_COPIED_CUSTOM_MCP_SERVER_URL, {
				server_id: 'server-1',
				source: 'somewhere',
			}),
		).not.toBeNull();
	});

	it('accepts a publish with the version number and the capability counts, and refuses version 0', () => {
		const published = {
			server_id: 'server-1',
			project_id: 'project-1',
			user_id: 'user-1',
			version_number: 4,
			capability_count: 6,
			changed_capability_count: 2,
			first_publish: false,
			source: 'ui',
		};

		expect(getEventValidationError(events.USER_PUBLISHED_CUSTOM_MCP_SERVER, published)).toBeNull();
		expect(
			getEventValidationError(events.USER_PUBLISHED_CUSTOM_MCP_SERVER, {
				...published,
				version_number: 0,
			}),
		).not.toBeNull();
	});

	it('accepts an unpublish with the previous version number and rejects version 0', () => {
		const unpublished = {
			server_id: 'server-1',
			project_id: 'project-1',
			user_id: 'user-1',
			version_number: 4,
			source: 'ui',
		};

		expect(
			getEventValidationError(events.USER_UNPUBLISHED_CUSTOM_MCP_SERVER, unpublished),
		).toBeNull();
		expect(
			getEventValidationError(events.USER_UNPUBLISHED_CUSTOM_MCP_SERVER, {
				...unpublished,
				version_number: 0,
			}),
		).not.toBeNull();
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

	it('accepts builder action failure events with and without optional server_id, tool_kind, and thread_id', () => {
		const createFailure = {
			action: 'create_server',
			error_reason: 'conflict',
			error_name: 'McpServerUrlTakenError',
			user_id: 'user-1',
			source: 'ui',
		};
		expect(
			getEventValidationError(events.CUSTOM_MCP_SERVER_BUILDER_ACTION_FAILED, createFailure),
		).toBeNull();

		expect(
			getEventValidationError(events.CUSTOM_MCP_SERVER_BUILDER_ACTION_FAILED, {
				action: 'add_tool',
				error_reason: 'permission',
				error_name: 'ForbiddenError',
				server_id: 'server-1',
				tool_kind: 'agent',
				user_id: 'user-1',
				source: 'assistant',
				thread_id: 'thread-1',
			}),
		).toBeNull();

		expect(
			getEventValidationError(events.CUSTOM_MCP_SERVER_BUILDER_ACTION_FAILED, {
				...createFailure,
				action: 'draft_tool',
			}),
		).not.toBeNull();

		expect(
			getEventValidationError(events.CUSTOM_MCP_SERVER_BUILDER_ACTION_FAILED, {
				...createFailure,
				error_reason: 'unknown',
			}),
		).not.toBeNull();
	});
});
