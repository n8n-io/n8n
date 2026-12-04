import { z } from 'zod';

/** PostHog flag that turns n8n Shield on for an instance. */
export const APPS_SHIELD_FLAG = '162_apps_shield';

/** Ordered from lowest to highest. */
export const APP_SHIELD_SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;

export const appShieldSeveritySchema = z.enum(APP_SHIELD_SEVERITIES);
export type AppShieldSeverity = z.infer<typeof appShieldSeveritySchema>;

/** Returns `true` when `severity` is at or above `threshold`. */
export function isAppShieldSeverityAtLeast(
	severity: AppShieldSeverity,
	threshold: AppShieldSeverity,
): boolean {
	return APP_SHIELD_SEVERITIES.indexOf(severity) >= APP_SHIELD_SEVERITIES.indexOf(threshold);
}

/** One result of a security check. Providers and the webhook response use this shape. */
export const appShieldFindingSchema = z.object({
	severity: appShieldSeveritySchema,
	title: z.string().trim().min(1).max(500),
	description: z.string().max(5000).default(''),
	file: z.string().max(1000).optional(),
	line: z.number().int().positive().optional(),
	ruleId: z.string().max(500).optional(),
	url: z.string().url().max(2000).optional(),
	/** The tool that found the issue, for example `Semgrep`. One webhook can run several tools. */
	tool: z.string().trim().min(1).max(100).optional(),
});
export type AppShieldFinding = z.infer<typeof appShieldFindingSchema>;

export const appShieldReportedFindingSchema = appShieldFindingSchema.extend({
	provider: z.string(),
	/** The finding is at or above the threshold. */
	blocking: z.boolean(),
});
export type AppShieldReportedFinding = z.infer<typeof appShieldReportedFindingSchema>;

/** A provider that did not return a result. n8n blocks the publish when this happens. */
export const appShieldProviderFailureSchema = z.object({
	provider: z.string(),
	reason: z.string(),
});
export type AppShieldProviderFailure = z.infer<typeof appShieldProviderFailureSchema>;

/** The result of all checks for one app version. Sent as `meta.shield` when n8n blocks a publish. */
export const appShieldReportSchema = z.object({
	threshold: appShieldSeveritySchema,
	findings: z.array(appShieldReportedFindingSchema),
	failures: z.array(appShieldProviderFailureSchema),
	/** The tools that checked the version, so a passing check can name them. */
	tools: z.array(z.string()).optional(),
});
export type AppShieldReport = z.infer<typeof appShieldReportSchema>;

/** A publish that passed n8n Shield returns the report, so the editor can say what checked it. */
export type AppShieldPublishResult = { shield?: AppShieldReport };
