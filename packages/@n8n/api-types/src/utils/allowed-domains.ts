/**
 * Pre-approved documentation domains for web fetch tools.
 * Shared between ai-workflow-builder and instance-ai packages.
 */

const AI_DOCS = [
	'code.claude.com',
	'console.groq.com',
	'developers.deepl.com',
	'docs.cohere.com',
	'docs.firecrawl.dev',
	'docs.mistral.ai',
	'docs.perplexity.ai',
	'docs.x.ai',
	'elevenlabs.io',
	'modelcontextprotocol.io',
	'ollama.com',
	'openrouter.ai',
	'platform.claude.com',
	'platform.deepseek.com',
	'platform.openai.com',
	'developers.openai.com',
] as const;

const CLOUD_DOCS = [
	'cypress.io',
	'devcenter.heroku.com',
	'developer.hashicorp.com',
	'docs.aws.amazon.com',
	'docs.netlify.com',
	'cloud.google.com',
	'kubernetes.io',
	'selenium.dev',
	'vercel.com',
] as const;

const COMMUNICATION_DOCS = [
	'api.mattermost.com',
	'api.slack.com',
	'core.telegram.org',
	'developer.vonage.com',
	'developers.facebook.com',
	'developers.line.biz',
	'discord.com',
	'www.twilio.com',
] as const;

const CRM_DOCS = [
	'customer.io',
	'dev.mailjet.com',
	'developers.activecampaign.com',
	'developers.brevo.com',
	'developers.convertkit.com',
	'developers.hubspot.com',
	'developers.intercom.com',
	'developers.pipedrive.com',
	'developer.salesforce.com',
	'developer.lemlist.com',
	'documentation.mailgun.com',
	'docs.sendgrid.com',
	'mailchimp.com',
	'postmarkapp.com',
] as const;

const DATABASE_DOCS = [
	'dev.mysql.com',
	'docs.pinecone.io',
	'docs.snowflake.com',
	'graphql.org',
	'prisma.io',
	'qdrant.tech',
	'redis.io',
	'www.elastic.co',
	'www.mongodb.com',
	'www.postgresql.org',
	'www.sqlite.org',
] as const;

const ECOMMERCE_DOCS = [
	'developer.paddle.com',
	'developer.paypal.com',
	'developer.intuit.com',
	'developer.xero.com',
	'docs.stripe.com',
	'docs.wise.com',
	'shopify.dev',
	'woocommerce.github.io',
] as const;

const FRAMEWORK_DOCS = [
	'angular.io',
	'd3js.org',
	'developer.mozilla.org',
	'docs.python.org',
	'react.dev',
	'tailwindcss.com',
	'threejs.org',
	'vuejs.org',
	'www.typescriptlang.org',
] as const;

const SUPPORT_DOCS = [
	'developer.helpscout.com',
	'developer.pagerduty.com',
	'developer.servicenow.com',
	'developer.zendesk.com',
	'developers.freshdesk.com',
	'documentation.bamboohr.com',
	'docs.sentry.io',
	'docs.zammad.org',
	'uptimerobot.com',
	'workable.readme.io',
] as const;

const PRODUCTIVITY_DOCS = [
	'api.seatable.io',
	'baserow.io',
	'clickup.com',
	'coda.io',
	'developer.atlassian.com',
	'developer.monday.com',
	'developer.todoist.com',
	'developer.typeform.com',
	'developers.asana.com',
	'developers.linear.app',
	'developers.notion.so',
	'docs.nocodb.com',
] as const;

const SOCIAL_DOCS = [
	'developer.spotify.com',
	'developer.twitter.com',
	'developer.x.com',
	'developers.strava.com',
	'docs.discourse.org',
	'learn.microsoft.com',
] as const;

const CMS_DOCS = [
	'developer.webflow.com',
	'developer.wordpress.org',
	'docs.ghost.org',
	'docs.strapi.io',
	'ghost.org',
	'wordpress.org',
	'www.contentful.com',
	'www.storyblok.com',
] as const;

