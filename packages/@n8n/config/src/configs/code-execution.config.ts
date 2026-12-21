import { Time } from '@n8n/constants';
import { z } from 'zod/v4';

import { Config, Env, Nested } from '../decorators';
import { positiveIntSchema } from '../schemas';

const codeExecutionBackendSchema = z.enum(['task-runners', 'sandbox']);

export type CodeExecutionBackendType = z.infer<typeof codeExecutionBackendSchema>;

// Only `execution` is supported for now. `workflow` and `project` come later.
const codeSandboxScopeSchema = z.enum(['execution']);

export type CodeSandboxScope = z.infer<typeof codeSandboxScopeSchema>;

@Config
export class CodeSandboxConfig {
	/**
	 * Experimental and not ready for production use. Base URL of the code sandbox
	 * service, for example `https://code-sandbox.example.com`. Required when
	 * `N8N_CODE_TASKS_BACKEND` is `sandbox`.
	 */
	@Env('N8N_CODE_SANDBOX_URL')
	url: string = '';

	/**
	 * Experimental and not ready for production use. API key n8n uses to
	 * authenticate with the code sandbox service. Required when
	 * `N8N_CODE_TASKS_BACKEND` is `sandbox`. With Engine v2, all `n8n engine`
	 * processes need a key of the same tenant, because a process can close only
	 * the code sandboxes of its tenant.
	 */
	@Env('N8N_CODE_SANDBOX_API_KEY')
	apiKey: string = '';

	/**
	 * Experimental and not ready for production use. Which tasks can share a
	 * sandbox. Currently the only allowed value is `execution`, which gives each
	 * execution its own sandboxes.
	 */
	@Env('N8N_CODE_SANDBOX_SCOPE', codeSandboxScopeSchema)
	scope: CodeSandboxScope = 'execution';

	/**
	 * Experimental and not ready for production use. How long, in seconds, a
	 * Code node task can run in the code sandbox before the sandbox stops it.
	 * Must be greater than 0. The sandbox service lowers a value above its own
	 * maximum. With Engine v2, all `n8n engine` processes need the same value,
	 * because the process that closes the code sandboxes of an execution that
	 * starts to wait gives the tasks that still run this time to finish.
	 */
	@Env('N8N_CODE_SANDBOX_TASK_TIMEOUT_SECONDS', positiveIntSchema)
	taskTimeoutSeconds: number = 1 * Time.minutes.toSeconds;

	/**
	 * Experimental and not ready for production use. Volume publisher API key
	 * of the code sandbox service. When set, n8n publishes the runtime that Code
	 * nodes need to the code sandbox service, and publishes it again if the
	 * service loses it. When unset, you must publish the runtime yourself.
	 */
	@Env('N8N_CODE_SANDBOX_VOLUME_PUBLISHER_API_KEY')
	volumePublisherApiKey: string = '';

	/**
	 * Experimental and not ready for production use. Where n8n gets the
	 * JavaScript runtime archive that it publishes to the code sandbox service.
	 * An `https://` URL or a `file://` path, for example
	 * `file:///data/code-runtime.tar.gz`. When unset, n8n downloads the archive
	 * of its own version and CPU architecture from the n8n GitHub releases.
	 */
	@Env('N8N_CODE_SANDBOX_JS_RUNTIME_VOLUME_URL')
	jsRuntimeVolumeUrl: string = '';
}

@Config
export class CodeExecutionConfig {
	/**
	 * Where n8n runs the code of Code nodes. One of `task-runners` or `sandbox`.
	 * The `sandbox` backend is experimental and isn't ready for production use.
	 * When set to `sandbox`, you must also set `N8N_CODE_SANDBOX_URL` and
	 * `N8N_CODE_SANDBOX_API_KEY`. With Engine v2, every `n8n engine` process
	 * needs these three settings, whatever its roles, because each role closes
	 * the code sandboxes of the executions that it sees stop. A process with
	 * another backend closes none, and the sandboxes stay until their idle
	 * timeout. A process with `sandbox` and no URL or no API key does not start.
	 */
	@Env('N8N_CODE_TASKS_BACKEND', codeExecutionBackendSchema)
	backend: CodeExecutionBackendType = 'task-runners';

	@Nested
	sandbox: CodeSandboxConfig;
}
