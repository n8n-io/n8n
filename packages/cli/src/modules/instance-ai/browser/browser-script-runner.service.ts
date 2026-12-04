import type { McpToolCallResult } from '@n8n/api-types';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import type {
	BrowserScriptHealer,
	BrowserScriptRunOptions,
	BrowserScriptRunResult,
	BrowserScriptStep,
	BrowserScriptStepResult,
	BrowserScriptTarget,
} from 'n8n-workflow';
import {
	BROWSER_HEAL_MAX_REVEALS,
	snapshotToEntries,
	snapshotToText,
	targetForRef,
} from 'n8n-workflow';

import type { BrowserLocalMcpServer } from './browser-local-mcp-server';
import { InstanceAiBrowserSessionService } from './instance-ai-browser-session.service';

const EXPECT_TIMEOUT_MS = 10_000;

/** How long a step waits for its target to appear before it counts as not found. */
const TARGET_WAIT_MS = 5_000;

/** The page has already had time to load while role and name were tried. */
const SELECTOR_WAIT_MS = 1_000;

/** How long an optional step waits for its target. It is often not there, so keep it short. */
const OPTIONAL_WAIT_MS = 2_000;

/** How long an Element Exists step waits for its element, unless the step sets a time. */
const EXISTS_WAIT_MS = 2_000;

/** A session's options are kept this long, so an execution that never ends can't keep them. */
const SESSION_TTL_MS = 60 * 60 * 1000;

type ElementTarget = { selector: string } | { ref: string };

interface ToolCall {
	name: string;
	args: Record<string, unknown>;
}

const TARGET_ACTIONS = new Set<BrowserScriptStep['action']>([
	'click',
	'type',
	'select',
	'extract',
	'exists',
]);

/**
 * An exact match on role and accessible name, so a step never acts on a near match. With no
 * name it matches by role alone; the action then fails if more than one element matches.
 */
export function toRoleSelector(target: BrowserScriptTarget): string {
	return target.name
		? `role=${target.role}[name=${JSON.stringify(target.name)}s]`
		: `role=${target.role}`;
}

function describeTarget(target: BrowserScriptTarget): string {
	const name = target.name ? ` "${target.name}"` : '';
	return target.selector ? `${target.role}${name} (${target.selector})` : `${target.role}${name}`;
}

/** `element` replaces the step's target, for example with a ref that healing found. */
export function toToolCall(step: BrowserScriptStep, element?: ElementTarget): ToolCall {
	element ??= step.target ? { selector: toRoleSelector(step.target) } : undefined;
	// A page-wide extract has no target.
	if (
		TARGET_ACTIONS.has(step.action) &&
		step.action !== 'extract' &&
		step.action !== 'exists' &&
		!element
	) {
		throw new UserError(`A "${step.action}" step needs a target`);
	}

	switch (step.action) {
		case 'navigate':
			return { name: 'browser_navigate', args: { url: step.value ?? '' } };
		case 'click':
			return { name: 'browser_click', args: { element } };
		case 'type':
			// Paste replaces the field's content, so a replay never appends to a value.
			return { name: 'browser_type', args: { element, text: step.value ?? '', mode: 'paste' } };
		case 'select':
			return { name: 'browser_select', args: { element, values: [step.value ?? ''] } };
		case 'press':
			return { name: 'browser_press', args: { keys: step.value ?? '' } };
		case 'extract':
			return { name: 'browser_snapshot', args: { scope: element, interactive: false } };
		case 'exists':
			throw new UserError('An "exists" step does not call a browser tool');
	}
}

interface Session {
	options: BrowserScriptRunOptions;
	expiresAt: number;
}

/** Replays browser steps in the browser that a user connected through the extension. */
@Service()
export class BrowserScriptRunnerService {
	/** Each Start Session step's options, by execution. Steps later in the execution use them. */
	private readonly sessions = new Map<string, Session>();

	/**
	 * Each user's latest session. Running one step on its own (Execute step) reuses the earlier
	 * nodes' output instead of running Start Session again, so that execution has no session.
	 */
	private readonly latestSessionByUser = new Map<string, Session>();

	constructor(private readonly browserSessionService: InstanceAiBrowserSessionService) {}

