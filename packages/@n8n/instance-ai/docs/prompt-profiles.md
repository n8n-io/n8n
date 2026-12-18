# Prompt profiles

A prompt profile selects a system prompt version, skill variants, and tool
exclusions together. Definitions live in `src/prompts/prompt-profiles.ts`.
The backend resolves the profile before creating the agent. Prompt rendering
does not read feature flags.

The internal `self-healing-v1` configuration uses `createSelfHealingAgent` directly.
It is not registered in the chat profile catalog or accepted as a public prompt pin.
See the [self-healing contract](../../../cli/src/modules/instance-ai/self-healing/README.md).

`default@1` is the standard profile. It has no skill variants.

## Selection and recovery

A request's `promptVersion` replaces the thread's selected version. If neither
specifies a version, the backend uses `N8N_INSTANCE_AI_PROMPT_VERSION`. If the
setting is empty, it uses `default@1`. If the operator pin is unavailable,
the backend logs a warning and uses `default@1`.

Internal follow-ups retain the selected version. Checkpoints store the request
pin in `persistence.hostMetadata.promptVersion`. They do not store the operator
pin. If you change or remove `N8N_INSTANCE_AI_PROMPT_VERSION` while a run is
suspended, the resumed run uses the new value. If a stored version is no longer registered
after deployment, recovery selects the default profile and records `fallbackFrom`.
The backend rejects unknown versions in new requests.

## Define a variant

1. Put reusable instructions in a skill fragment.
2. Add a versioned `SkillVariant` with its target skill IDs and fragment IDs.
3. Declare required tools in the fragment's `dependencies.tools`. The composer
   rejects a profile that disables a required tool. Recommended tools are optional;
   disabled recommendations are removed from the selected catalog.
4. Add the variant to a profile. Put skill and tool exclusions in that same variant.
5. Add selection and behavior tests. Include existing-resource operations when
   changing workflow-building behavior.

Different variants may change different skills. Duplicate variants, overlapping
skill changes, and changes to excluded skills are rejected. Use an explicit
combined variant when two policies must change the same skill. Fragment order
within a skill is its original body followed by the selected fragment.
Fragments do not appear as standalone catalog entries.

Published version IDs identify immutable definitions. Add a new version when
changing a published policy or system template. Keep the old renderer and fragments
if old runs must remain reproducible. Otherwise remove the old profile and use the
documented default fallback. Content hashes identify the concrete instructions
in addition to their version IDs.

## Inspect a profile

From this package:

```sh
pnpm prompts:print --profile default@1
```

The output contains the system prompt, selected skill bodies, and a manifest.
This shows the profile before user-specific feature gates and context are applied.

Include `promptVersion` in a chat request to select an exact profile. Send the
pin with each new user message. Internal follow-ups retain the selected version.

Traces include `prompt_configuration` and the rendered `system_prompt_hash`.
Thread status includes `promptConfiguration` with the selected version and skill
hash. Both include fallback information when available.

Trace metadata also includes `prompt_version`, such as `default@1`, for
filtering. The same property is sent with `instance_ai_run_finished`,
`Builder sent message`, `Builder satisfied user intent`, and
`Builder generation errored`. It identifies the resolved profile for that run,
including after a resume. Events omit it when no resolved profile is available.

## Evaluate profiles

Set `promptVersion` in a local eval case, or set `N8N_EVAL_PROMPT_VERSION` for a
suite. Case version pins take precedence. The runner sends the selected pin with every user message and
rejects unknown versions before provisioning resources.

Eval rows carry the backend's selected version and skill hash in
`run.outputs.buildTrace.promptConfiguration` when the status lookup succeeds.
Keep pinned case files local while the LangTracer case-write contract does not
carry their version field. Existing suites can use the runner's environment
override without changing their stored cases.

## Loaded skills and compaction

`load_skill` returns the skill body once, as a plain tool result. The SDK does not
track or persist active-skill state, and it does not inject the body again. The
body stays in conversation history as the `load_skill` result. When memory compaction
removes the tool result, the model must call `load_skill` again to get the body.

Tools that need skill guidance tell the model to call `load_skill`. They do not
load the skill themselves.

## Roll back or remove a profile

Switch the assignment to default for new user messages. Internal follow-ups keep
their selected version until that user turn ends. New turns resolve the assignment
again, and later `load_skill` calls read from the newly selected catalog.

To retire a version, remove its profile entry after deciding whether existing
checkpoints may use the default fallback. Remove unreferenced variants and
fragments. Run the selection, recovery, and behavior tests. Do not leave
profile-specific conditions in the general system prompt.
