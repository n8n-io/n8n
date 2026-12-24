# Where a new file goes

Read this when you create a file and its place is not clear.

## Decision tree

1. **Does it add to a feature that exists?** Keep it with its owner, in
   editor-ui or in the module of that feature. Then go to step 3 for the
   folder.
2. **Is it a new feature that stands alone?** Read the FAQ "Must every new
   feature be a module?" in `packages/@n8n/module-cli/frontend-module-guide.md`.
   The guide moves new features to modules at
   `packages/modules/<name>/frontend`. Check the current status there. These
   exceptions stay in `editor-ui/src`:
   - The editor core: canvas, NDV and the node creator.
   - Experiments: `editor-ui/src/experiments/`.
   - Code that needs `commands`, `shortcuts`, `banners` or `setup`. These
     descriptor surfaces do not work yet ("Future work" in the module guide).
     Module strings go in the central `en.json`, so UI text does not block a
     module.

   In a new module, delete the scaffolded store (and its test and export)
   when no unrelated view needs the state and it need not stay after a route
   change. A settings link from a module shows only when a backend module
   with the same id is active, or when its placeholder page shows. Read the
   settings section of the module guide before you add one.
3. **Who uses it now?** Count real users, not possible ones.
   - One component: next to it, or in its folder.
   - Several components of one feature: the `composables/` folder of the
     feature for a composable, the feature root for other files.
   - Several sub-features of one group: `features/<group>/shared/`.
   - Several editor-ui features: `features/shared/<topic>/`.
   - editor-ui and a module, or two modules: a package.
4. **Which package?** Only when step 3 found users in editor-ui and a
   module, or in two modules. Code that only editor-ui features share stays
   in `features/shared/`, also when it has no n8n domain logic.
   - No n8n domain logic: `@n8n/composables`, `@n8n/frontend-utils`, or
     `@n8n/design-system` for pure UI.

Choose the place of a new file by its users now. Move existing code only as
"Imports between features" below says. Do not share code in advance. Two copies of a small function are better than a shared file with one
user.

Do not add new shared helpers to `editor-ui/src/app`. It is the shell.

## A component file or a component folder

Put a new component next to its siblings, in the layout that the folder
already uses. Most editor-ui components are flat files today. Do not move
an old component into a folder.

Give a new component its own folder only when it brings files that only it
uses: a composable, utils, or child components. The folder holds the
component, its test and those files.

```txt
components/SkillList/
  SkillList.vue               # creates the entity and gives it to children
  SkillList.test.ts           # when n8n:unit-testing asks for one
  useSkills.ts                # the entity: skills, filters, visibleSkills
  skills.utils.ts             # rules with no Vue
  components/                 # children that only SkillList uses
    SkillFilters.vue
    SkillTable.vue
```

- The folder has the name of the component.
- Do not add an `index.ts` barrel in a feature or component folder. Import
  the `.vue` file directly. The `src/index.ts` of a module is different: it is
  the public entry of the module.
- Create only the files that the component needs.
- In a module, obey the flat layout of the module guide.

## Next to an old file

When you add code to a large old file, do not move the old file into a new
folder. A move changes each importer and hides the real diff. Put the new
files next to it, in a folder when there is more than one:

```txt
views/
  AgentBuilderView.vue                  # old, gets wiring only
  agentBuilder/
    ExternalUpdateNotice/
      ExternalUpdateNotice.vue
      useExternalUpdateNotice.ts
      useExternalUpdateNotice.test.ts
```

If the old component already has its own folder, put the new component in
its `components/` folder:
`WorkflowSettings/components/ErrorEmailSetting.vue`.

## A feature folder in editor-ui

```txt
features/<area>/<feature>/
  <feature>.api.ts
  <feature>.store.ts          # only for state that unrelated views share, or that stays after a route change
  <feature>.types.ts
  <feature>.utils.ts
  components/
  composables/                # composables that several components use
  views/
```

## Imports between features

In `editor-ui/src/features` (a feature is a folder at
`features/<area>/<feature>`):

- You can import a store, an API file, a type or a domain composable of a
  different feature. Prefer these to its components and internal helpers.
- When you reuse a component of a different feature, import it. Do not move
  it to `features/shared/` unless the user asks, or your task changes that
  component anyway.
- If feature A imports feature B, new code in B does not import A.
- Shared code never imports a feature.

In a frontend module (`packages/modules/<name>/frontend`):

- A module never imports `@/…` or another module. It cannot use
  `features/shared/`.
- Code that a module and editor-ui both need goes to a shared package, such
  as `@n8n/composables`, `@n8n/stores` or `@n8n/design-system`.
