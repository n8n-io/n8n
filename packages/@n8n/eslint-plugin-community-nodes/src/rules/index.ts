import type { AnyRuleModule } from '@typescript-eslint/utils/ts-eslint';

import { AiNodePackageJsonRule } from './ai-node-package-json.js';
import { ClassNameMatchesFilenameRule } from './class-name-matches-filename.js';
import { CodexAllowedFieldsRule } from './codex-allowed-fields.js';
import { CodexNodeNameRule } from './codex-node-name.js';
import { CodexNodeVersionMatchRule } from './codex-node-version-match.js';
import { CredClassFieldIconMissingRule } from './cred-class-field-icon-missing.js';
import { CredClassOAuth2NamingRule } from './cred-class-oauth2-naming.js';
import { CredentialDocumentationUrlRule } from './credential-documentation-url.js';
import { CredentialPasswordFieldRule } from './credential-password-field.js';
import { CredentialTestRequiredRule } from './credential-test-required.js';
import { CredentialUnnecessaryPasswordRule } from './credential-unnecessary-password.js';
import { HintMaxLengthRule } from './hint-max-length.js';
import { IconContrastRule } from './icon-contrast.js';
import { IconPreferThemedVariantsRule } from './icon-prefer-themed-variants.js';
import { IconValidationRule } from './icon-validation.js';
import { MissingPairedItemRule } from './missing-paired-item.js';
import { N8nObjectValidationRule } from './n8n-object-validation.js';
import { NoBuilderHintLeakageRule } from './no-builder-hint-leakage.js';
import { NoCredentialReuseRule } from './no-credential-reuse.js';
import { NoDangerousFunctionsRule } from './no-dangerous-functions.js';
import { NoDeadFilesRule } from './no-dead-files.js';
import { NoDeprecatedWorkflowFunctionsRule } from './no-deprecated-workflow-functions.js';
import { NoEmojiInOptionsRule } from './no-emoji-in-options.js';
import { NoForbiddenLifecycleScriptsRule } from './no-forbidden-lifecycle-scripts.js';
import { NoHardcodedSecretsRule } from './no-hardcoded-secrets.js';
import { NoHttpRequestWithManualAuthRule } from './no-http-request-with-manual-auth.js';
import { NoMcpProtocolClientRule } from './no-mcp-protocol-client.js';
import { NoOverridesFieldRule } from './no-overrides-field.js';
import { NoRestrictedGlobalsRule } from './no-restricted-globals.js';
import { NoRestrictedImportsRule } from './no-restricted-imports.js';
import { NoRuntimeDependenciesRule } from './no-runtime-dependencies.js';
import { NoSilentErrorSwallowingRule } from './no-silent-error-swallowing.js';
import { NoTemplatePlaceholdersRule } from './no-template-placeholders.js';
import { NoUnsafeConnectionTypeCastRule } from './no-unsafe-connection-type-cast.js';
import { NodeCliVersionRule } from './node-cli-version.js';
import { NodeClassDescriptionIconMissingRule } from './node-class-description-icon-missing.js';
import { NodeConnectionTypeLiteralRule } from './node-connection-type-literal.js';
import { NodeRegistrationCompleteRule } from './node-registration-complete.js';
import { NodeUsableAsToolRule } from './node-usable-as-tool.js';
import { OpenEndedNodeFieldsRule } from './open-ended-node-fields.js';
import { OperationNameRepeatsResourceRule } from './operation-name-repeats-resource.js';
import { OperationStandardActionRule } from './operation-standard-action.js';
import { PackageNameConventionRule } from './package-name-convention.js';
import { RequireFilesArrayRule } from './require-files-array.js';
import { RequireHomepageRule } from './require-homepage.js';
import { RequireNodeApiErrorRule } from './require-node-api-error.js';
import { RequireNodeDescriptionFieldsRule } from './require-node-description-fields.js';
import { RequireVersionRule } from './require-version.js';
import { ResourceOperationPatternRule } from './resource-operation-pattern.js';
import { SingleCredentialPerNodeRule } from './single-credential-per-node.js';
import { SingleRegularNodeRule } from './single-regular-node.js';
import { TriggerNodeConventionsRule } from './trigger-node-conventions.js';
import { ValidAuthorRule } from './valid-author.js';
import { ValidCredentialReferencesRule } from './valid-credential-references.js';
import { ValidDescriptionRule } from './valid-description.js';
import { ValidNodeCategoriesRule } from './valid-node-categories.js';
import { ValidPeerDependenciesRule } from './valid-peer-dependencies.js';
import { WebhookLifecycleCompleteRule } from './webhook-lifecycle-complete.js';

