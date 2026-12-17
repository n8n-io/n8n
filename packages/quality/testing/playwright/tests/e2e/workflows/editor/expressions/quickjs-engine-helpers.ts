import type { Page } from '@playwright/test';

import { EDIT_FIELDS_SET_NODE_NAME } from '../../../../../config/constants';
import type { n8nPage } from '../../../../../pages/n8nPage';

export interface CspViolation {
	disposition: string;
	effectiveDirective: string;
	blockedURI: string;
	sourceFile: string;
	lineNumber: number;
	columnNumber: number;
}

export interface CodeGenerationViolation {
	source: string;
	sourceFile: string;
	lineNumber: number;
	columnNumber: number;
	disposition: string;
	effectiveDirective: string;
}

const HASHED_ASSET_PATTERN = /(?:^|\/)(assets\/.+?)-[A-Za-z0-9_-]{8}(\.m?js)$/;

/**
 * Strips the origin, optional base path, and Vite content hash from a same-origin
 * built asset URL so allowlist entries stay stable across builds and hosts.
 */
export function normalizeCspSourceFile(sourceFile: string, pageOrigin: string): string {
	if (!sourceFile) return sourceFile;

	try {
		const url = new URL(sourceFile);
		const isSameHttpOrigin =
			url.origin === pageOrigin && (url.protocol === 'http:' || url.protocol === 'https:');
		if (!isSameHttpOrigin) return sourceFile;

		const assetMatch = HASHED_ASSET_PATTERN.exec(url.pathname);
		if (assetMatch) {
			return `${assetMatch[1]}${assetMatch[2]}`;
		}
		return url.pathname;
	} catch {
		return sourceFile;
	}
}

/**
 * Collects unique `eval` CSP violations whose normalized source file is not in
 * the allowlist.
 */
export function findUnexpectedCodeGenerationViolations(
	violations: readonly CspViolation[],
	pageOrigin: string,
	knownSources: readonly string[],
): CodeGenerationViolation[] {
	const allowed = new Set(knownSources);
	const seen = new Set<string>();
	const unexpected: CodeGenerationViolation[] = [];

	for (const violation of violations) {
		if (violation.blockedURI !== 'eval') continue;

		const source = normalizeCspSourceFile(violation.sourceFile, pageOrigin);
		if (allowed.has(source)) continue;

		const key = `${source}:${violation.lineNumber}:${violation.columnNumber}`;
		if (seen.has(key)) continue;
		seen.add(key);

		unexpected.push({
			source,
			sourceFile: violation.sourceFile,
			lineNumber: violation.lineNumber,
			columnNumber: violation.columnNumber,
			disposition: violation.disposition,
			effectiveDirective: violation.effectiveDirective,
		});
	}

	return unexpected;
}

/** Counters and events the probe keeps on the page under test. */
export interface WasmProbeState {
	wasmInstantiations: number;
	wasmSuccesses: number;
	wasmFailures: number;
	cspViolations: CspViolation[];
}

type ProbeWindow = Window & WasmProbeState;

export async function installWasmProbe(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const probe = window as unknown as ProbeWindow;
		probe.wasmInstantiations = 0;
		probe.wasmSuccesses = 0;
		probe.wasmFailures = 0;
		probe.cspViolations = [];

		document.addEventListener('securitypolicyviolation', (event) => {
			probe.cspViolations.push({
				disposition: event.disposition,
				effectiveDirective: event.effectiveDirective,
				blockedURI: event.blockedURI,
				sourceFile: event.sourceFile,
				lineNumber: event.lineNumber,
				columnNumber: event.columnNumber,
			});
		});

		for (const name of ['instantiate', 'instantiateStreaming'] as const) {
			const original = WebAssembly[name];
			// @ts-expect-error the probe replaces the host global on purpose
			WebAssembly[name] = async function (...args: unknown[]) {
				probe.wasmInstantiations++;
				try {
					// @ts-expect-error forwarding through the replaced global
					const result = await (original.apply(WebAssembly, args) as Promise<unknown>);
					probe.wasmSuccesses++;
					return result;
				} catch (error) {
					probe.wasmFailures++;
					throw error;
				}
			};
		}
	});
}

export async function readWasmProbe(page: Page): Promise<WasmProbeState> {
	return await page.evaluate(() => {
		const state = window as unknown as ProbeWindow;
		return {
			wasmInstantiations: state.wasmInstantiations,
			wasmSuccesses: state.wasmSuccesses,
			wasmFailures: state.wasmFailures,
			cspViolations: state.cspViolations,
		};
	});
}

export function recordPageErrors(page: Page): {
	getPageErrors: () => Error[];
	getEngineInitErrors: () => string[];
} {
	const pageErrors: Error[] = [];
	const engineInitErrors: string[] = [];

	page.on('pageerror', (error) => {
		pageErrors.push(error);
	});
	page.on('console', (message) => {
		if (message.type() === 'error' && message.text().includes('expression engine')) {
			engineInitErrors.push(message.text());
		}
	});

	return {
		getPageErrors: () => pageErrors,
		getEngineInitErrors: () => engineInitErrors,
	};
}

export async function addEditFields(n8n: n8nPage): Promise<void> {
	await n8n.canvas.addNode(EDIT_FIELDS_SET_NODE_NAME);
	await n8n.ndv.getAssignmentCollectionAdd('assignments').click();
	await n8n.ndv.clickAssignmentExpressionToggle('assignments');
}

/**
 * The call that the function evaluator of `@n8n/tournament` makes. A minifier removes `new` and
 * can change the quotes.
 */
const FUNCTION_EVALUATOR_SOURCE = /\bFunction\(\s*["'`]E["'`]\s*,/;

/**
 * Records the JavaScript files that the page downloads after this call.
 *
 * A route turns the HTTP cache off, so a reload downloads each file again.
 */
export async function recordDownloadedScripts(page: Page): Promise<{
	getUrls: () => string[];
	getUrlsWithFunctionEvaluator: () => string[];
}> {
	const scripts: Array<{ url: string; body: string }> = [];

	// The Vite dev server gives a script a URL that ends in `.ts` or `.vue`, so the URL does not
	// identify a script.
	await page.route('**/*', async (route) => {
		if (route.request().resourceType() === 'script') {
			const response = await route.fetch();
			scripts.push({ url: route.request().url(), body: await response.text() });
			await route.fulfill({ response });
		} else {
			await route.fallback();
		}
	});

	return {
		getUrls: () => scripts.map(({ url }) => url),
		getUrlsWithFunctionEvaluator: () =>
			scripts.filter(({ body }) => FUNCTION_EVALUATOR_SOURCE.test(body)).map(({ url }) => url),
	};
}
