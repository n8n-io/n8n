/**
 * Experiment cleanup (P-GROX-1816 automation mining).
 *
 * The node operations `read_node` may run. Everything on this list must only read.
 *
 * To add an app: add its node type with the resources and operations that read, check
 * each one in the node's source (an operation name alone can mislead), add a case to
 * `read-node.tool.test.ts`, and add a section on how to read it to the skill's
 * `references/mining-sources.md`. A test refuses any operation whose name is not in
 * `READ_OPERATION_NAMES`, so a write such as `send`, `post` or `update` cannot be added
 * by mistake; adding a new name there needs the same check of the node's source.
 *
 * Each node's default resource and operation is often a write (Slack posts a message,
 * Gmail sends one), so a run must name both: a missing one is refused, never filled
 * with the default.
 */
export const READ_OPERATION_NAMES: ReadonlySet<string> = new Set([
	'get',
	'getAll',
	'list',
	'search',
	'history',
	'replies',
	'member',
	'info',
	'getProfile',
	'getPresence',
	'getPermalink',
]);

export const READ_NODE_OPERATIONS: Readonly<
	Record<string, Readonly<Record<string, readonly string[]>>>
> = {
	'n8n-nodes-base.slack': {
		channel: ['get', 'getAll', 'history', 'replies', 'member'],
		message: ['search', 'getPermalink'],
		user: ['info', 'getAll', 'getProfile', 'getPresence'],
	},
	'n8n-nodes-base.gmail': {
		message: ['get', 'getAll'],
		thread: ['get', 'getAll'],
		label: ['get', 'getAll'],
	},
	'n8n-nodes-base.notion': {
		database: ['get', 'getAll', 'search'],
		dataSource: ['get', 'search'],
		databasePage: ['get', 'getAll'],
		page: ['get', 'search'],
		block: ['getAll'],
		user: ['get', 'getAll'],
	},
	'n8n-nodes-base.googleDrive': {
		fileFolder: ['search'],
		drive: ['get', 'list'],
	},
	'n8n-nodes-base.googleDocs': {
		document: ['get'],
	},
};

/** The apps on the list, by name, for the tool description. */
export const READ_NODE_APP_NAMES = 'Slack, Gmail, Notion, Google Drive and Google Docs';
