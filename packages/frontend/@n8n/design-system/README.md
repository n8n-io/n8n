![n8n.io - Workflow Automation](https://user-images.githubusercontent.com/65276001/173571060-9f2f6d7b-bac0-43b6-bdb2-001da9694058.png)

# @n8n/design-system

The n8n component library for Vue 3. It gives you components, design tokens, icons, and
the directives plugin. Run `pnpm dev` to see the components in Storybook.

## Table of Contents

- [Consume the package](#consume-the-package)
- [Exports](#exports)
- [Develop the package](#develop-the-package)
- [Pack and publish](#pack-and-publish)
- [Contributing](#contributing)
- [Owners](#owners)
- [License](#license)

## Consume the package

You need a Vue 3 app with Vite. You also need the `vue` and `vue-router` packages.

`vue` and `vue-router` are peer dependencies. The barrel imports `vue-router` at load
time. If `vue-router` is absent, the build fails.

### 1. Install

Inside this monorepo, declare the package as a workspace dependency in your `package.json`:

```json
{
  "dependencies": {
    "@n8n/design-system": "workspace:*",
    "vue": "catalog:frontend",
    "vue-router": "catalog:frontend"
  }
}
```

Outside this monorepo, install the package from npm:

```sh
npm install @n8n/design-system@latest vue vue-router
```

Add `sass` as a dev dependency only when you `@use` the SCSS sources from
[`./css/*`](#exports).

### 2. Build the package first

`.gitignore` excludes `dist`. So an in-repo app can resolve nothing before you build the
package. Build the package with turbo. Turbo builds the workspace dependencies first.

```sh
pnpm turbo run build --filter=@n8n/design-system
```

A package that declares `@n8n/design-system` needs no extra step, because the `build` task
of turbo depends on `^build`. If you install from npm, skip this step, because the tarball
includes `dist`.

### 3. Wire it into your app

Import the two stylesheets before your own styles. `theme.css` gives you the design tokens,
the CSS reset, and four `@font-face` rules. The components read their variables from these
tokens.

```ts
// src/main.ts
import '@n8n/design-system/style.css';
import '@n8n/design-system/theme.css';
import './styles.scss';

import { IconBodyLoaderKey, loadLucideIconBody } from '@n8n/design-system/icons/lucide';
import { N8nPlugin } from '@n8n/design-system/plugin';
import { createApp } from 'vue';

import App from './App.vue';

const app = createApp(App);
app.use(N8nPlugin, {});
app.provide(IconBodyLoaderKey, loadLucideIconBody);
app.mount('#app');
```

`N8nPlugin` registers the `v-n8n-truncate` and `v-n8n-html` directives. Pass `{}` as the
options argument.

Do not skip this call. Nine components render their text through `v-n8n-html`: `N8nNotice`,
`N8nTooltip`, `N8nTabs`, `N8nSticky`, `N8nInputLabel`, `N8nInfoAccordion`, `N8nEmptyState`,
and the two `AskAssistantChat` message components. If the directive is absent, these
components render empty and show no error.

The `app.provide(IconBodyLoaderKey, loadLucideIconBody)` call gives you the full Lucide
set. If you omit the call, `N8nIcon` renders only the bundled icon set. That set holds
`triangle`, `status-error`, and the custom n8n icons. Every other Lucide name renders
empty, and a dev build writes a warning to the console.

The barrel gives you the components and their types:

```vue
<!-- src/App.vue -->
<script setup lang="ts">
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import type { ButtonVariant } from '@n8n/design-system';
import { ref } from 'vue';

const variant: ButtonVariant = 'solid';
const clicks = ref(0);
</script>

<template>
	<main class="page">
		<N8nText size="medium">clicks: {{ clicks }}</N8nText>
		<N8nButton :variant="variant" label="Click me" @click="clicks++" />
		<N8nIcon icon="anvil" />
	</main>
</template>
```

The package includes the SCSS sources next to the compiled CSS. So an app with its own
sass toolchain can use the mixins and the token maps:

```scss
// src/styles.scss
@use '@n8n/design-system/css/mixins/breakpoints' as breakpoints;

.page {
	padding: var(--spacing--lg);

	@include breakpoints.breakpoint('sm-and-down') {
		padding: var(--spacing--2xs);
	}
}
```

The `breakpoint` mixin compiles to `@media screen and (width<=991px)`.

## Exports

Every subpath resolves from `dist`. The package has no CommonJS build and no `require`
condition.

| Subpath                           | Contents                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------- |
| `@n8n/design-system`              | The barrel: components, composables, exported types, and the `locale` singleton.             |
| `@n8n/design-system/legacy`       | Components and composables built on Element Plus, for example `N8nSelect` and `useMessage`. |
| `@n8n/design-system/plugin`       | `N8nPlugin`. It registers the `v-n8n-truncate` and `v-n8n-html` directives.                  |
| `@n8n/design-system/icons/lucide` | `loadLucideIconBody` and `IconBodyLoaderKey`, for icons outside the bundled set.             |
| `@n8n/design-system/style.css`    | The component styles.                                                                        |
| `@n8n/design-system/theme.css`    | The design tokens, the CSS reset, four `@font-face` rules, and the element-plus overrides.   |
| `@n8n/design-system/css/*`        | The SCSS sources: mixins, token maps, and one stylesheet per component. You must add `sass`. |
| `@n8n/design-system/node-icons/*` | The built-in node icons as plain SVG files. See [Node icons](#node-icons).                   |
| `@n8n/design-system/package.json` | The manifest.                                                                                |

### Node icons

Each built-in node icon `node:<name>` is available as the plain SVG file
`node-icons/<name>.svg`. Use it in tools that run outside the editor. You do not need Vue
or a build tool:

```js
const file = require.resolve('@n8n/design-system/node-icons/http-request.svg');
const svg = fs.readFileSync(file, 'utf8');
```

The SVGs use `currentColor`. The matching colours are the
`--node--icon--color--<iconColor>` tokens in `theme.css`.

## Develop the package

Run these commands from this directory.

| Command          | What it does                                                           |
| ---------------- | ---------------------------------------------------------------------- |
| `pnpm dev`       | It starts Storybook on http://localhost:6006.                          |
| `pnpm build`     | It builds `dist`. Build the workspace dependencies first — see step 2. |
| `pnpm typecheck` | It runs `tsrs --fast` on `src`. Vize maps the `.vue` files into it.    |
| `pnpm test`      | It runs the unit tests one time.                                       |
| `pnpm lint`      | It lints `src`. `pnpm lint:fix` applies the fixes.                     |
| `pnpm clean`     | It removes `dist` and `.turbo`.                                        |

### Visual tests

The visual tests render stories in a real Chromium and compare a screenshot of each story
with a reference image. Each story runs two times: once in the light theme and once in the
dark theme. The tests live in `@n8n/storybook` (`vitest.visual.config.ts` and
`.storybook/visual-setup.ts`). The jsdom unit tests do not change.

#### Run the tests

The tests need a running Docker engine. `pnpm test:visual` starts the browser in the
pinned Playwright container (`mcr.microsoft.com/playwright`). Vitest runs on your computer
and connects to that browser. So every screenshot comes from the same Linux Chromium and the
same fonts, on any computer and in CI. You do not have to install a browser or build the
package first.

```sh
pnpm --filter @n8n/storybook test:visual
```

The first run downloads the image, which is large, and needs network access. Each run also
downloads the `playwright` package in the container.

A failed test writes the actual image and a diff image to
`packages/frontend/@n8n/storybook/.vitest/visual/<story directory>/<story file>/`.

Run the tests only with `pnpm --filter @n8n/storybook test:visual`. `vitest.visual.config.ts`
stops with an error when it runs without the container, for example from an IDE extension.

#### Compare a change with a local baseline

Git keeps no reference images, and you never commit them. The tests compare your change with
a local baseline that you make on your computer:

1. On `master`, run `pnpm --filter @n8n/storybook test:visual -u`. It writes a reference
   image for each screenshot to `packages/frontend/@n8n/storybook/.vitest/visual/references/`.
   `.gitignore` keeps that directory out of Git.
2. Switch to your branch and run `pnpm --filter @n8n/storybook test:visual`. Each failed test
   shows a changed or new screenshot. Look at the actual and diff images in `.vitest/visual/`.
3. To accept the change in your baseline, run `pnpm --filter @n8n/storybook test:visual -u`
   again. This changes only `.vitest/visual/references/`.

The image names are the story id, the state name if there is one, and the theme, with single
hyphens: the `Default` story of `Core/Button` (id `core-button--default`) gives
`core-button-default-light-chromium-linux.png` and `core-button-default-hover-light-chromium-linux.png`.

Arguments go to Vitest, so `pnpm --filter @n8n/storybook test:visual N8nButton -u` updates
the baseline of one component. Put the file filter before `-u`, because `-u` reads the next
word as its value. To keep the baseline in another directory, set `N8N_VISUAL_REFERENCE_DIR`
to an absolute path.

#### Visual tests in CI

The `Visual tests` check runs on a PR that changes the design system, the storybook package,
the shared frontend sources they use, or the lockfile. It compares the screenshots of your branch
with the base branch. It is a required check: a PR with changed or new screenshots cannot merge
until someone approves them.

The first line of the job summary tells where the base screenshots come from:

- "Baseline: `master` run <link>": the job downloaded the screenshots that a `master` run of
  `Test: Visual baseline` stored for the same visual inputs as your base. This saves the time of
  a second render.
- "Baseline: rendered in this run": the job found no usable stored baseline, so it rendered the
  base branch itself, before your branch. This happens when no baseline matches, when the stored
  baseline is incomplete or unreadable, or when the lookup or the download fails. A warning in the
  job log gives the reason for the last three. The result is the same. Only the job takes longer.

To read the result:

1. Read the "Visual tests" comment on the PR. It counts the changed and new screenshots and the
   errors. It lists each screenshot by component, with its story, state and theme, and tells how
   much each one differs. Each run updates the same comment. A PR with no difference has no
   comment: when the differences are gone, the comment is deleted. A PR from a fork gets none
   either: read the summary of the `Visual tests / Render screenshots` job, which always has the
   full list.
2. Select a story in the comment to see its changed pixels, before and after. The page needs a
   GitHub login and stays for 14 days. To get the files, download the `visual-test-diffs`
   artifact with the link in the comment. Each changed
   screenshot has a folder with `base.png` (the base branch), `head.png` (your PR) and
   `diff.png` (the changed pixels). A new screenshot has only `head.png`. A screenshot with
   another size has no `diff.png`.
3. An error, for example a story that does not render or does not become stable, fails the
   check. Fix it in your PR. The label does not approve errors.

If the comment or the summary says "Base render failed", run the job again before you approve.
If it warns that the PR changes the visual test tooling, review those files with care.

To approve the changed and new screenshots, a person with write access adds the
`visual:approved` label. This can be the PR author. The `Visual tests / Visual tests` job then
runs again in a few seconds and passes, and its summary names the approver. If the CI run is
still going, the re-run starts when the run ends. If a person without write access adds the
label, it is removed, and a PR comment gives the reason. The label approves only the current
commit: a new push removes it. A later push that changes screenshots fails the check again until
someone adds the label again. After a green run, a push that changes no visual input skips the
check: the screenshots are the ones already approved.

On a PR from a fork, nothing changes the label for you. A label from a person without write
access stays, and the check rejects it. A push does not remove the label: remove it and add it
again after each push. After each label change, a maintainer must run the
`Visual tests / Visual tests` job again from the Checks tab.

When you update `playwright` in the catalog, set `PLAYWRIGHT_IMAGE` in
`@n8n/storybook/scripts/run-visual-tests.ts` to the same version and digest. Then make a new
baseline with `test:visual -u`. Until the two versions are the same, `pnpm test:visual` stops
with an error.

If a run stops and leaves a container, remove it:

```sh
docker rm -f $(docker ps -aq --filter label=n8n.visual-tests=1)
```

#### Add a component to the visual tests

Add the `visual` tag to the meta of the stories file. Write the tag as the literal string
`'visual'`, because the test config looks for it to find the files to load.

```ts
const meta = {
	title: 'Core/Button',
	component: N8nButton,
	tags: ['visual'],
} satisfies Meta<typeof N8nButton>;
```

Each story in the file then gets a screenshot. To keep one story out, give it the
`'!visual'` tag, and write a comment that gives the reason:

```ts
export const Clock: Story = {
	// The story shows the current time, so the screenshot changes on each run.
	tags: ['!visual'],
};
```

Make each story deterministic. Use fixed data, not random values. The tests turn off
transitions, animations, and the text caret. They also fix `Date` at `2026-01-01T12:00:00Z`, so
`new Date()` and `Date.now()` give the same value on each run. Timers such as `setTimeout` stay
real. Before each story, they move the pointer to the bottom-right corner, so no hover state
stays from an earlier test. They give a bare `code`, `kbd`, `pre` and `samp` the design system's
monospace font, because the generic `monospace` font can change from run to run.

Before each screenshot, the tests wait until all `N8nIcon` icons of the story load. If an icon
does not load in 10 seconds, or its load fails, the story fails and takes no more screenshots.
The error gives the story and the icon. An icon name that does not exist is not an error: the
screenshot shows the fallback icon or an empty space. The tests do not wait for images.

#### Add states with `parameters.visual`

`parameters.visual` on a story or a meta controls the screenshots:

| Field    | Value                                                                                                                                                                                                                                                                                                                         |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `target` | `'canvas'` (default) takes a screenshot of the story root. `'viewport'` takes a screenshot of the full 1200 × 900 page. Use `'viewport'` for overlays that render in `body`, such as dialogs, tooltips, and dropdowns.                                                                                                       |
| `states` | One more screenshot for each entry: `{ name, action, selector }`. `action: 'hover'` moves the real pointer over the element. `action: 'focus'` moves the keyboard focus to the element with Tab, so `:focus-visible` applies. `selector` is a CSS selector in the story canvas. The screenshot name has the state name between the story id and the theme. |

```ts
export const Default: Story = {
	args: { label: 'Button' },
	parameters: {
		visual: {
			states: [
				{ name: 'hover', action: 'hover', selector: 'button' },
				{ name: 'focus', action: 'focus', selector: 'button' },
			],
		},
	},
};
```

For an open state, add a story that reuses an existing story. Give it a `play` function
that opens the overlay and waits until it is visible. Set `target: 'viewport'`. The
`…Open` stories in `N8nDialog/Dialog.stories.ts` are examples. The open stories also show
in Storybook.

## Pack and publish

**Pack with `pnpm pack`. Never `npm pack`.**

When `pnpm` packs the package, it rewrites the workspace protocol and the catalog
references to fixed versions. For example, `"@n8n/composables": "workspace:*"` becomes
`"1.27.0"`, and `"vue": "catalog:frontend"` becomes `"^3.5.13"`. `npm` copies both strings
without a change. The npm registry client knows neither protocol. So an install of an
`npm`-packed tarball fails:

```text
npm error code EUNSUPPORTEDPROTOCOL
npm error Unsupported URL Type "catalog:": catalog:frontend
```

Build the package first, because `.gitignore` excludes `dist`. The `files` field includes
`dist`, `assets/fonts`, and this README.

```sh
pnpm turbo run build --filter=@n8n/design-system
pnpm pack --pack-destination /tmp/ds-pack
```

## Contributing
- Always follow the core `CONTRIBUTING.md` guidelines in the root repo. 
- Design System components should be generic, reusable across multiple areas of the product.
- Each component must have tests and stories attached
- If replacing an existing component, make sure a migration path is considered
- For brand new components, provide `component-*.md` spec using `specification/COMPONENT_API_SPEC_TEMPLATE.md` for review first

## Owners
@n8n/design

## License
You can find the license information [here](https://github.com/n8n-io/n8n/blob/master/README.md#license)
