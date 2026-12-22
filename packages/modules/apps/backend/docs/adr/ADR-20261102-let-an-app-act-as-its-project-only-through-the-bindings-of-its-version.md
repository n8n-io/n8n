# Let an app act as its project only through the bindings of its version

Date: 2026-11-02

Status: Active

Decision Owner: Nodes

Source: https://linear.app/n8n/issue/BLOX-6161

## Context

An app is static browser code on its own host. To be useful, it must read and write data tables,
run workflows and chat with agents. The app code is untrusted, and it must not reach resources that
its builder did not select. Many visitors of an app have no access to the resources behind it: a
visitor needs the app, not the workflow that the app runs.

## Decision

An app version holds a list of bindings. A binding gives one workflow, data table or agent of the
app project a key and permissions, for example the key `tasks` for a data table with `read` and
`insert`. The bindings of the served version are the only authority of an app. A request names a
binding key, never a resource ID, and n8n refuses an operation that the binding does not permit.

A call from an app acts as the app project, not with the rights of the visitor. n8n checks the user
who saves a binding instead: that user must be able to use the resource, and the resource must be
in the app project. Bindings belong to a version, like the source. A change saves a new version and
reaches the live app only when a user publishes that version.

The main reason is that a binding is a grant from a project member. Visitors can use an app without
access to each resource, and the app code cannot reach other resources.

## Alternatives Considered

1. **Calls with the rights of the visitor.** We rejected it because most visitors have no access to
   the resources behind an app, so the bindings would be useless for them.
2. **App code that names resource IDs, with a check on each request.** We rejected it because
   untrusted code could then try each resource of the project. The authority of the app would
   depend on what its code sends.
3. **Bindings in their own table, with foreign keys to the resources.** We rejected it because a
   change would reach the live app at once, before a publish. A rollback to an older version would
   also not restore the bindings of that version.

## Consequences

1. A visitor can do through an app what its bindings permit, also when the project role of the
   visitor does not permit it. For example, a project viewer can run a bound workflow.
2. n8n checks the user who saves a binding only at that time. A binding stays valid when that user
   later loses access to the resource. A restore of an older version checks the bindings again.
3. When a resource is deleted or moves to another project, its binding stays. n8n shows the
   binding as missing, and calls to it fail.
4. A bound workflow or agent must be published. A bound workflow runs as the app project, and its
   end-user credentials resolve for the visitor. Its setting for which workflows can call it
   applies to the app project.
5. A binding change creates a new version, which a user must publish. A publish of the app can also
   publish its bound workflows and agents when the user can publish them.
6. The cli implements the binding ports, so each adapter must check that the resource belongs to
   the app project.
7. n8n generates TypeScript types from the bindings, so the app SDK knows the keys, the inputs and
   the rows.

## Links

RFC: -

Documentation: https://github.com/n8n-io/n8n/pull/42564

Related ADRs: ADR-20261028-sign-in-app-visitors-as-n8n-users-through-the-authorization-server-of-the-instance, ADR-20261130-give-access-to-an-app-only-to-users-with-app-scopes-in-its-project
