import {
	APPS_SHIELD_FLAG,
	appShieldFindingSchema,
	appShieldSeveritySchema,
	isAppShieldSeverityAtLeast,
	type AppShieldProviderFailure,
	type AppShieldReport,
	type AppShieldReportedFinding,
	type AppShieldSeverity,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { PostHogClient } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { raceAbort } from '@n8n/utils/race-abort';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { LRUCache } from 'lru-cache';

import { AppShieldBlockedError } from './app-shield-blocked.error';
import { AppShieldConfig } from './app-shield.config';
import {
	parseLockedDependencies,
	type AppShieldProvider,
	type AppShieldScanInput,
} from './app-shield-provider';
import { AppShieldProviderRegistry } from './app-shield-provider-registry';
import { AppVersionService } from '../versions/app-version.service';

const MAX_REASON_LENGTH = 500;

type ProviderResult =
	| { provider: string; findings: AppShieldReportedFinding[]; tools: string[] }
	| { provider: string; failure: string };

/** Runs the configured security checks on an app version before it is published. */
@Service()
export class AppShieldService {
	/**
	 * A version does not change after it is saved, so its report stays valid while the
	 * settings stay the same. Reports with a failed check are not kept: the next publish retries.
	 */
	private readonly reports = new LRUCache<string, AppShieldReport>({
		max: 500,
		ttl: 10 * 60 * 1000,
	});

	constructor(
		private readonly config: AppShieldConfig,
		private readonly registry: AppShieldProviderRegistry,
		private readonly versions: AppVersionService,
		private readonly postHog: PostHogClient,
		private readonly logger: Logger,
	) {}

	/** Throws `AppShieldBlockedError` when a check finds a blocking issue or does not finish. */
	async assertVersionPasses(projectId: string, appId: string, versionId: string): Promise<void> {
		const report = await this.check(projectId, appId, versionId);
		if (!report) return;
		const blocking = report.findings.filter((finding) => finding.blocking);
		if (blocking.length === 0 && report.failures.length === 0) return;
		this.logger.info('Security checks blocked an app publish.', {
			appId,
			versionId,
			blockingFindings: blocking.length,
			failedProviders: report.failures.map(({ provider }) => provider),
		});
		throw new AppShieldBlockedError(report);
	}

	/** The report of one version, or `null` when no checks are on. */
	async check(
		projectId: string,
		appId: string,
		versionId: string,
	): Promise<AppShieldReport | null> {
		const { providers } = this.config;
		const blockSeverity = this.blockSeverity();
		if (providers.length === 0 || !(await this.isEnabled())) return null;

		const cacheKey = `${versionId.toLowerCase()}|${providers.join(',')}|${blockSeverity}`;
		const cached = this.reports.get(cacheKey);
		if (cached) return cached;

		const files = await this.versions.readSource(projectId, appId, versionId);
		const input: AppShieldScanInput = {
			appId,
			versionId,
			files,
			dependencies: parseLockedDependencies(files),
		};
		const results = await Promise.all(providers.map(async (name) => await this.run(name, input)));

		const report: AppShieldReport = { threshold: blockSeverity, findings: [], failures: [] };
		const tools = new Set<string>();
		for (const result of results) {
			if ('failure' in result) {
				report.failures.push({ provider: result.provider, reason: result.failure });
			} else {
				report.findings.push(...result.findings);
				for (const tool of result.tools) tools.add(tool);
				for (const { tool } of result.findings) if (tool) tools.add(tool);
			}
		}
		if (tools.size > 0) report.tools = [...tools];
		// Keep only passing reports. A blocked version is checked again, so a fix in the
		// security tool or its rules takes effect on the next publish.
		const passed =
			report.failures.length === 0 && report.findings.every((finding) => !finding.blocking);
		if (passed) this.reports.set(cacheKey, report);
		return report;
	}

	/** The config schema already checks the value. */
	private blockSeverity(): AppShieldSeverity {
		return appShieldSeveritySchema.catch('high').parse(this.config.blockSeverity);
	}

	private async isEnabled(): Promise<boolean> {
		return (await this.postHog.getFeatureFlagForInstance(APPS_SHIELD_FLAG)) === true;
	}

	private async run(name: string, input: AppShieldScanInput): Promise<ProviderResult> {
		const provider = this.registry.get(name);
		if (!provider) {
			return {
				provider: name,
				failure:
					'This security check is not available. Ask your admin to check the n8n Shield settings.',
			};
		}
		try {
			return { provider: name, ...(await this.scan(provider, input)) };
		} catch (error) {
			this.logger.warn('An app security check did not finish.', {
				provider: name,
				appId: input.appId,
				versionId: input.versionId,
				error: getErrorMessage(error),
			});
			return { provider: name, failure: toReason(error) };
		}
	}

	private async scan(
		provider: AppShieldProvider,
		input: AppShieldScanInput,
	): Promise<{ findings: AppShieldReportedFinding[]; tools: string[] }> {
		const { timeoutMs } = this.config;
		const blockSeverity = this.blockSeverity();
		const signal = AbortSignal.timeout(timeoutMs);
		const result = await raceAbort(
			provider.scan(input, signal),
			signal,
			() => new OperationalError(`No response after ${timeoutMs} ms.`),
		);
		const findings = result.findings.map((finding) => {
			const parsed = appShieldFindingSchema.safeParse(finding);
			if (!parsed.success) {
				throw new OperationalError('The security check returned a finding in an unknown format.');
			}
			return {
				...parsed.data,
				provider: provider.name,
				blocking: isAppShieldSeverityAtLeast(parsed.data.severity, blockSeverity),
			};
		});
		return { findings, tools: result.tools ?? [] };
	}
}

function toReason(error: unknown): AppShieldProviderFailure['reason'] {
	const reason = scrubSecretsInText(getErrorMessage(error));
	return reason.length > MAX_REASON_LENGTH ? `${reason.slice(0, MAX_REASON_LENGTH)}…` : reason;
}
