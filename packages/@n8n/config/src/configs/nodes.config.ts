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

@Config
export class NodesConfig {
	/** Node types to load. Includes all if unspecified. @example '["n8n-nodes-base.hackerNews"]' */
	@Env('NODES_INCLUDE')
	include: JsonStringArray = [];

	/** Node types not to load. Excludes none if unspecified. @example '["n8n-nodes-base.hackerNews"]' */
	@Env('NODES_EXCLUDE')
	exclude: JsonStringArray = [];

<<<<<<< HEAD
	/** Node type to use as error trigger */
=======
	/**
	 * Node types that stay available when a hardening rule disables or blocks them, as a JSON
	 * array, for example `["n8n-nodes-base.git"]`. The node's tool variants stay available too.
	 * Restart n8n after you change it.
	 */
	@Env('N8N_OVERRIDE_SOFT_EXCLUDE')
	overrideSoftExclude: JsonStringArray = [];

	/** Node type name used as the default error trigger when workflow execution fails. */
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
	@Env('NODES_ERROR_TRIGGER_TYPE')
	errorTriggerType: string = 'n8n-nodes-base.errorTrigger';

	/** Whether to enable Python execution on the Code node. */
	@Env('N8N_PYTHON_ENABLED')
	pythonEnabled: boolean = true;
}
