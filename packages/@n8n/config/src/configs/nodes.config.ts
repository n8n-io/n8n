import { z } from 'zod/v4';

import { Config, Env } from '../decorators';

function isStringArray(input: unknown): input is string[] {
	return Array.isArray(input) && input.every((item) => typeof item === 'string');
}

class JsonStringArray extends Array<string> {
	constructor(str: string) {
		super();

		let parsed: unknown;

		try {
			parsed = JSON.parse(str);
		} catch {
			return [];
		}

		return isStringArray(parsed) ? parsed : [];
	}
}

const deprecatedNodeVersionsSchema = z
	.string()
	.transform((value, ctx): unknown => {
		if (value === '') return [];
		try {
			return JSON.parse(value);
		} catch {
			ctx.addIssue({ code: 'custom', message: 'must be a JSON array of strings' });
			return z.NEVER;
		}
	})
	// A non-string element stays in the list as text, so only that entry is ignored with a warning.
	.pipe(z.array(z.unknown()))
	.transform((entries) =>
		entries.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry))),
	);

@Config
export class NodesConfig {
	/** Node types to load. If empty, all available nodes are loaded. Example: `["n8n-nodes-base.hackerNews"]`. */
	@Env('NODES_INCLUDE')
	include: JsonStringArray = [];

	/**
	 * Node types to exclude from loading. Default excludes `ExecuteCommand` and `LocalFileTrigger` for security.
	 * Set to an empty array to allow all node types.
	 * Generated tool variants are accepted too. The base node stays available.
	 *
	 * @example '["n8n-nodes-base.hackerNews", "n8n-nodes-base.dateTimeTool"]'
	 */
	@Env('NODES_EXCLUDE')
	exclude: JsonStringArray = ['n8n-nodes-base.executeCommand', 'n8n-nodes-base.localFileTrigger'];

	/**
	 * Node types that stay available when a hardening rule disables or blocks them, as a JSON
	 * array, for example `["n8n-nodes-base.git"]`. The node's tool variants stay available too.
	 * Restart n8n after you change it.
	 */
	@Env('N8N_OVERRIDE_SOFT_EXCLUDE')
	overrideSoftExclude: JsonStringArray = [];

	/**
	 * Node versions to treat as deprecated on this instance, as a JSON array of
	 * `<nodeType>@<version>` entries of base nodes, for example `["n8n-nodes-base.httpRequest@1"]`.
	 * n8n applies the rules of `N8N_DEPRECATED_NODES_BLOCK` to a listed version. Saved
	 * workflows keep running, but you can't add or change a node on that version, a
	 * sub-workflow from inline JSON, a URL or a file fails if it contains one, and agents and
	 * MCP servers can't use it as a tool. n8n also refuses a node that has no version when you
	 * list a version of that node, so set a version on such nodes first. The list has no
	 * effect when `N8N_DEPRECATED_NODES_BLOCK` is `false`, and n8n ignores a node's default
	 * or newest version unless you list every version of that node.
	 */
	@Env('N8N_DEPRECATED_NODE_VERSIONS', deprecatedNodeVersionsSchema)
	deprecatedNodeVersions: string[] = [];

	/** Node type name used as the default error trigger when workflow execution fails. */
	@Env('NODES_ERROR_TRIGGER_TYPE')
	errorTriggerType: string = 'n8n-nodes-base.errorTrigger';

	/** Whether to enable Python execution on the Code node. */
	@Env('N8N_PYTHON_ENABLED')
	pythonEnabled: boolean = true;

	/** Memory limit in MB for the Merge node's SQL sandbox. */
	@Env('NODES_MERGE_SQL_SANDBOX_MEMORY_LIMIT_MB', z.coerce.number().int().positive())
	mergeSqlSandboxMemoryLimitMb: number = 64;

	/**
	 * Refuse deprecated nodes. Saving or importing a workflow fails if it adds or
	 * changes one. A sub-workflow from inline JSON, a URL or a file, or a single
	 * node run by n8n Assistant, fails if it contains one. Saved workflows that
	 * already contain deprecated nodes keep running. Set to `false` to turn this
	 * off, for example to import older backups.
	 */
	@Env('N8N_DEPRECATED_NODES_BLOCK')
	blockDeprecated: boolean = true;
}
