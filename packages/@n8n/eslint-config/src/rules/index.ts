import { NoJsonParseJsonStringifyRule } from './no-json-parse-json-stringify.js';
import { NoUncaughtJsonParseRule } from './no-uncaught-json-parse.js';
import { NoUnneededBackticksRule } from './no-unneeded-backticks.js';
import { NoUnusedParamInCatchClauseRule } from './no-unused-param-catch-clause.js';
import { NoUselessCatchThrowRule } from './no-useless-catch-throw.js';
import { NoSkippedTestsRule } from './no-skipped-tests.js';
import { NoInterpolationInRegularStringRule } from './no-interpolation-in-regular-string.js';
import { NoDynamicImportTemplateRule } from './no-dynamic-import-template.js';
import { NoGuardrailDisableRule } from './no-guardrail-disable.js';
import { NoTypeUnsafeEventEmitterRule } from './no-type-unsafe-event-emitter.js';
import { NoUntypedConfigClassFieldRule } from './no-untyped-config-class-field.js';
import { NoTopLevelRelativeImportsInBackendModuleRule } from './no-top-level-relative-imports-in-backend-module.js';
import { NoConstructorInBackendModuleRule } from './no-constructor-in-backend-module.js';
import type { AnyRuleModule } from '@typescript-eslint/utils/ts-eslint';
import { NoArgumentSpreadRule } from './no-argument-spread.js';
import { NoInternalPackageImportRule } from './no-internal-package-import.js';
import { NoTypeOnlyImportInDiRule } from './no-type-only-import-in-di.js';
import { NoErrorInstanceInToThrowRule } from './no-error-instance-in-to-throw.js';
import { NoAwsCredentialDiscoveryImportsRule } from './no-aws-credential-discovery-imports.js';
import { NoUncentralizedHttpRule } from './no-uncentralized-http.js';
import { NoApplicationErrorRule } from './no-application-error.js';
import { NoBaseErrorImportFromWorkflowRule } from './no-base-error-import-from-workflow.js';
import { NoDynamicRegExpRule } from './no-dynamic-regexp.js';
import { ProjectOwnedEntityTransferRule } from './project-owned-entity-transfer.js';
import { NoRestrictedSleepDefinitionRule } from './no-restricted-sleep-definition.js';
import { NoRestrictedSleepImportRule } from './no-restricted-sleep-import.js';
import { NoRepositoryInPublicApiHandlerRule } from './no-repository-in-public-api-handler.js';
import { NoUnsealedWorkflowEntityWriteRule } from './no-unsealed-workflow-entity-write.js';
import { NoUnsealedCredentialsEntityWriteRule } from './no-unsealed-credentials-entity-write.js';
import { NoUnsealedExecutionEntityWriteRule } from './no-unsealed-execution-entity-write.js';
import { RequireEscapedQueryValuesRule } from './require-escaped-query-values.js';
import { RequireEncodedPathSegmentsRule } from './require-encoded-path-segments.js';
import { RequireDisableReasonRule } from './require-disable-reason.js';
import { RequireRequestTargetRule } from './require-request-target.js';
import { NoOnLeaderTakeoverRule } from './no-on-leader-takeover.js';
import { NoEncryptionGuardrailDisableRule } from './no-encryption-guardrail-disable.js';
import { NoRawEnumRule } from './no-raw-enum.js';
import { NoStaticRuntimeImportRule } from './no-static-runtime-import.js';
import { RequireMacroVariableNameRule } from './require-macro-variable-name.js';
import { NoEagerImportInFrontendModuleDescriptorRule } from './no-eager-import-in-frontend-module-descriptor.js';

export const rules = {
	'no-uncaught-json-parse': NoUncaughtJsonParseRule,
	'no-json-parse-json-stringify': NoJsonParseJsonStringifyRule,
	'no-unneeded-backticks': NoUnneededBackticksRule,
	'no-unused-param-in-catch-clause': NoUnusedParamInCatchClauseRule,
	'no-useless-catch-throw': NoUselessCatchThrowRule,
	'no-skipped-tests': NoSkippedTestsRule,
	'no-interpolation-in-regular-string': NoInterpolationInRegularStringRule,
	'no-dynamic-import-template': NoDynamicImportTemplateRule,
	'no-guardrail-disable': NoGuardrailDisableRule,
	'no-type-unsafe-event-emitter': NoTypeUnsafeEventEmitterRule,
	'no-untyped-config-class-field': NoUntypedConfigClassFieldRule,
	'no-top-level-relative-imports-in-backend-module': NoTopLevelRelativeImportsInBackendModuleRule,
	'no-constructor-in-backend-module': NoConstructorInBackendModuleRule,
	'no-argument-spread': NoArgumentSpreadRule,
	'no-internal-package-import': NoInternalPackageImportRule,
	'no-type-only-import-in-di': NoTypeOnlyImportInDiRule,
	'no-error-instance-in-to-throw': NoErrorInstanceInToThrowRule,
	'no-aws-credential-discovery-imports': NoAwsCredentialDiscoveryImportsRule,
	'no-uncentralized-http': NoUncentralizedHttpRule,
	'no-application-error': NoApplicationErrorRule,
	'no-base-error-import-from-workflow': NoBaseErrorImportFromWorkflowRule,
	'no-dynamic-regexp': NoDynamicRegExpRule,
	'project-owned-entity-transfer': ProjectOwnedEntityTransferRule,
	'no-restricted-sleep-definition': NoRestrictedSleepDefinitionRule,
	'no-restricted-sleep-import': NoRestrictedSleepImportRule,
	'no-repository-in-public-api-handler': NoRepositoryInPublicApiHandlerRule,
	'no-unsealed-workflow-entity-write': NoUnsealedWorkflowEntityWriteRule,
	'no-unsealed-credentials-entity-write': NoUnsealedCredentialsEntityWriteRule,
	'no-unsealed-execution-entity-write': NoUnsealedExecutionEntityWriteRule,
	'require-escaped-query-values': RequireEscapedQueryValuesRule,
	'require-encoded-path-segments': RequireEncodedPathSegmentsRule,
	'require-disable-reason': RequireDisableReasonRule,
	'require-request-target': RequireRequestTargetRule,
	'no-on-leader-takeover': NoOnLeaderTakeoverRule,
	'no-encryption-guardrail-disable': NoEncryptionGuardrailDisableRule,
	'no-raw-enum': NoRawEnumRule,
	'no-static-runtime-import': NoStaticRuntimeImportRule,
	'require-macro-variable-name': RequireMacroVariableNameRule,
	'no-eager-import-in-frontend-module-descriptor': NoEagerImportInFrontendModuleDescriptorRule,
} satisfies Record<string, AnyRuleModule>;
