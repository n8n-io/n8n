import { simpleGit, type SimpleGit, type SimpleGitOptions } from 'simple-git';

/**
 * Creates a `simple-git` client without the 50 ms wait after each command that prints nothing.
 * An empty chunk at the end of the output is enough to skip that wait.
 */
export function createGit(options?: Partial<SimpleGitOptions>): SimpleGit {
	return simpleGit(options ?? {}).outputHandler((_command, stdout) => {
		stdout.once('end', () => stdout.emit('data', Buffer.alloc(0)));
	});
}
