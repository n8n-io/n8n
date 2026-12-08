# Auth schemes of the AI Gym test chat binder

A test run gives each node tool placeholder credentials. The eval seam stops
each request before the credential applies auth, and n8n removes any auth that
is left. So a request arrives at the binder (`PackagedAiGymTenant` in
`packaged-ai-gym.ts`) without auth. The binder mints a credential in the Gym
tenant and puts its token where the n8n node of the vendor sends its own
credential.

## Schemes

| Scheme | How the binder signs | Vendors |
| --- | --- | --- |
| Default | The header that the minted credential names in `header`, with its `prefix`. Without a name: `Authorization: Bearer <token>`. The token is `token`, `access_token` or `accessToken`. | All vendors that are not in `AUTH_SCHEMES` |
| Headers | One or more headers, each a prefix and a field of the minted credential. Each header replaces a header of the same name in any case. When the credential lacks a field, the binder sends none of the headers. | Linear (`Authorization: <apiKey>`, no `Bearer`), Stripe (`Bearer <secretKey>`), and the other header vendors in `AUTH_SCHEMES` |
| Query | Query parameters. The binder replaces a parameter of the same name. The other parameters stay as written. | Trello (`key`, `token`) |
| Basic | `Authorization: Basic` with two fields of the minted credential, encoded as UTF-8 and then Base64. A user ID with a colon gets no auth (RFC 7617). | Jira (email and API token) |
| Bot path | The token replaces the bot segment of the path: `/bot<token>/` and `/file/bot<token>/`. The binder checks the signed URL against the service routes of the Gym again. Only a token of the form `<digits>:<letters, digits, _ or ->` goes into the path. | Telegram |

Some nodes build their URL from a credential field, for example the Jira site.
`WORLD_CREDENTIAL_FIELDS` in `gym-simulation-backend.ts` gives that field the
value of the tenant. The Jira Gym only answers on the site of the tenant.

The Gym names the site of a tenant after the tenant ID, for example
`https://<tenant>.atlassian.net`. So `tenantLabel` in `packaged-ai-gym.ts`
makes each tenant ID a host name label: lower case, `a-z`, `0-9` and `-`, no
`-` at the start or the end, and 63 characters at most. An ID that is not a
label becomes its valid characters and a hash of the full ID, so each test
chat keeps its own tenant.

When a request to the Gym fails, the binder removes the minted values that it
put in the request from the error message. The backend logs that message, and
the URL of a Telegram request holds the bot token.

## Known limits

- **One scheme for each vendor**: the binder does not know the credential type
  of the node. A vendor in `AUTH_SCHEMES` gets the same scheme for each
  credential type, so its OAuth2 or other credential types get the scheme of
  the default type. The rows of these vendors with more than one credential
  type say "partly". A vendor with one credential type, such as Stripe or
  Telegram, says "yes".
- **Linear OAuth2**: the binder sends the minted API key without `Bearer` for
  each Linear credential. That is correct for `linearApi`. A node with
  `linearOAuth2Api` sends `Bearer <access_token>`, but gets the raw key. The
  Gym accepts it.