	/** Checks the browser is connected and keeps the options for the execution's later steps. */
	startSession(
		userId: string,
		executionId: string | undefined,
		options: BrowserScriptRunOptions = {},
	): void {
		this.requireServer(userId);
		this.dropExpiredSessions();
		const session = { options, expiresAt: Date.now() + SESSION_TTL_MS };
		if (executionId) this.sessions.set(executionId, session);
		this.latestSessionByUser.set(userId, session);
	}

	async run(
		userId: string,
		executionId: string | undefined,
		steps: BrowserScriptStep[],
		options: BrowserScriptRunOptions = {},
	): Promise<BrowserScriptRunResult> {
		const server = this.requireServer(userId);
		const session = this.sessionFor(userId, executionId);
		// Steps belong to a session, which holds their settings such as self-healing.
		if (!session) {
			throw new UserError('Add a Browser node with the Start Session operation before this step');
		}
		const heal = options.heal ?? session.heal;

		const results: BrowserScriptStepResult[] = steps.map((step, index) => ({
			index,
			intent: step.intent,
			status: 'notRun',
		}));

		for (const [index, step] of steps.entries()) {
			const outcome = await this.runStep(server, step, heal);
			if (outcome.error) {
				results[index] = { ...results[index], status: 'failed', error: outcome.error };
				return { status: 'failed', steps: results, url: await this.currentUrl(server) };
			}
			if (outcome.skipped) {
				results[index] = { ...results[index], status: 'skipped' };
				continue;
			}
			const note = outcome.healedUnsaved
				? 'Repaired for this run only. The new element, or a click that healing added before it, has no name and no stable selector, so the step can not be updated. Give the element an accessible name or a test ID on the page.'
				: step.action === 'navigate'
					? await this.redirectNote(server, step.value)
					: undefined;
			results[index] = {
				...results[index],
				status: outcome.healedTarget || outcome.healedUnsaved ? 'healed' : 'succeeded',
				...(note ? { note } : {}),
				...(outcome.exists !== undefined ? { exists: outcome.exists } : {}),
				...(outcome.healedTarget ? { healedTarget: outcome.healedTarget } : {}),
				...(outcome.addedStepsBefore?.length ? { addedStepsBefore: outcome.addedStepsBefore } : {}),
				...(outcome.extracted !== undefined ? { extracted: outcome.extracted } : {}),
				...(outcome.extractedEntries ? { extractedEntries: outcome.extractedEntries } : {}),
				...(outcome.snapshot !== undefined ? { snapshot: outcome.snapshot } : {}),
			};
		}

		return { status: 'succeeded', steps: results, url: await this.currentUrl(server) };
	}

	private sessionFor(
		userId: string,
		executionId: string | undefined,
	): BrowserScriptRunOptions | undefined {
		const session =
			(executionId ? this.sessions.get(executionId) : undefined) ??
			this.latestSessionByUser.get(userId);
		return session && session.expiresAt > Date.now() ? session.options : undefined;
	}

	private dropExpiredSessions(): void {
		const now = Date.now();
		for (const sessions of [this.sessions, this.latestSessionByUser]) {
			for (const [key, session] of sessions) {
				if (session.expiresAt <= now) sessions.delete(key);
			}
		}
	}

	private requireServer(userId: string): BrowserLocalMcpServer {
		const server = this.browserSessionService.findMcpServer(userId);
		if (!server) {
			throw new UserError(
				'Connect your browser to n8n before you run this workflow. Use the n8n Browser Use extension.',
			);
		}
		return server;
	}

