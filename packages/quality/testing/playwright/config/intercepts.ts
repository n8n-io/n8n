import type { BrowserContext, Page, Request, Route } from '@playwright/test';
import cloneDeep from 'lodash/cloneDeep';
import merge from 'lodash/merge';
import type { IWorkflowSettings } from 'n8n-workflow';

export interface InterceptorOptions {
	/** Settings merged into every workflow the editor creates or updates. */
	workflowSettings?: Partial<IWorkflowSettings>;
}

/** Overrides that a test merges into what the backend answers, by endpoint. */
const settingsOverrides = new WeakMap<BrowserContext, Map<string, Record<string, unknown>>>();

/**
 * Merges `overrides` into the JSON of `endpoint`. The route exists only when a test asks
 * for it: one route sends every request of the context through Node and turns off the
 * browser cache.
 */
async function overrideSettings(
	context: BrowserContext,
	endpoint: string,
	overrides: Record<string, unknown>,
) {
	const byEndpoint = settingsOverrides.get(context) ?? new Map<string, Record<string, unknown>>();
	settingsOverrides.set(context, byEndpoint);
	const isRouted = byEndpoint.has(endpoint);
	byEndpoint.set(endpoint, overrides);
	if (isRouted) return;

	await context.route(`**${endpoint}`, async (route: Route) => {
		try {
			const response = await route.fetch();
			const { data } = await response.json();
			await route.fulfill({
				response,
				json: { data: merge(cloneDeep(data), byEndpoint.get(endpoint)) },
			});
		} catch (error) {
			console.error(`Error in ${endpoint} intercept:`, error);
			await route.continue();
		}
	});
}

/** Overrides the public settings, for example to turn a frontend feature on. */
export async function setContextSettings(
	context: BrowserContext,
	settings: Record<string, unknown>,
) {
	await overrideSettings(context, '/rest/settings', settings);
}

/** Overrides the client settings of a backend module, for example to turn `instance-ai` off. */
export async function setContextModuleSettings(
	context: BrowserContext,
	moduleSettings: Record<string, unknown>,
) {
	await overrideSettings(context, '/rest/module-settings', moduleSettings);
}

/** Endpoints that would call an external service. Every test gets these answers. */
const FIXED_RESPONSES = [
	{
		path: '/rest/credentials/test',
		data: { status: 'success', message: 'Tested successfully' },
	},
	{
		path: '/rest/license/renew',
		data: {
			usage: { activeWorkflowTriggers: { limit: -1, value: 0, warningThreshold: 0.8 } },
			license: { planId: '', planName: 'Community' },
		},
	},
];

/**
 * Answers `FIXED_RESPONSES` through CDP and not through `context.route()`, which has no
 * URL filter in the browser and so intercepts every request of the page.
 */
async function answerFixedResponses(context: BrowserContext, page: Page) {
	const session = await context.newCDPSession(page);
	session.on('Fetch.requestPaused', ({ requestId, request }) => {
		const { pathname } = new URL(request.url);
		const fixed = FIXED_RESPONSES.find(({ path }) => pathname.endsWith(path));
		const answered =
			fixed && request.method === 'POST'
				? session.send('Fetch.fulfillRequest', {
						requestId,
						responseCode: 200,
						responseHeaders: [{ name: 'content-type', value: 'application/json' }],
						body: Buffer.from(JSON.stringify({ data: fixed.data })).toString('base64'),
					})
				: session.send('Fetch.continueRequest', { requestId });
		// The page can close while the request is paused.
		answered.catch(() => {});
	});
	await session.send('Fetch.enable', {
		patterns: FIXED_RESPONSES.map(({ path }) => ({ urlPattern: `*${path}` })),
	});
}

export async function setupDefaultInterceptors(
	target: BrowserContext,
	options: InterceptorOptions = {},
) {
	target.on('page', (page) => {
		// A page can close before the session attaches.
		answerFixedResponses(target, page).catch(() => {});
	});
	await Promise.all(target.pages().map(async (page) => await answerFixedResponses(target, page)));

	if (options.workflowSettings) {
		await routeWorkflowSettings(target, options.workflowSettings);
	}
}

const isWorkflowCreate = (url: URL) => url.pathname.endsWith('/rest/workflows');
const isWorkflowUpdate = (url: URL) => /\/rest\/workflows\/[^/]+$/.test(url.pathname);

/**
 * The editor's default settings carry no `engineType`, so a workflow saved
 * from the canvas runs on the legacy engine. This merge gives it what
 * `api.workflows` gives an API-built one. A value the editor sends is a choice
 * the user made in the settings dialog, so it wins. An update without
 * `settings` keeps the stored ones, so it passes untouched: the stack's keys
 * alone would replace the editor's execution order.
 */
async function routeWorkflowSettings(
	target: BrowserContext,
	workflowSettings: Partial<IWorkflowSettings>,
) {
	await target.route(
		(url) => isWorkflowCreate(url) || isWorkflowUpdate(url),
		async (route: Route) => {
			const request = route.request();
			const url = new URL(request.url());
			const isCreate = request.method() === 'POST' && isWorkflowCreate(url);
			const isUpdate = request.method() === 'PATCH' && isWorkflowUpdate(url);
			const body = isCreate || isUpdate ? saveBody(request) : null;

			if (!body || (isUpdate && !body.settings)) {
				await route.continue();
				return;
			}

			await route.continue({
				postData: JSON.stringify({ ...body, settings: { ...workflowSettings, ...body.settings } }),
			});
		},
	);
}

/** The editor sends JSON; anything else passes through untouched instead of stalling the request. */
function saveBody(request: Request): { settings?: object } | null {
	try {
		return request.postDataJSON() as { settings?: object } | null;
	} catch {
		return null;
	}
}