- **Credential fields in the URL, and basic or query auth for other vendors**:
  only Jira gets its site from the tenant. Zendesk, Okta, Grafana, Freshworks
  CRM, ActiveCampaign, Rocket.Chat, Supabase, Invoice Ninja and Mailchimp (data
  center in the API key) need the same. The vendors in "No, other scheme" and
  the basic or query credentials in "Partly" need a scheme. Follow-up:
  [TRUST-1539](https://linear.app/n8n/issue/TRUST-1539).
- **Gym side**: a new Linear tenant has no user and no team, Metabase refuses
  the minted session token in `X-Metabase-Session`, the minted Stripe
  credential has no `token`, and the minted Iterable credential names the
  header `Api-Key` where n8n sends `Api_Key`. Tracked in
  [TRUST-1538](https://linear.app/n8n/issue/TRUST-1538).

## Audit

The audit covers each vendor of the pinned `@n8n/ai-gym` (0.2.0, 214
vendors) on 2026-12-08:

- **n8n node**: the `n8n-nodes-base` nodes that `vendorForNodeType` maps to
  the vendor.
- **n8n credential**: where each credential type of these nodes puts its
  secret. The audit reads `authenticate` and the OAuth parents of the type, or
  runs a custom `authenticate` with placeholder values. "Node applies it" means
  that the credential has no `authenticate`, and the node builds the auth.
- **Binder sends**: what the binder sent to the Gym.
- **Gym**: "accepts" when the Gym refuses the request without auth (401 or
  403) and does not refuse it with the auth of the binder. "Refuses" when it
  refuses both. "Not checked" when the probe URL gave no 401 or 403 without
  auth. "(test)" marks a vendor that a test covers.
- **Handled**: "yes" when the binder sends the token where each credential
  type of the node sends it. "Partly" names the credential types that match.
  The binder has one scheme for each vendor, so a node with an OAuth2 or
  other credential type that sends its token in another place gets "partly".
  "(node test)" or "(Gym test)" marks the credential type that a test covers.

Summary: 2 vendors that match with a node test and 17 with a Gym test, 49
more that match, 33 that match for some credential types (10 of them with a
test), 45 that do not match, 14 where the node applies auth itself and the Gym
accepts the binder, and 54 with no `n8n-nodes-base` node or no HTTP API.

| Vendor | n8n node | n8n credential: where the secret goes | Binder sends | Gym | Handled |
| --- | --- | --- | --- | --- | --- |
| `actionnetwork` | actionNetwork | `actionNetworkApi`: header OSDI-API-Token: &lt;apiKey&gt; | osdi-api-token: token | accepts (test) | yes (Gym test) |
| `activecampaign` | activeCampaign | `activeCampaignApi`: header Api-Token: &lt;apiKey&gt; | api-token: token | accepts (test) | yes (Gym test) |
| `acuity_scheduling` |  |  | authorization: Bearer token | accepts | n/a: no node |
| `adalo` | adalo | `adaloApi`: header Authorization: Bearer &lt;apiKey&gt; | authorization: Bearer token | accepts | yes |
| `affinity` | affinity | `affinityApi`: none in credential (node applies it) | authorization: Bearer token | refuses | no: node applies it, Gym refuses the binder |
| `agilecrm` | agileCrm | `agileCrmApi`: none in credential (node applies it) | authorization: Bearer token | refuses | no: node applies it, Gym refuses the binder |
| `airtable` | airtable | `airtableApi`: query api_key=&lt;apiKey&gt;<br>`airtableTokenApi`: header Authorization: Bearer &lt;accessToken&gt;<br>`airtableOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | partly: `airtableTokenApi`, `airtableOAuth2Api` |
| `airtop` | airtop | `airtopApi`: header Authorization: Bearer &lt;apiKey&gt;; header api-key: &lt;apiKey&gt; | authorization: Bearer token | accepts | no |
| `amqp` | amqp | `amqp`: none in credential (node applies it) | nothing | refuses | n/a: not HTTP |
| `anthropic` |  |  | x-api-key: token | not checked | n/a: no node |
| `apify` |  |  | authorization: Bearer token | accepts | n/a: no node |
| `apitemplateio` | apiTemplateIo | `apiTemplateIoApi`: header X-API-KEY: &lt;apiKey&gt; | x-api-key: token | accepts | yes |
| `asana` | asana | `asanaApi`: header Authorization: Bearer &lt;accessToken&gt;<br>`asanaOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `autopilot` | autopilot | `autopilotApi`: none in credential (node applies it) | autopilotapikey: token | accepts (test) | yes (Gym test) |
| `aws` |  |  | authorization: Bearer token | refuses | no: SigV4 |
| `aws-dynamodb` | awsDynamoDb | `aws`: (could not run: Unsupported AWS region)<br>`awsAssumeRole`: (could not run: Failed to assume role: Unsupported AWS r) | authorization: Bearer token | not checked | no: SigV4 |
| `aws-lambda-sns` | awsLambda, awsSns | `aws`: (could not run: Unsupported AWS region)<br>`awsAssumeRole`: (could not run: Failed to assume role: Unsupported AWS r) | authorization: Bearer token | refuses | no: SigV4 |
| `aws-textract` | awsTextract | `aws`: (could not run: Unsupported AWS region)<br>`awsAssumeRole`: (could not run: Failed to assume role: Unsupported AWS r) | authorization: Bearer token | refuses | no: SigV4 |
| `aws-transcribe` | awsTranscribe | `aws`: (could not run: Unsupported AWS region)<br>`awsAssumeRole`: (could not run: Failed to assume role: Unsupported AWS r) | authorization: Bearer token | refuses | no: SigV4 |
| `azure-openai` |  |  | api-key: token | not checked | n/a: no node |
| `azure_ai_search` |  |  | api-key: token | accepts | n/a: no node |
| `azure_cosmos_db` | azureCosmosDb | `microsoftAzureCosmosDbSharedKeyApi`: (could not run: Unable to determine the resource type fr) | nothing | refuses | no: sends nothing |
| `azure_storage` | azureStorage | `azureStorageOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`azureStorageSharedKeyApi`: (could not run: The account name can contain only letter) | authorization: Bearer token | accepts | partly: `azureStorageOAuth2Api` |
| `bamboohr` | bambooHr | `bambooHrApi`: none in credential (node applies it) | authorization: Bearer token | refuses | no: node applies it, Gym refuses the binder |
| `bannerbear` | bannerbear | `bannerbearApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `baserow` | baserow | `baserowApi`: header Authorization: JWT &lt;jwtToken&gt;<br>`baserowTokenApi`: header Authorization: Token &lt;token&gt; | authorization: Bearer token | refuses | no |
| `bedrock` |  |  | authorization: Bearer token | not checked | n/a: no node (SigV4) |
| `bitbucket` |  |  | authorization: Bearer token | accepts | n/a: no node |
| `bitly` | bitly | `bitlyApi`: none in credential (node applies it)<br>`bitlyOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | partly: `bitlyOAuth2Api` |
| `blotato` |  |  | blotato-api-key: token | accepts | n/a: no node |
| `box` | box | `boxOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `brevo` | sendInBlue | `sendInBlueApi`: header api-key: &lt;apiKey&gt; | api-key: token | accepts | yes |
| `bubble` | bubble | `bubbleApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `cal` |  |  | nothing | refuses | n/a: no node |
| `calendly` |  |  | authorization: Bearer token | accepts | n/a: no node |
| `chargebee` | chargebee | `chargebeeApi`: none in credential (node applies it) | authorization: Bearer token | refuses | no: node applies it, Gym refuses the binder |
| `cisco_webex` | ciscoWebex | `ciscoWebexOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `clearbit` | clearbit | `clearbitApi`: header Authorization: Bearer &lt;apiKey&gt; | authorization: Bearer token | accepts | yes |
| `clickup` | clickUp | `clickUpApi`: header Authorization: &lt;accessToken&gt;<br>`clickUpOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: token | accepts (test) | partly (Gym test): `clickUpApi` |
| `clockify` | clockify | `clockifyApi`: header X-Api-Key: &lt;apiKey&gt; | x-api-key: token | accepts (test) | yes (Gym test) |
| `cloudflare` | cloudflare | `cloudflareApi`: header Authorization: Bearer &lt;apiToken&gt; | authorization: Bearer token | accepts (test) | yes (Gym test) |
| `cloudinary` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `cockpit` | cockpit | `cockpitApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `coda` | coda | `codaApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `cohere` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `confluence` | confluence | `confluenceCloudOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`atlassianServiceAccountApi`: header Authorization: Bearer &lt;accessToken&gt; | authorization: Bearer token | accepts | yes |
| `contentful` | contentful | `contentfulApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `convertkit` | convertKit | `convertKitApi`: query api_secret | nothing | refuses | no: sends nothing |
| `copper` | copper | `copperApi`: header X-PW-AccessToken: &lt;apiKey&gt;; header X-PW-UserEmail: &lt;email&gt; | nothing | refuses | no: sends nothing |
| `cortex` | cortex | `cortexApi`: header Authorization: Bearer &lt;cortexApiKey&gt; | authorization: Bearer token | accepts | yes |
| `customerio` | customerIo | `customerIoApi`: (could not run: Unknown way of authenticating) | authorization: Bearer token | not checked | no |
| `databricks` | databricks | `databricksApi`: header Authorization: Bearer &lt;token&gt;<br>`databricksOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `deepl` | deepL | `deepLApi`: header Authorization: {{ "DeepL-Auth-Key " + $credentials.apiKey }} | authorization: token | accepts (test) | yes (Gym test) |
| `demio` | demio | `demioApi`: none in credential (node applies it) | nothing | refuses | no: sends nothing |
| `dhl` | dhl | `dhlApi`: none in credential (node applies it) | dhl-api-key: token | accepts (test) | yes (Gym test) |
| `discord` | discord | `discordBotApi`: header Authorization: Bot &lt;botToken&gt;<br>`discordOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`discordWebhookApi`: none in credential (node applies it) | authorization: token | accepts (test) | partly (Gym test): `discordBotApi` |
| `dropbox` | dropbox | `dropboxApi`: header Authorization: Bearer &lt;accessToken&gt;<br>`dropboxOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `dropcontact` | dropcontact | `dropcontactApi`: header X-Access-Token: &lt;apiKey&gt; | x-access-token: token | accepts (test) | yes (Gym test) |
| `egoi` | egoi | `egoiApi`: none in credential (node applies it) | nothing | refuses | no: sends nothing |
| `elastic_security` | elasticSecurity | `elasticSecurityApi`: basic auth | nothing | refuses | no: sends nothing |
| `elasticsearch` | elasticsearch | `elasticsearchApi`: basic auth | nothing | refuses | no: sends nothing |
| `email-smtp-imap` |  |  | nothing | not checked | n/a: not HTTP |
| `emelia` | emelia | `emeliaApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `erpnext` | erpNext | `erpNextApi`: header Authorization: token &lt;apiKey&gt;:&lt;apiSecret&gt; | nothing | refuses | no: sends nothing |
| `eventbrite` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `facebook` | facebookGraphApi | `facebookGraphApi`: query access_token=&lt;accessToken&gt;<br>`facebookGraphApiOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | partly: `facebookGraphApiOAuth2Api` |
| `filemaker` | filemaker | `fileMaker`: none in credential (node applies it) | nothing | refuses | no: sends nothing |
| `firecrawl` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `fireflies` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `flow` | flow | `flowApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `freshdesk` | freshdesk | `freshdeskApi`: basic auth | nothing | refuses | no: sends nothing |
| `freshservice` | freshservice | `freshserviceApi`: none in credential (node applies it) | nothing | refuses | no: sends nothing |
| `freshworks_crm` | freshworksCrm | `freshworksCrmApi`: header Authorization: Token token={{$credentials?.apiKey}} | authorization: token | accepts (test) | yes (Gym test) |
| `ftp` | ftp | `ftp`: none in credential (node applies it)<br>`sftp`: none in credential (node applies it) | nothing | not checked | n/a: not HTTP |
| `gemini` |  |  | x-goog-api-key: token | not checked | n/a: no node |
| `getresponse` | getResponse | `getResponseApi`: header X-Auth-Token: api-key &lt;apiKey&gt;<br>`getResponseOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | x-auth-token: token | accepts (test) | partly (Gym test): `getResponseApi` |
| `ghost` | ghost | `ghostAdminApi`: (could not run: The first argument must be of type strin)<br>`ghostContentApi`: query key | nothing | refuses | no: sends nothing |
| `github` | github | `githubApi`: header Authorization: token {{$credentials?.accessToken}}<br>`githubOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`githubAppApi`: header Authorization: Bearer &lt;accessToken&gt; | authorization: token | accepts (test) | partly (Gym test): `githubApi` |
| `gitlab` | gitlab | `gitlabApi`: header Private-Token: &lt;accessToken&gt;<br>`gitlabOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | private-token: token | accepts (test) | partly (Gym test): `gitlabApi` |
| `gmail` | gmail | `googleApi`: (could not run: secretOrPrivateKey must be an asymmetric)<br>`gmailOAuth2`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | nothing | not checked | via `google`, which serves its host |
| `gong` | gong | `gongApi`: basic auth<br>`gongOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | partly: `gongOAuth2Api` |
| `google` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `google-bigquery` | googleBigQuery | `googleApi`: (could not run: secretOrPrivateKey must be an asymmetric)<br>`googleBigQueryOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | partly: `googleBigQueryOAuth2Api` |
| `google-calendar` | googleCalendar | `googleCalendarOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | yes |
| `google-drive` | googleDocs, googleDrive | `googleApi`: (could not run: secretOrPrivateKey must be an asymmetric)<br>`googleDocsOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`googleDriveOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | partly: `googleDocsOAuth2Api`, `googleDriveOAuth2Api` |
| `google-sheets` | googleSheets | `googleApi`: (could not run: secretOrPrivateKey must be an asymmetric)<br>`googleSheetsOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | partly: `googleSheetsOAuth2Api` |
| `google-wildcard` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `grafana` | grafana | `grafanaApi`: header Authorization: Bearer &lt;apiKey&gt; | authorization: Bearer token | accepts (test) | yes (Gym test) |
| `grist` | grist | `gristApi`: none in credential (node applies it)<br>`gristOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | nothing | refuses | no: sends nothing |
| `hacker-news` | hackerNews |  | authorization: Bearer token | not checked | yes: no credential |
| `halopsa` | haloPSA | `haloPSAApi`: none in credential (node applies it) | nothing | refuses | no: sends nothing |
| `harvest` | harvest | `harvestApi`: none in credential (node applies it)<br>`harvestOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | refuses | partly: `harvestOAuth2Api` |
| `helpscout` | helpScout | `helpScoutOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `highlevel` | highLevel | `highLevelApi`: header Authorization: Bearer &lt;apiKey&gt;<br>`highLevelOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `home_assistant` | homeAssistant | `homeAssistantApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `hubspot` | hubspot | `hubspotApi`: query hapikey=&lt;apiKey&gt;<br>`hubspotAppToken`: header Authorization: Bearer &lt;appToken&gt;<br>`hubspotOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | partly: `hubspotAppToken`, `hubspotOAuth2Api` |
| `hunter` | hunter | `hunterApi`: none in credential (node applies it) | authorization: Bearer token | refuses | no: node applies it, Gym refuses the binder |
| `intercom` | intercom | `intercomApi`: header Authorization: Bearer &lt;apiKey&gt; | authorization: Bearer token | accepts | yes |
| `invoiceninja` | invoiceNinja | `invoiceNinjaApi`: header X-Ninja-Token: &lt;apiToken&gt; | x-ninja-token: token | accepts (test) | yes (Gym test) |
| `iterable` | iterable | `iterableApi`: header Api_Key: &lt;apiKey&gt; | api_key: token | accepts (test) | yes (Gym test) |
| `jina_ai` | jinaAi | `jinaAiApi`: header Authorization: Bearer {{ $credentials?.apiKey }} | authorization: Bearer token | accepts | yes |
| `jira` | jira | `jiraSoftwareCloudApi`: basic auth<br>`jiraSoftwareServerApi`: basic auth<br>`jiraSoftwareServerPatApi`: header Authorization: Bearer &lt;personalAccessToken&gt;<br>`jiraSoftwareCloudOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`atlassianServiceAccountApi`: header Authorization: Bearer &lt;accessToken&gt; | authorization: Basic email:token | accepts (test) | partly (node test): `jiraSoftwareCloudApi`, `jiraSoftwareServerApi` |
| `jotform` |  |  | apikey: token | accepts | n/a: no node |
| `kafka` | kafka | `kafka`: none in credential (node applies it)<br>`schemaRegistryApi`: (no change) | nothing | refuses | n/a: not HTTP |
| `keap` | keap | `keapOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `lemlist` | lemlist | `lemlistApi`: header Authorization: Basic OjxhcGlLZXk+ | nothing | not checked | no: sends nothing |
| `line` | line | `lineNotifyOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | yes |
| `linear` | linear | `linearApi`: header Authorization: &lt;apiKey&gt;<br>`linearOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: token | accepts (test) | partly (node test): `linearApi`. Known limit: `linearOAuth2Api` also gets the raw key |
| `linkedin` | linkedIn | `linkedInOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`linkedInCommunityManagementOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | yes |
| `llm-compat` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `magento2` | magento2 | `magento2Api`: header Authorization: Bearer &lt;accessToken&gt; | authorization: Bearer token | accepts | yes |
| `mailchimp` | mailchimp | `mailchimpApi`: header Authorization: apikey &lt;apiKey&gt;<br>`mailchimpOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: token | accepts (test) | partly (Gym test): `mailchimpApi` |
| `mailerlite` | mailerLite | `mailerLiteApi`: header Authorization: Bearer &lt;apiKey&gt; | authorization: Bearer token | accepts (test) | yes (Gym test) |
| `mailgun` | mailgun | `mailgunApi`: basic auth | nothing | refuses | no: sends nothing |
| `mailjet` | mailjet | `mailjetEmailApi`: basic auth<br>`mailjetSmsApi`: header Authorization: Bearer &lt;token&gt; | authorization: Bearer token | refuses | partly: `mailjetSmsApi` |
| `mandrill` | mandrill | `mandrillApi`: none in credential (node applies it) | authorization: Bearer token | not checked | unknown: node applies it |
| `matrix` | matrix | `matrixApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `mattermost` | mattermost | `mattermostApi`: header Authorization: Bearer &lt;accessToken&gt; | authorization: Bearer token | refuses | yes |
| `mautic` | mautic | `mauticApi`: basic auth<br>`mauticOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | partly: `mauticOAuth2Api` |
| `medium` | medium | `mediumApi`: none in credential (node applies it)<br>`mediumOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | partly: `mediumOAuth2Api` |
| `messagebird` | messageBird | `messageBirdApi`: none in credential (node applies it) | authorization: Bearer token | refuses | no: node applies it, Gym refuses the binder |
| `metabase` | metabase | `metabaseApi`: header X-Metabase-Session: &lt;sessionToken&gt; | x-metabase-session: token | refuses | no: Gym refuses the minted session token |
| `microsoft_dynamics` | microsoftDynamicsCrm | `microsoftDynamicsOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `mistral` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `mondaycom` | mondayCom | `mondayComApi`: header Authorization: Bearer &lt;apiToken&gt;<br>`mondayComOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | yes |
| `mongodb` | mongoDb | `mongoDb`: none in credential (node applies it) | nothing | not checked | n/a: not HTTP |
| `mqtt` | mqtt | `mqtt`: none in credential (node applies it) | nothing | refuses | n/a: not HTTP |
| `mssql` |  |  | nothing | not checked | n/a: not HTTP |
| `mysql` | mySql | `mySql`: none in credential (node applies it) | nothing | not checked | n/a: not HTTP |
| `n8n` | n8n | `n8nApi`: header X-N8N-API-KEY: &lt;apiKey&gt; | x-n8n-api-key: token | accepts | yes |
| `netlify` | netlify | `netlifyApi`: header Authorization: Bearer &lt;accessToken&gt; | authorization: Bearer token | accepts | yes |
| `nextcloud` | nextCloud | `nextCloudApi`: basic auth<br>`nextCloudOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | partly: `nextCloudOAuth2Api` |
| `nocodb` | nocoDb | `nocoDb`: header xc-auth: &lt;apiToken&gt;<br>`nocoDbApiToken`: header xc-token: &lt;apiToken&gt; | xc-token: token | accepts | partly: `nocoDbApiToken` |
| `notion` | notion | `notionApi`: header Authorization: Bearer &lt;apiKey&gt; <br>`notionOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `odoo` | odoo | `odooApi`: none in credential (node applies it)<br>`odooApiKeyApi`: header Authorization: bearer &lt;apiKey&gt; | authorization: Bearer token | not checked | partly: `odooApiKeyApi` |
| `okta` | okta | `oktaApi`: header Authorization: SSWS &lt;accessToken&gt; | authorization: token | accepts (test) | yes (Gym test) |
| `ollama` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `openai` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `openweathermap` | openWeatherMap | `openWeatherMapApi`: query appid=&lt;accessToken&gt; | authorization: Bearer token | refuses | no |
| `oracle_database` | oracleDatabase | `oracleDBApi`: none in credential (node applies it) | nothing | not checked | n/a: not HTTP |
| `oura` | oura | `ouraApi`: header Authorization: Bearer &lt;accessToken&gt; | authorization: Bearer token | accepts | yes |
| `outlook` | microsoftOutlook | `microsoftOutlookOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`microsoftOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`microsoftEntraServicePrincipalApi`: header Authorization: Bearer &lt;accessToken&gt; | authorization: Bearer token | not checked | yes |
| `pagerduty` | pagerDuty | `pagerDutyApi`: none in credential (node applies it)<br>`pagerDutyOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | partly: `pagerDutyOAuth2Api` |
| `paypal` | payPal | `payPalApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `pdfco` |  |  | x-api-key: token | accepts | n/a: no node |
| `phantombuster` | phantombuster | `phantombusterApi`: header X-Phantombuster-Key: &lt;apiKey&gt; | x-phantombuster-key: token | accepts (test) | yes (Gym test) |
| `pinecone` |  |  | nothing | refuses | n/a: no node |
| `pipedrive` | pipedrive | `pipedriveApi`: query api_token=&lt;apiToken&gt;<br>`pipedriveOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | partly: `pipedriveOAuth2Api` |
| `postgres` | postgres | `postgres`: none in credential (node applies it) | nothing | not checked | n/a: not HTTP |
| `posthog` | postHog | `postHogApi`: body api_key | authorization: Bearer token | accepts | no |
| `postmark` |  |  | nothing | refuses | n/a: no node |
| `pushover` | pushover | `pushoverApi`: query token | authorization: Bearer token | refuses | no |
| `qdrant` |  |  | api-key: token | not checked | n/a: no node |
| `quickbase` | quickbase | `quickbaseApi`: none in credential (node applies it) | nothing | refuses | no: sends nothing |
| `quickbooks` | quickbooks | `quickBooksOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | yes |
| `quickchart` | quickChart |  | authorization: Bearer token | not checked | yes: no credential |
| `rabbitmq` | rabbitmq | `rabbitmq`: none in credential (node applies it) | nothing | refuses | n/a: not HTTP |
| `raindrop` | raindrop | `raindropOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `reddit` | reddit | `redditOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `redis` | redis | `redis`: none in credential (node applies it) | nothing | not checked | n/a: not HTTP |
| `resend` |  |  | authorization: Bearer token | accepts | n/a: no node |
| `respond_io` |  |  | authorization: Bearer token | accepts | n/a: no node |
| `rocketchat` | rocketchat | `rocketchatApi`: header X-Auth-Token: &lt;authKey&gt;; header X-User-Id: &lt;userId&gt; | x-auth-token: token; x-user-id: token | accepts (test) | yes (Gym test) |
| `rss` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `s3` | awsS3, s3 | `aws`: (could not run: Unsupported AWS region)<br>`awsAssumeRole`: (could not run: Failed to assume role: Unsupported AWS r)<br>`s3`: none in credential (node applies it) | authorization: Bearer token | accepts | no: SigV4 |
| `salesforce` | salesforce | `salesforceOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`salesforceJwtApi`: header Authorization: Bearer &lt;accessToken&gt; | authorization: Bearer token | not checked | yes |
| `seatable` | seaTable | `seaTableApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `segment` | segment | `segmentApi`: header Authorization: Basic PHdyaXRla2V5Pjo= | authorization: Bearer token | accepts | no |
| `sendgrid` | sendGrid | `sendGridApi`: header Authorization: Bearer &lt;apiKey&gt; | authorization: Bearer token | accepts | yes |
| `sentry_io` | sentryIo | `sentryIoOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`sentryIoApi`: header Authorization: Bearer &lt;token&gt;<br>`sentryIoServerApi`: header Authorization: Bearer &lt;token&gt; | authorization: Bearer token | accepts | yes |
| `serpapi` |  |  | authorization: Bearer token | accepts | n/a: no node |
| `servicenow` | serviceNow | `serviceNowOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt;<br>`serviceNowBasicApi`: basic auth | nothing | refuses | no: sends nothing |
| `shopify` | shopify | `shopifyApi`: header Authorization: Basic &lt;base64&gt;<br>`shopifyAccessTokenApi`: header X-Shopify-Access-Token: {{$credentials?.accessToken}}<br>`shopifyOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | partly: `shopifyOAuth2Api` |
| `sim-composio` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `slack` | slack | `slackApi`: header Authorization: Bearer &lt;accessToken&gt;<br>`slackOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | yes |
| `sms77` | sms77 | `sms77Api`: header X-Api-Key: &lt;apiKey&gt; | x-api-key: token | accepts (test) | yes (Gym test) |
| `snowflake` | snowflake | `snowflake`: none in credential (node applies it)<br>`snowflakeOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | n/a: not HTTP |
| `splunk` | splunk | `splunkApi`: header Authorization: Bearer {{$credentials?.authToken}} | authorization: Bearer token | accepts | yes |
| `spotify` | spotify | `spotifyOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `ssh` | ssh | `sshPassword`: none in credential (node applies it)<br>`sshPrivateKey`: none in credential (node applies it) | nothing | not checked | n/a: not HTTP |
| `storyblok` | storyblok | `storyblokContentApi`: none in credential (node applies it)<br>`storyblokManagementApi`: none in credential (node applies it) | authorization: Bearer token | refuses | no: node applies it, Gym refuses the binder |
| `strapi` | strapi | `strapiApi`: none in credential (node applies it)<br>`strapiTokenApi`: header Authorization: Bearer &lt;apiToken&gt; | authorization: Bearer token | accepts | partly: `strapiTokenApi` |
| `strava` | strava | `stravaOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `stripe` | stripe | `stripeApi`: header Authorization: Bearer &lt;secretKey&gt; | authorization: Bearer token | accepts (test) | yes (node test) |
| `supabase` | supabase | `supabaseApi`: header apikey: &lt;serviceRole&gt;; header Authorization: Bearer &lt;serviceRole&gt;<br>`supabaseOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | apikey: token; authorization: Bearer token | accepts (test) | partly (Gym test): `supabaseApi` |
| `syncromsp` | syncroMsp | `syncroMspApi`: none in credential (node applies it) | nothing | refuses | no: sends nothing |
| `tavily` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `telegram` | telegram | `telegramApi`: none in credential (node applies it) | path: /bot&lt;token&gt;/ | accepts (test) | yes (node test) |
| `testbed` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `thehive_project` | theHiveProject | `theHiveProjectApi`: header Authorization: Bearer {{$credentials?.ApiKey}} | authorization: Bearer token | accepts | yes |
| `todoist` | todoist | `todoistApi`: header Authorization: Bearer &lt;apiKey&gt;<br>`todoistOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `toggl` |  |  | nothing | refuses | n/a: no node |
| `trello` | trello | `trelloApi`: query key; query token<br>`trelloOAuth1Api`: oauth1: signed Authorization header | query key; query token | accepts (test) | partly (node test): `trelloApi` |
| `twilio` | twilio | `twilioApi`: basic auth | authorization: Bearer token | not checked | no |
| `twist` | twist | `twistOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `twitter` | twitter | `twitterOAuth1Api`: oauth1: signed Authorization header<br>`twitterOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | partly: `twitterOAuth2Api` |
| `typeform` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `unleashed_software` | unleashedSoftware | `unleashedSoftwareApi`: none in credential (node applies it) | nothing | refuses | no: sends nothing |
| `upload_post` |  |  | authorization: Bearer token | accepts | n/a: no node |
| `vonage` | vonage | `vonageApi`: none in credential (node applies it) | nothing | refuses | no: sends nothing |
| `weaviate` |  |  | nothing | refuses | n/a: no node |
| `webflow` | webflow | `webflowApi`: header Authorization: Bearer &lt;accessToken&gt;<br>`webflowOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `whatsapp` | whatsApp | `whatsAppApi`: header Authorization: Bearer &lt;accessToken&gt; | authorization: Bearer token | not checked | yes |
| `wikipedia` |  |  | authorization: Bearer token | not checked | n/a: no node |
| `wise` | wise | `wiseApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `woocommerce` | wooCommerce | `wooCommerceApi`: basic auth | nothing | not checked | no: sends nothing |
| `wordpress` | wordpress | `wordpressApi`: basic auth<br>`wordpressOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | partly: `wordpressOAuth2Api` |
| `workable` |  |  | authorization: Bearer token | accepts | n/a: no node |
| `xero` | xero | `xeroOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `zammad` | zammad | `zammadBasicAuthApi`: none in credential (node applies it)<br>`zammadTokenAuthApi`: none in credential (node applies it) | authorization: Bearer token | accepts | unknown: node applies it |
| `zendesk` | zendesk | `zendeskApi`: basic auth<br>`zendeskOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | partly: `zendeskOAuth2Api` |
| `zoho` | zohoCrm | `zohoOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | not checked | yes |
| `zoom` | zoom | `zoomApi`: header Authorization: Bearer &lt;accessToken&gt;<br>`zoomOAuth2Api`: OAuth2, header Authorization: Bearer &lt;access_token&gt; | authorization: Bearer token | accepts | yes |
| `zulip` | zulip | `zulipApi`: none in credential (node applies it) | nothing | refuses | no: sends nothing |

## Limits of the audit

- "Yes" means that the token goes where the credential puts it. A node can
  still fail for another reason. For example, a node that builds its URL from
  a credential field, such as a site or a subdomain, gets a placeholder unless
  `WORLD_CREDENTIAL_FIELDS` has the field. Only Jira has it. See
  [TRUST-1539](https://linear.app/n8n/issue/TRUST-1539).
- A row with no node can still be reached through the HTTP Request node.
- The audit does not cover `@n8n/n8n-nodes-langchain` nodes:
  `vendorForNodeType` maps none of them to a vendor.
