# Sign-in types

A test chat gives each node tool placeholder credentials. n8n stops each
request before the credential applies auth, and removes the auth that is left.
Then `InProcessGymTenantAdapter` (`packages/cli`) signs the request with a
token that the tenant minted. The provider declares where the token goes in
`auth` of each service. The tenant reads the token from the same place
(`context.ownsRequest`).

| Sign-in type | Provider declares | n8n sends |
| --- | --- | --- |
| Bearer | `{ header: 'authorization', prefix: 'Bearer ' }` | `Authorization: Bearer <token>` |
| Header key | `{ header: 'x-api-key', prefix: '' }`, or another header and prefix | `X-Api-Key: <token>` |
| Basic | `{ type: 'basic', username }` | `Authorization: Basic <base64 of username:token>`. The Gym does not start with a user name that has a colon (RFC 7617). A request with another user name gets 401 `basic_user_mismatch`. |
| Query | `{ type: 'query', param }` | `?<param>=<token>`. The other parameters stay. |
| URL fields | `urlFields` of the credential type, for example `{ domain: 'https://gym.atlassian.net' }` | The node builds its URL from these values, in place of the placeholders. |

Some services need more than one of these. For example, Jira Cloud needs
basic auth and a URL field.

## Which services each type unlocks

This table comes from the audit of the 214 vendors of the Zig Gym
([n8n#46763](https://github.com/n8n-io/n8n/pull/46763), 2026-12-08). It reads
where each n8n credential type puts its secret. It lists the services with an
`n8n-nodes-base` node. The TypeScript Gym has a provider only for Slack today.
A new provider picks the row of its credential type.

| Sign-in type | n8n credential types (examples) | Services |
| --- | --- | --- |
| Bearer | each OAuth2 type, `slackApi`, `notionApi`, `asanaApi`, `stripeApi`, `sendGridApi`, `todoistApi`, `zoomApi`, `hubspotAppToken`, `airtableTokenApi`, `jiraSoftwareServerPatApi` | Adalo, Asana, Box, Cisco Webex, Clearbit, Cloudflare, Confluence, Cortex, Databricks, Dropbox, Grafana, Help Scout, HighLevel, Intercom, Jina AI, Keap, LINE, LinkedIn, Magento 2, MailerLite, Mattermost, Microsoft Dynamics, monday.com, Netlify, Notion, Oura, Outlook, QuickBooks, Raindrop, Reddit, Salesforce, SendGrid, Sentry, Slack, Splunk, Spotify, Strava, Stripe, TheHive, Todoist, Twist, Webflow, WhatsApp, Xero, Zoho, Zoom, and the OAuth2 types of the services below |
| Header key, no prefix | `linearApi`, `clickUpApi`, `gitlabApi`, `sendInBlueApi`, `n8nApi`, `clockifyApi`, `iterableApi`, `metabaseApi`, `nocoDbApiToken`, `shopifyAccessTokenApi` | Action Network, ActiveCampaign, APITemplate.io, Brevo, ClickUp, Clockify, Dropcontact, GitLab, Invoice Ninja, Iterable, Linear, Metabase, n8n, NocoDB, PhantomBuster, Seven (sms77), Shopify |
| Header key, other prefix | `githubApi` (`token `), `mailchimpApi` (`apikey `), `oktaApi` (`SSWS `), `discordBotApi` (`Bot `), `deepLApi` (`DeepL-Auth-Key `), `freshworksCrmApi` (`Token token=`), `getResponseApi` (`api-key `), `baserowTokenApi` (`Token `) | Baserow, DeepL, Discord, Freshworks CRM, GetResponse, GitHub, Mailchimp, Okta |
| Two headers | `supabaseApi` (`apikey` and bearer), `rocketchatApi` (token and user ID), `copperApi` (token and email) | Copper, Rocket.Chat, Supabase. Needs one more header in `auth`: not supported yet. |
| Basic | `jiraSoftwareCloudApi`, `jiraSoftwareServerApi`, `zendeskApi`, `freshdeskApi`, `mailgunApi`, `twilioApi`, `wooCommerceApi`, `wordpressApi`, `nextCloudApi`, `mauticApi`, `gongApi`, `elasticsearchApi`, `serviceNowBasicApi`, `mailjetEmailApi` | Elastic Security, Elasticsearch, Freshdesk, Gong, Jira, Mailgun, Mailjet, Mautic, Nextcloud, ServiceNow, Twilio, WooCommerce, WordPress, Zendesk |
| Query | `trelloApi` (`key`, `token`), `pipedriveApi` (`api_token`), `hubspotApi` (`hapikey`), `airtableApi` (`api_key`), `facebookGraphApi` (`access_token`), `openWeatherMapApi` (`appid`), `convertKitApi` (`api_secret`), `pushoverApi` (`token`), `ghostContentApi` (`key`) | Airtable, ConvertKit, Facebook Graph, Ghost, HubSpot, OpenWeatherMap, Pipedrive, Pushover, Trello. Trello sends two parameters: not supported yet. |
| URL fields | `jiraSoftwareCloudApi` (`domain`), `zendeskApi` (`subdomain`), `oktaApi` (`url`), `grafanaApi` (`baseUrl`), `freshworksCrmApi` (`domain`), `activeCampaignApi` (`apiUrl`), `rocketchatApi` (`domain`), `supabaseApi` (`host`), `invoiceNinjaApi` (`url`), `mailchimpApi` (data center in the key) | Each of these services, together with its sign-in type above |

## Not covered

- **The node applies auth itself**: the credential has no `authenticate`, and
  the node builds the auth, for example Affinity, Bannerbear, BambooHR,
  Chargebee, Coda, PayPal, Telegram (token in the path) and Zammad. A provider
  for one of these needs a sign-in type of its own.
- **Signed requests**: AWS SigV4, OAuth1 (`twitterOAuth1Api`,
  `trelloOAuth1Api`) and the Google service account (`googleApi`).
- **Body auth**: PostHog sends `api_key` in the body.
- **Not HTTP**: databases, queues, FTP, SSH and email.
- **One sign-in type for each service**: a service declares one `auth`. A node
  with two credential types that sign in different ways, for example
  `linearApi` (no prefix) and `linearOAuth2Api` (bearer), gets the sign-in type
  of the service for both.