export const rules = {
	'ai-node-package-json': AiNodePackageJsonRule,
	'class-name-matches-filename': ClassNameMatchesFilenameRule,
	'codex-allowed-fields': CodexAllowedFieldsRule,
	'codex-node-name': CodexNodeNameRule,
	'codex-node-version-match': CodexNodeVersionMatchRule,
	'no-restricted-globals': NoRestrictedGlobalsRule,
	'no-restricted-imports': NoRestrictedImportsRule,
	'credential-password-field': CredentialPasswordFieldRule,
	'no-deprecated-workflow-functions': NoDeprecatedWorkflowFunctionsRule,
	'no-emoji-in-options': NoEmojiInOptionsRule,
	'hint-max-length': HintMaxLengthRule,
	'node-usable-as-tool': NodeUsableAsToolRule,
	'open-ended-node-fields': OpenEndedNodeFieldsRule,
	'package-name-convention': PackageNameConventionRule,
	'credential-test-required': CredentialTestRequiredRule,
	'credential-unnecessary-password': CredentialUnnecessaryPasswordRule,
	'no-credential-reuse': NoCredentialReuseRule,
	'no-dangerous-functions': NoDangerousFunctionsRule,
	'no-dead-files': NoDeadFilesRule,
	'no-forbidden-lifecycle-scripts': NoForbiddenLifecycleScriptsRule,
	'no-hardcoded-secrets': NoHardcodedSecretsRule,
	'no-http-request-with-manual-auth': NoHttpRequestWithManualAuthRule,
	'no-mcp-protocol-client': NoMcpProtocolClientRule,
	'no-overrides-field': NoOverridesFieldRule,
	'no-runtime-dependencies': NoRuntimeDependenciesRule,
	'no-silent-error-swallowing': NoSilentErrorSwallowingRule,
	'no-template-placeholders': NoTemplatePlaceholdersRule,
	'no-unsafe-connection-type-cast': NoUnsafeConnectionTypeCastRule,
	'icon-validation': IconValidationRule,
	'icon-prefer-themed-variants': IconPreferThemedVariantsRule,
	'icon-contrast': IconContrastRule,
	'resource-operation-pattern': ResourceOperationPatternRule,
	'single-credential-per-node': SingleCredentialPerNodeRule,
	'single-regular-node': SingleRegularNodeRule,
	'trigger-node-conventions': TriggerNodeConventionsRule,
	'credential-documentation-url': CredentialDocumentationUrlRule,
	'node-cli-version': NodeCliVersionRule,
	'node-class-description-icon-missing': NodeClassDescriptionIconMissingRule,
	'cred-class-field-icon-missing': CredClassFieldIconMissingRule,
	'cred-class-oauth2-naming': CredClassOAuth2NamingRule,
	'node-connection-type-literal': NodeConnectionTypeLiteralRule,
	'node-registration-complete': NodeRegistrationCompleteRule,
	'missing-paired-item': MissingPairedItemRule,
	'no-builder-hint-leakage': NoBuilderHintLeakageRule,
	'n8n-object-validation': N8nObjectValidationRule,
	'require-files-array': RequireFilesArrayRule,
	'require-homepage': RequireHomepageRule,
	'require-node-api-error': RequireNodeApiErrorRule,
	'require-node-description-fields': RequireNodeDescriptionFieldsRule,
	'require-version': RequireVersionRule,
	'valid-author': ValidAuthorRule,
	'valid-credential-references': ValidCredentialReferencesRule,
	'valid-description': ValidDescriptionRule,
	'valid-node-categories': ValidNodeCategoriesRule,
	'valid-peer-dependencies': ValidPeerDependenciesRule,
	'webhook-lifecycle-complete': WebhookLifecycleCompleteRule,
	'operation-name-repeats-resource': OperationNameRepeatsResourceRule,
	'operation-standard-action': OperationStandardActionRule,
} satisfies Record<string, AnyRuleModule>;