	private async runStep(
		server: BrowserLocalMcpServer,
		step: BrowserScriptStep,
		heal: BrowserScriptHealer | undefined,
	): Promise<StepOutcome> {
		let element: ElementTarget | undefined;
		let healedTarget: BrowserScriptTarget | undefined;
		let addedStepsBefore: BrowserScriptStep[] = [];

		// A presence check never fails or heals. It reports whether the element is there.
		if (step.action === 'exists' && step.target) {
			const found = await this.findTarget(server, step.target, step.waitMs ?? EXISTS_WAIT_MS);
			return { exists: found !== undefined };
		}

		if (step.target) {
			element = await this.findTarget(
				server,
				step.target,
				step.optional ? OPTIONAL_WAIT_MS : TARGET_WAIT_MS,
			);
			if (!element && step.optional) return { skipped: true };
			if (!element) {
				const page = await this.readPage(server);
				const missing = `Could not find ${describeTarget(step.target)}`;
				// A sign-in page is not a changed page. Healing it would waste a model call.
				if (page && looksLikeSignIn(page.snapshot)) {
					const where = describePage(page, await this.currentUrl(server));
					return {
						error: `${missing}. ${where} It looks like a sign-in page. Sign in in your browser, then run the workflow again.`,
					};
				}
				const healed =
					heal && page ? await this.healTarget(server, step, page.snapshot, heal) : undefined;
				if (healed && 'error' in healed) return { error: healed.error };
				if (!healed) {
					const where = describePage(page, await this.currentUrl(server));
					return { error: `${missing} on the page. ${where}` };
				}
				element = { ref: healed.ref };
				healedTarget = healed.target;
				addedStepsBefore = healed.addedSteps;
			}
		}

		let call = toToolCall(step, element);
		let result = await this.callBrowserTool(server, call.name, call.args);
		// A locator that matches several elements is as good as a missing one: healing can pick one.
		const ambiguous = result.isError && isAmbiguousLocator(result);
		if (ambiguous && !healedTarget && step.target && heal && !step.optional) {
			const page = await this.readPage(server);
			const healed = page ? await this.healTarget(server, step, page.snapshot, heal) : undefined;
			if (healed && 'error' in healed) return { error: healed.error };
			if (healed) {
				element = { ref: healed.ref };
				healedTarget = healed.target;
				addedStepsBefore = healed.addedSteps;
				call = toToolCall(step, element);
				result = await this.callBrowserTool(server, call.name, call.args);
			}
		}
		if (result.isError) {
			return {
				error:
					ambiguous && step.target
						? `${describeTarget(step.target)} matches more than one element on the page. Give the step a name or a more precise selector.`
						: errorText(result.structuredContent, result.content),
			};
		}

		// A name or a stable selector finds the element again. Without either, a saved target would
		// match any element of that role, so the repair holds for this run only. The same applies
		// to each click that healing added: the steps are saved together or not at all.
		let healedUnsaved = false;
		if (healedTarget) {
			const selector = stableSelectorOf(result);
			const savable =
				(healedTarget.name || selector) &&
				addedStepsBefore.every((added) => added.target && canSave(added.target));
			if (savable) {
				healedTarget = { ...healedTarget, ...(selector ? { selector } : {}) };
			} else {
				healedTarget = undefined;
				addedStepsBefore = [];
				healedUnsaved = true;
			}
		}

		const snapshot = result.structuredContent?.snapshot;
		const read = step.action === 'extract' && typeof snapshot === 'string' ? snapshot : undefined;
		const extracted =
			read !== undefined && step.extractAs !== 'list' && step.extractAs !== 'snapshot'
				? snapshotToText(read)
				: undefined;
		const extractedEntries =
			read !== undefined && step.extractAs === 'list' ? snapshotToEntries(read) : undefined;

		const expectError = await this.checkExpectation(server, step);
		const rawSnapshot = step.extractAs === 'snapshot' ? read : undefined;
		return expectError
			? { error: expectError }
			: {
					healedTarget,
					healedUnsaved,
					addedStepsBefore,
					extracted,
					extractedEntries,
					snapshot: rawSnapshot,
				};
	}

	/**
	 * After a fresh connection no tab is active, and `browser_navigate` needs one. So a
	 * navigation without an active tab opens a new tab at the URL instead.
	 */
	private async callBrowserTool(
		server: BrowserLocalMcpServer,
		name: string,
		args: Record<string, unknown>,
	): Promise<McpToolCallResult> {
		if (name === 'browser_navigate' && !(await this.hasActivePage(server))) {
			return await server.callScriptTool('browser_tab_open', { url: args.url });
		}
		return await server.callScriptTool(name, args);
	}

	private async hasActivePage(server: BrowserLocalMcpServer): Promise<boolean> {
		const result = await server.callScriptTool('browser_tab_list', {});
		const pages = result.structuredContent?.pages;
		return Array.isArray(pages) && pages.some((page) => isRecord(page) && page.active === true);
	}

