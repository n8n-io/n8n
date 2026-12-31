import { spawn } from 'node:child_process';

function browserCommand(url: string): [string, string[]] {
	if (process.platform === 'darwin') return ['open', [url]];
	// `cmd /c start` treats `&` in the URL as a command separator.
	if (process.platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', url]];
	return ['xdg-open', [url]];
}

/** Best effort: the login command also prints the URL. */
export function openBrowser(url: string): void {
	const [command, args] = browserCommand(url);
	const child = spawn(command, args, { stdio: 'ignore', detached: true });
	child.on('error', () => {});
	child.unref();
}
