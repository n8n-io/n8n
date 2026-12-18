/**
 * Experiment cleanup (P-GROX-1816 automation mining).
 *
 * Which node runs `read_node` allows. For this test the rule is general, so a
 * teammate can mine any connected app without a code change: a node of n8n's own
 * package (`n8n-nodes-base.*`) may run when its operation has a read name, and it is
 * not on the block list. `send`, `post`, `create`, `update`, `delete` and every other
 * name not in `READ_OPERATION_NAMES` are refused.
 *
 * The risk this accepts: a node could do a small write under a read name (for
 * example mark a message as read on `get`). Only the Slack, Gmail, Notion, Google
 * Drive, Google Docs and Linear reads were checked in their node source. Before this
 * reaches users, go back to a list of reviewed operations per node.
 */

/** Operation names that read. Adding a name means checking what it does in every node that uses it. */
export const READ_OPERATION_NAMES: ReadonlySet<string> = new Set([
	'get',
	'getAll',
	'list',
	'search',
	'read',
	'history',
	'replies',
	'member',
	'info',
	'getProfile',
	'getPresence',
	'getPermalink',
]);

/** Only n8n's own nodes run: community and AI nodes are refused, whatever their operation. */
export const READ_NODE_PACKAGE_PREFIX = 'n8n-nodes-base.';

/**
 * Nodes that are refused whatever their operation: each can send a request to any
 * address, read the instance's own files, run code or a query, or start another
 * workflow.
 */
export const READ_NODE_BLOCKED_TYPES: ReadonlySet<string> = new Set(
	[
		'httpRequest',
		'graphql',
		'code',
		'function',
		'functionItem',
		'executeCommand',
		'ssh',
		'ftp',
		'executeWorkflow',
		'executeWorkflowTrigger',
		'n8n',
		'postgres',
		'mySql',
		'microsoftSql',
		'oracleDb',
		'mongoDb',
		'redis',
		'snowflake',
		'questDb',
		'crateDb',
		'timescaleDb',
		'cockroachDb',
		'elasticsearch',
		'awsLambda',
		'webhook',
		'respondToWebhook',
		'emailSend',
		'readWriteFile',
		'readBinaryFile',
		'readBinaryFiles',
		'jinaAi',
		'peekalink',
	].map((name) => `${READ_NODE_PACKAGE_PREFIX}${name}`),
);