	/** Role and name first, then the recorded selector. `undefined` when neither finds it. */
	private async findTarget(
		server: BrowserLocalMcpServer,
		target: BrowserScriptTarget,
		waitMs: number = TARGET_WAIT_MS,
	): Promise<ElementTarget | undefined> {
		const byRole = toRoleSelector(target);
		// A role without a name matches every element with that role, so the selector is the
		// precise locator. Without it, a role that matches many elements fails the step.
		if (!target.name && target.selector) {
			if (await this.waitFor(server, target.selector, waitMs)) {
				return { selector: target.selector };
			}
			return (await this.waitFor(server, byRole, SELECTOR_WAIT_MS))
				? { selector: byRole }
				: undefined;
		}
		if (await this.waitFor(server, byRole, waitMs)) return { selector: byRole };
		if (target.selector && (await this.waitFor(server, target.selector, SELECTOR_WAIT_MS))) {
			return { selector: target.selector };
		}
		return undefined;
	}

	private async waitFor(
		server: BrowserLocalMcpServer,
		selector: string,
		timeoutMs: number,
	): Promise<boolean> {
		const waited = await server.callScriptTool('browser_wait', { selector, timeoutMs });
		return !waited.isError;
	}

	private async readPage(server: BrowserLocalMcpServer): Promise<{ snapshot: string } | undefined> {
		const result = await server.callScriptTool('browser_snapshot', { interactive: true });
		const snapshot = result.structuredContent?.snapshot;
		return result.isError || typeof snapshot !== 'string' ? undefined : { snapshot };
	}

	/**
	 * Asks the healer for the element that matches the step's intent on the current page. The
	 * healer can first ask for clicks that show a hidden element, such as a menu button. Each
	 * click is checked on the page, made, and recorded as a step to add before this one.
	 */
	private async healTarget(
		server: BrowserLocalMcpServer,
		step: BrowserScriptStep,
		snapshot: string,
		heal: BrowserScriptHealer,
	): Promise<HealResult | undefined> {
		const addedSteps: BrowserScriptStep[] = [];
		const revealed: BrowserScriptTarget[] = [];
		let page = snapshot;

		for (let turn = 0; turn <= BROWSER_HEAL_MAX_REVEALS; turn++) {
			const canReveal = revealed.length < BROWSER_HEAL_MAX_REVEALS;
			const answer = await heal({ step, snapshot: page, revealed: [...revealed], canReveal });
			if (!answer) return undefined;

			// Only a ref that is on the page counts, because the model can invent one. The ref is
			// exact, so it works for this run even when the element has no name. Whether the step
			// can save the element is decided later, from its name or its selector.
			const target = targetForRef(page, answer.ref);
			if (!target) return undefined;
			if (answer.kind === 'target') return { ref: answer.ref, target, addedSteps };
			if (!canReveal) return undefined;

			// Check the real element, not the model's answer: only a control that opens a menu or
			// a panel may be clicked. A click on another control can change data.
			const control = await this.opensContent(server, answer.ref);
			if (!control) {
				return {
					error: `Healing wanted to click ${describeTarget(target)} to reveal the element, but it does not open a menu or panel, so it was not clicked.`,
				};
			}
			const clicked = await server.callScriptTool('browser_click', {
				element: { ref: control.ref },
			});
			if (clicked.isError) {
				return {
					error: `Healing could not click ${describeTarget(target)} to reveal the element: ${errorText(clicked.structuredContent, clicked.content)}`,
				};
			}

			const selector = stableSelectorOf(clicked);
			revealed.push(target);
			addedSteps.push({
				intent: `Open "${target.name || target.role}" to reach "${step.target?.name || step.target?.role || step.intent}"`,
				action: 'click',
				target: { ...target, ...(selector ? { selector } : {}) },
			});

			const next = await this.readPage(server);
			if (!next) return undefined;
			page = next.snapshot;
		}
		return undefined;
	}

	/**
	 * Whether the element has `aria-haspopup` (other than "false") or `aria-expanded`. Returns the
	 * ref to click, or `undefined` when the element does not open content.
	 *
	 * A snapshot without refs makes Playwright drop the page's refs, so the model's ref would be
	 * stale for the click. A snapshot with refs keeps them, and its first ref is the element itself.
	 */
	private async opensContent(
		server: BrowserLocalMcpServer,
		ref: string,
	): Promise<{ ref: string } | undefined> {
		const result = await server.callScriptTool('browser_snapshot', {
			scope: { ref },
			interactive: true,
			attributes: ['aria-haspopup', 'aria-expanded'],
		});
		const attributes = result.structuredContent?.attributes;
		if (result.isError || !isRecord(attributes)) return undefined;
		const popup = attributes['aria-haspopup'];
		const opens = (typeof popup === 'string' && popup !== 'false') || 'aria-expanded' in attributes;
		if (!opens) return undefined;
		const tree = result.structuredContent?.snapshot;
		const fresh = typeof tree === 'string' ? /\[ref=([a-z0-9]+)\]/.exec(tree)?.[1] : undefined;
		return { ref: fresh ?? ref };
	}

