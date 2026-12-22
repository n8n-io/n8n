# Give access to an app only to users with app scopes in its project

Date: 2026-11-30

Status: Active

Decision Owner: Nodes

Source: https://linear.app/n8n/issue/BLOX-6831

## Context

An app belongs to one project. At first, each app had a visibility: `public` for anyone without
sign-in, `instance` for all n8n users, or `project` for the members of its project. An app acts as
its project through its bindings. A visitor of a public app would then use project resources
without an identity. A visitor of an instance app would use project resources that the visitor
cannot open in n8n. The permission model of n8n gives access to the resources of a project through
scopes. A role in the project or a global role gives these scopes. n8n removed `public` when apps
got bindings, and this record removes `instance`.

## Decision

Only a user with the `app:read` scope in the app project can open the app. A role in the project
or a global role can give this scope. The instance owner and admin roles have it in every
project, so these users can open each app without a role in its project. To open a preview, a
user needs `app:update` in the same way, because a preview runs unpublished code with the
identity of the viewer. An app has no visibility setting.

n8n checks the scope at sign-in and again on later requests. A workflow run checks it again when it
resolves credentials.

The main reason is that the scopes of a user are the one way to get access to resources in n8n.
An app must not give access around them.

## Alternatives Considered

1. **Public apps, for anyone with the link and without sign-in.** We rejected it because an
   anonymous visitor would read and change project data and run workflows through the bindings.
   n8n would have no identity for access checks, limits or end-user credentials, and enterprise
   users would have security and privacy problems.
2. **Instance apps, for all n8n users.** We rejected it because these apps go around the project
   permission model. A user without access to a project would use its resources through the app.

## Consequences

1. To share an app, a user adds people to its project. Each role with `app:read` can open the app,
   also the project viewer role. A custom project role with only the app scopes gives access to the
   apps of a project without other access to the project.
2. The visibility change cannot be undone. The migrations changed all `public` and `instance` apps
   to `project` and removed the column. A new visibility needs a schema change and a new access
   grant for visitors, because the grant holds project scopes.
3. A change of project role reaches an open app session within 30 seconds, because each main
   process keeps the result of the access check for that time.
4. When n8n deletes a project, it deletes its apps and revokes the sessions of their visitors.

## Links

RFC: -

Documentation: https://github.com/n8n-io/n8n/pull/42564, https://github.com/n8n-io/n8n/pull/44977

Related ADRs: ADR-20261028-sign-in-app-visitors-as-n8n-users-through-the-authorization-server-of-the-instance, ADR-20261102-let-an-app-act-as-its-project-only-through-the-bindings-of-its-version
