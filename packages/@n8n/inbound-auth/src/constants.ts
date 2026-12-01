export const SYSTEM_TRUSTED_SOURCE_ID = 'n8n-internal';

/** Built-in sources that mirror the SSO login settings. The SSO modules write them, nobody else. */
export const SSO_OIDC_TRUSTED_SOURCE_ID = 'sso-oidc';
export const SSO_SAML_TRUSTED_SOURCE_ID = 'sso-saml';
/** The surface of those sources: the n8n sign-in, not a trigger or an API. */
export const SSO_LOGIN_SURFACE = 'sso-login';
