import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import { preprocessCSS, resolveConfig, type ResolvedConfig } from 'vite';
import { compileStyleAsync, parse } from 'vue/compiler-sfc';

import {
	otherProjectCredential,
	outsideAccessWorkflow,
	usedBy,
} from '../__tests__/missingDependencies.fixtures';
import PromoteSelectionDialog from './PromoteSelectionDialog.vue';
import PromotionCharacterCount from './PromotionCharacterCount.vue';
import PromotionCommitMessageField from './PromotionCommitMessageField.vue';

const currentDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(currentDir, '../..');

const DIALOG_STYLE_SFCS = [
	{ path: resolve(currentDir, 'PromoteSelectionDialog.vue'), component: PromoteSelectionDialog },
	{
		path: resolve(currentDir, 'PromotionCommitMessageField.vue'),
		component: PromotionCommitMessageField,
	},
	{
		path: resolve(currentDir, 'PromotionCharacterCount.vue'),
		component: PromotionCharacterCount,
	},
];

const UNSET_SIZE_VALUES = new Set(['', '0', '0px', 'auto', 'none', 'initial', 'unset', 'normal']);

async function compileSfcStyles(
	sfcPath: string,
	component: unknown,
	viteConfig: ResolvedConfig,
): Promise<string> {
	const source = readFileSync(sfcPath, 'utf8');
	const { descriptor } = parse(source, { filename: sfcPath });
	const rawScopeId: unknown =
		typeof component === 'object' && component !== null
			? Object.getOwnPropertyDescriptor(component, '__scopeId')?.value
			: undefined;
	const scopeId = typeof rawScopeId === 'string' ? rawScopeId : 'data-v-test';

	const chunks: string[] = [];
	for (const style of descriptor.styles) {
		const css =
			style.lang === 'scss' || style.lang === 'sass'
				? (await preprocessCSS(style.content, `${sfcPath}.${style.lang}`, viteConfig)).code
				: style.content;
		const compiled = await compileStyleAsync({
			source: css,
			filename: sfcPath,
			id: scopeId,
			scoped: Boolean(style.scoped),
			// Keep CSS module class names unhashed to match Vitest's `classNameStrategy: 'non-scoped'`.
			modules: false,
		});
		if (compiled.errors.length > 0) {
			throw new Error(`Failed to compile styles for ${sfcPath}: ${compiled.errors.join('\n')}`);
		}
		chunks.push(compiled.code);
	}
	return chunks.join('\n');
}

function isHiddenFromFlow(element: HTMLElement, stopAt: Element): boolean {
	let current: HTMLElement | null = element;
	while (current && current !== stopAt) {
		if (getComputedStyle(current).display === 'none') return true;
		current = current.parentElement;
	}
	return false;
}

function isOutOfFlow(element: HTMLElement, stopAt: Element): boolean {
	let current: HTMLElement | null = element;
	while (current && current !== stopAt) {
		if (['absolute', 'fixed'].includes(getComputedStyle(current).position)) return true;
		current = current.parentElement;
	}
	return false;
}

type VerticalSizeProperty = 'height' | 'min-height' | 'block-size' | 'min-block-size';

const VERTICAL_SIZE_PROPERTIES: readonly VerticalSizeProperty[] = [
	'height',
	'min-height',
	'block-size',
	'min-block-size',
];

function matchesSelector(element: Element, selector: string): boolean {
	try {
		return element.matches(selector);
	} catch {
		return false;
	}
}

function getEffectiveSizeProperty(
	element: HTMLElement,
	property: VerticalSizeProperty,
	styles: HTMLStyleElement[],
): string {
	const inlineValue = element.style.getPropertyValue(property).trim();
	if (inlineValue) return inlineValue;

	let matched = '';
	for (const style of styles) {
		for (const rule of Array.from(style.sheet?.cssRules ?? [])) {
			if (rule instanceof CSSStyleRule && matchesSelector(element, rule.selectorText)) {
				const value = rule.style.getPropertyValue(property).trim();
				if (value) matched = value;
			}
		}
	}
	if (matched) return matched;

	return getComputedStyle(element).getPropertyValue(property).trim();
}

function hasReservedVerticalSize(element: HTMLElement, styles: HTMLStyleElement[]): boolean {
	return VERTICAL_SIZE_PROPERTIES.some(
		(prop) => !UNSET_SIZE_VALUES.has(getEffectiveSizeProperty(element, prop, styles)),
	);
}

const renderComponent = createComponentRenderer(PromoteSelectionDialog, {
	props: {
		open: true,
		changeCount: 3,
		baseBranchName: 'main',
		createBranchOnPromotion: false,
		providerType: 'git',
	},
});

