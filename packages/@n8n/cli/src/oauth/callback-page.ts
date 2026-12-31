export interface CallbackPage {
	title: string;
	description: string;
	connected: boolean;
}

const LOGO_PATH =
	'M48 96C52.5 96 54 94.5 54 90V78C54 60 60 54 78 54H90C108 54 114 60 114 78V90C114 94.5 115.5 96 120 96C124.5 96 126 94.5 126 90V78C126 60 132 54 150 54H162C180 54 186 60 186 78V90C186 94.5 187.5 96 192 96C196.5 96 198 94.5 198 90V78C198 60 204 54 222 54H234C238.5 54 240 52.5 240 48C240 43.5 238.5 42 234 42H222C204 42 198 36 198 18V6C198 1.5 196.5 0 192 0C187.5 0 186 1.5 186 6V18C186 36 180 42 162 42H150C132 42 126 36 126 18V6C126 1.5 124.5 0 120 0C115.5 0 114 1.5 114 6V18C114 36 108 42 90 42H78C60 42 54 36 54 18V6C54 1.5 52.5 0 48 0C43.5 0 42 1.5 42 6V18C42 36 36 42 18 42H6C1.5 42 0 43.5 0 48C0 52.5 1.5 54 6 54H18C36 54 42 60 42 78V90C42 94.5 43.5 96 48 96Z';

const FAVICON = `data:image/svg+xml,${encodeURIComponent(
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -72 240 240"><path d="${LOGO_PATH}" fill="#FF91AC"/></svg>`,
)}`;

// Copies the design tokens that the consent screen of the editor uses.
const STYLES = `
:root {
	color-scheme: light dark;
	--page: oklch(97.02% 0 89.88);
	--surface: oklch(100% 0 89.88);
	--border: rgb(0 0 0 / 0.05);
	--shadow: rgb(0 0 0 / 0.1);
	--text: oklch(20.46% 0 89.88);
	--text-subtle: oklch(38.67% 0 89.88);
	--success: oklch(63.2% 0.186 147.37);
	--danger: oklch(58.3% 0.2387 28.48);
}
@media (prefers-color-scheme: dark) {
	:root {
		--page: oklch(31.71% 0 89.88);
		--surface: oklch(26.86% 0 89.88);
		--border: rgb(255 255 255 / 0.1);
		--shadow: rgb(0 0 0 / 0.25);
		--text: oklch(100% 0 89.88);
		--text-subtle: oklch(92.19% 0 89.88);
		--success: oklch(79.14% 0.2091 151.66);
		--danger: oklch(70.22% 0.1892 22.23);
	}
}
* { box-sizing: border-box; }
body {
	margin: 0;
	padding: 2rem 1rem;
	background: var(--page);
	color: var(--text);
	font-family: 'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
	line-height: 1.5;
}
main {
	max-width: 36rem;
	margin: clamp(0px, calc(10vh - 3rem), 4rem) auto 0;
	padding: 2rem;
	background: var(--surface);
	border: 1px solid var(--border);
	border-radius: 1rem;
	box-shadow: 0 4px 6px -1px var(--shadow), 0 2px 4px -2px var(--shadow);
	text-align: center;
}
.connection { display: flex; align-items: center; justify-content: center; gap: 0.75rem; }
.tile {
	display: flex;
	align-items: center;
	justify-content: center;
	width: 2.5rem;
	height: 2.5rem;
	border: 1px solid var(--border);
	border-radius: 0.5rem;
	box-shadow: 0 1px 2px -1px var(--shadow);
}
.line {
	display: flex;
	align-items: center;
	justify-content: center;
	width: 4rem;
	color: var(--success);
	background: linear-gradient(currentColor, currentColor) center / 100% 1.5px no-repeat;
}
.line.failed { color: var(--danger); }
.badge { display: flex; padding: 0 0.25rem; background: var(--surface); }
h1 { margin: 2rem 0 0.5rem; font-size: 1.125rem; font-weight: 600; }
p { margin: 0 0 1rem; color: var(--text-subtle); font-size: 0.875rem; }
`;

const icon = (paths: string) =>
	`<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

const TERMINAL_ICON = icon('<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>');
const CONNECTED_ICON = icon('<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>');
const FAILED_ICON = icon(
	'<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
);

/**
 * Render the page that the browser shows after the redirect to the CLI.
 * The page loads no external files, because the CLI serves it without internet access.
 * The text is not escaped: pass only fixed strings, never values from the request.
 */
export function renderCallbackPage({ title, description, connected }: CallbackPage): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - n8n CLI</title>
<link rel="icon" href="${FAVICON}">
<style>${STYLES}</style>
</head>
<body>
<main>
<div class="connection" aria-hidden="true">
<span class="tile">${TERMINAL_ICON}</span>
<span class="line${connected ? '' : ' failed'}"><span class="badge">${connected ? CONNECTED_ICON : FAILED_ICON}</span></span>
<span class="tile"><svg width="28" viewBox="0 0 240 96"><path d="${LOGO_PATH}" fill="#FF91AC"/></svg></span>
</div>
<h1>${title}</h1>
<p>${description}</p>
</main>
</body>
</html>`;
}
