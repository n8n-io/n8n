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
import { snapshotToEntries, snapshotToText, targetForRef } from 'n8n-workflow';

import type { BrowserLocalMcpServer } from './browser-local-mcp-server';
import { InstanceAiBrowserSessionService } from './instance-ai-browser-session.service';

const EXPECT_TIMEOUT_MS = 10_000;

/** How long a step waits for its target to appear before it counts as not found. */
const TARGET_WAIT_MS = 5_000;

/** The page has already had time to load while role and name were tried. */
const SELECTOR_WAIT_MS = 1_000;

/** A session's options are kept this long, so an execution that never ends can't keep them. */
const SESSION_TTL_MS = 60 * 60 * 1000;

type ElementTarget = { selector: string } | { ref: string };

interface ToolCall {
	name: string;
	args: Record<string, unknown>;
}

const TARGET_ACTIONS = new Set<BrowserScriptStep['action']>(['click', 'type', 'select', 'extract']);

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
	if (TARGET_ACTIONS.has(step.action) && step.action !== 'extract' && !element) {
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
			results[index] = {
				...results[index],
				status: outcome.healedTarget ? 'healed' : 'succeeded',
				...(outcome.healedTarget ? { healedTarget: outcome.healedTarget } : {}),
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

		if (step.target) {
			element = await this.findTarget(server, step.target);
			if (!element) {
				const healed = heal ? await this.healTarget(server, step, heal) : undefined;
				if (!healed) {
					return { error: `Could not find ${describeTarget(step.target)} on the page` };
				}
				element = { ref: healed.ref };
				healedTarget = healed.target;
			}
		}

		const call = toToolCall(step, element);
		const result = await this.callBrowserTool(server, call.name, call.args);
		if (result.isError) {
			return { error: errorText(result.structuredContent, result.content) };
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
			: { healedTarget, extracted, extractedEntries, snapshot: rawSnapshot };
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
	): Promise<ElementTarget | undefined> {
		const byRole = toRoleSelector(target);
		if (await this.waitFor(server, byRole, TARGET_WAIT_MS)) return { selector: byRole };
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

	/** Asks the healer for the element that matches the step's intent on the current page. */
	private async healTarget(
		server: BrowserLocalMcpServer,
		step: BrowserScriptStep,
		heal: BrowserScriptHealer,
	): Promise<{ ref: string; target: BrowserScriptTarget } | undefined> {
		const result = await server.callScriptTool('browser_snapshot', { interactive: true });
		const snapshot = result.structuredContent?.snapshot;
		if (result.isError || typeof snapshot !== 'string') return undefined;

		const ref = await heal({ step, snapshot });
		if (!ref) return undefined;

		// Only a ref that is on the page counts, because the model can invent one. A target
		// with no name can't be saved as a step: it would match any unnamed element of that role.
		const target = targetForRef(snapshot, ref);
		return target?.name ? { ref, target } : undefined;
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
	healedTarget?: BrowserScriptTarget;
	extracted?: string;
	extractedEntries?: Array<Record<string, string>>;
	snapshot?: string;
}

function errorText(
	structured: Record<string, unknown> | undefined,
	content: Array<{ type: string; text?: string }>,
): string {
	if (typeof structured?.error === 'string') return structured.error;
	return content.find((part) => part.type === 'text')?.text ?? 'The browser step failed';
}
