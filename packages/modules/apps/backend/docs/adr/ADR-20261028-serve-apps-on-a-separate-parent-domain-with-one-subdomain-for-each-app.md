# Serve apps on a separate parent domain with one subdomain for each app

Date: 2026-10-28

Status: Active

Decision Owner: Nodes

Source: https://linear.app/n8n/issue/BLOX-6156

## Context

An app is a static browser app. Its JavaScript is untrusted: the n8n Assistant or a user writes it,
and it can contain any npm package. The n8n editor uses a session cookie on the editor origin.
Script on that origin can send requests with this cookie and read the responses. Apps also keep the
sign-in session of a visitor in a cookie, and one app must not read or change the cookies of
another app. A browser keeps storage and script access apart for each origin. Cookies follow other
rules: a cookie belongs to one host, or to a domain and all its subdomains, and a host can set a
cookie for its parent domain.

## Decision

n8n serves each app on its own host, under a parent domain that `N8N_APPS_BASE_URL` sets. The
parent must not be an editor host or a webhook host, and it must not contain one. A published app
is on `<namespace>.<parent>`, and its preview is on `<namespace>--preview.<parent>`. On n8n Cloud,
the host also contains the instance name, for example `<namespace>--<instance>.<parent>`. All parts
are in one DNS label, so one wildcard TLS certificate covers all apps under a parent.

The main n8n process serves the app hosts. A request to the parent or to one of its subdomains
reaches only app routes. A request to an n8n host never reaches app routes.

The main reason is that a separate host keeps untrusted app code apart from the editor session and
from other apps: the origin separates scripts and storage, and host-only cookies separate the
sessions.

## Alternatives Considered

1. **A path on the editor origin, for example `/apps/<namespace>`.** We rejected it because the app
   code would run on the origin of the editor session cookie. The code could then call the n8n API
   as the visitor.
2. **A sandboxed iframe on the editor origin.** We rejected it for two reasons. Without
   `allow-same-origin`, the frame has no cookies and no storage, so the app cannot keep a sign-in
   session. With `allow-same-origin`, the frame has the editor origin. A direct link to an app
   would also open the app without the frame.
3. **A separate hosting service or a CDN.** We rejected it because each deployment would need one
   more service, and that service would still need n8n for sign-in and for the app API. The main
   process already has the database, the artifact storage and the authorization server.
4. **One more subdomain level for each part, for example `<namespace>.preview.<parent>`.** We
   rejected it because a wildcard certificate covers only one DNS label.

## Consequences

1. An operator must set `N8N_APPS_BASE_URL`, a wildcard DNS record and a wildcard TLS certificate
   for the parent. Requests for the parent and its subdomains must reach a main instance, directly
   or through a reverse proxy. A proxy must keep the original host, or send it in
   `X-Forwarded-Host` with `N8N_PROXY_HOPS` set. The apps module does not start without
   `N8N_APPS_BASE_URL`.
2. A namespace must fit in one DNS label together with the preview marker and the instance name.
3. App links and sign-in redirect URIs come from the host layout. A change to the layout breaks
   published links and active sign-ins.
4. Only main instances serve apps. Workers and webhook instances do not.
5. App hosts skip the middleware of the main server, so app routes parse cookies and bodies
   themselves.
6. Only the editor origin can frame a preview host. No origin can frame a published app host.
7. Each app host keeps its session in a host-only cookie. On HTTPS, the cookie name has the
   `__Host-` prefix, so the browser refuses a cookie with that name from another host. On plain
   HTTP, the prefix is not available, and another app can set a cookie with the same name for the
   parent domain.

## Links

RFC: -

Documentation: https://github.com/n8n-io/n8n/pull/42112

Related ADRs: ADR-20261028-sign-in-app-visitors-as-n8n-users-through-the-authorization-server-of-the-instance
