import { CommaSeparatedStringArray } from '../custom-types';
import { Config, Env, Nested } from '../decorators';

@Config
class CredentialsOverwrite {
	/**
	 * JSON object of prefilled credential data (overwrites). End users cannot view or edit these values.
	 * Format: `{ "CREDENTIAL_NAME": { "PARAMETER": "VALUE" } }`.
	 */
	@Env('CREDENTIALS_OVERWRITE_DATA')
	data: string = '{}';

	/** Endpoint of an internal API that returns overwritten credential definitions. When set, overwrites are loaded from this endpoint. */
	@Env('CREDENTIALS_OVERWRITE_ENDPOINT')
	endpoint: string = '';

	/** Token used to authenticate requests to the credentials overwrite endpoint. */
	@Env('CREDENTIALS_OVERWRITE_ENDPOINT_AUTH_TOKEN')
	endpointAuthToken: string = '';

	/** Whether to persist credential overwrites so they survive restarts. */
	@Env('CREDENTIALS_OVERWRITE_PERSISTENCE')
	persistence: boolean = false;

	/**
	 * Comma-separated list of credential types for which overwrites are skipped
	 * when the credential has been customized (any overwrite field has a user-set
	 * value differing from the overwrite).
	 * @example `N8N_SKIP_CREDENTIAL_OVERWRITE=zohoOAuth2Api,salesforceOAuth2Api`
	 */
	@Env('N8N_SKIP_CREDENTIAL_OVERWRITE')
	skipTypes: CommaSeparatedStringArray<string> = [];

	/**
	 * Comma-separated list of managed OAuth credential types whose scope fields
	 * remain user-configurable.
	 * @example `N8N_MANAGED_OAUTH_SHOW_SCOPES=googleOAuth2Api`
	 */
	@Env('N8N_MANAGED_OAUTH_SHOW_SCOPES')
	showScopes: CommaSeparatedStringArray<string> = [];
}

@Config
export class CredentialsConfig {
	/** Default name suggested when creating new credentials. */
	@Env('CREDENTIALS_DEFAULT_NAME')
	defaultName: string = 'My credentials';

	/**
	 * Name of a custom credential type that every node uses in place of its own,
	 * for example `platformGatewayApi`. Use this when a proxy adds the real secrets
	 * to outgoing requests, so that n8n stores none. n8n doesn't start if no loaded
	 * credential type has this name.
	 */
	@Env('N8N_CREDENTIAL_TYPE_OVERRIDE')
	typeOverride: string = '';

	@Nested
	overwrite: CredentialsOverwrite;
}
