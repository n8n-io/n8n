import { iconSetAlpine, themeQuartz } from 'ag-grid-community';

export const n8nTheme = themeQuartz.withPart(iconSetAlpine).withParams({
	// AG Grid defaults this to "light", which sets `color-scheme: light` on `.ag-root-wrapper`
	// and overrides the app theme, breaking `light-dark()` consumers inside the grid.
	// "inherit" keeps the grid on the app's resolved color-scheme.
	browserColorScheme: 'inherit',
	columnBorder: true,
	rowBorder: true,
	rowVerticalPaddingScale: 0.8,
	sidePanelBorder: true,
	wrapperBorder: true,
	headerColumnBorder: { color: 'var(--border-color)' },
	headerColumnBorderHeight: '100%',
	// Match the divider so the resize handle on top of it does not show a second shade
	headerColumnResizeHandleColor: 'var(--border-color)',
	checkboxBorderRadius: 'var(--radius--3xs)',
	checkboxUncheckedBackgroundColor: 'var(--background--subtle)',
	checkboxCheckedBackgroundColor: 'var(--color--primary)',
});
