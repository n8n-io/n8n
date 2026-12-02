# Require "@n8n/node-cli" in devDependencies to be 0.23.0 or later (`@n8n/community-nodes/node-cli-version`)

⚠️ This rule _warns_ in the following configs: ✅ `recommended`, ☑️ `recommendedWithoutN8nCloudSupport`.

<!-- end auto-generated rule header -->

## Rule Details

Community nodes are published to npm with provenance, so n8n can verify the build source. `@n8n/node-cli` supports that from version 0.23.0. The rule reports an `@n8n/node-cli` entry in `devDependencies` of `package.json` that can resolve to a version below 0.23.0. It compares the whole range, so it reports `0.22.1`, `^0.22.0`, `>=0.9.0`, `<0.23.0`, `^0.22.0 || ^1.0.0`, and the prerelease `0.23.0-beta.1`, which is below 0.23.0.

Values that name no version, such as `*`, `latest` or `workspace:*`, are not checked. A package without `@n8n/node-cli` in `devDependencies` is not checked either.

See [Submit community nodes](https://docs.n8n.io/integrations/creating-nodes/deploy/submit-community-nodes/#publishing-to-npm).

## Examples

### ❌ Incorrect

```json
{
  "devDependencies": {
    "@n8n/node-cli": "^0.22.0"
  }
}
```

### ✅ Correct

```json
{
  "devDependencies": {
    "@n8n/node-cli": "^0.23.0"
  }
}
```
