## n8n community-package static analysis tool

Checks [npm provenance](https://docs.npmjs.com/generating-provenance-statements/) and runs static analysis for n8n community packages.

### How to use this

```
$ npx @n8n/scan-community-package n8n-nodes-PACKAGE
```

The package name can include a version, a version range, or a dist-tag. Scoped packages are supported:

```
$ npx @n8n/scan-community-package n8n-nodes-PACKAGE@1.2.3
$ npx @n8n/scan-community-package n8n-nodes-PACKAGE@1.x
$ npx @n8n/scan-community-package @SCOPE/n8n-nodes-PACKAGE@beta
```

Without a version, the scanner checks the `latest` dist-tag.

### Scan a local package before you submit it

Run the scanner with a path, for example `.` in your node's directory:

```
$ npm run build
$ npx @n8n/scan-community-package .
```

The scanner lints your sources and the JavaScript files that `npm publish` would put in the package, with the same rules it applies to a published package. It reads the file list from `npm pack --dry-run`, so it respects the `files` field and `.npmignore`. Build the package first, or the scanner lints your sources only. The npm provenance and attested source checks need a published package, so a local scan skips them and lists them in `skippedChecks`.

### Write the result as JSON

To get the result as JSON, add `--output` with a file path. This works for a published package and for a local directory. The scanner still prints its progress to the terminal:

```
$ npx @n8n/scan-community-package n8n-nodes-PACKAGE --output scan-result.json
$ npx @n8n/scan-community-package . --output scan-result.json
```

The file has this shape:

```json
{
  "package": "n8n-nodes-PACKAGE",
  "version": "1.2.3",
  "status": "failed",
  "check": "eslint",
  "message": "ESLint violations found: 1 in the source",
  "findings": [
    {
      "file": "nodes/Example/Example.node.ts",
      "line": 12,
      "column": 3,
      "rule": "no-console",
      "message": "Unexpected console statement.",
      "origin": "source"
    }
  ],
  "warnings": [
    {
      "file": "package.json",
      "line": 1,
      "column": 1,
      "rule": "@n8n/community-nodes/require-homepage",
      "message": "package.json must have a \"homepage\" field.",
      "origin": "package"
    }
  ],
  "suppressions": [
    {
      "file": "nodes/Example/v1/actions/versionDescription.ts",
      "line": 1,
      "column": 1,
      "comment": "/* eslint-disable n8n-nodes-base/node-filename-against-convention -- not a node file */",
      "origin": "source"
    }
  ],
  "skippedChecks": [],
  "source": {
    "owner": "acme",
    "repo": "n8n-nodes-example",
    "gitCommit": "0123456789abcdef0123456789abcdef01234567"
  }
}
```

- `status` is `passed`, `failed` or `error`. It matches the [exit code](#exit-codes).
- `check` names the check that did not pass: `provenance`, `source` or `eslint`. It is `null` when the package passed, or when the scan stopped before the first check (for example, the package does not exist on npm).
- `message` gives the reason when the package did not pass.
- `findings` lists the ESLint errors. `origin` tells if the file is in the attested source repository (`source`) or in the npm tarball (`package`). `file` is relative to that location.
- `warnings` lists the ESLint warnings, in the same shape as `findings`. Warnings never fail a scan and do not change `status` or the exit code. They are listed on a `passed` scan too, so check them before you submit.
- `suppressions` lists the inline ESLint comments in the linted files, with the text of each comment. Suppressions never fail a scan and do not change `status` or the exit code, but each one needs a manual review (see [Turn off a rule with an inline comment](#turn-off-a-rule-with-an-inline-comment)).
- `skippedChecks` lists the checks that did not run, so a `passed` status does not cover them. A local scan skips `provenance` and `source`. A scan of a published package skips nothing.
- `source` is the GitHub repository and commit that the npm provenance attestation says the package was built from, which is the source that the scan lints. It is `null` when the scan has not fetched the source, for example for a local scan or when the provenance check fails.

### What it checks

The scanner runs these steps in sequence. It stops at the first step that fails.

1. **npm provenance.** The package version must have an [npm provenance](https://docs.npmjs.com/generating-provenance-statements/) attestation (SLSA v1). See [Submit community nodes](https://docs.n8n.io/integrations/creating-nodes/deploy/submit-community-nodes/) to publish with provenance.
2. **Attested source.** The scanner reads the source repository and commit from the attestation. Then it downloads that commit from GitHub. The repository must be public and on GitHub. If GitHub rejects the download (for example, the repository is private or the commit does not exist), the scan fails. If the download fails for another reason (for example, a timeout), the scan is incomplete.
3. **Static analysis.** The scanner lints two sets of files with ESLint. Both must pass:
   - the attested source: `package.json` and the files in `nodes/` and `credentials/`
   - the published npm tarball: all `.js` files and `package.json`

   Only ESLint errors make a scan fail. ESLint warnings are reported in the output and in `warnings` in the JSON result, but the package still passes.

### Turn off a rule with an inline comment

If a rule reports a problem that is not correct for your code, you can turn off the rule with an inline ESLint comment, for example `// eslint-disable-next-line <rule> -- <reason>`. Write the reason after `--`. The scan does not fail on a finding that a comment turns off.

The scanner searches the text of every linted file for inline ESLint comments (`eslint-disable`, `eslint-enable`, `eslint`, `global`, `globals` and `exported`). It lists each one in the output and in `suppressions` in the JSON result. n8n reviews each suppression by hand before it accepts the package.

### Exit codes

| Code | Meaning |
| ---- | ------- |
| `0`  | The package passed all checks. It can still have ESLint warnings. |
| `1`  | The scan could not complete, for example because of an invalid package name, a registry or network error, or a scanner crash. This result says nothing about the package. Retry the scan or examine the output. |
| `2`  | The package failed a check, for example because of ESLint violations, missing provenance, or a source repository that GitHub rejects with a 4xx response (other than 408 or 429). |