const DEVTOOLS_DOCS = [
	'developer.github.com',
	'docs.github.com',
	'docs.gitlab.com',
	'developer.bitbucket.org',
	'www.jenkins.io',
] as const;

const STORAGE_DOCS = [
	'developer.box.com',
	'developers.cloudflare.com',
	'docs.nextcloud.com',
	'www.dropbox.com',
] as const;

const ANALYTICS_DOCS = [
	'developer.okta.com',
	'developers.google.com',
	'docs.apify.com',
	'docs.tavily.com',
	'firebase.google.com',
	'grafana.com',
	'posthog.com',
	'segment.com',
	'www.metabase.com',
] as const;

const OTHER_DOCS = [
	'api.calendly.com',
	'cal.com',
	'dev.bitly.com',
	'developer.apple.com',
	'developer.copper.com',
	'developer.goto.com',
	'developer.keap.com',
	'developer.rocket.chat',
	'developer.zoom.us',
	'developers.acuityscheduling.com',
	'developers.airtable.com',
	'docs.n8n.io',
	'docs.splunk.com',
	'docs.strangebee.com',
	'docs.supabase.com',
	'gong.app.gong.io',
	'help.getharvest.com',
	'www.eventbrite.com',
	'www.home-assistant.io',
	'www.odoo.com',
] as const;

export const ALLOWED_DOMAINS: ReadonlySet<string> = new Set([
	...AI_DOCS,
	...ANALYTICS_DOCS,
	...CLOUD_DOCS,
	...CMS_DOCS,
	...COMMUNICATION_DOCS,
	...CRM_DOCS,
	...DATABASE_DOCS,
	...DEVTOOLS_DOCS,
	...ECOMMERCE_DOCS,
	...FRAMEWORK_DOCS,
	...OTHER_DOCS,
	...PRODUCTIVITY_DOCS,
	...SOCIAL_DOCS,
	...STORAGE_DOCS,
	...SUPPORT_DOCS,
]);

/**
 * Check whether a hostname is on the allow-list.
 * Matches the exact domain or any subdomain of it
 * (e.g. `docs.redis.io` matches the `redis.io` entry).
 */
export function isAllowedDomain(
	host: string,
	domains: ReadonlySet<string> = ALLOWED_DOMAINS,
): boolean {
	if (domains.has(host)) return true;

	for (const domain of domains) {
		if (host.endsWith(`.${domain}`)) return true;
	}

	return false;
}

/**
 * Turn an admin-entered domain into the bare hostname that `isAllowedDomain()` matches.
 * Accepts `example.com`, `*.example.com`, `.example.com` and pasted URLs such as
 * `https://example.com/docs`. Returns `undefined` for an entry that is not a hostname.
 */
export function normalizeTrustedDomain(entry: string): string | undefined {
	const trimmed = entry.trim();
	if (!trimmed) return undefined;

	let hostname: string;
	try {
		hostname = new URL(trimmed.includes('://') ? trimmed : `http://${trimmed}`).hostname;
	} catch {
		return undefined;
	}

	// Strip the prefix after parsing, so `https://*.example.com` works like `*.example.com`.
	// The URL parser lowercases only http(s) and other special schemes, so lowercase here too.
	const host = hostname
		.replace(/^\*?\./, '')
		.replace(/\.$/, '')
		.toLowerCase();
	// A wildcard or an empty label left in the host can never match a real hostname.
	if (!host || host.includes('*') || host.split('.').includes('')) return undefined;
	return host;
}

/**
 * Build the set of trusted domains from the built-in list and the admin's own entries.
 * Without the built-in list and without entries, the set is empty, so no domain is trusted.
 */
export function buildTrustedDomains(options: {
	includeDefaults: boolean;
	customDomains: readonly string[];
}): ReadonlySet<string> {
	const domains = new Set<string>(options.includeDefaults ? ALLOWED_DOMAINS : []);
	for (const entry of options.customDomains) {
		const host = normalizeTrustedDomain(entry);
		if (host) domains.add(host);
	}
	return domains;
}
