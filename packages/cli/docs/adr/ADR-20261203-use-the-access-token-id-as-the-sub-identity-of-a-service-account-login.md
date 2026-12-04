# Use the access token id as the sub-identity of a service account login

Date: 2026-12-03

Status: Active

Decision Owner: Identity & Access

Source: https://linear.app/n8n/issue/IAM-2025

## Context

The security context of a request has a field for the sub-identity. Audit events report this field
as the login id. The login id lets a reader tell two logins of one service account apart. The two
logins can use the same credential. Nothing sets this field.

A service account logs in at the n8n OAuth server with the client-credentials grant. This grant
has no standard way to continue a login. RFC 6749 section 4.4.3 advises against a refresh token
for it. An access token is valid for one surface only.

An agent run can continue after its token expires. It can also call a second surface. Such a run
needs more than one token. We must decide if these tokens share one identity.

## Decision

We use the id of the access token as the sub-identity of a service account login. The `jti` claim
carries this id. Each token request is one login. A login lives as long as its access token.

The OAuth server issues no refresh token for the client-credentials grant. It keeps no session
record for this grant. When a token expires, the client logs in again. The new login gets a new
sub-identity. A client that calls two surfaces logs in two times.

The sub-identity has one purpose: it tells logins apart in audit. The token id already does that.
Thus we need no new claim and no new record. We also obey the OAuth recommendations.

A trusted source names the claim that carries the sub-identity in its claim mapping. Thus the code
above the trusted source does not depend on a claim name. The n8n OAuth server maps `jti`. The
trusted source of an external authorization server maps the claim that server uses, as it does for
the other identity claims. A server that follows RFC 9068 sends `jti`, because the RFC makes it
mandatory.

Only a service account gets a sub-identity. A token of a person has none. The sub-identity carries
no permission. An access check must not read it.

## Alternatives Considered

**A session that continues through a refresh token.** A login would open a session with a `sid`
claim. A refresh token would keep that session over several access tokens. We rejected it for two
reasons.

It would only help a client that implements the continuation. A standard client library logs in
again when its token expires. Such a client would get a new session for each token.

It would also deviate from RFC 6749 section 4.4.3. It would need a session record, a lifetime
limit, a cleanup task, and a refresh path. Disabling a service account would have to stop that path
too.

**A session token as a client assertion.** A first request with the credential would return a
session token. The client would send that token as its `client_assertion` to get an access token
for each surface. We rejected it because it would solve a different problem, which is credential
delegation. It would give a run a credential that differs from the credential of the account. The
session token would also be a bearer credential for every surface.

**A `sid` claim with the lifetime of one token.** We rejected it because it would repeat the token
id under a second name. OpenID Connect defines the `sid` claim for the session of an end user. An
external authorization server does not send it for a machine.

**A run id that the client sends with the token request.** The server would copy the id into each
token. We rejected it because the client would assert the id itself. Two runs could claim the same
id. The request parameter would also not be standard.

**No sub-identity.** Audit would show the account and the credential only. We rejected it because
two runs that use one credential at the same time would look the same.

## Consequences

- A standard OAuth client library works without code that is specific to n8n.
- Disabling a service account has no refresh path to stop.
- A token of a person keeps its refresh token from the authorization-code flow.

The security context carries the sub-identity and no credential. For a token from an external
authorization server, n8n does not know the credential. Thus the server that issued the token owns
the link from a sub-identity to a credential.

A sub-identity is unique only within the trusted source that issued it. A reader must pair it with
the trusted source to tell logins apart across sources.

The n8n OAuth server records the link in the login event. This event also names the client and the
surface. An audit reader goes from an action to the login event through the login id. For an
external token, the log of that server holds the link.

To stop the tokens of one credential, the OAuth server must know which credential opened each
token. Thus the record of an access token must name that credential. This needs no new table. For
an external authorization server, n8n cannot stop the tokens of one credential. It can stop the
account. After a token expires, the audit log is the only place that holds the link.

Two downsides remain.

One run can produce several sub-identities: one for each token and one for each surface. A reader
who wants to see one run as one unit must correlate them outside the identity layer. The execution
id is one way to do this. We accept this downside. A standard client logs in again for each token
with any design. Thus a longer-lived id would only cover the clients that implement it.

A client needs a credential of the account for each login. Thus a run cannot hold a credential
that is valid for that run only. We accept this downside for now. It is a question of credential
delegation. We will answer this question together with the identity of hosted agents.

A source can map another claim if a login must span more than one token. The code that reads the
security context does not change. This makes the decision reversible.

## Links

RFC: -

Documentation: https://app.notion.com/p/3e35b6e0c94f801dbfa9f111325b74f1

Related ADRs: -
