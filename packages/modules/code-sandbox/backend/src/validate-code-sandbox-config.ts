import type { CodeSandboxConfig } from '@n8n/config';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';

import { InvalidCodeSandboxConfigError } from './errors/invalid-code-sandbox-config.error';

/** A `file:` URL that names a path on this host. */
function isLocalFileUrl(url: URL): boolean {
	try {
		fileURLToPath(url);
		return true;
	} catch {
		return false;
	}
}

/** An empty value means the release archive of this n8n version. */
function isEmptyOrArchiveUrl(value: string): boolean {
	const url = URL.parse(value);
	return (
		value === '' || url?.protocol === 'https:' || (url?.protocol === 'file:' && isLocalFileUrl(url))
	);
}

/**
 * Fails startup when the sandbox settings are invalid. There is no fallback
 * to task runners, so a bad config must not wait until the first Code node runs.
 */
export function validateCodeSandboxConfig(config: CodeSandboxConfig) {
	const codeSandboxConfigSchema = z.object({
		url: z.url({
			protocol: /^https?$/,
			error: 'Set `N8N_CODE_SANDBOX_URL` to a valid http or https URL.',
		}),
		apiKey: z.string().min(1, 'Set `N8N_CODE_SANDBOX_API_KEY`.'),
		jsRuntimeVolumeUrl: z
			.string()
			.refine(
				isEmptyOrArchiveUrl,
				'Set `N8N_CODE_SANDBOX_JS_RUNTIME_VOLUME_URL` to an https URL or a file URL.',
			),
	});

	const result = codeSandboxConfigSchema.safeParse(config);
	if (!result.success) {
		throw new InvalidCodeSandboxConfigError(result.error.issues.map((issue) => issue.message));
	}
}