	private async checkExpectation(
		server: BrowserLocalMcpServer,
		step: BrowserScriptStep,
	): Promise<string | undefined> {
		if (step.expect?.textVisible) {
			const waited = await server.callScriptTool('browser_wait', {
				text: step.expect.textVisible,
				timeoutMs: EXPECT_TIMEOUT_MS,
			});
			if (waited.isError) {
				return `Expected the page to show "${step.expect.textVisible}"`;
			}
		}

		if (step.expect?.urlIncludes) {
			const url = await this.currentUrl(server);
			if (!url?.includes(step.expect.urlIncludes)) {
				return `Expected the URL to include "${step.expect.urlIncludes}", but it is "${url ?? 'unknown'}"`;
			}
		}

		return undefined;
	}

	/** Tells when a page redirected, for example to a sign-in page. A redirect is not always an error. */
	private async redirectNote(
		server: BrowserLocalMcpServer,
		requested: string | undefined,
	): Promise<string | undefined> {
		const actual = await this.currentUrl(server);
		if (!requested || !actual) return undefined;
		try {
			const from = new URL(requested);
			const to = new URL(actual);
			if (from.origin === to.origin && from.pathname === to.pathname) return undefined;
			return `The page opened ${to.origin}${to.pathname} instead of ${from.origin}${from.pathname}. If the site asks you to sign in, sign in in your browser.`;
		} catch {
			return undefined;
		}
	}

	private async currentUrl(server: BrowserLocalMcpServer): Promise<string | undefined> {
		const result = await server.callScriptTool('browser_tab_list', {});
		const pages = result.structuredContent?.pages;
		if (!Array.isArray(pages)) return undefined;
		const active: unknown = pages.find((page: unknown) => isRecord(page) && page.active === true);
		return isRecord(active) && typeof active.url === 'string' ? active.url : undefined;
	}
}

interface StepOutcome {
	error?: string;
	/** An optional step whose target was not on the page. */
	skipped?: boolean;
	/** For an `exists` step. */
	exists?: boolean;
	/** Healing found the element, but it has no name or selector, so the step can't save it. */
	healedUnsaved?: boolean;
	healedTarget?: BrowserScriptTarget;
	/** Clicks that healing made to show the element, as steps to add before this one. */
	addedStepsBefore?: BrowserScriptStep[];
	extracted?: string;
	extractedEntries?: Array<Record<string, string>>;
	snapshot?: string;
}

type HealResult =
	| { ref: string; target: BrowserScriptTarget; addedSteps: BrowserScriptStep[] }
	| { error: string };

/** A target can be saved when its name or its selector finds the element again. */
function canSave(target: BrowserScriptTarget): boolean {
	return Boolean(target.name || target.selector);
}

/** The selector that an action tool read from the element before it acted. */
function stableSelectorOf(result: McpToolCallResult): string | undefined {
	const stable = result.structuredContent?.stableSelector;
	return typeof stable === 'string' && stable ? stable : undefined;
}

/** Playwright rejects a locator that matches several elements when a step needs exactly one. */
function isAmbiguousLocator(result: McpToolCallResult): boolean {
	return errorText(result.structuredContent, result.content).includes('strict mode violation');
}

/** A password field means that the page asks the user to sign in. */
function looksLikeSignIn(snapshot: string): boolean {
	return /textbox "[^"]*password[^"]*"/i.test(snapshot);
}

function describePage(page: { snapshot: string } | undefined, url: string | undefined): string {
	const heading = page?.snapshot.match(/heading "([^"]+)"/)?.[1];
	const parts = [heading ? `The page is "${heading}"` : 'The page', url ? `(${url})` : '']
		.filter(Boolean)
		.join(' ');
	return `${parts}.`;
}

function errorText(
	structured: Record<string, unknown> | undefined,
	content: Array<{ type: string; text?: string }>,
): string {
	if (typeof structured?.error === 'string') return structured.error;
	return content.find((part) => part.type === 'text')?.text ?? 'The browser step failed';
}
