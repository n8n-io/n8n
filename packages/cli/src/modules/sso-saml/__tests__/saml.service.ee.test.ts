import type { Mock, MockInstance, Mocked } from 'vitest';
import type { SamlPreferences } from '@n8n/api-types';
import type { HttpRequestClient, OutboundHttp } from '@n8n/backend-network';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import type { ModuleRegistry } from '@n8n/backend-common';
import { Person, ServiceAccount, SettingsRepository } from '@n8n/db';
import type { AuthIdentity, AuthIdentityRepository, PersonRepository, Settings } from '@n8n/db';
import { Container } from '@n8n/di';
import { migrateToLatest, trustedSourceConfigSchemaFor } from '@n8n/inbound-auth';
import type { TrustedSource } from '@n8n/inbound-auth';
import type express from 'express';
import { mock, type MockProxy } from 'vitest-mock-extended';
import type { Cipher, InstanceSettings } from 'n8n-core';
import { CREDENTIAL_BLANKING_VALUE } from 'n8n-workflow';
import type { IdentityProviderInstance, ServiceProviderInstance } from 'samlify';
import type { BindingContext } from 'samlify/types/src/entity';

import config from '@/config';
import { BadRequestError, ForbiddenError } from '@n8n/errors';
import { TrustedSourceDbStore } from '@/modules/inbound-auth-core/trusted-source.store';
import type { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import { Publisher, UrlService } from '@n8n/backend-services';
import type { CacheService, EventService } from '@n8n/backend-services';
import { InvalidSamlMetadataError } from '@/modules/inbound-auth-core/saml/invalid-saml-metadata.error';
import { SamlResponseVerifier } from '@/modules/inbound-auth-core/saml/saml-response.verifier';
import { SamlValidator } from '@/modules/inbound-auth-core/saml/saml-validator';
import * as ssoHelpers from '@/sso.ee/sso-helpers';

import { SAML_PREFERENCES_DB_KEY } from '../constants';
import { InvalidSamlMetadataUrlError } from '../errors/invalid-saml-metadata-url.error';
import { SamlEmailNotVerifiedError } from '../errors/saml-email-not-verified.error';
import { SamlLoginDisabledError } from '../errors/saml-login-disabled.error';
import { SamlResponseRejectedError } from '../errors/saml-response-rejected.error';
import * as samlHelpers from '../saml-helpers';
import { fromSamlSettings } from '../saml-trusted-source';
import type {
	SamlStartupSyncOutcome,
	SamlTrustedSourceSyncService,
} from '../saml-trusted-source-sync.service';
import { SamlService } from '../saml.service.ee';

const InvalidSamlSetting: Settings = {
	loadOnStartup: true,
	key: SAML_PREFERENCES_DB_KEY,
	value: JSON.stringify({
		mapping: {
			email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
			firstName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname',
			lastName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname',
			userPrincipalName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn',
		},
		metadata:
			'r xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://saml.example.com/entityid" validUntil="2035-05-07T13:33:47.181Z">\n  <md:IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">\n    <md:KeyDescriptor use="signing">\n      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">\n        <ds:X509Data>\n          <ds:X509Certificate>MIIC4jCCAcoCCQC33wnybT5QZDANBgkqhkiG9w0BAQsFADAyMQswCQYDVQQGEwJV\nSzEPMA0GA1UECgwGQm94eUhRMRIwEAYDVQQDDAlNb2NrIFNBTUwwIBcNMjIwMjI4\nMjE0NjM4WhgPMzAyMTA3MDEyMTQ2MzhaMDIxCzAJBgNVBAYTAlVLMQ8wDQYDVQQK\nDAZCb3h5SFExEjAQBgNVBAMMCU1vY2sgU0FNTDCCASIwDQYJKoZIhvcNAQEBBQAD\nggEPADCCAQoCggEBALGfYettMsct1T6tVUwTudNJH5Pnb9GGnkXi9Zw/e6x45DD0\nRuRONbFlJ2T4RjAE/uG+AjXxXQ8o2SZfb9+GgmCHuTJFNgHoZ1nFVXCmb/Hg8Hpd\n4vOAGXndixaReOiq3EH5XvpMjMkJ3+8+9VYMzMZOjkgQtAqO36eAFFfNKX7dTj3V\npwLkvz6/KFCq8OAwY+AUi4eZm5J57D31GzjHwfjH9WTeX0MyndmnNB1qV75qQR3b\n2/W5sGHRv+9AarggJkF+ptUkXoLtVA51wcfYm6hILptpde5FQC8RWY1YrswBWAEZ\nNfyrR4JeSweElNHg4NVOs4TwGjOPwWGqzTfgTlECAwEAATANBgkqhkiG9w0BAQsF\nAAOCAQEAAYRlYflSXAWoZpFfwNiCQVE5d9zZ0DPzNdWhAybXcTyMf0z5mDf6FWBW\n5Gyoi9u3EMEDnzLcJNkwJAAc39Apa4I2/tml+Jy29dk8bTyX6m93ngmCgdLh5Za4\nkhuU3AM3L63g7VexCuO7kwkjh/+LqdcIXsVGO6XDfu2QOs1Xpe9zIzLpwm/RNYeX\nUjbSj5ce/jekpAw7qyVVL4xOyh8AtUW1ek3wIw1MJvEgEPt0d16oshWJpoS1OT8L\nr/22SvYEo3EmSGdTVGgk3x3s+A0qWAqTcyjr7Q4s/GKYRFfomGwz0TZ4Iw1ZN99M\nm0eo2USlSRTVl7QHRTuiuSThHpLKQQ==</ds:X509Certificate>\n        </ds:X509Data>\n      </ds:KeyInfo>\n    </md:KeyDescriptor>\n    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://mocksaml.com/api/saml/sso"/>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://mocksaml.com/api/saml/sso"/>\n  </md:IDPSSODescriptor>\n</md:EntityDescriptor>',
		metadataUrl:
			'<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://saml.example.com/entityid" validUntil="2035-05-07T13:33:47.181Z">\n  <md:IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">\n    <md:KeyDescriptor use="signing">\n      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">\n        <ds:X509Data>\n          <ds:X509Certificate>MIIC4jCCAcoCCQC33wnybT5QZDANBgkqhkiG9w0BAQsFADAyMQswCQYDVQQGEwJV\nSzEPMA0GA1UECgwGQm94eUhRMRIwEAYDVQQDDAlNb2NrIFNBTUwwIBcNMjIwMjI4\nMjE0NjM4WhgPMzAyMTA3MDEyMTQ2MzhaMDIxCzAJBgNVBAYTAlVLMQ8wDQYDVQQK\nDAZCb3h5SFExEjAQBgNVBAMMCU1vY2sgU0FNTDCCASIwDQYJKoZIhvcNAQEBBQAD\nggEPADCCAQoCggEBALGfYettMsct1T6tVUwTudNJH5Pnb9GGnkXi9Zw/e6x45DD0\nRuRONbFlJ2T4RjAE/uG+AjXxXQ8o2SZfb9+GgmCHuTJFNgHoZ1nFVXCmb/Hg8Hpd\n4vOAGXndixaReOiq3EH5XvpMjMkJ3+8+9VYMzMZOjkgQtAqO36eAFFfNKX7dTj3V\npwLkvz6/KFCq8OAwY+AUi4eZm5J57D31GzjHwfjH9WTeX0MyndmnNB1qV75qQR3b\n2/W5sGHRv+9AarggJkF+ptUkXoLtVA51wcfYm6hILptpde5FQC8RWY1YrswBWAEZ\nNfyrR4JeSweElNHg4NVOs4TwGjOPwWGqzTfgTlECAwEAATANBgkqhkiG9w0BAQsF\nAAOCAQEAAYRlYflSXAWoZpFfwNiCQVE5d9zZ0DPzNdWhAybXcTyMf0z5mDf6FWBW\n5Gyoi9u3EMEDnzLcJNkwJAAc39Apa4I2/tml+Jy29dk8bTyX6m93ngmCgdLh5Za4\nkhuU3AM3L63g7VexCuO7kwkjh/+LqdcIXsVGO6XDfu2QOs1Xpe9zIzLpwm/RNYeX\nUjbSj5ce/jekpAw7qyVVL4xOyh8AtUW1ek3wIw1MJvEgEPt0d16oshWJpoS1OT8L\nr/22SvYEo3EmSGdTVGgk3x3s+A0qWAqTcyjr7Q4s/GKYRFfomGwz0TZ4Iw1ZN99M\nm0eo2USlSRTVl7QHRTuiuSThHpLKQQ==</ds:X509Certificate>\n        </ds:X509Data>\n      </ds:KeyInfo>\n    </md:KeyDescriptor>\n    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://mocksaml.com/api/saml/sso"/>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://mocksaml.com/api/saml/sso"/>\n  </md:IDPSSODescriptor>\n</md:EntityDescriptor>',
		ignoreSSL: false,
		loginBinding: 'redirect',
		acsBinding: 'post',
		authnRequestsSigned: false,
		loginEnabled: true,
		loginLabel: '',
		wantAssertionsSigned: true,
		wantMessageSigned: true,
		relayState: 'http://localhost:5678',
		signatureConfig: {
			prefix: 'ds',
			location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
		},
	}),
};

const SamlMetadataWithoutRedirectBinding =
	'<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://saml.example.com/entityid" validUntil="2035-05-07T13:33:47.181Z">\n  <md:IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">\n    <md:KeyDescriptor use="signing">\n      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">\n        <ds:X509Data>\n          <ds:X509Certificate>MIIC4jCCAcoCCQC33wnybT5QZDANBgkqhkiG9w0BAQsFADAyMQswCQYDVQQGEwJV\nSzEPMA0GA1UECgwGQm94eUhRMRIwEAYDVQQDDAlNb2NrIFNBTUwwIBcNMjIwMjI4\nMjE0NjM4WhgPMzAyMTA3MDEyMTQ2MzhaMDIxCzAJBgNVBAYTAlVLMQ8wDQYDVQQK\nDAZCb3h5SFExEjAQBgNVBAMMCU1vY2sgU0FNTDCCASIwDQYJKoZIhvcNAQEBBQAD\nggEPADCCAQoCggEBALGfYettMsct1T6tVUwTudNJH5Pnb9GGnkXi9Zw/e6x45DD0\nRuRONbFlJ2T4RjAE/uG+AjXxXQ8o2SZfb9+GgmCHuTJFNgHoZ1nFVXCmb/Hg8Hpd\n4vOAGXndixaReOiq3EH5XvpMjMkJ3+8+9VYMzMZOjkgQtAqO36eAFFfNKX7dTj3V\npwLkvz6/KFCq8OAwY+AUi4eZm5J57D31GzjHwfjH9WTeX0MyndmnNB1qV75qQR3b\n2/W5sGHRv+9AarggJkF+ptUkXoLtVA51wcfYm6hILptpde5FQC8RWY1YrswBWAEZ\nNfyrR4JeSweElNHg4NVOs4TwGjOPwWGqzTfgTlECAwEAATANBgkqhkiG9w0BAQsF\nAAOCAQEAAYRlYflSXAWoZpFfwNiCQVE5d9zZ0DPzNdWhAybXcTyMf0z5mDf6FWBW\n5Gyoi9u3EMEDnzLcJNkwJAAc39Apa4I2/tml+Jy29dk8bTyX6m93ngmCgdLh5Za4\nkhuU3AM3L63g7VexCuO7kwkjh/+LqdcIXsVGO6XDfu2QOs1Xpe9zIzLpwm/RNYeX\nUjbSj5ce/jekpAw7qyVVL4xOyh8AtUW1ek3wIw1MJvEgEPt0d16oshWJpoS1OT8L\nr/22SvYEo3EmSGdTVGgk3x3s+A0qWAqTcyjr7Q4s/GKYRFfomGwz0TZ4Iw1ZN99M\nm0eo2USlSRTVl7QHRTuiuSThHpLKQQ==</ds:X509Certificate>\n        </ds:X509Data>\n      </ds:KeyInfo>\n    </md:KeyDescriptor>\n    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://mocksaml.com/api/saml/sso"/>\n  </md:IDPSSODescriptor>\n</md:EntityDescriptor>';

const SamlSettingWithInvalidUrl: Settings = {
	loadOnStartup: true,
	key: SAML_PREFERENCES_DB_KEY,
	value: JSON.stringify({
		mapping: {
			email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
			firstName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname',
			lastName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname',
			userPrincipalName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn',
		},
		metadata:
			'<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://saml.example.com/entityid" validUntil="2035-05-07T13:33:47.181Z">\n  <md:IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">\n    <md:KeyDescriptor use="signing">\n      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">\n        <ds:X509Data>\n          <ds:X509Certificate>MIIC4jCCAcoCCQC33wnybT5QZDANBgkqhkiG9w0BAQsFADAyMQswCQYDVQQGEwJV\nSzEPMA0GA1UECgwGQm94eUhRMRIwEAYDVQQDDAlNb2NrIFNBTUwwIBcNMjIwMjI4\nMjE0NjM4WhgPMzAyMTA3MDEyMTQ2MzhaMDIxCzAJBgNVBAYTAlVLMQ8wDQYDVQQK\nDAZCb3h5SFExEjAQBgNVBAMMCU1vY2sgU0FNTDCCASIwDQYJKoZIhvcNAQEBBQAD\nggEPADCCAQoCggEBALGfYettMsct1T6tVUwTudNJH5Pnb9GGnkXi9Zw/e6x45DD0\nRuRONbFlJ2T4RjAE/uG+AjXxXQ8o2SZfb9+GgmCHuTJFNgHoZ1nFVXCmb/Hg8Hpd\n4vOAGXndixaReOiq3EH5XvpMjMkJ3+8+9VYMzMZOjkgQtAqO36eAFFfNKX7dTj3V\npwLkvz6/KFCq8OAwY+AUi4eZm5J57D31GzjHwfjH9WTeX0MyndmnNB1qV75qQR3b\n2/W5sGHRv+9AarggJkF+ptUkXoLtVA51wcfYm6hILptpde5FQC8RWY1YrswBWAEZ\nNfyrR4JeSweElNHg4NVOs4TwGjOPwWGqzTfgTlECAwEAATANBgkqhkiG9w0BAQsF\nAAOCAQEAAYRlYflSXAWoZpFfwNiCQVE5d9zZ0DPzNdWhAybXcTyMf0z5mDf6FWBW\n5Gyoi9u3EMEDnzLcJNkwJAAc39Apa4I2/tml+Jy29dk8bTyX6m93ngmCgdLh5Za4\nkhuU3AM3L63g7VexCuO7kwkjh/+LqdcIXsVGO6XDfu2QOs1Xpe9zIzLpwm/RNYeX\nUjbSj5ce/jekpAw7qyVVL4xOyh8AtUW1ek3wIw1MJvEgEPt0d16oshWJpoS1OT8L\nr/22SvYEo3EmSGdTVGgk3x3s+A0qWAqTcyjr7Q4s/GKYRFfomGwz0TZ4Iw1ZN99M\nm0eo2USlSRTVl7QHRTuiuSThHpLKQQ==</ds:X509Certificate>\n        </ds:X509Data>\n      </ds:KeyInfo>\n    </md:KeyDescriptor>\n    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://mocksaml.com/api/saml/sso"/>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://mocksaml.com/api/saml/sso"/>\n  </md:IDPSSODescriptor>\n</md:EntityDescriptor>',
		metadataUrl:
			'<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://saml.example.com/entityid" validUntil="2035-05-07T13:33:47.181Z">\n  <md:IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">\n    <md:KeyDescriptor use="signing">\n      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">\n        <ds:X509Data>\n          <ds:X509Certificate>MIIC4jCCAcoCCQC33wnybT5QZDANBgkqhkiG9w0BAQsFADAyMQswCQYDVQQGEwJV\nSzEPMA0GA1UECgwGQm94eUhRMRIwEAYDVQQDDAlNb2NrIFNBTUwwIBcNMjIwMjI4\nMjE0NjM4WhgPMzAyMTA3MDEyMTQ2MzhaMDIxCzAJBgNVBAYTAlVLMQ8wDQYDVQQK\nDAZCb3h5SFExEjAQBgNVBAMMCU1vY2sgU0FNTDCCASIwDQYJKoZIhvcNAQEBBQAD\nggEPADCCAQoCggEBALGfYettMsct1T6tVUwTudNJH5Pnb9GGnkXi9Zw/e6x45DD0\nRuRONbFlJ2T4RjAE/uG+AjXxXQ8o2SZfb9+GgmCHuTJFNgHoZ1nFVXCmb/Hg8Hpd\n4vOAGXndixaReOiq3EH5XvpMjMkJ3+8+9VYMzMZOjkgQtAqO36eAFFfNKX7dTj3V\npwLkvz6/KFCq8OAwY+AUi4eZm5J57D31GzjHwfjH9WTeX0MyndmnNB1qV75qQR3b\n2/W5sGHRv+9AarggJkF+ptUkXoLtVA51wcfYm6hILptpde5FQC8RWY1YrswBWAEZ\nNfyrR4JeSweElNHg4NVOs4TwGjOPwWGqzTfgTlECAwEAATANBgkqhkiG9w0BAQsF\nAAOCAQEAAYRlYflSXAWoZpFfwNiCQVE5d9zZ0DPzNdWhAybXcTyMf0z5mDf6FWBW\n5Gyoi9u3EMEDnzLcJNkwJAAc39Apa4I2/tml+Jy29dk8bTyX6m93ngmCgdLh5Za4\nkhuU3AM3L63g7VexCuO7kwkjh/+LqdcIXsVGO6XDfu2QOs1Xpe9zIzLpwm/RNYeX\nUjbSj5ce/jekpAw7qyVVL4xOyh8AtUW1ek3wIw1MJvEgEPt0d16oshWJpoS1OT8L\nr/22SvYEo3EmSGdTVGgk3x3s+A0qWAqTcyjr7Q4s/GKYRFfomGwz0TZ4Iw1ZN99M\nm0eo2USlSRTVl7QHRTuiuSThHpLKQQ==</ds:X509Certificate>\n        </ds:X509Data>\n      </ds:KeyInfo>\n    </md:KeyDescriptor>\n    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://mocksaml.com/api/saml/sso"/>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://mocksaml.com/api/saml/sso"/>\n  </md:IDPSSODescriptor>\n</md:EntityDescriptor>',
		ignoreSSL: false,
		loginBinding: 'redirect',
		acsBinding: 'post',
		authnRequestsSigned: false,
		loginEnabled: true,
		loginLabel: '',
		wantAssertionsSigned: true,
		wantMessageSigned: true,
		relayState: 'http://localhost:5678',
		signatureConfig: {
			prefix: 'ds',
			location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
		},
	}),
};

const SamlSettingWithInvalidUrlAndInvalidMetadataXML: Settings = {
	loadOnStartup: true,
	key: SAML_PREFERENCES_DB_KEY,
	value: JSON.stringify({
		mapping: {
			email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
			firstName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname',
			lastName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname',
			userPrincipalName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn',
		},
		metadataUrl:
			'<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://saml.example.com/entityid" validUntil="2035-05-07T13:33:47.181Z">\n  <md:IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">\n    <md:KeyDescriptor use="signing">\n      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">\n        <ds:X509Data>\n          <ds:X509Certificate>MIIC4jCCAcoCCQC33wnybT5QZDANBgkqhkiG9w0BAQsFADAyMQswCQYDVQQGEwJV\nSzEPMA0GA1UECgwGQm94eUhRMRIwEAYDVQQDDAlNb2NrIFNBTUwwIBcNMjIwMjI4\nMjE0NjM4WhgPMzAyMTA3MDEyMTQ2MzhaMDIxCzAJBgNVBAYTAlVLMQ8wDQYDVQQK\nDAZCb3h5SFExEjAQBgNVBAMMCU1vY2sgU0FNTDCCASIwDQYJKoZIhvcNAQEBBQAD\nggEPADCCAQoCggEBALGfYettMsct1T6tVUwTudNJH5Pnb9GGnkXi9Zw/e6x45DD0\nRuRONbFlJ2T4RjAE/uG+AjXxXQ8o2SZfb9+GgmCHuTJFNgHoZ1nFVXCmb/Hg8Hpd\n4vOAGXndixaReOiq3EH5XvpMjMkJ3+8+9VYMzMZOjkgQtAqO36eAFFfNKX7dTj3V\npwLkvz6/KFCq8OAwY+AUi4eZm5J57D31GzjHwfjH9WTeX0MyndmnNB1qV75qQR3b\n2/W5sGHRv+9AarggJkF+ptUkXoLtVA51wcfYm6hILptpde5FQC8RWY1YrswBWAEZ\nNfyrR4JeSweElNHg4NVOs4TwGjOPwWGqzTfgTlECAwEAATANBgkqhkiG9w0BAQsF\nAAOCAQEAAYRlYflSXAWoZpFfwNiCQVE5d9zZ0DPzNdWhAybXcTyMf0z5mDf6FWBW\n5Gyoi9u3EMEDnzLcJNkwJAAc39Apa4I2/tml+Jy29dk8bTyX6m93ngmCgdLh5Za4\nkhuU3AM3L63g7VexCuO7kwkjh/+LqdcIXsVGO6XDfu2QOs1Xpe9zIzLpwm/RNYeX\nUjbSj5ce/jekpAw7qyVVL4xOyh8AtUW1ek3wIw1MJvEgEPt0d16oshWJpoS1OT8L\nr/22SvYEo3EmSGdTVGgk3x3s+A0qWAqTcyjr7Q4s/GKYRFfomGwz0TZ4Iw1ZN99M\nm0eo2USlSRTVl7QHRTuiuSThHpLKQQ==</ds:X509Certificate>\n        </ds:X509Data>\n      </ds:KeyInfo>\n    </md:KeyDescriptor>\n    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://mocksaml.com/api/saml/sso"/>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://mocksaml.com/api/saml/sso"/>\n  </md:IDPSSODescriptor>\n</md:EntityDescriptor>',
		ignoreSSL: false,
		loginBinding: 'redirect',
		acsBinding: 'post',
		authnRequestsSigned: false,
		loginEnabled: true,
		loginLabel: '',
		wantAssertionsSigned: true,
		wantMessageSigned: true,
		relayState: 'http://localhost:5678',
		signatureConfig: {
			prefix: 'ds',
			location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
		},
	}),
};

const SamlSettingWithValidUrl: Settings = {
	loadOnStartup: true,
	key: SAML_PREFERENCES_DB_KEY,
	value: JSON.stringify({
		mapping: {
			email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
			firstName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname',
			lastName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname',
			userPrincipalName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn',
		},
		metadataUrl: 'https://valid_url.mocked.in.test',
		ignoreSSL: false,
		loginBinding: 'redirect',
		acsBinding: 'post',
		authnRequestsSigned: false,
		loginEnabled: true,
		loginLabel: '',
		wantAssertionsSigned: true,
		wantMessageSigned: true,
		relayState: 'http://localhost:5678',
		signatureConfig: {
			prefix: 'ds',
			location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
		},
	}),
};

import {
	EC_MISMATCHED_CERTIFICATE,
	EC_SEC1_CERTIFICATE,
	EC_SEC1_PRIVATE_KEY,
	EC_TEST_CERTIFICATE,
	EC_TEST_PRIVATE_KEY,
	RSA_MISMATCHED_CERTIFICATE,
	RSA_TEST_CERTIFICATE,
	RSA_TEST_PRIVATE_KEY,
} from './saml-signing-test-fixtures';

/** The SAML settings of a trusted source. They differ from the settings of the instance. */
const sourceSettings: SamlPreferences & { metadata: string } = {
	metadata: '<md:EntityDescriptor entityID="https://idp.example.com"/>',
	mapping: {
		email: 'mail',
		firstName: 'givenName',
		lastName: 'sn',
		userPrincipalName: 'upn',
	},
	loginEnabled: true,
	ignoreSSL: false,
	loginBinding: 'redirect',
	acsBinding: 'post',
	authnRequestsSigned: false,
	wantAssertionsSigned: true,
	wantMessageSigned: true,
	signatureConfig: {
		prefix: 'ds',
		location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
	},
	relayState: '',
};

describe('SamlService', () => {
	let samlService: SamlService;
	let settingsRepository: SettingsRepository;
	let instanceSettings: InstanceSettings;
	let globalConfig: GlobalConfig;
	let personRepository: PersonRepository;
	let authIdentityRepository: MockProxy<AuthIdentityRepository>;
	let provisioningService: ProvisioningService;
	let cipher: Cipher;
	let cacheService: Mocked<CacheService>;
	let outboundHttp: Mocked<OutboundHttp>;
	let urlService: MockProxy<UrlService>;
	let eventService: MockProxy<EventService>;
	let moduleRegistry: MockProxy<ModuleRegistry>;
	let trustedSourceSync: MockProxy<SamlTrustedSourceSyncService>;
	let httpRequest: Mock;
	const validator = new SamlValidator(mock());
	let responseVerifier: SamlResponseVerifier;
	const logger = mockLogger();

	const mockSamlConfig = {
		mapping: {
			email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
			firstName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname',
			lastName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname',
			userPrincipalName: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn',
		},
		metadata:
			'<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://saml.example.com/entityid" validUntil="2035-05-07T13:33:47.181Z">\n  <md:IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">\n    <md:KeyDescriptor use="signing">\n      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">\n        <ds:X509Data>\n          <ds:X509Certificate>MIIC4jCCAcoCCQC33wnybT5QZDANBgkqhkiG9w0BAQsFADAyMQswCQYDVQQGEwJV\nSzEPMA0GA1UECgwGQm94eUhRMRIwEAYDVQQDDAlNb2NrIFNBTUwwIBcNMjIwMjI4\nMjE0NjM4WhgPMzAyMTA3MDEyMTQ2MzhaMDIxCzAJBgNVBAYTAlVLMQ8wDQYDVQQK\nDAZCb3h5SFExEjAQBgNVBAMMCU1vY2sgU0FNTDCCASIwDQYJKoZIhvcNAQEBBQAD\nggEPADCCAQoCggEBALGfYettMsct1T6tVUwTudNJH5Pnb9GGnkXi9Zw/e6x45DD0\nRuRONbFlJ2T4RjAE/uG+AjXxXQ8o2SZfb9+GgmCHuTJFNgHoZ1nFVXCmb/Hg8Hpd\n4vOAGXndixaReOiq3EH5XvpMjMkJ3+8+9VYMzMZOjkgQtAqO36eAFFfNKX7dTj3V\npwLkvz6/KFCq8OAwY+AUi4eZm5J57D31GzjHwfjH9WTeX0MyndmnNB1qV75qQR3b\n2/W5sGHRv+9AarggJkF+ptUkXoLtVA51wcfYm6hILptpde5FQC8RWY1YrswBWAEZ\nNfyrR4JeSweElNHg4NVOs4TwGjOPwWGqzTfgTlECAwEAATANBgkqhkiG9w0BAQsF\nAAOCAQEAAYRlYflSXAWoZpFfwNiCQVE5d9zZ0DPzNdWhAybXcTyMf0z5mDf6FWBW\n5Gyoi9u3EMEDnzLcJNkwJAAc39Apa4I2/tml+Jy29dk8bTyX6m93ngmCgdLh5Za4\nkhuU3AM3L63g7VexCuO7kwkjh/+LqdcIXsVGO6XDfu2QOs1Xpe9zIzLpwm/RNYeX\nUjbSj5ce/jekpAw7qyVVL4xOyh8AtUW1ek3wIw1MJvEgEPt0d16oshWJpoS1OT8L\nr/22SvYEo3EmSGdTVGgk3x3s+A0qWAqTcyjr7Q4s/GKYRFfomGwz0TZ4Iw1ZN99M\nm0eo2USlSRTVl7QHRTuiuSThHpLKQQ==</ds:X509Certificate>\n        </ds:X509Data>\n      </ds:KeyInfo>\n    </md:KeyDescriptor>\n    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://mocksaml.com/api/saml/sso"/>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://mocksaml.com/api/saml/sso"/>\n  </md:IDPSSODescriptor>\n</md:EntityDescriptor>',
		metadataUrl: '',
		ignoreSSL: false,
		loginBinding: 'redirect',
		acsBinding: 'post',
		authnRequestsSigned: false,
		loginEnabled: false,
		loginLabel: 'SAML',
	};

	const mockConfigFromDB = {
		key: SAML_PREFERENCES_DB_KEY,
		value: JSON.stringify(mockSamlConfig),
		loadOnStartup: true,
	};

	beforeAll(async () => {
		await validator.init();
	});

	const originalEnv = process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS;

	beforeEach(async () => {
		vi.resetAllMocks();
		Container.reset();

		settingsRepository = mockInstance(SettingsRepository);
		instanceSettings = mock<InstanceSettings>({
			isMultiMain: true,
		});
		provisioningService = mock<ProvisioningService>();
		personRepository = mock<PersonRepository>();
		authIdentityRepository = mock<AuthIdentityRepository>();
		authIdentityRepository.findByProviderIdWithUser.mockResolvedValue(null);
		globalConfig = mock<GlobalConfig>({
			sso: { saml: { loginEnabled: false } },
			endpoints: { rest: 'rest' },
		});
		provisioningService = mock<ProvisioningService>();
		cipher = mock<Cipher>();
		cipher.encryptV2 = vi.fn(async (data: string) => `encrypted:${data}`) as Cipher['encryptV2'];
		cipher.decryptV2 = vi.fn(async (data: string) =>
			data.replace('encrypted:', ''),
		) as Cipher['decryptV2'];
		cacheService = mock<CacheService>();
		httpRequest = vi.fn();
		outboundHttp = mock<OutboundHttp>();
		outboundHttp.requests.mockReturnValue(mock<HttpRequestClient>({ request: httpRequest }));
		urlService = mock<UrlService>({ getInstanceBaseUrl: () => 'http://localhost:5678' });
		eventService = mock<EventService>();
		moduleRegistry = mock<ModuleRegistry>();
		moduleRegistry.isActive.mockReturnValue(false);
		// The trusted-source write has its own unit and integration tests.
		trustedSourceSync = mock<SamlTrustedSourceSyncService>();
		trustedSourceSync.syncOnStartup.mockResolvedValue({ status: 'unchanged' });

		vi.spyOn(ssoHelpers, 'reloadAuthenticationMethod').mockImplementation(
			async () => await Promise.resolve(),
		);
		vi.spyOn(ssoHelpers, 'isSamlLoginEnabled').mockReturnValue(true);
		// The tests share the authentication method, so a test can turn SAML
		// off. The event reads other services from the container.
		vi.spyOn(ssoHelpers, 'emitSsoLoginDisabled').mockResolvedValue();

		responseVerifier = new SamlResponseVerifier(validator);
		samlService = new SamlService(
			logger,
			urlService,
			validator,
			responseVerifier,
			personRepository,
			settingsRepository,
			instanceSettings,
			provisioningService,
			cipher,
			cacheService,
			outboundHttp,
			authIdentityRepository,
			eventService,
			moduleRegistry,
			trustedSourceSync,
		);
		// Mock GlobalConfig container access
		Container.set(require('@n8n/config').GlobalConfig, globalConfig);
	});

	afterEach(() => {
		// Restore original environment variable
		if (originalEnv !== undefined) {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = originalEnv;
		} else {
			delete process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS;
		}
	});

	describe('isSignedSamlRequestsEnabled', () => {
		it.each([
			['not set', undefined],
			['"false"', 'false'],
			['empty string', ''],
			['"0"', '0'],
			['"no"', 'no'],
		])('should return false when N8N_ENV_FEAT_SIGNED_SAML_REQUESTS is %s', (_, value) => {
			if (value === undefined) {
				delete process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS;
			} else {
				process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = value;
			}

			expect(samlService.isSignedSamlRequestsEnabled()).toBe(false);
		});

		it('should return true when N8N_ENV_FEAT_SIGNED_SAML_REQUESTS is "true"', () => {
			process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';

			expect(samlService.isSignedSamlRequestsEnabled()).toBe(true);
		});
	});

	describe('a login that the trusted source decides', () => {
		/** SAML is on, the module is active, and the store gives the source of `settings`. */
		const arrangeSource = (settings?: SamlPreferences & { metadata: string }) => {
			vi.spyOn(ssoHelpers, 'isSamlLicensedAndEnabled').mockReturnValue(true);
			moduleRegistry.isActive.mockImplementation((name) => name === 'inbound-auth-core');
			const config = settings
				? migrateToLatest(trustedSourceConfigSchemaFor('admin').parse(fromSamlSettings(settings)), {
						managedBy: 'admin',
					})
				: undefined;
			const store = mock<TrustedSourceDbStore>();
			store.findSsoLoginSource.mockImplementation(async (protocol) =>
				config && protocol === 'saml' ? ({ config } as TrustedSource) : undefined,
			);
			Container.set(TrustedSourceDbStore, store);
		};

		/** A start of this instance whose start-up step gives `outcome`. Call after `arrangeSource`. */
		const startWith = async (outcome: SamlStartupSyncOutcome) => {
			// Only the outcome of the step counts here, so the start loads no settings.
			const licensed = vi.spyOn(ssoHelpers, 'isSamlLicensedAndEnabled').mockReturnValue(false);
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockResolvedValue(undefined);
			trustedSourceSync.syncOnStartup.mockResolvedValue(outcome);
			await samlService.init();
			licensed.mockReturnValue(true);
		};

		describe('getTrustedSourceLoginSettings', () => {
			it('gives no settings after a start that could not bring the source in line, so the login reads the settings as before', async () => {
				// A source that refuses the login: the start left it out of date.
				arrangeSource({ ...sourceSettings, loginEnabled: false });
				await startWith({ status: 'failed', reason: 'write_failed' });

				await expect(samlService.getTrustedSourceLoginSettings()).resolves.toBeUndefined();

				expect(Container.get(TrustedSourceDbStore).findSsoLoginSource).not.toHaveBeenCalled();
				expect(logger.warn).toHaveBeenCalledWith(
					'Until the next start, a SAML login that the trusted source decides reads the SAML settings, as before',
				);
			});

			it('refuses the login after such a start when SAML login is off on this instance', async () => {
				arrangeSource(sourceSettings);
				await startWith({ status: 'failed', reason: 'not_valid_trusted_source' });
				vi.spyOn(ssoHelpers, 'isSamlLicensedAndEnabled').mockReturnValue(false);

				await expect(samlService.getTrustedSourceLoginSettings()).rejects.toThrow(
					SamlLoginDisabledError,
				);
			});

			it('reads the source again after a start that brought it in line', async () => {
				arrangeSource(sourceSettings);
				await startWith({ status: 'failed', reason: 'write_failed' });
				await startWith({ status: 'updated' });

				await expect(samlService.getTrustedSourceLoginSettings()).resolves.toMatchObject({
					loginEnabled: true,
				});
			});

			it('reads the source after a start that left it to a save on another main instance', async () => {
				arrangeSource(sourceSettings);
				await startWith({ status: 'superseded' });

				await expect(samlService.getTrustedSourceLoginSettings()).resolves.toMatchObject({
					loginEnabled: true,
				});
			});

			it('gives the settings of the source that holds the SAML login', async () => {
				arrangeSource(sourceSettings);

				const settings = await samlService.getTrustedSourceLoginSettings();

				expect(settings).toMatchObject({
					metadata: '<md:EntityDescriptor entityID="https://idp.example.com"/>',
					mapping: {
						email: 'mail',
						firstName: 'givenName',
						lastName: 'sn',
						userPrincipalName: 'upn',
					},
					loginEnabled: true,
				});
				expect(logger.warn).not.toHaveBeenCalled();
			});

			it.each([
				{
					name: 'SAML login is off on this instance',
					arrange: () => {
						arrangeSource(sourceSettings);
						vi.spyOn(ssoHelpers, 'isSamlLicensedAndEnabled').mockReturnValue(false);
					},
					log: 'SAML login response refused: SAML login is off on this instance',
				},
				{
					name: 'the inbound-auth-core module is not active',
					arrange: () => {
						arrangeSource(sourceSettings);
						moduleRegistry.isActive.mockReturnValue(false);
					},
					log: 'SAML login response refused: the inbound-auth-core module is not active',
				},
				{
					name: 'no source holds the SAML login',
					arrange: () => arrangeSource(undefined),
					log: 'SAML login response refused: no single trusted source holds the SAML login',
				},
				{
					name: 'the SAML login of the source is off',
					arrange: () => arrangeSource({ ...sourceSettings, loginEnabled: false }),
					log: 'SAML login response refused: the SAML login of the trusted source is off',
				},
			])('refuses the login and logs the cause when $name', async ({ arrange, log }) => {
				arrange();

				await expect(samlService.getTrustedSourceLoginSettings()).rejects.toThrow(
					SamlLoginDisabledError,
				);
				expect(logger.warn).toHaveBeenCalledWith(log);
			});
		});

		describe('handleSamlLoginThroughTrustedSource', () => {
			it('reads the login response with the settings of the source', async () => {
				arrangeSource(sourceSettings);
				const user = Object.assign(new Person(), { id: '123', email: 'foo@bar.com' });
				const getAttributes = vi
					.spyOn(samlService, 'getAttributesFromLoginResponse')
					.mockResolvedValue({
						mapped: {
							email: 'foo@bar.com',
							firstName: '',
							lastName: '',
							userPrincipalName: 'foo@bar.com',
						},
						raw: {},
					});
				authIdentityRepository.findByProviderIdWithUser.mockResolvedValue(
					mock<AuthIdentity>({ user }),
				);
				const req = mock<express.Request>();

				const loginResult = await samlService.handleSamlLoginThroughTrustedSource(req, 'post');

				expect(loginResult.authenticatedUser).toMatchObject({ id: '123', email: 'foo@bar.com' });
				expect(loginResult.ssoLoginPath).toBe('trusted-source');
				expect(getAttributes).toHaveBeenCalledWith(
					req,
					'post',
					undefined,
					expect.objectContaining({
						metadata: '<md:EntityDescriptor entityID="https://idp.example.com"/>',
						loginEnabled: true,
					}),
				);
			});

			it('does not read the login response when the source refuses the login', async () => {
				arrangeSource({ ...sourceSettings, loginEnabled: false });
				const getAttributes = vi.spyOn(samlService, 'getAttributesFromLoginResponse');

				await expect(
					samlService.handleSamlLoginThroughTrustedSource(mock<express.Request>(), 'post'),
				).rejects.toThrow(SamlLoginDisabledError);

				expect(getAttributes).not.toHaveBeenCalled();
				expect(authIdentityRepository.findByProviderIdWithUser).not.toHaveBeenCalled();
			});

			it('reads the login response with the settings of this instance after a start that could not bring the source in line', async () => {
				arrangeSource({ ...sourceSettings, loginEnabled: false });
				await startWith({ status: 'failed', reason: 'not_valid_trusted_source' });
				const user = Object.assign(new Person(), { id: '123', email: 'foo@bar.com' });
				const getAttributes = vi
					.spyOn(samlService, 'getAttributesFromLoginResponse')
					.mockResolvedValue({
						mapped: {
							email: 'foo@bar.com',
							firstName: '',
							lastName: '',
							userPrincipalName: 'foo@bar.com',
						},
						raw: {},
					});
				authIdentityRepository.findByProviderIdWithUser.mockResolvedValue(
					mock<AuthIdentity>({ user }),
				);
				const req = mock<express.Request>();

				const loginResult = await samlService.handleSamlLoginThroughTrustedSource(req, 'post');

				expect(loginResult.authenticatedUser).toMatchObject({ id: '123', email: 'foo@bar.com' });
				expect(loginResult.ssoLoginPath).toBe('settings-fallback');
				// No settings of a source: the login reads the SAML settings, as with the flag off.
				expect(getAttributes).toHaveBeenCalledWith(req, 'post', undefined, undefined);
			});
		});
	});

	describe('getLoginRequestUrl', () => {
		it('passes each relay state with its request and uses the instance URL by default', async () => {
			const idp = mock<IdentityProviderInstance>();
			const sp = mock<ServiceProviderInstance>();
			sp.createLoginRequest.mockReturnValue(mock<BindingContext>());
			vi.spyOn(samlService, 'getIdentityProviderInstance').mockReturnValue(idp);
			vi.spyOn(samlService, 'getServiceProviderInstance').mockReturnValue(sp);

			await samlService.getLoginRequestUrl('http://localhost:5678/first', 'redirect');
			await samlService.getLoginRequestUrl(undefined, 'post');

			expect(sp.createLoginRequest).toHaveBeenNthCalledWith(1, idp, 'redirect', {
				relayState: 'http://localhost:5678/first',
			});
			expect(sp.createLoginRequest).toHaveBeenNthCalledWith(2, idp, 'post', {
				relayState: 'http://localhost:5678',
			});
		});
	});

	describe('getAttributesFromLoginResponse', () => {
		test('throws when any attribute is missing', async () => {
			// ARRANGE
			vi.spyOn(samlService, 'getIdentityProviderInstance').mockReturnValue(
				mock<IdentityProviderInstance>(),
			);

			const serviceProviderInstance = mock<ServiceProviderInstance>();
			serviceProviderInstance.parseLoginResponse.mockResolvedValue({
				samlContent: '',
				extract: {},
			});
			vi.spyOn(samlService, 'getServiceProviderInstance').mockReturnValue(serviceProviderInstance);

			vi.spyOn(samlHelpers, 'getMappedSamlAttributesFromFlowResult').mockReturnValue({
				attributes: {} as never,
				missingAttributes: [
					'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
					'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname',
					'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname',
					'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn',
				],
				rawAttributes: {},
			});

			// ACT & ASSERT
			await expect(
				samlService.getAttributesFromLoginResponse(mock<express.Request>(), 'post'),
			).rejects.toThrowError(
				'SAML Authentication failed. Invalid SAML response (missing attributes: http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress, http://schemas.xmlsoap.org/ws/2005/05/identity/claims/firstname, http://schemas.xmlsoap.org/ws/2005/05/identity/claims/lastname, http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn).',
			);
		});

		test('returns the attributes when they are present', async () => {
			const storedIdp = mock<IdentityProviderInstance>();
			vi.spyOn(samlService, 'getIdentityProviderInstance').mockReturnValue(storedIdp);
			const serviceProviderInstance = mock<ServiceProviderInstance>();
			serviceProviderInstance.parseLoginResponse.mockResolvedValue({
				samlContent: '',
				extract: {},
			});
			vi.spyOn(samlService, 'getServiceProviderInstance').mockReturnValue(serviceProviderInstance);

			vi.spyOn(samlHelpers, 'getMappedSamlAttributesFromFlowResult').mockReturnValue({
				attributes: {
					email: 'test@test.com',
					firstName: 'test',
					lastName: 'test',
					userPrincipalName: 'test',
					n8nInstanceRole: 'global:admin',
					n8nProjectRoles: ['projectRole1', 'projectRole2'],
				},
				missingAttributes: [],
				rawAttributes: { email: 'test@test.com', role: 'admin' },
			});

			const result = await samlService.getAttributesFromLoginResponse(
				mock<express.Request>(),
				'post',
			);

			expect(result).toEqual({
				mapped: {
					email: 'test@test.com',
					firstName: 'test',
					lastName: 'test',
					userPrincipalName: 'test',
					n8nInstanceRole: 'global:admin',
					n8nProjectRoles: ['projectRole1', 'projectRole2'],
				},
				raw: { email: 'test@test.com', role: 'admin' },
			});
			// No source decides this login: the identity provider of the settings checks the response.
			expect(serviceProviderInstance.parseLoginResponse.mock.calls[0][0]).toBe(storedIdp);
		});

		describe('when samlify rejects the response', () => {
			const rejectWith = (rejection: unknown) => {
				Container.set(UrlService, urlService);
				vi.spyOn(samlService, 'getIdentityProviderInstance').mockReturnValue(
					mock<IdentityProviderInstance>(),
				);
				const serviceProviderInstance = mock<ServiceProviderInstance>();
				serviceProviderInstance.parseLoginResponse.mockRejectedValue(rejection);
				vi.spyOn(samlService, 'getServiceProviderInstance').mockReturnValue(
					serviceProviderInstance,
				);
			};

			test.each([
				{ kind: 'a string', rejection: 'ERR_AUDIENCE_MISMATCH' },
				{ kind: 'an Error', rejection: new Error('ERR_AUDIENCE_MISMATCH') },
			])('logs the reason and the expected values for $kind', async ({ rejection }) => {
				rejectWith(rejection);

				await expect(
					samlService.getAttributesFromLoginResponse(mock<express.Request>(), 'post'),
				).rejects.toThrowError(
					'SAML Authentication failed. Could not parse SAML response. ERR_AUDIENCE_MISMATCH',
				);
				expect(logger.warn).toHaveBeenCalledWith(
					'SAML response was rejected (ERR_AUDIENCE_MISMATCH). n8n expects Entity ID http://localhost:5678/rest/sso/saml/metadata and ACS URL http://localhost:5678/rest/sso/saml/acs',
					{
						reason: 'ERR_AUDIENCE_MISMATCH',
						expectedEntityId: 'http://localhost:5678/rest/sso/saml/metadata',
						expectedAcsUrl: 'http://localhost:5678/rest/sso/saml/acs',
					},
				);
			});

			test('names the category of the rejection on the error', async () => {
				rejectWith('ERR_AUDIENCE_MISMATCH');

				const error = await samlService
					.getAttributesFromLoginResponse(mock<express.Request>(), 'post')
					.catch((e: unknown) => e);

				expect(error).toBeInstanceOf(SamlResponseRejectedError);
				expect(error).toMatchObject({ category: 'invalid_audience_or_issuer' });
			});

			test('logs a long reason on one line and shortens it', async () => {
				const reason = `invalid signature\nfor uri #${'a'.repeat(500)}`;
				rejectWith(new Error(reason));

				await expect(
					samlService.getAttributesFromLoginResponse(mock<express.Request>(), 'post'),
				).rejects.toThrowError(reason);
				const [message, metadata] = vi.mocked(logger.warn).mock.calls[0];
				expect(message).not.toContain('\n');
				expect(metadata).toMatchObject({
					reason: expect.stringMatching(/^invalid signature for uri #a+\.\.\.$/),
				});
				expect((metadata as { reason: string }).reason).toHaveLength(203);
			});
		});
	});

	describe('init', () => {
		test('calls `reset` if an InvalidSamlMetadataUrlError is thrown', async () => {
			// ARRANGE
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockRejectedValue(
				new InvalidSamlMetadataUrlError('https://www.google.com'),
			);
			vi.spyOn(samlService, 'reset');

			// ACT
			await samlService.init();

			// ASSERT
			expect(samlService.reset).toHaveBeenCalledTimes(1);
		});

		test('calls `reset` if an InvalidSamlMetadataError is thrown', async () => {
			// ARRANGE
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockRejectedValue(
				new InvalidSamlMetadataError(),
			);
			vi.spyOn(samlService, 'reset');

			// ACT
			await samlService.init();

			// ASSERT
			expect(samlService.reset).toHaveBeenCalledTimes(1);
		});

		test('calls `reset` if a SyntaxError is thrown', async () => {
			// ARRANGE
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockRejectedValue(
				new SyntaxError(),
			);
			vi.spyOn(samlService, 'reset');

			// ACT
			await samlService.init();

			// ASSERT
			expect(samlService.reset).toHaveBeenCalledTimes(1);
		});

		test('does not call reset and rethrows if another error is thrown', async () => {
			// ARRANGE
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockRejectedValue(new TypeError());
			vi.spyOn(samlService, 'reset');

			// ACT & ASSERT
			await expect(samlService.init()).rejects.toThrowError(TypeError);
			expect(samlService.reset).toHaveBeenCalledTimes(0);
		});

		test('does not call reset if no error is thrown', async () => {
			// ARRANGE
			vi.spyOn(samlService, 'reset');

			// ACT
			await samlService.init();

			// ASSERT
			expect(samlService.reset).toHaveBeenCalledTimes(0);
		});

		test('checks the trusted source against the settings that the start loaded', async () => {
			// ARRANGE
			settingsRepository.findOne = vi.fn().mockResolvedValue(mockConfigFromDB);

			// ACT
			await samlService.init();

			// ASSERT
			expect(trustedSourceSync.syncOnStartup).toHaveBeenCalledTimes(1);
			const [{ settings, entityIdOf }] = trustedSourceSync.syncOnStartup.mock.calls[0];
			expect(settings).toMatchObject({
				metadata: mockSamlConfig.metadata,
				loginLabel: 'SAML',
				relayState: 'http://localhost:5678',
			});
			// The entity ID comes from the metadata that the step asks about.
			await expect(entityIdOf(mockSamlConfig.metadata)).resolves.toBe(
				'https://saml.example.com/entityid',
			);
		});

		test('gives the step a check that the settings row still holds what the start loaded', async () => {
			// ARRANGE
			settingsRepository.findOne = vi.fn().mockResolvedValue(mockConfigFromDB);
			await samlService.init();
			const [{ settingsUnchanged }] = trustedSourceSync.syncOnStartup.mock.calls[0];
			const savedOnAnotherMain = {
				...mockConfigFromDB,
				value: JSON.stringify({ ...mockSamlConfig, loginLabel: 'Saved on another main' }),
			};

			// ACT & ASSERT
			await expect(settingsUnchanged()).resolves.toBe(true);
			expect(settingsRepository.findOne).toHaveBeenLastCalledWith({
				where: { key: SAML_PREFERENCES_DB_KEY },
			});
			vi.mocked(settingsRepository.findOne).mockResolvedValue(savedOnAnotherMain);
			await expect(settingsUnchanged()).resolves.toBe(false);
			// A reload reads the new row. The check still compares with the row that the start read.
			await samlService.loadFromDbAndApplySamlPreferences(false);
			await expect(settingsUnchanged()).resolves.toBe(false);
		});

		test('gives the step a check that sees settings saved after a start without settings', async () => {
			// ARRANGE
			settingsRepository.findOne = vi.fn().mockResolvedValue(null);
			await samlService.init();
			const [{ settingsUnchanged }] = trustedSourceSync.syncOnStartup.mock.calls[0];

			// ACT & ASSERT
			await expect(settingsUnchanged()).resolves.toBe(true);
			vi.mocked(settingsRepository.findOne).mockResolvedValue(mockConfigFromDB);
			await expect(settingsUnchanged()).resolves.toBe(false);
		});

		test('does not check the trusted source after a reset', async () => {
			// ARRANGE
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockRejectedValue(
				new SyntaxError(),
			);

			// ACT
			await samlService.init();

			// ASSERT
			expect(trustedSourceSync.remove).toHaveBeenCalledTimes(1);
			expect(trustedSourceSync.syncOnStartup).not.toHaveBeenCalled();
		});
	});

	describe('handleSamlLogin', () => {
		it('should deny the login without creating an account when role mapping blocks access', async () => {
			const samlAttributes = {
				email: 'foo@bar.com',
				firstName: '',
				lastName: '',
				userPrincipalName: 'foo@bar.com',
				n8nInstanceRole: 'global:unknown',
			};
			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: samlAttributes,
				raw: { groups: ['contractors'] },
			});
			provisioningService.assertSsoLoginAllowed = vi
				.fn()
				.mockRejectedValue(new ForbiddenError('Access denied by SSO role mapping configuration'));
			const createUserSpy = vi.spyOn(samlHelpers, 'createUserFromSamlAttributes');

			await expect(samlService.handleSamlLogin(mock<express.Request>(), 'post')).rejects.toThrow(
				ForbiddenError,
			);

			expect(provisioningService.assertSsoLoginAllowed).toHaveBeenCalledWith(
				expect.objectContaining({
					$provider: 'saml',
					$claims: { groups: ['contractors'] },
				}),
				'global:unknown',
			);
			// Denied before any account lookup, creation, or provisioning
			expect(personRepository.findByEmailWithAuthIdentities).not.toHaveBeenCalled();
			expect(createUserSpy).not.toHaveBeenCalled();
			expect(provisioningService.provisionInstanceRoleForUser).not.toHaveBeenCalled();
		});

		it('rejects a service account linked to the SAML identity', async () => {
			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: {
					email: 'foo@bar.com',
					firstName: '',
					lastName: '',
					userPrincipalName: 'foo@bar.com',
				},
				raw: {},
			});
			authIdentityRepository.findByProviderIdWithUser.mockResolvedValue(
				mock<AuthIdentity>({
					user: Object.assign(new ServiceAccount(), { id: 'sa-1', email: 'foo@bar.com' }),
				}),
			);

			await expect(samlService.handleSamlLogin(mock<express.Request>(), 'post')).rejects.toThrow(
				ForbiddenError,
			);
			expect(provisioningService.provisionInstanceRoleForUser).not.toHaveBeenCalled();
		});

		it('throws error for invalid email', async () => {
			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: { email: 'invalid', firstName: '', lastName: '', userPrincipalName: '' },
				raw: {},
			});

			const execution = samlService.handleSamlLogin(mock<express.Request>(), 'post');

			await expect(execution).rejects.toThrow(BadRequestError);
			await expect(execution).rejects.toThrow('Invalid email format');
		});

		it('logs in user that has already completed onboarding', async () => {
			const samlAttributes = {
				email: 'foo@bar.com',
				firstName: '',
				lastName: '',
				userPrincipalName: 'foo@bar.com',
			};
			const mockUser = Object.assign(new Person(), {
				id: '123',
				email: samlAttributes.email,
				authIdentities: [
					{ providerType: 'saml', providerId: samlAttributes.userPrincipalName } as any,
				],
			});
			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: samlAttributes,
				raw: {},
			});
			authIdentityRepository.findByProviderIdWithUser.mockResolvedValue({
				user: mockUser,
			} as any);

			const loginResult = await samlService.handleSamlLogin(mock<express.Request>(), 'post');

			expect(authIdentityRepository.findByProviderIdWithUser).toHaveBeenCalledWith(
				samlAttributes.userPrincipalName,
				'saml',
			);
			expect(personRepository.findByEmailWithAuthIdentities).not.toHaveBeenCalled();
			expect(loginResult).toEqual({
				authenticatedUser: mockUser,
				attributes: samlAttributes,
				rawAttributes: {},
				onboardingRequired: false,
			});
		});

		describe('identity hit whose user has another email', () => {
			const identityUser = Object.assign(new Person(), {
				id: '123',
				email: 'foo@bar.com',
				authIdentities: [],
			});
			let updateUserSpy: MockInstance<typeof samlHelpers.updateUserFromSamlAttributes>;

			const loginWithEmail = async (email: string) => {
				vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
					mapped: { email, firstName: 'Foo', lastName: 'Bar', userPrincipalName: 'foo-upn' },
					raw: {},
				});
				return await samlService.handleSamlLogin(mock<express.Request>(), 'post');
			};

			beforeEach(() => {
				authIdentityRepository.findByProviderIdWithUser.mockResolvedValue({
					user: identityUser,
				} as any);
				updateUserSpy = vi.spyOn(samlHelpers, 'updateUserFromSamlAttributes');
			});

			it('still resolves the user by the identity and reports the email conflict', async () => {
				const loginResult = await loginWithEmail('Other@bar.com');

				expect(loginResult.authenticatedUser).toBe(identityUser);
				expect(personRepository.findByEmailWithAuthIdentities).not.toHaveBeenCalled();
				expect(updateUserSpy).not.toHaveBeenCalled();
				expect(provisioningService.provisionInstanceRoleForUser).toHaveBeenCalledWith(
					identityUser,
					undefined,
				);
				expect(logger.warn).toHaveBeenCalledWith(expect.any(String), {
					userId: '123',
					providerId: 'foo-upn',
				});
				expect(eventService.emit).toHaveBeenCalledWith('user-login-email-conflict', {
					user: identityUser,
					authenticationMethod: 'saml',
					assertedEmail: 'other@bar.com',
				});
			});

			it('does not report a conflict when the emails differ only in case', async () => {
				const loginResult = await loginWithEmail('Foo@Bar.com');

				expect(loginResult.authenticatedUser).toBe(identityUser);
				expect(logger.warn).not.toHaveBeenCalled();
				expect(eventService.emit).not.toHaveBeenCalled();
			});
		});

		describe('linking an existing user by email', () => {
			const samlAttributes = {
				email: 'foo@bar.com',
				firstName: 'Foo',
				lastName: 'Bar',
				userPrincipalName: 'foo-upn',
			};
			const existingUser = { id: '123', email: 'foo@bar.com', authIdentities: [] } as any;
			let updateUserSpy: MockInstance<typeof samlHelpers.updateUserFromSamlAttributes>;
			let createUserSpy: MockInstance<typeof samlHelpers.createUserFromSamlAttributes>;

			const setEmailVerifiedRequired = () => {
				type PrivatePrefs = { _samlPreferences: SamlPreferences };
				(samlService as unknown as PrivatePrefs)._samlPreferences.emailVerifiedRequired = true;
			};

			const loginWith = async (emailVerified?: string) => {
				vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
					mapped: { ...samlAttributes, emailVerified },
					raw: {},
				});
				return await samlService.handleSamlLogin(mock<express.Request>(), 'post');
			};

			beforeEach(() => {
				vi.mocked(personRepository.findByEmailWithAuthIdentities).mockResolvedValue(existingUser);
				updateUserSpy = vi
					.spyOn(samlHelpers, 'updateUserFromSamlAttributes')
					.mockResolvedValue(existingUser);
				createUserSpy = vi.spyOn(samlHelpers, 'createUserFromSamlAttributes');
			});

			it('links the user when the response carries no verification attribute', async () => {
				const loginResult = await loginWith(undefined);

				expect(loginResult.authenticatedUser).toBe(existingUser);
				expect(updateUserSpy).toHaveBeenCalledWith(
					existingUser,
					expect.objectContaining(samlAttributes),
				);
			});

			it('does not link the user when the identity provider marks the email as not verified', async () => {
				await expect(loginWith('false')).rejects.toThrow(SamlEmailNotVerifiedError);

				expect(updateUserSpy).not.toHaveBeenCalled();
				expect(createUserSpy).not.toHaveBeenCalled();
				expect(provisioningService.provisionInstanceRoleForUser).not.toHaveBeenCalled();
			});

			it('does not link the user when verification is required and the attribute is absent', async () => {
				setEmailVerifiedRequired();

				await expect(loginWith(undefined)).rejects.toThrow(
					'Email address is not verified by the identity provider',
				);

				expect(updateUserSpy).not.toHaveBeenCalled();
			});

			it('does not link the user when verification is required and the value is unknown', async () => {
				setEmailVerifiedRequired();

				await expect(loginWith('maybe')).rejects.toThrow(SamlEmailNotVerifiedError);

				expect(updateUserSpy).not.toHaveBeenCalled();
			});

			it('links the user when verification is required and the identity provider verified the email', async () => {
				setEmailVerifiedRequired();

				const loginResult = await loginWith(' True ');

				expect(loginResult.authenticatedUser).toBe(existingUser);
				expect(updateUserSpy).toHaveBeenCalled();
			});

			it('does not link a user that already has another SAML identity when verification is required', async () => {
				setEmailVerifiedRequired();
				vi.mocked(personRepository.findByEmailWithAuthIdentities).mockResolvedValue({
					...existingUser,
					authIdentities: [{ providerType: 'saml', providerId: 'another-upn' }],
				} as any);

				await expect(loginWith(undefined)).rejects.toThrow(SamlEmailNotVerifiedError);

				expect(updateUserSpy).not.toHaveBeenCalled();
			});

			it('still creates a new user when verification is required and no user has the email', async () => {
				setEmailVerifiedRequired();
				vi.mocked(personRepository.findByEmailWithAuthIdentities).mockResolvedValue(null);
				vi.spyOn(ssoHelpers, 'isSsoJustInTimeProvisioningEnabled').mockReturnValue(true);
				const newUser = { id: '456', firstName: 'Foo', lastName: 'Bar' } as any;
				createUserSpy.mockResolvedValue(newUser);

				const loginResult = await loginWith(undefined);

				expect(loginResult.authenticatedUser).toBe(newUser);
				expect(updateUserSpy).not.toHaveBeenCalled();
			});
		});

		it('logs in user that has not completed onboarding', async () => {
			const samlAttributes = {
				email: 'foo@bar.com',
				firstName: '',
				lastName: '',
				userPrincipalName: 'foo@bar.com',
			};
			const mockUser = {
				id: '123',
				email: samlAttributes.email,
				authIdentities: [],
			} as any;
			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: samlAttributes,
				raw: {},
			});
			vi.mocked(personRepository.findByEmailWithAuthIdentities).mockResolvedValue(mockUser);
			vi.spyOn(samlHelpers, 'updateUserFromSamlAttributes').mockResolvedValue(mockUser);

			const loginResult = await samlService.handleSamlLogin(mock<express.Request>(), 'post');

			expect(loginResult).toEqual({
				authenticatedUser: mockUser,
				attributes: samlAttributes,
				rawAttributes: {},
				onboardingRequired: true,
			});
		});

		it('does not log in the user if sso just-in-time provisioning is disabled', async () => {
			const samlAttributes = {
				email: 'foo@bar.com',
				firstName: '',
				lastName: '',
				userPrincipalName: 'foo@bar.com',
			};

			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: samlAttributes,
				raw: {},
			});
			vi.mocked(personRepository.findByEmailWithAuthIdentities).mockResolvedValue(null);
			vi.spyOn(ssoHelpers, 'isSsoJustInTimeProvisioningEnabled').mockReturnValue(false);

			const loginResult = await samlService.handleSamlLogin(mock<express.Request>(), 'post');

			expect(loginResult).toEqual({
				authenticatedUser: undefined,
				attributes: samlAttributes,
				rawAttributes: {},
				onboardingRequired: false,
			});
		});

		it('requires onboarding for JIT-provisioned user when SAML does not provide name', async () => {
			const samlAttributes = {
				email: 'foo@bar.com',
				firstName: '',
				lastName: '',
				userPrincipalName: 'foo@bar.com',
			};
			const mockPerson = mock<Person>();
			mockPerson.firstName = '';
			mockPerson.lastName = '';

			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: samlAttributes,
				raw: {},
			});
			vi.mocked(personRepository.findByEmailWithAuthIdentities).mockResolvedValue(null);
			vi.spyOn(samlHelpers, 'createUserFromSamlAttributes').mockResolvedValue(mockPerson);
			vi.spyOn(ssoHelpers, 'isSsoJustInTimeProvisioningEnabled').mockReturnValue(true);

			const loginResult = await samlService.handleSamlLogin(mock<express.Request>(), 'post');

			expect(loginResult).toEqual({
				authenticatedUser: mockPerson,
				attributes: samlAttributes,
				rawAttributes: {},
				onboardingRequired: true,
			});
		});

		it('skips onboarding for JIT-provisioned user when SAML provides name', async () => {
			const samlAttributes = {
				email: 'newuser@bar.com',
				firstName: 'Jane',
				lastName: 'Doe',
				userPrincipalName: 'newuser@bar.com',
			};
			const mockPerson = mock<Person>();
			mockPerson.firstName = 'Jane';
			mockPerson.lastName = 'Doe';

			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: samlAttributes,
				raw: {},
			});
			vi.mocked(personRepository.findByEmailWithAuthIdentities).mockResolvedValue(null);
			vi.spyOn(samlHelpers, 'createUserFromSamlAttributes').mockResolvedValue(mockPerson);
			vi.spyOn(ssoHelpers, 'isSsoJustInTimeProvisioningEnabled').mockReturnValue(true);

			const loginResult = await samlService.handleSamlLogin(mock<express.Request>(), 'post');

			expect(loginResult).toEqual({
				authenticatedUser: mockPerson,
				attributes: samlAttributes,
				rawAttributes: {},
				onboardingRequired: false,
			});
		});

		it('provisions instance and project role for onboarded user', async () => {
			const samlAttributes = {
				email: 'foo@bar.com',
				firstName: '',
				lastName: '',
				userPrincipalName: 'foo@bar.com',
				n8nInstanceRole: 'global:admin',
				n8nProjectRoles: ['rgjhURvl0rnEQL3v:viewer', 'ussa2R6P7aDtuRaZ:viewer'],
			};
			const mockUser = Object.assign(new Person(), {
				id: '123',
				email: samlAttributes.email,
				authIdentities: [
					{ providerType: 'saml', providerId: samlAttributes.userPrincipalName } as any,
				],
			});
			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: samlAttributes,
				raw: {},
			});
			authIdentityRepository.findByProviderIdWithUser.mockResolvedValue({
				user: mockUser,
			} as any);

			await samlService.handleSamlLogin(mock<express.Request>(), 'post');

			expect(provisioningService.provisionInstanceRoleForUser).toHaveBeenCalledWith(
				mockUser,
				samlAttributes.n8nInstanceRole,
			);
			expect(provisioningService.provisionProjectRolesForUser).toHaveBeenCalledWith(
				mockUser.id,
				samlAttributes.n8nProjectRoles,
			);
		});

		it('calls provisionExpressionMappedRolesForUser when expression mapping is enabled', async () => {
			const samlAttributes = {
				email: 'foo@bar.com',
				firstName: 'Foo',
				lastName: 'Bar',
				userPrincipalName: 'foo@bar.com',
			};
			const rawAttributes = { email: 'foo@bar.com', department: 'engineering', role: 'admin' };
			const mockUser = Object.assign(new Person(), {
				id: '123',
				email: samlAttributes.email,
				authIdentities: [
					{ providerType: 'saml', providerId: samlAttributes.userPrincipalName } as any,
				],
			});

			provisioningService.isExpressionMappingEnabled = vi.fn().mockResolvedValue(true);
			provisioningService.provisionExpressionMappedRolesForUser = vi
				.fn()
				.mockResolvedValue(undefined);
			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: samlAttributes,
				raw: rawAttributes,
			});
			authIdentityRepository.findByProviderIdWithUser.mockResolvedValue({
				user: mockUser,
			} as any);

			await samlService.handleSamlLogin(mock<express.Request>(), 'post');

			expect(provisioningService.provisionExpressionMappedRolesForUser).toHaveBeenCalledWith(
				mockUser,
				expect.objectContaining({ $provider: 'saml', $saml: { attributes: rawAttributes } }),
			);
			expect(provisioningService.provisionInstanceRoleForUser).not.toHaveBeenCalled();
			expect(provisioningService.provisionProjectRolesForUser).not.toHaveBeenCalled();
		});

		it('falls through to direct-claim provisioning when expression mapping is disabled', async () => {
			const samlAttributes = {
				email: 'foo@bar.com',
				firstName: '',
				lastName: '',
				userPrincipalName: 'foo@bar.com',
				n8nInstanceRole: 'global:admin',
			};
			const mockUser = Object.assign(new Person(), {
				id: '123',
				email: samlAttributes.email,
				authIdentities: [
					{ providerType: 'saml', providerId: samlAttributes.userPrincipalName } as any,
				],
			});

			provisioningService.isExpressionMappingEnabled = vi.fn().mockResolvedValue(false);
			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: samlAttributes,
				raw: {},
			});
			authIdentityRepository.findByProviderIdWithUser.mockResolvedValue({
				user: mockUser,
			} as any);

			await samlService.handleSamlLogin(mock<express.Request>(), 'post');

			expect(provisioningService.provisionInstanceRoleForUser).toHaveBeenCalledWith(
				mockUser,
				'global:admin',
			);
			expect(provisioningService.provisionExpressionMappedRolesForUser).not.toHaveBeenCalled();
		});

		it('provisions project roles when the project role attribute is missing', async () => {
			const samlAttributes = {
				email: 'foo@bar.com',
				firstName: '',
				lastName: '',
				userPrincipalName: 'foo@bar.com',
			};
			const mockUser = Object.assign(new Person(), {
				id: '123',
				email: samlAttributes.email,
				authIdentities: [
					{ providerType: 'saml', providerId: samlAttributes.userPrincipalName } as any,
				],
			});

			provisioningService.isExpressionMappingEnabled = vi.fn().mockResolvedValue(false);
			vi.spyOn(samlService, 'getAttributesFromLoginResponse').mockResolvedValue({
				mapped: samlAttributes,
				raw: {},
			});
			authIdentityRepository.findByProviderIdWithUser.mockResolvedValue({
				user: mockUser,
			} as any);

			await samlService.handleSamlLogin(mock<express.Request>(), 'post');

			// The provisioning service treats the missing attribute as "no project roles".
			expect(provisioningService.provisionProjectRolesForUser).toHaveBeenCalledWith(
				mockUser.id,
				undefined,
			);
		});
	});

	describe('loadFromDbAndApplySamlPreferences', () => {
		test('does throw `InvalidSamlMetadataError` when no valid SAML metadata could have been loaded', async () => {
			// ARRANGE
			vi.mocked(settingsRepository.findOne).mockResolvedValue(InvalidSamlSetting);

			// ACT && ASSERT
			await expect(samlService.loadFromDbAndApplySamlPreferences(true, false)).rejects.toThrowError(
				InvalidSamlMetadataError,
			);
		});

		test('does throw `InvalidSamlMetadataError` when invalid SAML url and no saml metadata is available', async () => {
			// ARRANGE
			vi.mocked(settingsRepository.findOne).mockResolvedValue(
				SamlSettingWithInvalidUrlAndInvalidMetadataXML,
			);

			// ACT && ASSERT
			await expect(samlService.loadFromDbAndApplySamlPreferences(true, false)).rejects.toThrowError(
				InvalidSamlMetadataError,
			);
		});

		test('does not throw an error when the metadata url is invalid, but valid metadata is available in the database', async () => {
			// ARRANGE
			vi.mocked(settingsRepository.findOne).mockResolvedValue(SamlSettingWithInvalidUrl);

			// ACT && ASSERT
			await samlService.loadFromDbAndApplySamlPreferences(true, false);
		});

		test('does not throw an error when the metadata url is valid', async () => {
			// ARRANGE
			vi.mocked(settingsRepository.findOne).mockResolvedValue(SamlSettingWithValidUrl);
			vi.spyOn(samlService, 'fetchMetadataFromUrl').mockResolvedValue(
				'<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://saml.example.com/entityid" validUntil="2035-05-07T13:33:47.181Z">\n  <md:IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">\n    <md:KeyDescriptor use="signing">\n      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">\n        <ds:X509Data>\n          <ds:X509Certificate>MIIC4jCCAcoCCQC33wnybT5QZDANBgkqhkiG9w0BAQsFADAyMQswCQYDVQQGEwJV\nSzEPMA0GA1UECgwGQm94eUhRMRIwEAYDVQQDDAlNb2NrIFNBTUwwIBcNMjIwMjI4\nMjE0NjM4WhgPMzAyMTA3MDEyMTQ2MzhaMDIxCzAJBgNVBAYTAlVLMQ8wDQYDVQQK\nDAZCb3h5SFExEjAQBgNVBAMMCU1vY2sgU0FNTDCCASIwDQYJKoZIhvcNAQEBBQAD\nggEPADCCAQoCggEBALGfYettMsct1T6tVUwTudNJH5Pnb9GGnkXi9Zw/e6x45DD0\nRuRONbFlJ2T4RjAE/uG+AjXxXQ8o2SZfb9+GgmCHuTJFNgHoZ1nFVXCmb/Hg8Hpd\n4vOAGXndixaReOiq3EH5XvpMjMkJ3+8+9VYMzMZOjkgQtAqO36eAFFfNKX7dTj3V\npwLkvz6/KFCq8OAwY+AUi4eZm5J57D31GzjHwfjH9WTeX0MyndmnNB1qV75qQR3b\n2/W5sGHRv+9AarggJkF+ptUkXoLtVA51wcfYm6hILptpde5FQC8RWY1YrswBWAEZ\nNfyrR4JeSweElNHg4NVOs4TwGjOPwWGqzTfgTlECAwEAATANBgkqhkiG9w0BAQsF\nAAOCAQEAAYRlYflSXAWoZpFfwNiCQVE5d9zZ0DPzNdWhAybXcTyMf0z5mDf6FWBW\n5Gyoi9u3EMEDnzLcJNkwJAAc39Apa4I2/tml+Jy29dk8bTyX6m93ngmCgdLh5Za4\nkhuU3AM3L63g7VexCuO7kwkjh/+LqdcIXsVGO6XDfu2QOs1Xpe9zIzLpwm/RNYeX\nUjbSj5ce/jekpAw7qyVVL4xOyh8AtUW1ek3wIw1MJvEgEPt0d16oshWJpoS1OT8L\nr/22SvYEo3EmSGdTVGgk3x3s+A0qWAqTcyjr7Q4s/GKYRFfomGwz0TZ4Iw1ZN99M\nm0eo2USlSRTVl7QHRTuiuSThHpLKQQ==</ds:X509Certificate>\n        </ds:X509Data>\n      </ds:KeyInfo>\n    </md:KeyDescriptor>\n    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://mocksaml.com/api/saml/sso"/>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://mocksaml.com/api/saml/sso"/>\n  </md:IDPSSODescriptor>\n</md:EntityDescriptor>',
			);

			// ACT && ASSERT
			await samlService.loadFromDbAndApplySamlPreferences(true, false);
		});
	});

	describe('setSamlPreferences', () => {
		test('does throw `BadRequestError` when a metadata url is not a valid url', async () => {
			await expect(
				samlService.setSamlPreferences({
					metadataUrl: 'NOT A VALID URL',
				}),
			).rejects.toThrowError(BadRequestError);
		});

		test('does not persist an invalid metadata url', async () => {
			const metadataUrlTestData = 'TestDataThatShouldPersist';
			await samlService.loadPreferencesWithoutValidation({
				metadataUrl: metadataUrlTestData,
			});

			await expect(
				samlService.setSamlPreferences({
					metadataUrl: 'NOT A VALID URL',
				}),
			).rejects.toThrowError(BadRequestError);

			expect(samlService.samlPreferences.metadataUrl).toBe(metadataUrlTestData);
		});

		test('does throw `BadRequestError` when a metadata url is not returning correct metadata', async () => {
			httpRequest.mockResolvedValue({ statusCode: 200, body: 'NOT VALID SAML METADATA' });
			await expect(
				samlService.setSamlPreferences({
					metadataUrl: 'https://www.some.url',
				}),
			).rejects.toThrowError(BadRequestError);
		});

		test('does not persist a metadata url, that is not returning correct metadata', async () => {
			const metadataUrlTestData = 'TestDataThatShouldPersist';
			await samlService.loadPreferencesWithoutValidation({
				metadataUrl: metadataUrlTestData,
			});

			httpRequest.mockResolvedValue({ statusCode: 200, body: 'NOT VALID SAML METADATA' });
			await expect(
				samlService.setSamlPreferences({
					metadataUrl: 'https://www.some.url',
				}),
			).rejects.toThrowError(BadRequestError);

			expect(samlService.samlPreferences.metadataUrl).toBe(metadataUrlTestData);
		});

		test('does throw `InvalidSamlMetadataError` when a metadata does not contain redirect binding', async () => {
			await expect(
				samlService.setSamlPreferences({
					metadata: SamlMetadataWithoutRedirectBinding,
				}),
			).rejects.toThrowError(InvalidSamlMetadataError);
		});

		test('does throw `InvalidSamlMetadataError` when a metadata url is not a valid url', async () => {
			await expect(
				samlService.setSamlPreferences({
					metadata: 'NOT A VALID XML',
				}),
			).rejects.toThrowError(InvalidSamlMetadataError);
		});

		test('does throw `InvalidSamlMetadataUrlError` when the metadata url does not return success on http call', async () => {
			httpRequest.mockResolvedValue({ statusCode: 400, body: '' });
			await expect(
				samlService.setSamlPreferences({
					metadataUrl: 'https://www.some.url',
				}),
			).rejects.toThrowError(InvalidSamlMetadataUrlError);
		});

		test('does not persist a metadata url, that is not returning success on http call', async () => {
			const metadataUrlTestData = 'TestDataThatShouldPersist';
			await samlService.loadPreferencesWithoutValidation({
				metadataUrl: metadataUrlTestData,
			});

			httpRequest.mockResolvedValue({ statusCode: 400 });
			await expect(
				samlService.setSamlPreferences({
					metadataUrl: 'https://www.some.url',
				}),
			).rejects.toThrowError(InvalidSamlMetadataUrlError);

			expect(samlService.samlPreferences.metadataUrl).toBe(metadataUrlTestData);
		});

		test('clears metadata and metadataUrl when set to empty strings', async () => {
			await samlService.loadPreferencesWithoutValidation({
				metadata: '<xml>existing</xml>',
				metadataUrl: 'https://idp.example.com/metadata',
			});

			await samlService.loadPreferencesWithoutValidation({
				metadata: '',
				metadataUrl: '',
			});

			expect(samlService.samlPreferences.metadata).toBe('');
			expect(samlService.samlPreferences.metadataUrl).toBeUndefined();
		});

		test('clears metadataUrl when empty string is provided alone', async () => {
			await samlService.loadPreferencesWithoutValidation({
				metadataUrl: 'https://idp.example.com/metadata',
			});

			await samlService.loadPreferencesWithoutValidation({
				metadataUrl: '',
			});

			expect(samlService.samlPreferences.metadataUrl).toBeUndefined();
		});

		test('clears metadataUrl when XML metadata is provided without a URL', async () => {
			await samlService.loadPreferencesWithoutValidation({
				metadataUrl: 'https://idp.example.com/metadata',
			});

			await samlService.loadPreferencesWithoutValidation({
				metadata: '<xml>new</xml>',
			});

			expect(samlService.samlPreferences.metadata).toBe('<xml>new</xml>');
			expect(samlService.samlPreferences.metadataUrl).toBeUndefined();
		});

		test('does throw `InvalidSamlMetadataError` in case saml login is turned on and no valid metadata is available', async () => {
			await samlService.loadPreferencesWithoutValidation({
				metadata: 'not valid data',
				loginEnabled: true,
			});
			await expect(samlService.setSamlPreferences({})).rejects.toThrowError(
				InvalidSamlMetadataError,
			);
		});

		test('does throw `InvalidSamlMetadataError` in case saml login is turned on and the metadata is an empty string', async () => {
			await samlService.loadPreferencesWithoutValidation({
				metadata: '',
				loginEnabled: true,
			});
			await expect(samlService.setSamlPreferences({})).rejects.toThrowError(
				InvalidSamlMetadataError,
			);
		});
	});

	describe('signing key configuration', () => {
		beforeEach(() => {
			vi.spyOn(samlService, 'loadSamlify').mockResolvedValue(undefined);
			vi.spyOn(validator, 'validateMetadata').mockResolvedValue(true);
			vi.spyOn(samlService, 'getIdentityProviderInstance').mockReturnValue({} as any);
			vi.spyOn(samlService, 'saveSamlPreferencesToDb').mockResolvedValue(
				mockSamlConfig as SamlPreferences,
			);
			vi.spyOn(ssoHelpers, 'isSamlLoginEnabled').mockReturnValue(false);
			vi.spyOn(samlService as any, 'broadcastReloadSAMLConfigurationCommand').mockResolvedValue(
				undefined,
			);
		});

		describe('feature flag gate', () => {
			it('should throw BadRequestError when setting signingPrivateKey with feature flag disabled', async () => {
				delete process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS;

				await expect(
					samlService.setSamlPreferences({
						signingPrivateKey: RSA_TEST_PRIVATE_KEY,
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow(BadRequestError);
			});

			it('should throw BadRequestError when setting signingCertificate with feature flag disabled', async () => {
				delete process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS;

				await expect(
					samlService.setSamlPreferences({
						signingCertificate: RSA_TEST_CERTIFICATE,
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow(BadRequestError);
			});
		});

		describe('PEM format validation', () => {
			beforeEach(() => {
				process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';
			});

			it('should throw BadRequestError for invalid private key PEM format', async () => {
				await expect(
					samlService.setSamlPreferences({
						signingPrivateKey: 'not-a-pem-key',
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow('Invalid signing private key format');
			});

			it('should throw BadRequestError for invalid certificate PEM format', async () => {
				await expect(
					samlService.setSamlPreferences({
						signingCertificate: 'not-a-pem-cert',
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow('Invalid signing certificate format');
			});
		});

		describe('key/cert completeness', () => {
			beforeEach(() => {
				process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';
			});

			it('should throw BadRequestError when authnRequestsSigned=true but signingPrivateKey missing', async () => {
				await expect(
					samlService.setSamlPreferences({
						authnRequestsSigned: true,
						signingCertificate: RSA_TEST_CERTIFICATE,
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow(
					'Both signingPrivateKey and signingCertificate are required when authnRequestsSigned is enabled',
				);
			});

			it('should throw BadRequestError when authnRequestsSigned=true but signingCertificate missing', async () => {
				await expect(
					samlService.setSamlPreferences({
						authnRequestsSigned: true,
						signingPrivateKey: RSA_TEST_PRIVATE_KEY,
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow(
					'Both signingPrivateKey and signingCertificate are required when authnRequestsSigned is enabled',
				);
			});
		});

		describe('key/cert pair matching', () => {
			beforeEach(() => {
				process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';
			});

			it('should throw BadRequestError when key and cert do not match', async () => {
				await expect(
					samlService.setSamlPreferences({
						authnRequestsSigned: true,
						signingPrivateKey: RSA_TEST_PRIVATE_KEY,
						signingCertificate: RSA_MISMATCHED_CERTIFICATE,
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow('The signing private key and certificate do not match');
			});

			it('should accept matching key and cert pair', async () => {
				await expect(
					samlService.setSamlPreferences({
						authnRequestsSigned: true,
						signingPrivateKey: RSA_TEST_PRIVATE_KEY,
						signingCertificate: RSA_TEST_CERTIFICATE,
						metadata: mockSamlConfig.metadata,
					}),
				).resolves.not.toThrow();
			});
		});

		describe('encryption', () => {
			beforeEach(() => {
				process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';
			});

			it('should encrypt signingPrivateKey when storing', async () => {
				await samlService.setSamlPreferences({
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				expect(cipher.encryptV2).toHaveBeenCalledWith(RSA_TEST_PRIVATE_KEY);
			});

			it('should not expose plaintext private key via getter', async () => {
				await samlService.setSamlPreferences({
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				const prefs = samlService.samlPreferences;
				expect(prefs.signingPrivateKey).toBe(`encrypted:${RSA_TEST_PRIVATE_KEY}`);
				expect(prefs.signingPrivateKey).not.toBe(RSA_TEST_PRIVATE_KEY);
			});

			it('should store certificate in plaintext', async () => {
				await samlService.setSamlPreferences({
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				expect(samlService.samlPreferences.signingCertificate).toBe(RSA_TEST_CERTIFICATE);
			});
		});

		describe('decryption', () => {
			beforeEach(() => {
				process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';
			});

			it('should decrypt stored private key via getDecryptedSigningPrivateKey', async () => {
				await samlService.setSamlPreferences({
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				// @ts-expect-error -- accessing private method for testing
				const decrypted = await samlService.getDecryptedSigningPrivateKey();
				expect(decrypted).toBe(RSA_TEST_PRIVATE_KEY);
			});

			it('should return undefined when no signing key is stored', async () => {
				// @ts-expect-error -- accessing private method for testing
				expect(await samlService.getDecryptedSigningPrivateKey()).toBeUndefined();
			});

			it('should return undefined when feature flag is disabled', async () => {
				delete process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS;
				await samlService.loadPreferencesWithoutValidation({
					signingPrivateKey: 'encrypted:some-key',
				});

				// @ts-expect-error -- accessing private method for testing
				expect(await samlService.getDecryptedSigningPrivateKey()).toBeUndefined();
			});

			it('should throw BadRequestError when decryption fails', async () => {
				// Manually set an encrypted key that will fail to decrypt
				await samlService.loadPreferencesWithoutValidation({
					signingPrivateKey: 'corrupted-encrypted-data',
				});
				cipher.decryptV2 = vi.fn(async () => {
					throw new Error('Decryption failed');
				}) as Cipher['decryptV2'];

				// @ts-expect-error -- accessing private method for testing
				await expect(samlService.getDecryptedSigningPrivateKey()).rejects.toThrow(
					'Failed to decrypt SAML signing private key',
				);
			});
		});

		describe('backward compatibility', () => {
			it('should load preferences without signing fields successfully', async () => {
				await expect(
					samlService.loadPreferencesWithoutValidation({
						metadata: mockSamlConfig.metadata,
						loginBinding: 'redirect',
					}),
				).resolves.not.toThrow();

				expect(samlService.samlPreferences.signingPrivateKey).toBeUndefined();
				expect(samlService.samlPreferences.signingCertificate).toBeUndefined();
			});
		});

		describe('DB round-trip', () => {
			beforeEach(() => {
				process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';
			});

			it('should not double-encrypt when loading already-encrypted key from DB', async () => {
				const encryptedKey = 'encrypted:some-key-data';

				// Simulate loading from DB where key is already encrypted (not PEM format)
				await samlService.loadPreferencesWithoutValidation({
					signingPrivateKey: encryptedKey,
				});

				// The encrypted key should be stored as-is (not re-encrypted)
				expect(samlService.samlPreferences.signingPrivateKey).toBe(encryptedKey);
				expect(cipher.encryptV2).not.toHaveBeenCalled();
			});

			it('should survive loadFromDbAndApplySamlPreferences after saving encrypted key', async () => {
				// Mock methods needed for setSamlPreferences and loadFromDbAndApplySamlPreferences
				vi.spyOn(samlService, 'loadSamlify').mockResolvedValue(undefined);
				vi.spyOn(samlService, 'getIdentityProviderInstance').mockReturnValue({} as any);
				vi.spyOn(samlService, 'saveSamlPreferencesToDb').mockResolvedValue(
					mockSamlConfig as SamlPreferences,
				);

				// Step 1: Save preferences with a valid PEM key+cert (simulating API call)
				await samlService.setSamlPreferences({
					authnRequestsSigned: true,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				// Step 2: Capture what would be stored in DB (encrypted key, plaintext cert)
				const storedPrefs = samlService.samlPreferences;
				expect(storedPrefs.signingPrivateKey).toContain('encrypted:');

				// Step 3: Mock DB to return the stored (encrypted) preferences
				settingsRepository.findOne = vi.fn().mockResolvedValue({
					key: SAML_PREFERENCES_DB_KEY,
					value: JSON.stringify(storedPrefs),
					loadOnStartup: true,
				});

				// Step 4: Simulate server restart — loadFromDbAndApplySamlPreferences(true)
				// This should NOT throw even though the key in DB is encrypted (not PEM)
				await expect(samlService.loadFromDbAndApplySamlPreferences(true)).resolves.not.toThrow();

				// Step 5: Verify the key can still be decrypted back to the original PEM
				// @ts-expect-error -- accessing private method for testing
				expect(await samlService.getDecryptedSigningPrivateKey()).toBe(RSA_TEST_PRIVATE_KEY);
			});
		});

		describe('EC key support', () => {
			beforeEach(() => {
				process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';
			});

			it('should accept matching EC key (PKCS#8) and cert pair', async () => {
				await expect(
					samlService.setSamlPreferences({
						authnRequestsSigned: true,
						signingPrivateKey: EC_TEST_PRIVATE_KEY,
						signingCertificate: EC_TEST_CERTIFICATE,
						metadata: mockSamlConfig.metadata,
					}),
				).resolves.not.toThrow();
			});

			it('should accept matching EC key (SEC1) and cert pair', async () => {
				await expect(
					samlService.setSamlPreferences({
						authnRequestsSigned: true,
						signingPrivateKey: EC_SEC1_PRIVATE_KEY,
						signingCertificate: EC_SEC1_CERTIFICATE,
						metadata: mockSamlConfig.metadata,
					}),
				).resolves.not.toThrow();
			});

			it('should reject mismatched EC key and cert pair', async () => {
				await expect(
					samlService.setSamlPreferences({
						authnRequestsSigned: true,
						signingPrivateKey: EC_TEST_PRIVATE_KEY,
						signingCertificate: EC_MISMATCHED_CERTIFICATE,
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow('The signing private key and certificate do not match');
			});

			it('should reject EC key with RSA cert', async () => {
				await expect(
					samlService.setSamlPreferences({
						authnRequestsSigned: true,
						signingPrivateKey: EC_TEST_PRIVATE_KEY,
						signingCertificate: RSA_TEST_CERTIFICATE,
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow('The signing private key and certificate do not match');
			});

			it('should reject RSA key with EC cert', async () => {
				await expect(
					samlService.setSamlPreferences({
						authnRequestsSigned: true,
						signingPrivateKey: RSA_TEST_PRIVATE_KEY,
						signingCertificate: EC_TEST_CERTIFICATE,
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow('The signing private key and certificate do not match');
			});

			it('should encrypt EC private key when storing', async () => {
				await samlService.setSamlPreferences({
					signingPrivateKey: EC_TEST_PRIVATE_KEY,
					signingCertificate: EC_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				expect(cipher.encryptV2).toHaveBeenCalledWith(EC_TEST_PRIVATE_KEY);
				expect(samlService.samlPreferences.signingPrivateKey).toBe(
					`encrypted:${EC_TEST_PRIVATE_KEY}`,
				);
			});

			it('should decrypt EC private key via getDecryptedSigningPrivateKey', async () => {
				await samlService.setSamlPreferences({
					signingPrivateKey: EC_TEST_PRIVATE_KEY,
					signingCertificate: EC_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				// @ts-expect-error -- accessing private method for testing
				const decrypted = await samlService.getDecryptedSigningPrivateKey();
				expect(decrypted).toBe(EC_TEST_PRIVATE_KEY);
			});
		});

		describe('blanking value (redaction marker)', () => {
			beforeEach(() => {
				process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';
			});

			it('should not update signing key when blanking value is received', async () => {
				// First, store a real key
				await samlService.setSamlPreferences({
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				const encryptedBefore = samlService.samlPreferences.signingPrivateKey;

				// Send the blanking value (simulating UI round-trip)
				await samlService.setSamlPreferences({
					signingPrivateKey: CREDENTIAL_BLANKING_VALUE,
					metadata: mockSamlConfig.metadata,
				});

				// Key should remain unchanged
				expect(samlService.samlPreferences.signingPrivateKey).toBe(encryptedBefore);
				// @ts-expect-error -- accessing private method for testing
				expect(await samlService.getDecryptedSigningPrivateKey()).toBe(RSA_TEST_PRIVATE_KEY);
			});

			it('should not trigger feature flag check for blanking value', async () => {
				delete process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS;

				// Blanking value should be silently ignored, not rejected
				await expect(
					samlService.setSamlPreferences({
						signingPrivateKey: CREDENTIAL_BLANKING_VALUE,
						metadata: mockSamlConfig.metadata,
					}),
				).resolves.not.toThrow();
			});

			it('should not validate PEM format for blanking value', async () => {
				// Blanking value is not valid PEM, but should not trigger validation error
				await expect(
					samlService.setSamlPreferences({
						signingPrivateKey: CREDENTIAL_BLANKING_VALUE,
						metadata: mockSamlConfig.metadata,
					}),
				).resolves.not.toThrow();
			});
		});

		describe('clearing signing keys', () => {
			beforeEach(() => {
				process.env.N8N_ENV_FEAT_SIGNED_SAML_REQUESTS = 'true';
			});

			it('should clear signing private key when empty string is sent', async () => {
				// First, store a real key
				await samlService.setSamlPreferences({
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				// @ts-expect-error -- accessing private method for testing
				expect(await samlService.getDecryptedSigningPrivateKey()).toBe(RSA_TEST_PRIVATE_KEY);

				// Clear the key
				await samlService.setSamlPreferences({
					signingPrivateKey: '',
					metadata: mockSamlConfig.metadata,
				});

				expect(samlService.samlPreferences.signingPrivateKey).toBeUndefined();
				// @ts-expect-error -- accessing private method for testing
				expect(await samlService.getDecryptedSigningPrivateKey()).toBeUndefined();
			});

			it('should clear signing certificate when empty string is sent', async () => {
				await samlService.setSamlPreferences({
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				expect(samlService.samlPreferences.signingCertificate).toBe(RSA_TEST_CERTIFICATE);

				await samlService.setSamlPreferences({
					signingCertificate: '',
					metadata: mockSamlConfig.metadata,
				});

				expect(samlService.samlPreferences.signingCertificate).toBeUndefined();
			});

			it('should reject clearing key when authnRequestsSigned is true', async () => {
				await samlService.setSamlPreferences({
					authnRequestsSigned: true,
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				await expect(
					samlService.setSamlPreferences({
						signingPrivateKey: '',
						metadata: mockSamlConfig.metadata,
					}),
				).rejects.toThrow('Both signingPrivateKey and signingCertificate are required');
			});

			it('should allow clearing key when authnRequestsSigned is false', async () => {
				await samlService.setSamlPreferences({
					signingPrivateKey: RSA_TEST_PRIVATE_KEY,
					signingCertificate: RSA_TEST_CERTIFICATE,
					metadata: mockSamlConfig.metadata,
				});

				await expect(
					samlService.setSamlPreferences({
						signingPrivateKey: '',
						signingCertificate: '',
						metadata: mockSamlConfig.metadata,
					}),
				).resolves.not.toThrow();

				expect(samlService.samlPreferences.signingPrivateKey).toBeUndefined();
				expect(samlService.samlPreferences.signingCertificate).toBeUndefined();
			});
		});
	});

	describe('getIdentityProviderInstance', () => {
		test('does throw `InvalidSamlMetadataError` when metadata is empty', async () => {
			await samlService.loadPreferencesWithoutValidation({
				metadata: '',
			});
			await samlService.loadSamlify();
			expect(() => samlService.getIdentityProviderInstance(true)).toThrowError(
				InvalidSamlMetadataError,
			);
		});

		test('does throw `InvalidSamlMetadataError` when a metadata does not contain redirect binding', async () => {
			await samlService.loadPreferencesWithoutValidation({
				metadata: SamlMetadataWithoutRedirectBinding,
			});
			await samlService.loadSamlify();
			expect(() => samlService.getIdentityProviderInstance(true)).toThrowError(
				InvalidSamlMetadataError,
			);
		});
	});

	describe('broadcastReloadSAMLConfigurationCommand', () => {
		const mockPublisher = { publishCommand: vi.fn() };
		beforeEach(() => {
			mockInstance(Publisher, mockPublisher);
			// Mock all the validation and setup methods that setSamlPreferences calls
			vi.spyOn(samlService, 'loadSamlify').mockResolvedValue(undefined);
			vi.spyOn(validator, 'validateMetadata').mockResolvedValue(true);
			vi.spyOn(samlService, 'getIdentityProviderInstance').mockReturnValue({} as any);
			vi.spyOn(samlService, 'saveSamlPreferencesToDb').mockResolvedValue(
				mockSamlConfig as SamlPreferences,
			);
			// Mock SAML login as disabled to avoid metadata validation
			vi.spyOn(ssoHelpers, 'isSamlLoginEnabled').mockReturnValue(false);
		});

		test('should publish reload command in multi-main setup', async () => {
			(instanceSettings as any).isMultiMain = true;

			await samlService.setSamlPreferences(
				{ loginEnabled: false, metadata: mockSamlConfig.metadata },
				false,
				true,
			);

			expect(mockPublisher.publishCommand).toHaveBeenCalledWith({
				command: 'reload-saml-config',
			});
		});

		test('should not publish in single main setup', async () => {
			(instanceSettings as any).isMultiMain = false;

			await samlService.setSamlPreferences(
				{ loginEnabled: false, metadata: mockSamlConfig.metadata },
				false,
				true,
			);

			expect(mockPublisher.publishCommand).not.toHaveBeenCalled();
		});

		test('should not publish when broadcastReload is false', async () => {
			(instanceSettings as any).isMultiMain = true;

			await samlService.setSamlPreferences(
				{ loginEnabled: false, metadata: mockSamlConfig.metadata },
				false,
				false,
			);

			expect(mockPublisher.publishCommand).not.toHaveBeenCalled();
		});
	});

	describe('reload', () => {
		test('should reload SAML configuration from database', async () => {
			settingsRepository.findOne = vi.fn().mockResolvedValue(mockConfigFromDB);
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockResolvedValue(
				mockSamlConfig as SamlPreferences,
			);

			await samlService.reload();

			expect(samlService.loadFromDbAndApplySamlPreferences).toHaveBeenCalledWith(true, false);
			expect(ssoHelpers.reloadAuthenticationMethod).toHaveBeenCalled();
			expect(globalConfig.sso.saml.loginEnabled).toBe(true);
			expect(logger.debug).toHaveBeenCalledWith(
				'SAML configuration changed, starting to load it from the database',
			);
		});

		test('should prevent concurrent reloads with isReloading flag', async () => {
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockResolvedValue(
				mockSamlConfig as SamlPreferences,
			);

			// Start first reload without awaiting
			const firstReload = samlService.reload();
			// Start second reload immediately
			const secondReload = samlService.reload();

			await Promise.all([firstReload, secondReload]);

			// Should have called loadFromDbAndApplySamlPreferences only once due to isReloading flag
			expect(samlService.loadFromDbAndApplySamlPreferences).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith('SAML configuration reload already in progress');
		});

		test('should handle errors during reload gracefully', async () => {
			const error = new Error('Database connection failed');
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockRejectedValue(error);

			await samlService.reload();

			expect(logger.error).toHaveBeenCalledWith(
				'SAML configuration changed, failed to reload SAML configuration',
				{ error },
			);
			// Should reset isReloading flag even on error
			// Test by calling reload again - should not be blocked
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockResolvedValue(
				mockSamlConfig as SamlPreferences,
			);

			await samlService.reload();
			expect(samlService.loadFromDbAndApplySamlPreferences).toHaveBeenCalledTimes(2);
		});

		// The main that turned SAML login off emitted the event. This main only
		// follows the saved state.
		test('does not emit sso-login-disabled when it applies SAML login off from another main', async () => {
			const authenticationMethod = 'userManagement.authenticationMethod';
			const previousMethod = config.getEnv(authenticationMethod);
			config.set(authenticationMethod, 'saml');
			settingsRepository.findOne = vi.fn().mockResolvedValue({
				...mockConfigFromDB,
				value: JSON.stringify({ ...mockSamlConfig, loginEnabled: false }),
			});
			vi.mocked(ssoHelpers.reloadAuthenticationMethod).mockImplementation(async () => {
				config.set(authenticationMethod, 'email');
			});
			vi.spyOn(ssoHelpers, 'setCurrentAuthenticationMethod').mockResolvedValue();
			vi.spyOn(samlService, 'loadSamlify').mockResolvedValue(undefined);
			vi.spyOn(samlService, 'getIdentityProviderInstance').mockReturnValue(
				mock<IdentityProviderInstance>(),
			);

			try {
				await samlService.reload();

				expect(logger.error).not.toHaveBeenCalled();
				expect(config.getEnv(authenticationMethod)).toBe('email');
				expect(ssoHelpers.emitSsoLoginDisabled).not.toHaveBeenCalled();
			} finally {
				config.set(authenticationMethod, previousMethod);
			}
		});

		test('should update GlobalConfig with login status', async () => {
			vi.spyOn(samlService, 'loadFromDbAndApplySamlPreferences').mockResolvedValue(
				mockSamlConfig as SamlPreferences,
			);
			// Mock SAML as disabled
			vi.spyOn(ssoHelpers, 'isSamlLoginEnabled').mockReturnValue(false);

			await samlService.reload();

			expect(globalConfig.sso.saml.loginEnabled).toBe(false);
			expect(logger.debug).toHaveBeenCalledWith('SAML login is now disabled.');
		});
	});

	describe('loadFromDbAndApplySamlPreferences with broadcastReload parameter', () => {
		beforeEach(() => {
			// Mock required methods to avoid complex initialization
			vi.spyOn(samlService, 'loadSamlify').mockResolvedValue(undefined);
			vi.spyOn(samlService, 'getIdentityProviderInstance').mockReturnValue({} as any);
			vi.spyOn(samlService, 'saveSamlPreferencesToDb').mockResolvedValue(
				mockSamlConfig as SamlPreferences,
			);
			vi.spyOn(samlService as any, 'broadcastReloadSAMLConfigurationCommand').mockResolvedValue(
				undefined,
			);
			vi.spyOn(validator, 'validateMetadata').mockResolvedValue(true);
		});

		test('should broadcast reload by default', async () => {
			settingsRepository.findOne = vi.fn().mockResolvedValue(mockConfigFromDB);

			await samlService.loadFromDbAndApplySamlPreferences(true);

			expect((samlService as any).broadcastReloadSAMLConfigurationCommand).toHaveBeenCalledTimes(1);
		});

		test('should not broadcast reload when broadcastReload=false', async () => {
			settingsRepository.findOne = vi.fn().mockResolvedValue(mockConfigFromDB);

			await samlService.loadFromDbAndApplySamlPreferences(true, false);

			expect((samlService as any).broadcastReloadSAMLConfigurationCommand).not.toHaveBeenCalled();
		});
	});

	describe('reset', () => {
		test('disables saml login and deletes the saml `features.saml` key in the db', async () => {
			// ARRANGE
			vi.spyOn(samlHelpers, 'setSamlLoginEnabled');
			vi.mocked(settingsRepository.delete);

			// ACT
			await samlService.reset();

			// ASSERT
			expect(samlHelpers.setSamlLoginEnabled).toHaveBeenCalledTimes(1);
			expect(samlHelpers.setSamlLoginEnabled).toHaveBeenCalledWith(false);
			expect(settingsRepository.delete).toHaveBeenCalledTimes(1);
			expect(settingsRepository.delete).toHaveBeenCalledWith({ key: SAML_PREFERENCES_DB_KEY });
		});
	});

	describe('fetchMetadataFromUrl', () => {
		const validMetadataXml =
			'<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="https://saml.example.com/entityid" validUntil="2035-05-07T13:33:47.181Z">\n  <md:IDPSSODescriptor WantAuthnRequestsSigned="true" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">\n    <md:KeyDescriptor use="signing">\n      <ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">\n        <ds:X509Data>\n          <ds:X509Certificate>MIIC4jCCAcoCCQC33wnybT5QZDANBgkqhkiG9w0BAQsFADAyMQswCQYDVQQGEwJV\nSzEPMA0GA1UECgwGQm94eUhRMRIwEAYDVQQDDAlNb2NrIFNBTUwwIBcNMjIwMjI4\nMjE0NjM4WhgPMzAyMTA3MDEyMTQ2MzhaMDIxCzAJBgNVBAYTAlVLMQ8wDQYDVQQK\nDAZCb3h5SFExEjAQBgNVBAMMCU1vY2sgU0FNTDCCASIwDQYJKoZIhvcNAQEBBQAD\nggEPADCCAQoCggEBALGfYettMsct1T6tVUwTudNJH5Pnb9GGnkXi9Zw/e6x45DD0\nRuRONbFlJ2T4RjAE/uG+AjXxXQ8o2SZfb9+GgmCHuTJFNgHoZ1nFVXCmb/Hg8Hpd\n4vOAGXndixaReOiq3EH5XvpMjMkJ3+8+9VYMzMZOjkgQtAqO36eAFFfNKX7dTj3V\npwLkvz6/KFCq8OAwY+AUi4eZm5J57D31GzjHwfjH9WTeX0MyndmnNB1qV75qQR3b\n2/W5sGHRv+9AarggJkF+ptUkXoLtVA51wcfYm6hILptpde5FQC8RWY1YrswBWAEZ\nNfyrR4JeSweElNHg4NVOs4TwGjOPwWGqzTfgTlECAwEAATANBgkqhkiG9w0BAQsF\nAAOCAQEAAYRlYflSXAWoZpFfwNiCQVE5d9zZ0DPzNdWhAybXcTyMf0z5mDf6FWBW\n5Gyoi9u3EMEDnzLcJNkwJAAc39Apa4I2/tml+Jy29dk8bTyX6m93ngmCgdLh5Za4\nkhuU3AM3L63g7VexCuO7kwkjh/+LqdcIXsVGO6XDfu2QOs1Xpe9zIzLpwm/RNYeX\nUjbSj5ce/jekpAw7qyVVL4xOyh8AtUW1ek3wIw1MJvEgEPt0d16oshWJpoS1OT8L\nr/22SvYEo3EmSGdTVGgk3x3s+A0qWAqTcyjr7Q4s/GKYRFfomGwz0TZ4Iw1ZN99M\nm0eo2USlSRTVl7QHRTuiuSThHpLKQQ==</ds:X509Certificate>\n        </ds:X509Data>\n      </ds:KeyInfo>\n    </md:KeyDescriptor>\n    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://mocksaml.com/api/saml/sso"/>\n    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="https://mocksaml.com/api/saml/sso"/>\n  </md:IDPSSODescriptor>\n</md:EntityDescriptor>';

		type SamlServicePrivate = { _samlPreferences: SamlPreferences };

		beforeEach(() => {
			vi.spyOn(samlService, 'loadSamlify').mockResolvedValue(undefined);
			vi.spyOn(samlService['validator'], 'validateMetadata').mockResolvedValue(true);
		});

		test('fetches metadata with SSRF protection disabled', async () => {
			const metadataUrl = 'https://saml.example.com/metadata';
			(samlService as unknown as SamlServicePrivate)._samlPreferences = {
				metadata: mockSamlConfig.metadata,
				metadataUrl,
				ignoreSSL: false,
			} as SamlPreferences;

			httpRequest.mockResolvedValue({ statusCode: 200, body: validMetadataXml });

			const result = await samlService.fetchMetadataFromUrl();

			expect(result).toBe(validMetadataXml);
			// The metadata URL is admin-configured, so SSRF protection is disabled.
			expect(outboundHttp.requests).toHaveBeenCalledWith({ useDefaultSsrfPolicy: 'unsafe' });
			expect(httpRequest).toHaveBeenCalledWith({
				url: metadataUrl,
				method: 'GET',
				skipSslCertificateValidation: false,
				returnFullResponse: true,
			});
		});

		test('skips SSL certificate validation when ignoreSSL is enabled', async () => {
			const metadataUrl = 'https://saml.example.com/metadata';
			(samlService as unknown as SamlServicePrivate)._samlPreferences = {
				metadata: mockSamlConfig.metadata,
				metadataUrl,
				ignoreSSL: true,
			} as SamlPreferences;

			httpRequest.mockResolvedValue({ statusCode: 200, body: validMetadataXml });

			const result = await samlService.fetchMetadataFromUrl();

			expect(result).toBe(validMetadataXml);
			expect(httpRequest).toHaveBeenCalledWith(
				expect.objectContaining({ skipSslCertificateValidation: true }),
			);
		});

		test('throws BadRequestError when no metadata URL is set', async () => {
			(samlService as unknown as SamlServicePrivate)._samlPreferences = {
				metadata: mockSamlConfig.metadata,
				metadataUrl: '',
			} as SamlPreferences;

			await expect(samlService.fetchMetadataFromUrl()).rejects.toThrowError(BadRequestError);
			expect(httpRequest).not.toHaveBeenCalled();
		});
	});

	describe('pending test configs', () => {
		test('storePendingTestConfig writes metadata to the cache under a random token with TTL', async () => {
			const metadata = '<EntityDescriptor/>';

			const token = await samlService.storePendingTestConfig(metadata);

			expect(token).toMatch(/^[0-9a-f]+$/);
			expect(cacheService.set).toHaveBeenCalledWith(
				`saml:pending-test-config:${token}`,
				metadata,
				10 * 60 * 1000,
			);
		});

		test('consumePendingTestConfig returns metadata from the cache and deletes it', async () => {
			const metadata = '<EntityDescriptor/>';
			cacheService.get.mockResolvedValueOnce(metadata);

			const result = await samlService.consumePendingTestConfig('abc123');

			expect(result).toBe(metadata);
			expect(cacheService.get).toHaveBeenCalledWith('saml:pending-test-config:abc123');
			expect(cacheService.delete).toHaveBeenCalledWith('saml:pending-test-config:abc123');
		});

		test('consumePendingTestConfig returns undefined for unknown tokens and does not delete', async () => {
			cacheService.get.mockResolvedValueOnce(undefined);

			const result = await samlService.consumePendingTestConfig('unknown-token');

			expect(result).toBeUndefined();
			expect(cacheService.delete).not.toHaveBeenCalled();
		});
	});

	describe('getAttributesFromLoginResponse with metadataOverride', () => {
		test('uses a temporary IdP built from the provided metadata instead of the stored one', async () => {
			const overrideMetadata = '<EntityDescriptor override/>';
			const overrideIdp = { id: 'override-idp' };
			const getStoredIdp = vi
				.spyOn(samlService, 'getIdentityProviderInstance')
				.mockReturnValue(mock<IdentityProviderInstance>());
			const createFromMetadata = vi
				.spyOn(responseVerifier, 'identityProviderFrom')
				.mockResolvedValue(overrideIdp as unknown as IdentityProviderInstance);

			const serviceProviderInstance = mock<ServiceProviderInstance>();
			serviceProviderInstance.parseLoginResponse.mockResolvedValue({
				samlContent: '',
				extract: {},
			});
			vi.spyOn(samlService, 'getServiceProviderInstance').mockReturnValue(serviceProviderInstance);

			vi.spyOn(samlHelpers, 'getMappedSamlAttributesFromFlowResult').mockReturnValue({
				attributes: {
					email: 'test@test.com',
					firstName: 'test',
					lastName: 'test',
					userPrincipalName: 'test',
				},
				missingAttributes: [],
				rawAttributes: {},
			});

			const req = { body: {} } as express.Request;
			await samlService.getAttributesFromLoginResponse(req, 'post', overrideMetadata);

			expect(createFromMetadata).toHaveBeenCalledWith(overrideMetadata);
			expect(getStoredIdp).not.toHaveBeenCalled();
			expect(serviceProviderInstance.parseLoginResponse).toHaveBeenCalledWith(overrideIdp, 'post', {
				body: req.body,
				query: req.query,
			});
		});
	});

	describe('getAttributesFromLoginResponse with the settings of a trusted source', () => {
		const req = { body: {}, query: {} } as express.Request;
		let createFromMetadata: MockInstance;
		let serviceProviderInstance: MockProxy<ServiceProviderInstance>;
		let mapAttributes: MockInstance;

		beforeEach(() => {
			// The identity provider is its metadata, so an assertion can tell two of them apart.
			createFromMetadata = vi
				.spyOn(responseVerifier, 'identityProviderFrom')
				.mockImplementation(
					async (metadata) => ({ metadata }) as unknown as IdentityProviderInstance,
				);
			serviceProviderInstance = mock<ServiceProviderInstance>();
			serviceProviderInstance.parseLoginResponse.mockResolvedValue({
				samlContent: '',
				extract: {},
			});
			vi.spyOn(samlService, 'getServiceProviderInstance').mockReturnValue(serviceProviderInstance);
			mapAttributes = vi
				.spyOn(samlHelpers, 'getMappedSamlAttributesFromFlowResult')
				.mockReturnValue({
					attributes: {
						email: 'test@test.com',
						firstName: 'test',
						lastName: 'test',
						userPrincipalName: 'test',
					},
					missingAttributes: [],
					rawAttributes: {},
				});
		});

		test('checks the response with the identity provider and the mapping of the source', async () => {
			const getStoredIdp = vi.spyOn(samlService, 'getIdentityProviderInstance');

			await samlService.getAttributesFromLoginResponse(req, 'post', undefined, sourceSettings);

			expect(getStoredIdp).not.toHaveBeenCalled();
			expect(serviceProviderInstance.parseLoginResponse).toHaveBeenCalledWith(
				{ metadata: '<md:EntityDescriptor entityID="https://idp.example.com"/>' },
				'post',
				{ body: {}, query: {} },
			);
			expect(mapAttributes.mock.calls[0][1]).toEqual({
				email: 'mail',
				firstName: 'givenName',
				lastName: 'sn',
				userPrincipalName: 'upn',
			});
		});

		test('builds the identity provider of the source again only when its metadata changes', async () => {
			const rotated = { ...sourceSettings, metadata: '<EntityDescriptor rotated/>' };

			await samlService.getAttributesFromLoginResponse(req, 'post', undefined, sourceSettings);
			await samlService.getAttributesFromLoginResponse(req, 'post', undefined, sourceSettings);
			await samlService.getAttributesFromLoginResponse(req, 'post', undefined, rotated);

			expect(createFromMetadata.mock.calls).toEqual([
				['<md:EntityDescriptor entityID="https://idp.example.com"/>'],
				['<EntityDescriptor rotated/>'],
			]);
			expect(serviceProviderInstance.parseLoginResponse).toHaveBeenLastCalledWith(
				{ metadata: '<EntityDescriptor rotated/>' },
				'post',
				{ body: {}, query: {} },
			);
		});

		test('refuses the response when the source has no metadata', async () => {
			Container.set(UrlService, urlService);

			await expect(
				samlService.getAttributesFromLoginResponse(req, 'post', undefined, {
					...sourceSettings,
					metadata: undefined,
				}),
			).rejects.toThrow('Invalid SAML metadata: the trusted source has no metadata');

			expect(serviceProviderInstance.parseLoginResponse).not.toHaveBeenCalled();
		});

		test('refuses the response when the source has no attribute mapping', async () => {
			// The settings of this instance have a mapping. The login must not use it.
			await expect(
				samlService.getAttributesFromLoginResponse(req, 'post', undefined, {
					...sourceSettings,
					mapping: undefined,
				}),
			).rejects.toThrow('Error fetching SAML Attributes, no Attribute mapping set');

			expect(serviceProviderInstance.parseLoginResponse).not.toHaveBeenCalled();
		});
	});
});
