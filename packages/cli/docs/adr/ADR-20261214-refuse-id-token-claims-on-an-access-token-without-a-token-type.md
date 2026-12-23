# Refuse ID token claims on an access token without a token type

Date: 2026-12-14

Status: Active

Decision Owner: Identity & Access

Source: https://linear.app/n8n/issue/IAM-2108

## Context

A trusted source accepts a JWT as an access token only when its `typ` header is in the allowed
token types of the source. The default is the access token types of RFC 9068. This check keeps
another JWT of the same issuer, such as an ID token, out.

Some authorization servers issue access tokens that have no `typ` header. An admin cannot change
this on the server. Such a server cannot be a trusted source.

The audience check does not replace the `typ` check. Some servers put the client ID in the `aud`
claim of the access token and of the ID token. Both tokens then pass the audience check.

n8n can link a token to a user by email, and it can create a user for a token. An ID token carries
the claims that both steps read.

## Decision

A trusted source refuses a token that has no `typ` header, unless the admin sets
`missingTokenType` to `accept-unless-id-token` for that source.

With this value, the source accepts a token that has no `typ` header. It refuses the token when
the token carries one of these claims: `nonce`, `at_hash`, `c_hash`, `s_hash`, `events`. OpenID
Connect defines the first four for an ID token. A logout token carries `events`. An access token
needs none of them. The check refuses on the presence of a claim, with any value. Thus it also
refuses an access token that carries one of the claims.

Only the explicit value accepts. A source that has no value, or a value that n8n does not know,
refuses the token.

A `typ` header that is present must be in the allowed token types of the source. The setting does
not change this. A present `typ` gets no claim check.

The value names the check that comes with it. A stricter check is a new value, and stored values
keep their meaning.

## Alternatives Considered

**The audience check only.** We rejected it because a server can use one audience for access
tokens and ID tokens. An ID token would then pass each check that is left.

**A required client ID claim.** RFC 9068 requires `client_id` in an access token, and an ID token
does not carry it. This check would prove an access token. We rejected it for now because the name
of the claim differs between servers, and a token of a person does not carry the claim at each
server. The check would refuse valid tokens of the servers that need the setting.

**The claim check for each token that is not typed `at+jwt`.** A source can allow other types,
such as `JWT`. The check would also protect such a source. We rejected it because it would change
sources that exist. Some servers put `nonce` in access tokens that are typed `JWT`. Such a source
would refuse valid tokens after an upgrade, and no setting would fix it.

**No email linking and no user creation for a source that accepts such tokens.** A token that
passes the claim check in error could then reach only a user that is bound to its subject. We
rejected it because the setting would not work for persons.

**A boolean setting.** We rejected it because the value could not name the check. A later check
would change the meaning of a stored `true`.

## Consequences

- A server that omits the `typ` header can be a trusted source on each surface.
- A source that exists does not change. The default refuses.
- The built-in source of n8n refuses such tokens. n8n sets the header on its own tokens.

The claim check is a heuristic. An ID token from a login that sent no `nonce` parameter can carry
none of the five claims. Such a token passes when the source accepts its audience. It can then
reach a user through email linking or user creation. We accept this downside. The admin must
configure an audience that only n8n accepts when the server supports it. The documentation of the
setting must say this.

A server that omits the `typ` header and puts one of the five claims in its access tokens cannot
use the setting. The source refuses these access tokens.

A source that allows the type `JWT` gets no claim check. An ID token that is typed `JWT` passes
there as before.

The setting does not help for a server whose access tokens have no `aud` claim. The audience check
refuses these tokens. Only an ID token of such a server can pass the audience check, so the admin
must not use the setting for it.

n8n writes the reason for a refusal to its log. The caller gets no reason. The audit event for a
change of a source does not show the setting.

## Links

RFC: -

Documentation: -

Related ADRs: -
