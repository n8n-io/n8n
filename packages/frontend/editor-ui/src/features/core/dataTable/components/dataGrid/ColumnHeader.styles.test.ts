import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nextTick } from 'vue';
import userEvent from '@testing-library/user-event';
import { preprocessCSS, resolveConfig, type ResolvedConfig } from 'vite';
import { compileStyleAsync, parse } from 'vue/compiler-sfc';
import { N8nDataTableServer, type TableHeader } from '@n8n/design-system/legacy';
import { createComponentRenderer } from '@/__tests__/render';
import ColumnHeader, { type HeaderParamsWithDelete } from './ColumnHeader.vue';

const currentDir = dirname(fileURLToPath(import.meta.url));
const editorUiRoot = resolve(currentDir, '../../../../../..');
const designSystemDir = resolve(editorUiRoot, '../@n8n/design-system');

const columnHeaderPath = resolve(currentDir, 'ColumnHeader.vue');
const dataTableServerPath = resolve(
	designSystemDir,
	'src/components/N8nDataTableServer/N8nDataTableServer.vue',
);

// jsdom returns '' for an unstyled <span> (browser default: inline).
const INLINE_DISPLAY_VALUES = ['', 'inline', 'inline-block', 'inline-flex'];

interface InsightsRow {
	workflowName: string;
	failureRate: number;
}

const sampleItems: InsightsRow[] = [
	{ workflowName: 'Workflow A', failureRate: 0.25 },
	{ workflowName: 'Workflow B', failureRate: 0.05 },
];

const sampleHeaders: Array<TableHeader<InsightsRow>> = [
	{ title: 'Name', key: 'workflowName' },
	{ title: 'Failure rate', key: 'failureRate' },
];

async function compileSfcStyles(
	sfcPath: string,
	viteConfig: ResolvedConfig,
	scopeId?: string,
): Promise<string> {
	const source = readFileSync(sfcPath, 'utf8');
	const { descriptor } = parse(source, { filename: sfcPath });
	const chunks: string[] = [];

	for (const style of descriptor.styles) {
		let css = style.content;
		if (style.lang === 'scss' || style.lang === 'sass') {
			const preprocessed = await preprocessCSS(css, `${sfcPath}.${style.lang}`, viteConfig);
			css = preprocessed.code;
		}

		const compiled = await compileStyleAsync({
			source: css,
			filename: sfcPath,
			id: scopeId ?? 'data-v-test',
			scoped: Boolean(style.scoped),
			modules: Boolean(style.module),
		});

		if (compiled.errors.length > 0) {
			throw new Error(`Failed to compile styles for ${sfcPath}: ${compiled.errors.join('\n')}`);
		}

		chunks.push(compiled.code);
	}

	return chunks.join('\n');
}

function getComponentScopeId(component: unknown): string | undefined {
	if (typeof component === 'object' && component !== null) {
		const id: unknown = Object.getOwnPropertyDescriptor(component, '__scopeId')?.value;
		return typeof id === 'string' ? id : undefined;
	}
	return undefined;
}

const renderColumnHeader = createComponentRenderer(ColumnHeader);
const renderDataTableServer = createComponentRenderer(N8nDataTableServer<InsightsRow>);