describe('PromoteSelectionDialog', () => {
	beforeEach(() => {
		createTestingPinia();
	});

	it('names the change count and the target branch', async () => {
		const { findByTestId, getByTestId, queryByTestId } = renderComponent();

		const dialog = await findByTestId('promote-selection-dialog');
		expect(dialog).toHaveTextContent('Promote 3 changes?');
		// The dialog also holds the hidden description, so read the text of the visible body.
		expect(dialog.querySelector('[data-slot="dialog-body"]')).toHaveTextContent(
			'This promotes the selected changes to branch main.',
		);
		expect(dialog).toHaveAccessibleDescription(
			'This promotes the selected changes to branch main.',
		);
		expect(queryByTestId('promotion-unresolved-summary')).not.toBeInTheDocument();
		expect(getByTestId('promote-confirm-button')).toHaveTextContent(/^Promote$/);
	});

	it('warns above the message field about the workflows that the Promote leaves without a dependency', async () => {
		const { findByTestId, getAllByTestId, getByRole, getByTestId } = renderComponent({
			props: {
				unresolved: [
					otherProjectCredential,
					{
						...outsideAccessWorkflow,
						consumers: usedBy(
							{ id: 'w1', name: 'Invoice reconciliation' },
							{ id: 'w2', name: 'Payment reminders' },
							{ id: 'w3', name: 'Weekly KPI report' },
						),
					},
				],
			},
		});

		const dialog = await findByTestId('promote-selection-dialog');
		// The title is the same with and without missing dependencies.
		expect(getByRole('heading', { name: 'Promote 3 changes?' })).toBeVisible();
		const lead = "3 workflows can't be published because their dependencies can't be promoted.";
		expect(getByTestId('promotion-unresolved-lead')).toHaveTextContent(lead);
		expect(dialog).toHaveAccessibleDescription(
			`This promotes the selected changes to branch main. ${lead}`,
		);
		expect(
			getAllByTestId('promotion-unresolved-row').map((row) =>
				[...row.children].map((child) => child.textContent?.trim()),
			),
		).toEqual([
			['Invoice reconciliation', 'Missing CRM key, Send audit log.'],
			['Payment reminders', 'Missing Send audit log.'],
			['Weekly KPI report', 'Missing Send audit log.'],
		]);
		// The warning replaces the sentence about the branch, and comes before the message field.
		const body = dialog.querySelector('[data-slot="dialog-body"]');
		expect(body).not.toHaveTextContent('This promotes the selected changes');
		expect(
			getByTestId('promotion-unresolved-summary').compareDocumentPosition(
				getByTestId('promote-commit-message'),
			) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		// The confirm button repeats the label of the button of the page.
		expect(getByTestId('promote-confirm-button')).toHaveTextContent(/^Promote 3 changes$/);
		expect(dialog).not.toHaveTextContent(/unresolved/i);
		// The message field keeps the focus, below the list.
		await waitFor(() => expect(getByTestId('promote-commit-message')).toHaveFocus());
	});

	it('uses the singular for one workflow, and counts the dependencies that its row does not name', async () => {
		const consumers = usedBy({ id: 'w1', name: 'Invoice reconciliation' });
		const { findByTestId, getByTestId } = renderComponent({
			props: {
				changeCount: 1,
				unresolved: [
					otherProjectCredential,
					{ ...outsideAccessWorkflow, consumers },
					{ ...otherProjectCredential, id: 'c9', name: 'ERP key' },
					{ ...otherProjectCredential, id: 'c10', name: 'Tax API' },
				],
			},
		});

		expect(await findByTestId('promotion-unresolved-lead')).toHaveTextContent(
			"1 workflow can't be published because its dependency can't be promoted.",
		);
		expect(getByTestId('promotion-unresolved-row')).toHaveTextContent(
			'Missing CRM key, Send audit log and 2 more.',
		);
		expect(getByTestId('promote-confirm-button')).toHaveTextContent(/^Promote 1 change$/);
	});

	it('counts and names the dependencies when no workflow uses them', async () => {
		const { findByTestId, getAllByTestId } = renderComponent({
			props: {
				unresolved: [
					{ ...otherProjectCredential, consumers: [] },
					{ ...outsideAccessWorkflow, consumers: [] },
				],
			},
		});

		expect(await findByTestId('promotion-unresolved-lead')).toHaveTextContent(
			/^2 dependencies are not promoted\.$/,
		);
		expect(
			getAllByTestId('promotion-unresolved-row').map((row) => row.textContent?.trim()),
		).toEqual(['CRM key', 'Send audit log']);
	});

	it('confirms with the message when the Promote leaves out dependencies', async () => {
		const { findByTestId, getByTestId, emitted } = renderComponent({
			props: { unresolved: [otherProjectCredential] },
		});

		await userEvent.type(await findByTestId('promote-commit-message'), 'Route leads by region');
		await userEvent.click(getByTestId('promote-confirm-button'));

		expect(emitted('confirm')).toEqual([['Route leads by region']]);
	});

	it('says that GitLab gets a merge request when promotions create a branch', async () => {
		const { findByTestId } = renderComponent({
			props: { createBranchOnPromotion: true, providerType: 'gitlab' },
		});

		expect(await findByTestId('promote-selection-dialog')).toHaveTextContent(
			'This promotes the selected changes to a new branch and opens a merge request into branch main.',
		);
	});

	it('confirms without a message when the field is empty or blank', async () => {
		const { findByTestId, getByTestId, emitted } = renderComponent();

		await userEvent.type(await findByTestId('promote-commit-message'), '   ');
		await userEvent.click(getByTestId('promote-confirm-button'));

		expect(emitted('confirm')).toEqual([[undefined]]);
	});

	it('confirms with the trimmed message', async () => {
		const { findByTestId, getByTestId, emitted } = renderComponent();

		await userEvent.type(await findByTestId('promote-commit-message'), '  Route leads by region  ');
		await userEvent.click(getByTestId('promote-confirm-button'));

		expect(emitted('confirm')).toEqual([['Route leads by region']]);
	});

	it('limits the message to the length that the API accepts and counts it', async () => {
		const { findByTestId, getByTestId } = renderComponent();

		const field = await findByTestId('promote-commit-message');
		expect(field).toHaveAttribute('maxlength', '1000');
		expect(getByTestId('promote-commit-message-character-count')).toHaveTextContent('0/1000');

		await userEvent.type(field, 'Route leads');

		expect(getByTestId('promote-commit-message-character-count')).toHaveTextContent('11/1000');

		await userEvent.clear(field);

		expect(getByTestId('promote-commit-message-character-count')).toHaveTextContent('0/1000');
	});

	// Regression guard for LIGO-1655: keep the character count in place when the field is empty
	// so typing the first character does not grow the dialog vertically.
	describe('commit message character count layout (LIGO-1655)', () => {
		let compiledCss: string[] = [];
		const mountedStyles: HTMLStyleElement[] = [];

		beforeAll(async () => {
			const viteConfig = await resolveConfig(
				{
					configFile: false,
					root: packageRoot,
					logLevel: 'silent',
				},
				'serve',
			);

			compiledCss = (
				await Promise.all(
					DIALOG_STYLE_SFCS.map(
						async ({ path, component }) => await compileSfcStyles(path, component, viteConfig),
					),
				)
			).filter((css) => css.length > 0);
		}, 60_000);

		afterEach(() => {
			for (const style of mountedStyles.splice(0)) {
				style.remove();
			}
		});

		it('does not grow the dialog when the character count appears as the user types', async () => {
			for (const css of compiledCss) {
				const style = document.createElement('style');
				style.textContent = css;
				document.head.append(style);
				mountedStyles.push(style);
			}

			const { findByTestId, getByTestId, queryByTestId } = renderComponent();

			const dialog = await findByTestId('promote-selection-dialog');
			const body = dialog.querySelector<HTMLElement>('[data-slot="dialog-body"]');
			const form = body?.querySelector<HTMLElement>('form');
			const field = getByTestId('promote-commit-message');
			expect(body).not.toBeNull();
			expect(form).not.toBeNull();

			const elementsBefore = new Set(Array.from(body!.querySelectorAll('*')));
			const counterBefore = queryByTestId('promote-commit-message-character-count');
			const counterOccupiedFlowBeforeTyping =
				counterBefore !== null &&
				!isHiddenFromFlow(counterBefore, body!) &&
				((counterBefore.textContent?.length ?? 0) > 0 ||
					hasReservedVerticalSize(counterBefore, mountedStyles));

			await userEvent.type(field, 'Route leads');

			const counterAfter = getByTestId('promote-commit-message-character-count');
			expect(counterAfter).toHaveTextContent('11/1000');
			expect(isHiddenFromFlow(counterAfter, body!)).toBe(false);
			expect(getComputedStyle(counterAfter).visibility).not.toBe('hidden');
			expect(getComputedStyle(counterAfter).opacity).not.toBe('0');

			const counterOutOfFlow = isOutOfFlow(counterAfter, body!);
			const labelRow = form!.querySelector('label')?.parentElement ?? null;
			const counterInsideLabelRow =
				labelRow !== null &&
				elementsBefore.has(labelRow) &&
				labelRow !== form &&
				!labelRow.contains(field) &&
				labelRow.contains(counterAfter);

			let hasPreExistingSizedWrapper = false;
			let parent = counterAfter.parentElement;
			while (parent && parent !== form && parent !== body) {
				if (elementsBefore.has(parent) && hasReservedVerticalSize(parent, mountedStyles)) {
					hasPreExistingSizedWrapper = true;
					break;
				}
				parent = parent.parentElement;
			}

			const avoidsGrowingDialog =
				counterOccupiedFlowBeforeTyping ||
				counterOutOfFlow ||
				counterInsideLabelRow ||
				hasPreExistingSizedWrapper;

			expect(
				avoidsGrowingDialog,
				'expected the character count to already occupy or reserve space (or sit out of vertical flow) before typing so the dialog does not grow when it appears',
			).toBe(true);
		});
	});

	it('closes without confirming on cancel', async () => {
		const { findByTestId, emitted } = renderComponent();

		await userEvent.click(await findByTestId('promote-cancel-button'));

		expect(emitted('update:open')).toEqual([[false]]);
		expect(emitted('confirm')).toBeUndefined();
	});
});
