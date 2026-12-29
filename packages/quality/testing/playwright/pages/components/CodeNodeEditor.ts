import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Page object for the Code-node editor surface.
 *
 * Cohesive cluster spanning three render targets:
 *   - in-NDV roots: the `code-editor-fullscreen-button` and the in-NDV
 *     CodeMirror editor for the `jsCode` parameter
 *   - teleported overlays resolved through the derived `Page`: the CodeMirror
 *     lint tooltip (`.cm-tooltip-lint`)
 *   - teleported fullscreen code editor (`code-editor-fullscreen`). The dialog
 *     shell is owned by `NodeDetailsViewPage.getCodeEditorDialog`; this
 *     component scopes only to its own teleport root.
 *
 * @example
 * // Inside a hosting page object
 * readonly codeNodeEditor = new CodeNodeEditor(this.container);
 *
 * // Inside a test
 * await n8n.ndv.getCodeEditor().fill('return items;');
 */
export class CodeNodeEditor {
	private readonly page: Page;

	constructor(private readonly root: Locator) {
		this.page = root.page();
	}

	// --- Code editor ---

	/** In-NDV CodeMirror editor for the `jsCode` parameter. */
	getCodeEditor(): Locator {
		return this.getJsCodeParameter().locator('.cm-content');
	}

	async replaceCode(code: string): Promise<void> {
		const editor = this.getCodeEditor();
		await expect(async () => {
			await editor.click();
			await this.page.keyboard.press('ControlOrMeta+A');
			await this.page.keyboard.insertText(code);
			await expect(editor).toHaveText(code, { timeout: 1_000 });
		}).toPass({ timeout: 15_000 });
	}

	getLintErrors(): Locator {
		return this.getJsCodeParameter().locator('.cm-lintRange-error');
	}

	/** CodeMirror lint tooltip (teleported to the page root). */
	getLintTooltip(): Locator {
		return this.page.locator('.cm-tooltip-lint');
	}

	// --- Fullscreen ---

	async openFullscreen(): Promise<void> {
		await this.root.getByTestId('code-editor-fullscreen-button').click();
	}

	/**
	 * Teleported fullscreen code editor. The dialog shell is owned by
	 * `NodeDetailsViewPage.getCodeEditorDialog`.
	 */
	getFullscreenEditor(): Locator {
		return this.page.getByTestId('code-editor-fullscreen').locator('.cm-content');
	}

	private getJsCodeParameter(): Locator {
		return this.root.getByTestId('parameter-input-jsCode');
	}
}
