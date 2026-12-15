import { isSafeObjectKey } from './instance-ai.schema';

const GENERATED_WORKFLOW_ID = /^[0-9A-Za-z]{16}$/;

// Also accepts UUIDs and legacy numeric ids. The first character cannot be `-`,
// so the id cannot be read as a command-line option.
const SOURCE_WORKFLOW_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,35}$/;

// Source control writes `<id>.json`, and Windows cannot check out these file names.
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Whether the id has the format of ids that n8n generates. */
export function isGeneratedWorkflowId(id: string): boolean {
	return GENERATED_WORKFLOW_ID.test(id);
}

/** Whether the id is safe to keep when it comes from an import, a promotion or source control. */
export function isValidSourceWorkflowId(id: string): boolean {
	return SOURCE_WORKFLOW_ID.test(id) && isSafeObjectKey(id) && !WINDOWS_RESERVED_NAME.test(id);
}
