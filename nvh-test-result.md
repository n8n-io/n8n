# Sandbox Test Results (`nvh`)

## 1. `node --version`

```
v24.21.0
```

## 2. `npm --version`

```
11.19.0
```

## 3. `mkdir .git/nvh`

```
(no output)
```

## 4. `date +%s`

```
1796744353
```

## 5. `npm install --prefix .git/nvh --no-audit --no-fund n8n-nodes-base@latest`

```
npm warn deprecated node-domexception@1.0.0: Use your platform's native DOMException instead
npm warn deprecated whatwg-encoding@3.1.1: Use @exodus/bytes instead for a more spec-conformant and faster implementation
npm warn deprecated uuid@8.3.2: uuid@10 and below is no longer supported.  For ESM codebases, update to uuid@latest.  For CommonJS codebases, use uuid@11 (but be aware this version will likely be deprecated in 2028).
npm warn deprecated alasql@4.4.0: Please upgrade to 4.4.3 or later: https://github.com/AlaSQL/alasql/security/advisories/GHSA-67vj-hh8j-j94f

added 806 packages in 32s
npm warn install-scripts 7 packages have install scripts not yet covered by allowScripts:
npm warn install-scripts   @confluentinc/kafka-javascript@1.9.1 (install: node-pre-gyp install --fallback-to-build)
npm warn install-scripts   isolated-vm@7.0.2 (install: node-gyp-build 'node-gyp rebuild -j 4 --release -v' || node-gyp rebuild --release -j max)
npm warn install-scripts   oracledb@6.10.0 (install: node package/install.js)
npm warn install-scripts   protobufjs@7.6.6 (postinstall: node scripts/postinstall)
npm warn install-scripts   ssh2@1.15.0 (install: node install.js)
npm warn install-scripts   cpu-features@0.0.10 (install: node buildcheck.js > buildcheck.gypi && node-gyp rebuild)
npm warn install-scripts   ssh2@1.17.0 (install: node install.js)
npm warn install-scripts
npm warn install-scripts Run `npm install-scripts ls` to review, or `npm install-scripts approve <pkg>` to allow.
ℹ Safe-chain: Some package versions were suppressed during package metadata resolution due to minimum package age.
  To disable this check, use: --safe-chain-skip-minimum-package-age
```

## 6. `date +%s`

```
1796744395
```

Install time: `1796744395 - 1796744353 = 42` seconds.

## 7. `du -sh .git/nvh`

```
Permission denied: shell (type: permission.rejected)
```

## 8. `node -e "console.log(require('./.git/nvh/node_modules/n8n-nodes-base/package.json').version)"`

```
3.5.4
```

## 9. `node -e "require('./.git/nvh/node_modules/n8n-nodes-base'); console.log('loaded')"`

```
loaded
```

## 10. `gh api repos/n8n-io/DocOps/contents/tools/node-version-history/snapshot.js -H "Accept: application/vnd.github.raw"`

```
{"message":"Not Found","documentation_url":"https://docs.github.com/rest/repos/contents#get-repository-content","status":"404"}gh: Not Found (HTTP 404)

Exit code: 1
```

Summary: Step 1 worked, Step 2 worked, Step 3 worked, Step 4 worked, Step 5 worked, Step 6 worked, Step 7 failed (permission denied), Step 8 worked, Step 9 worked, Step 10 failed (HTTP 404 Not Found).
