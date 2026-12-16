# Contrast

Guidance for checking color contrast of visual changes against WCAG 2.2 Level AA. Use `scripts/contrast.mjs` (relative to this skill) to get the result.

## Rules

- Normal text needs a contrast of at least 4.5:1 against its background.
- Large text (≥ 24px, or ≥ 18.66px and bold) needs at least 3:1.
- Non-text UI, such as icons and solid fills, needs at least 3:1 when it is the only cue for a control or its state.
- Do not check borders. Borders are decorative.
- Do not check disabled controls or their text. WCAG exempts inactive components.
- Check light and dark theme values as separate pairs.
- Use the script for each check. Do not estimate contrast by eye.
- Report each `FAIL` as an Important issue (confidence 80-89). Include the ratio, the required ratio and a suggested fix that names the token to use (e.g. use `--text-color`, not `--text-color--subtler`).

## Check

1. From the diff, collect each foreground/background pair that the change adds or changes.
2. Resolve tokens (e.g. `--color--text`) to literal values from `packages/frontend/@n8n/design-system/src/css/`.
3. If the background is transparent (e.g. `--background--hover`), give it as a layer list with the top layer first. The last layer must be opaque, such as the theme surface: `["oklch(100% 0 0 / 0.1)", "oklch(26.86% 0 0)"]`.
4. Give each pair a type:
   - `text`: normal text (4.5:1)
   - `large-text`: large text (3:1)
   - `solid`: icons and solid fills that are the only cue for a control or its state (3:1)
5. Send all pairs in one call as a JSON array of `[foreground, background, type]` tuples. Duplicates are allowed. The script checks each unique combination one time only.

```sh
node .agents/skills/ui-review/scripts/contrast.mjs '[["#111","#fff","text"],["#c00",["oklch(100% 0 0 / 0.1)","oklch(26.86% 0 0)"],"text"]]'
```

Supported formats: hex, `rgb()`, `rgba()`, `hsl()`, `hsla()`, `oklch()`. The script does not resolve `var()`. A background with no opaque base is an error (exit code `2`). The output has one `PASS`/`FAIL` line for each unique combination. Exit code `1` means one or more failed.

## Common fixes

| Pattern | Fix |
| --- | --- |
| `text` pair fails with `--text-color--subtler` or `--text-color--subtle` | Use `--text-color` |
| Pair passes in light theme but fails in dark theme | Change the token value in `@mixin theme-dark` (`_tokens.scss`) or the dark overrides in `_primitives.scss`. Use `light-dark()` only for colors set in component code |
| `solid` pair fails for an icon that is the only cue for a state | Use a stronger token, or add a text label |
| Text on a brand or colored fill fails | Use the paired on-fill text token for that fill |
