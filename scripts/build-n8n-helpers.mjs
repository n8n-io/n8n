import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_FAILURE_OUTPUT_CHARS = 4000;

function truncateFailureOutput(text) {
	if (text.length <= MAX_FAILURE_OUTPUT_CHARS) return text;
	return `(truncated)\n${text.slice(-MAX_FAILURE_OUTPUT_CHARS)}`;
}

// Report useful command details without printing the raw error object or environment.
export function formatBuildFailure(error) {
	if (error === null || typeof error !== 'object') return String(error);

	const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : '';
	let message = typeof error.message === 'string' ? error.message.trim() : '';
	// zx repeats stderr in its message and adds the exit code and signal at the end.
	if (stderr && message.startsWith(stderr)) message = message.slice(stderr.length).trim();
	message = message.replace(/(?:\n\s*(?:exit code|signal):[^\n]*)+$/, '').trim();

	const lines = [];
	if (stderr) lines.push(`stderr:\n${truncateFailureOutput(stderr)}`);
	if (message) lines.push(`message:\n${truncateFailureOutput(message)}`);
	if (typeof error.code === 'string') lines.push(`code: ${error.code}`);
	if (error.signal) lines.push(`signal: ${error.signal}`);
	if (error.exitCode != null) lines.push(`exit code: ${error.exitCode}`);
	return lines.join('\n');
}

export async function withTemporaryDirectory(prefix, useDirectory) {
	const directory = await mkdtemp(join(tmpdir(), prefix));
	try {
		return await useDirectory(directory);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}
