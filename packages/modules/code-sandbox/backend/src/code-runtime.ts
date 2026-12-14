import { getN8nVersion } from '@n8n/backend-common';
import type { CodeRuntime } from '@n8n/sandbox-client';

export interface CodeRuntimeRef {
	runtime: CodeRuntime;
	runtimeVersion: string;
}

/** The JavaScript runtime of this n8n version. */
export function jsRuntime(): CodeRuntimeRef {
	return { runtime: 'n8n-js', runtimeVersion: getN8nVersion() };
}
