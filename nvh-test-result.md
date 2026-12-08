# Sandbox Test Results

## 1. `node --version`
- **Status:** Succeeded
- **Output:**
```text
v24.21.0
```

## 2. `df -h /tmp | tail -1`
- **Status:** Denied
- **Error:**
```text
Permission denied: shell (type: permission.rejected)
```

## 3. `mkdir /tmp/nvh && cd /tmp/nvh && time npm install --no-audit --no-fund n8n-nodes-base@latest`
- **Status:** Denied
- **Time:** Not recorded (command denied before execution)
- **Error:**
```text
Permission denied: external_directory (type: permission.rejected)
```

## 4. `cd /tmp/nvh && du -sh node_modules`
- **Status:** Denied
- **Error:**
```text
Permission denied: external_directory (type: permission.rejected)
```

## 5. `cd /tmp/nvh && node -e "console.log(require('n8n-nodes-base/package.json').version); require('n8n-nodes-base')"`
- **Status:** Denied
- **Error:**
```text
Permission denied: external_directory (type: permission.rejected)
```

## 6. `gh api repos/n8n-io/DocOps/contents/tools/node-version-history/snapshot.js -H "Accept: application/vnd.github.raw" | head -5`
- **Status:** Failed (HTTP 404)
- **Output:**
```text
gh: Not Found (HTTP 404)
{"message":"Not Found","documentation_url":"https://docs.github.com/rest/repos/contents#get-repository-content","status":"404"}
```

## 7. `gh api repos/n8n-io/n8n-docs/contents/README.md --jq .name`
- **Status:** Succeeded
- **Output:**
```text
README.md
```
