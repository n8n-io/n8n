# Let a set env var win over a saved Assistant switch

Date: 2026-12-04

Status: Active

Decision Owner: Assistant

Source: https://linear.app/n8n/issue/AST-1621

## Context

The n8n Assistant has four on/off switches that an operator can set with an env var and an
admin can set on the settings page: `N8N_INSTANCE_AI_ENABLED`,
`N8N_INSTANCE_AI_SANDBOX_ENABLED`, `N8N_INSTANCE_AI_BROWSER_USE_ENABLED`, and
`N8N_INSTANCE_AI_CLOUD_BROWSER_ENABLED`. Without this decision, a saved value wins over the env
var. When an admin saves the page, the current env values are also written to the database.
After that, a change to the env var has no effect.

Operators of self-hosted and Enterprise instances manage configuration in code, for example in
Helm charts. They expect an env var to control the instance. The model, the sandbox
connection, and web search already follow their env vars and show as locked on the settings
page.

## Decision

When an operator sets one of the four switch env vars, the env var wins over the saved value.
The settings page shows the switch as off or on, disabled, with a tooltip that names the env
var. When the env var is not set, the value that an admin saved applies. Without a saved value,
the default applies. For the Assistant switch, the default is off on the Enterprise plan and on
for all other plans.

The settings API rejects a save that changes a switch that an env var sets. A save that sends
the same value as the env var is accepted. A save stores only the fields that the admin
changed, so env values do not go into the database.

The main reason: an operator must be able to control the instance from its deployment
configuration, and a value in the database must not hide that control.

## Alternatives Considered

**Keep the saved value as the winner.** We rejected it because an operator cannot see or undo
a saved value from the deployment configuration. An env var change would have no effect on an
instance where an admin saved the page once.

**Let the env var win only for the Assistant switch.** We rejected it because the sandbox and
browser switches have the same problem. Different rules for switches on one page would confuse
admins.

**Accept a save that changes a locked switch and ignore the value.** We rejected it because the
client would think the change applied. An error tells the client that the env var controls the
value.

## Consequences

- An instance that has a saved value and a set env var with a different value changes its
  behaviour after the upgrade. The env var applies.
- An Enterprise instance that saved the Assistant switch on at startup turns the Assistant off
  when `N8N_INSTANCE_AI_ENABLED=false` is set.
- An admin cannot change a locked switch from the UI. To change it, the operator must unset or
  change the env var and restart n8n.
- When `N8N_INSTANCE_AI_SANDBOX_ENABLED=false` is set, admins cannot finish the Assistant setup,
  because the setup requires the sandbox.
- Settings that are not on/off switches, such as the model credential and the sandbox provider,
  keep their own rules. This record does not change them.

## Links

RFC: -

Documentation: packages/@n8n/instance-ai/docs/configuration.md

Related ADRs: -
