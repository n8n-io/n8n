import { $ } from 'zx';

/**
 * On Windows, zx runs commands in Git Bash. Bash reads the backslashes of a Windows path as
 * escapes, and some tools, such as GNU tar, read `C:` as a remote host. This makes every
 * interpolated Windows path take the Git Bash form `/c/...`, which Git Bash converts back when it
 * starts a Windows program. Does nothing on other platforms.
 */
export function useGitBashPaths() {
	if (process.platform !== 'win32') return;

	const quote = $.quote;
	const toBashPath = (arg) =>
		arg.replaceAll('\\', '/').replace(/^([A-Za-z]):\//, (_, drive) => `/${drive.toLowerCase()}/`);
	$.quote = (arg) => quote(typeof arg === 'string' ? toBashPath(arg) : arg);
}
