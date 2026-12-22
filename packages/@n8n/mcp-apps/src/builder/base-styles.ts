/**
 * The default look of an app. Each selector is in `:where()`, so any rule of the author wins.
 * The variables come from the AI client (MCP Apps style variables). The fallbacks follow the
 * light or dark theme that the client sets.
 */
export const baseStyles = `
:root {
	color-scheme: light dark;
	--app-text: var(--color-text-primary, light-dark(#1f1f24, #ececf1));
	--app-muted: var(--color-text-secondary, light-dark(#63636e, #a5a5b0));
	--app-surface: var(--color-background-primary, light-dark(#ffffff, #1c1c20));
	--app-subtle: var(--color-background-secondary, light-dark(#f5f5f7, #28282e));
	--app-border: var(--color-border-primary, light-dark(#dedee3, #3b3b43));
	--app-accent: var(--color-background-inverse, light-dark(#26262b, #ececf1));
	--app-on-accent: var(--color-text-inverse, light-dark(#ffffff, #1c1c20));
	--app-info: var(--color-text-info, light-dark(#1f5fc4, #82b1ff));
	--app-success: var(--color-text-success, light-dark(#19713f, #6fd39b));
	--app-warning: var(--color-text-warning, light-dark(#8a5300, #f0b75e));
	--app-danger: var(--color-text-danger, light-dark(#b3261e, #ff9a92));
	--app-radius: var(--border-radius-md, 8px);
}
:where(*, *::before, *::after) { box-sizing: border-box; }
:where(body) {
	margin: 0;
	padding: 12px;
	color: var(--app-text);
	background: var(--app-surface);
	font: 14px/1.5 var(--font-sans, system-ui, sans-serif);
	overflow-wrap: anywhere;
}
:where(h1, h2, h3) { margin: 0 0 8px; line-height: 1.3; font-weight: 600; }
:where(h1) { font-size: 20px; }
:where(h2) { font-size: 17px; }
:where(h3) { font-size: 14px; }
:where(p) { margin: 0 0 8px; }
:where(a) { color: var(--app-info); }
:where(img, svg, canvas) { max-width: 100%; }
:where(button, input, select, textarea) { font: inherit; color: inherit; }
:where(button) {
	min-height: 32px;
	padding: 4px 12px;
	border: 1px solid var(--app-border);
	border-radius: var(--app-radius);
	background: var(--app-surface);
	font-weight: 500;
	cursor: pointer;
}
:where(button:hover) { background: var(--app-subtle); }
:where(button[aria-pressed='true']) { background: var(--app-subtle); border-color: currentColor; }
:where(button.primary) {
	border-color: transparent;
	background: var(--app-accent);
	color: var(--app-on-accent);
}
:where(button.primary:hover) { opacity: 0.88; }
:where(button.danger) { color: var(--app-danger); }
:where(button:disabled) { opacity: 0.5; cursor: not-allowed; }
:where(input:not([type='checkbox'], [type='radio'], [type='range']), select, textarea) {
	width: 100%;
	min-height: 32px;
	padding: 4px 8px;
	border: 1px solid var(--app-border);
	border-radius: var(--app-radius);
	background: var(--app-surface);
}
:where(label) { display: grid; gap: 4px; font-weight: 500; }
:where(:focus-visible) { outline: 2px solid var(--color-ring-primary, var(--app-info)); outline-offset: 2px; }
:where(table) { width: 100%; border-collapse: collapse; }
:where(th, td) { padding: 8px; border-bottom: 1px solid var(--app-border); text-align: start; vertical-align: top; }
:where(th) { color: var(--app-muted); font-size: 12px; font-weight: 500; }
:where(tbody tr:last-child td) { border-bottom: 0; }
:where(.card) { padding: 12px; border: 1px solid var(--app-border); border-radius: var(--app-radius); }
:where(.stack) { display: grid; gap: 12px; }
:where(.row) { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
:where(.muted) { color: var(--app-muted); font-size: 12px; }
:where(.badge) {
	display: inline-block;
	padding: 1px 8px;
	border-radius: 999px;
	background: var(--app-subtle);
	font-size: 12px;
	font-weight: 500;
}
:where(.info) { color: var(--app-info); }
:where(.success) { color: var(--app-success); }
:where(.warning) { color: var(--app-warning); }
:where(.error) { color: var(--app-danger); }
`;
