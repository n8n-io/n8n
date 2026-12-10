import type { Page, Response } from '@playwright/test';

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

const LEGACY_EVALUATOR_BODY_PATTERNS = [/\bFunctionEvaluator\b/, /\bnew Function\(["']E["'],/];

/**
 * Records JavaScript responses fetched by `page` so a test can verify which
 * chunks the browser downloaded.
 */
export function recordDownloadedScripts(page: Page): {
	stopAndInspect: () => Promise<{
		downloadedCount: number;
		legacyEvaluatorUrls: string[];
	}>;
} {
	const downloaded: Array<{ url: string; body: string }> = [];
	const pendingReads: Array<Promise<void>> = [];

	const onResponse = (response: Response) => {
		const url = response.url();
		const contentType = response.headers()['content-type'] ?? '';
		if (!contentType.includes('javascript') && !/\.m?[jt]s(?:\?|$)/.test(url)) return;
		pendingReads.push(
			response
				.text()
				.then((body) => {
					downloaded.push({ url, body });
				})
				.catch(() => {}),
		);
	};

	page.on('response', onResponse);

	return {
		stopAndInspect: async () => {
			page.off('response', onResponse);
			await Promise.all(pendingReads);
			const legacyEvaluatorUrls = downloaded
				.filter(
					({ url, body }) =>
						/FunctionEvaluator/.test(url) ||
						LEGACY_EVALUATOR_BODY_PATTERNS.some((pattern) => pattern.test(body)),
				)
				.map(({ url }) => url);
			return {
				downloadedCount: downloaded.length,
				legacyEvaluatorUrls,
			};
		},
	};
}
