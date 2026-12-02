import type { AppFiles } from '../../storage/app-version-stores';

// Plain JavaScript, so the app builds with the scaffold dependencies and no type step.
const helpersJs = `export function messageOf(error) {
	return error instanceof Error && error.message ? error.message : 'Something went wrong.';
}

/** Runs a workflow of the app and throws when it does not finish. */
export async function runWorkflow(client, input) {
	const result = await client.run(input);
	if (result.status !== 'success') throw new Error(result.error ?? 'The workflow did not finish.');
	return result;
}

export function formatDate(value) {
	return value ? new Date(value).toLocaleString() : '';
}
`;

const styleCss = `:root {
	font-family: system-ui, sans-serif;
	color: #202020;
	background: #f6f6f8;
	--border: #dcdce2;
	--accent: #ff6d5a;
	--muted: #6b6b76;
}
* { box-sizing: border-box; }
body { margin: 0; }
.app { max-width: 64rem; margin: 0 auto; padding: 2rem 1rem; }
.header { display: flex; justify-content: space-between; align-items: flex-end; gap: 1rem; margin-bottom: 1.5rem; flex-wrap: wrap; }
h1 { margin: 0; font-size: 1.5rem; }
h2 { margin: 0; font-size: 1rem; }
h3 { margin: 0 0 0.5rem; font-size: 0.875rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
p { margin: 0.35rem 0 0; }
.muted { color: var(--muted); font-size: 0.875rem; }
.tabs, .filters, .actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
.filters { margin-bottom: 1rem; }
button { font: inherit; padding: 0.4rem 0.9rem; border: 1px solid var(--border); border-radius: 0.5rem; background: #fff; cursor: pointer; }
button.active { border-color: var(--accent); color: var(--accent); }
button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
button:disabled { opacity: 0.5; cursor: default; }
.card { background: #fff; border: 1px solid var(--border); border-radius: 0.75rem; padding: 1rem; }
.card.selected { border-color: var(--accent); }
.list { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.75rem; }
.row { display: flex; justify-content: space-between; align-items: center; gap: 1rem; }
.form { display: grid; gap: 1rem; max-width: 36rem; }
label { display: grid; gap: 0.35rem; font-size: 0.875rem; }
input, textarea, select { font: inherit; padding: 0.5rem 0.7rem; border: 1px solid var(--border); border-radius: 0.5rem; background: #fff; }
.badge { display: inline-block; padding: 0.1rem 0.6rem; border-radius: 999px; font-size: 0.75rem; background: #eee; white-space: nowrap; }
.badge.pending, .badge.open, .badge.new, .badge.medium { background: #fff3cd; }
.badge.approved, .badge.granted, .badge.resolved, .badge.active, .badge.low { background: #d4f4dd; }
.badge.denied, .badge.declined, .badge.high { background: #fde0e0; }
.badge.in_progress, .badge.contacted, .badge.onboarding { background: #dbeafe; }
.filters button::first-letter, .badge::first-letter { text-transform: uppercase; }
.error { padding: 0.6rem 0.9rem; border-radius: 0.5rem; background: #fde0e0; color: #8a1f1f; }
.split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); gap: 1rem; align-items: start; }
.board { display: grid; grid-template-columns: repeat(5, minmax(11rem, 1fr)); gap: 0.75rem; overflow-x: auto; align-items: start; }
.column { background: #ececf1; border-radius: 0.75rem; padding: 0.75rem; display: grid; gap: 0.5rem; }
.column .card { padding: 0.75rem; }
.progress { height: 0.5rem; border-radius: 999px; background: #eee; overflow: hidden; margin: 0.5rem 0; }
.progress > div { height: 100%; background: var(--accent); }
.task { display: flex; align-items: center; gap: 0.5rem; padding: 0.25rem 0; }
.task.done span { text-decoration: line-through; color: var(--muted); }
.thread { display: grid; gap: 0.5rem; margin: 1rem 0; }
.comment { background: #f6f6f8; border-radius: 0.5rem; padding: 0.5rem 0.75rem; }
@media (max-width: 48rem) { .split { grid-template-columns: 1fr; } }
`;

/** The source files that every template shares: the helpers and the styles. */
export function createAppFiles(appVue: string): AppFiles {
	return new Map([
		['src/App.vue', Buffer.from(appVue)],
		['src/style.css', Buffer.from(styleCss)],
		['src/helpers.js', Buffer.from(helpersJs)],
	]);
}
