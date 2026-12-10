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
4. **Does it have n8n domain logic?**
   - No, and step 3 found users in more than one feature: a package.
     `@n8n/composables`, `@n8n/frontend-utils`, or `@n8n/design-system` for
     pure UI.

Choose the place of a new file by its users now. Move existing code only as
SKILL.md section 5 says. Do not share code in advance. Two copies of a small function are better than a shared file with one
user.

Do not add new shared helpers to `editor-ui/src/app`. It is the shell.

## A component folder

Give a new component its own folder only when it has private files: a
composable, utils, or children that only it uses. Otherwise put it in the
`components/` folder next to its siblings.

```txt
components/SkillFilters/
  SkillFilters.vue
  SkillFilters.test.ts        # when n8n:unit-testing asks for one
  useSkillFilters.ts          # the entity
  skillFilters.utils.ts       # rules with no Vue
  components/                 # children that only SkillFilters uses
```

- The folder has the name of the component.
- Do not add an `index.ts` barrel in a feature or component folder. Import
  the `.vue` file directly. The `src/index.ts` of a module is different: it is
  the public entry of the module.
- Create only the files that the component needs.
- In a module, obey the layout of the module guide.

## Next to an old file

When you add code to a large old file, do not move the old file into a new
folder. A move changes each importer and hides the real diff. Put the new
files in a folder next to it:

```txt
views/
  AgentBuilderView.vue                  # old, gets wiring only
  agentBuilder/
    ExternalUpdateNotice/
      ExternalUpdateNotice.vue
      useExternalUpdateNotice.ts
      useExternalUpdateNotice.test.ts
```

If the old component already has its own folder, add the new files in that
folder or in its `components/` folder.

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