describe('ColumnHeader style isolation (GOV-513)', () => {
	let columnHeaderCss = '';
	let dataTableServerCss = '';
	const mountedStyles: HTMLStyleElement[] = [];

	function mountStyle(css: string): HTMLStyleElement {
		const style = document.createElement('style');
		style.textContent = css;
		document.head.append(style);
		mountedStyles.push(style);
		return style;
	}

	beforeAll(async () => {
		const viteConfig = await resolveConfig(
			{
				configFile: false,
				root: editorUiRoot,
				logLevel: 'silent',
				resolve: {
					alias: [{ find: '@n8n/design-system', replacement: resolve(designSystemDir, 'src') }],
				},
			},
			'serve',
		);

		columnHeaderCss = await compileSfcStyles(
			columnHeaderPath,
			viteConfig,
			getComponentScopeId(ColumnHeader),
		);
		dataTableServerCss = await compileSfcStyles(
			dataTableServerPath,
			viteConfig,
			getComponentScopeId(N8nDataTableServer),
		);
	}, 60_000);

	afterEach(() => {
		for (const style of mountedStyles.splice(0)) {
			style.remove();
		}
	});

	it('applies flex layout to ColumnHeader own sort indicator', async () => {
		mountStyle(columnHeaderCss);

		const { container } = renderColumnHeader({
			props: {
				params: {
					displayName: 'Status',
					column: {
						getColId: () => 'status',
						getColDef: () => ({ cellDataType: 'string', sortable: true }),
						getSort: () => 'asc',
					},
					allowMenuActions: false,
					readOnly: false,
					api: {
						getFilterModel: vi.fn().mockReturnValue({}),
						addEventListener: vi.fn(),
						removeEventListener: vi.fn(),
					},
				} as unknown as HeaderParamsWithDelete,
			},
		});

		await nextTick();

		const sortIndicator = container.querySelector<HTMLElement>('.sort-indicator');
		expect(sortIndicator).not.toBeNull();
		expect(getComputedStyle(sortIndicator!).display).toBe('flex');
	});

	it('keeps N8nDataTableServer sort indicator inline when ColumnHeader styles are absent', async () => {
		mountStyle(dataTableServerCss);

		const { getByRole, container } = renderDataTableServer({
			props: {
				items: sampleItems,
				headers: sampleHeaders,
				itemsLength: sampleItems.length,
			},
		});

		const failureRateButton = getByRole('button', { name: 'Failure rate' });
		await userEvent.click(failureRateButton);

		const sortIndicator = container.querySelector<HTMLElement>('.sort-indicator');
		expect(sortIndicator).not.toBeNull();
		expect(getComputedStyle(failureRateButton).display).toBe('block');
		expect(INLINE_DISPLAY_VALUES).toContain(getComputedStyle(sortIndicator!).display);
	});

	// GOV-513: ColumnHeader.vue declares an unscoped `.sort-indicator { display: flex; ... }`
	// rule that leaks globally once loaded (for example via Data Table or Instance AI views).
	// When Insights renders N8nDataTableServer, that rule turns `<span class="sort-indicator">`
	// inside `<button class="sort-button">` into a block-level flex container, wrapping the sort
	// arrow onto a second line below the column title.
	it('keeps N8nDataTableServer sort indicator inline when sorting after ColumnHeader styles load', async () => {
		mountStyle(columnHeaderCss);
		mountStyle(dataTableServerCss);

		const { getByRole, container } = renderDataTableServer({
			props: {
				items: sampleItems,
				headers: sampleHeaders,
				itemsLength: sampleItems.length,
			},
		});

		const failureRateButton = getByRole('button', { name: 'Failure rate' });
		const failureRateHeader = getByRole('columnheader', { name: 'Failure rate' });

		// First click on a numeric column sorts descending
		await userEvent.click(failureRateButton);
		expect(failureRateHeader).toHaveAttribute('aria-sort', 'descending');
		const descIndicator = container.querySelector<HTMLElement>('.sort-indicator');
		expect(descIndicator).not.toBeNull();
		expect(descIndicator?.textContent?.trim()).toBe('↓');
		expect(INLINE_DISPLAY_VALUES).toContain(getComputedStyle(descIndicator!).display);

		// Second click sorts ascending
		await userEvent.click(failureRateButton);
		expect(failureRateHeader).toHaveAttribute('aria-sort', 'ascending');
		const ascIndicator = container.querySelector<HTMLElement>('.sort-indicator');
		expect(ascIndicator).not.toBeNull();
		expect(ascIndicator?.textContent?.trim()).toBe('↑');
		expect(INLINE_DISPLAY_VALUES).toContain(getComputedStyle(ascIndicator!).display);
	});

	// GOV-513: ColumnHeader.vue must not leak `.sort-indicator` globally outside its own header.
	it('does not leak ColumnHeader .sort-indicator styles to unrelated elements', () => {
		mountStyle(columnHeaderCss);

		const externalIndicator = document.createElement('span');
		externalIndicator.className = 'sort-indicator';
		externalIndicator.textContent = '↓';
		document.body.append(externalIndicator);

		try {
			expect(INLINE_DISPLAY_VALUES).toContain(getComputedStyle(externalIndicator).display);
		} finally {
			externalIndicator.remove();
		}
	});

	it('applies .filter-highlighted to ColumnHeader own filter button without leaking globally', async () => {
		const style = mountStyle(columnHeaderCss);

		const { getByTestId } = renderColumnHeader({
			props: {
				params: {
					displayName: 'Status',
					column: {
						getColId: () => 'status',
						getColDef: () => ({ cellDataType: 'string', sortable: true, filter: true }),
						getSort: () => null,
					},
					allowMenuActions: false,
					readOnly: false,
					api: {
						getFilterModel: vi
							.fn()
							.mockReturnValue({ status: { filterType: 'text', type: 'contains', filter: 'ok' } }),
						addEventListener: vi.fn(),
						removeEventListener: vi.fn(),
					},
				} as unknown as HeaderParamsWithDelete,
			},
		});

		await nextTick();

		const findMatchingColor = (element: HTMLElement): string | undefined => {
			for (const rule of Array.from(style.sheet?.cssRules ?? [])) {
				if (rule instanceof CSSStyleRule && element.matches(rule.selectorText)) {
					const color = rule.style.getPropertyValue('color').trim();
					if (color) return color;
				}
			}
			return undefined;
		};

		const filterButton = getByTestId('data-table-column-header-filter-button');
		expect(filterButton).toHaveClass('filter-highlighted');
		expect(findMatchingColor(filterButton)).toBe('var(--color--primary)');

		const externalFilter = document.createElement('button');
		externalFilter.className = 'filter-highlighted';
		document.body.append(externalFilter);

		try {
			expect(findMatchingColor(externalFilter)).toBeUndefined();
		} finally {
			externalFilter.remove();
		}
	});
});
