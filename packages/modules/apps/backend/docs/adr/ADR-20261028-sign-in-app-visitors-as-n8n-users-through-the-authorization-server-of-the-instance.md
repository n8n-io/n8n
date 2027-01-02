# Sign in app visitors as n8n users through the authorization server of the instance

Date: 2026-10-28

Status: Active

Decision Owner: Nodes

Source: https://linear.app/n8n/issue/BLOX-6156

## Context

An app runs on its own host, not on the editor origin. The editor session cookie does not reach
that host, and it must not: app code would then act as the visitor in the full n8n API. A bound
workflow can use end-user credentials, and these resolve only for an identity that n8n can verify.
Access checks on an app need a user with project roles. n8n already has an OAuth 2 authorization
server. Form and chat triggers use it to sign in n8n users, with their callback URL as a virtual
client that needs no client registration.

## Decision

A visitor of an app is an n8n user. The app host signs the visitor in with the authorization code
flow of the authorization server of the instance, with PKCE. Each app host is a first-party
protected resource. Its callback URL is the resource, the audience, the only redirect URI and the
virtual client ID. The session cookie on the app host holds the n8n access token. A token is valid
only on the host that it was issued for.

The main reason is that n8n verifies the visitor in the same way as for its other sign-ins. Access
checks and end-user credentials then work in apps without a new authentication system.

## Alternatives Considered

1. **Share the editor session cookie on a common parent domain.** We rejected it because the
   browser would then send the n8n session of the visitor with each request from app code to n8n.
   It would also send the session to every app host.
2. **Separate accounts for app visitors.** We rejected it because n8n would need a second user
   store with its own passwords and recovery. Project roles and end-user credentials work only with
   n8n users.
3. **A session token that the apps module signs itself.** We rejected it because n8n cannot verify
   such a token as a trusted identity, so end-user credentials would not resolve. The module would
   also need its own expiry and revocation.

## Consequences

1. Each visitor needs an n8n account. Who can open an app is a separate decision.
2. The first sign-in to a published app shows a consent screen with the name of the app.
3. Workflow runs from an app get the visitor identity as a sealed identity, so end-user credentials
   resolve for the visitor.
4. When n8n deletes an app or its project, it revokes the virtual clients of the app and their
   tokens. Project deletion removes apps by a database cascade, which runs no app code, so a hook
   before the project deletion does this.
5. The preview host first used its own signed session token, and end-user credentials did not
   resolve in the preview. The preview now uses the same flow as a published app, without the
   consent screen, because the editor user is signed in to n8n already.

## Links

RFC: -

Documentation: https://github.com/n8n-io/n8n/pull/42112, https://github.com/n8n-io/n8n/pull/44558

Related ADRs: ADR-20261028-serve-apps-on-a-separate-parent-domain-with-one-subdomain-for-each-app, ADR-20261130-give-access-to-an-app-only-to-users-with-app-scopes-in-its-project
