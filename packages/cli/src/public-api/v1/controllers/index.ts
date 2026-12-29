/**
 * Side-effect imports for all `@PublicApiController` classes so their
 * decorator metadata is registered before PublicApiControllerRegistry /
 * scope-parity / discover run.
 */
import './audit.public.controller';
import './agents.public.controller';
import './ai-preferences.public.controller';
import './assistant-credits.public.controller';
import './assistant-insights.public.controller';
import './assistant-settings.public.controller';
import './community-packages.public.controller';
import './credential-type-policies.public.controller';
import './credentials.public.controller';
import './custom-fields.public.controller';
import './data-tables.public.controller';
import './discover.public.controller';
import './evaluations.public.controller';
import './execution-limit-policies.public.controller';
import './execution-limits.public.controller';
import './executions.public.controller';
import './folders.public.controller';
import './insights.public.controller';
import './ldap.public.controller';
import './log-streaming.public.controller';
import './n8n-packages.public.controller';
import './node-type-policies.public.controller';
import './otel.public.controller';
import './projects.public.controller';
import './promotions.public.controller';
import './rate-limits.public.controller';
import './role-mapping-rules.public.controller';
import './roles.public.controller';
import './security-policy.public.controller';
import './skills.public.controller';
import './sso-oidc.public.controller';
import './source-control.public.controller';
import './sso-saml.public.controller';
import './tags.public.controller';
import './users.public.controller';
import './variables.public.controller';
import './workflows.public.controller';
