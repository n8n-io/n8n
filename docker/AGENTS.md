# Docker images

Read this before you change `docker/docker-bake.hcl` or a Dockerfile in
`docker/images/`.

## Pins

- `docker/docker-bake.hcl` holds all base image pins of the n8n, runners, base
  and node-pc images. Their Dockerfiles have no defaults for them, so build
  through bake: `pnpm build:docker` or `docker buildx bake`.
- Pin an image as `tag@sha256:<digest of the multi-arch index>`. Change the
  tag and the digest together.
- Keep each pin a plain string. The podman path of `scripts/dockerize-n8n.mjs`
  reads them as text.

## Images that n8n publishes take two PRs

n8n publishes `n8nio/base`, `n8nio/node-pc` and `n8nio/node-patched`, and the
n8n images pin them. Master publishes `n8nio/node-patched` for the `1.x`
and release branches. On a branch without a bake file, the pin PR edits the
`ARG` defaults of its `docker/images/n8n/Dockerfile`.

1. **Inputs PR.** Change the inputs of the image. CI builds the image on the
   PR, but does not publish it. On merge, master publishes it with a tag that
   ends in the full merge commit SHA.
2. **Pin PR.** Pin that tag with its digest in the bake file, for example
   `n8nio/base:26.13.0-<commit>@sha256:<digest>`. Read the digest with
   `docker buildx imagetools inspect <image>:<tag>`. This tag never moves, so
   the pin shows which master commit built the image.

| Pin | Tag to read |
|---|---|
| `RUNTIME_IMAGE` | `n8nio/base:<version>-<commit>` |
| `DEBIAN_RUNTIME_IMAGE` | `n8nio/base:<version>-debian-<commit>` |
| `N8N_BUILDER_IMAGE` | `n8nio/node-patched:<version>-<commit>-dev` |
| `N8N_DEBIAN_BUILDER_IMAGE` | `n8nio/node-patched:<version>-debian-<commit>-dev` |
| `PC_BUILDER_IMAGE` | `n8nio/node-pc:<version>-<commit>-dev` |
| `RUNTIME_IMAGE` (`1.x` Dockerfile) | `n8nio/base:<Node 24 version>-<commit>` |
| `BUILDER_IMAGE` (`1.x` Dockerfile) | `n8nio/node-patched:<Node 24 version>-<commit>-dev` |

The `n8n`, `n8n-pc`, and `n8n-debian` images build on `n8nio/base` and copy
the compiled Node binaries from their `*-dev` builder image. The Debian runner
takes Node from `DEBIAN_BUILDER_IMAGE`. Both Debian targets
use the tested npm tree from the `npm-runtime` stage of the Alpine build.

`pnpm build:docker` uses the published base pins. `pnpm build:docker:clean`
sets `DOCKER_BUILD_BASE_IMAGE=true` to build and consume the checked-out bases.
To test all six images after `pnpm build:n8n`, run
`DOCKER_BUILD_BASE_IMAGE=true docker buildx bake -f docker/docker-bake.hcl --load release`.

| Image | Inputs (PR 1) | Pins (PR 2) |
|---|---|---|
| `n8nio/base` | `NODE_VERSION`, `ALPINE_IMAGE`, `n8n-base/Dockerfile` (alpine) | `RUNTIME_IMAGE` |
| `n8nio/base:*-debian` | `NODE_VERSION`, `DEBIAN_IMAGE`, `ALPINE_IMAGE` (fonts), `n8n-base/Dockerfile` (debian) | `DEBIAN_RUNTIME_IMAGE` |
| `n8nio/node-pc` | `NODE_VERSION`, `ALPINE_IMAGE`, `node-pc/Dockerfile`, `node-pc/patches/*`, `node-pc/check-v8-patches.js` | `PC_BUILDER_IMAGE` |
| `n8nio/node-patched` (Node 24) | `NODE_24_VERSION`, `ALPINE_IMAGE`, and the `node-pc` files | `BUILDER_IMAGE` in `docker/images/n8n/Dockerfile` on the `1.x` branch |
| `n8nio/node-patched` (Node 26) | `NODE_VERSION`, `ALPINE_IMAGE`, and the `node-pc` files | `N8N_BUILDER_IMAGE` |
| `n8nio/node-patched` (Node 26, Debian) | `NODE_VERSION`, `DEBIAN_IMAGE`, and the `node-pc` files | `N8N_DEBIAN_BUILDER_IMAGE` |

- A push to master publishes an image only when its inputs changed. A pin PR
  changes no input of the image that it pins, so the tag stays on the pin.
- `n8nio/node-pc` and `n8nio/node-patched` do not depend on `RUNTIME_IMAGE`.
  A runtime package rebuild does not compile Node. An upstream OS digest
  change also rebuilds the Node builders that use that digest.
- Only master publishes. The workflows stop a dispatch with `push` on another
  branch.
- A dispatch on master with `push` always publishes. Use it when a publish run
  failed, when only the workflow changed, or to get patched OS packages. Then
  pin the new digest. Set `targets` to build only some bases, so the tags of
  the other bases stay on their digests.
- `sec-base-image-refresh.yml` dispatches `build-base-image.yml` for the
  Alpine base when a package that the base installs has a fix. If the rebuilt base has
  fewer findings, it pins the base after the rebuild gate of
  `REBUILD_GATE_HOURS` (24 hours). A manual run does not wait. Otherwise, it
  sends an alert.

The `node-patched-26` and `node-patched-26-debian` targets use the same Node
version as `node-pc`, with pointer compression off. The workflow builds each
variant on native amd64 and arm64 runners. It publishes the Debian builder as
`n8nio/node-patched:<version>-debian-<commit>-dev`, separate from the Alpine
tags.

### Example: a new Node version

1. Change `NODE_VERSION`, `BUILDER_IMAGE`, and
   `DEBIAN_BUILDER_IMAGE`. Master publishes the new bases (`n8nio/base`),
   `n8nio/node-pc:*-dev`, and `n8nio/node-patched:*-dev`. CI reads
   `NODE_VERSION`, so no workflow changes. For a newer minor or patch of the
   same major, `sec-base-image-refresh.yml` opens this PR
   (`build: Update Node to <version>`) when every pin publishes the version.
   A newer minor comes first, at its newest patch (for example 26.13.1 to
   26.14.2). A new major stays a manual change.
2. Pin `RUNTIME_IMAGE`, `DEBIAN_RUNTIME_IMAGE`, `N8N_BUILDER_IMAGE`,
   `N8N_DEBIAN_BUILDER_IMAGE`, and `PC_BUILDER_IMAGE` in one PR. This moves the
   Alpine and Debian images to the new Node together. After the merge of the
   Node PR, `sec-base-image-refresh.yml` opens the pin PR when both workflows
   publish their images.

For a Node 24 update, change `NODE_24_VERSION`. After
master publishes `n8nio/base` and `n8nio/node-patched:*-dev`, pin
`RUNTIME_IMAGE` and `BUILDER_IMAGE` in the `1.x` Dockerfile.

Keep the Alpine, Node and Python images on the same Alpine release line.
Pin `alpine:<major>.<minor>` by digest so the refresh can find patch releases.
Automatic updates require a verified publisher and a digest that is at least
`UPSTREAM_GATE_HOURS` old (24 hours). `sec-base-image-refresh.yml` sets the hours.
The package gate applies the same hours to the OS packages that `n8nio/base`
upgrades. When the OS repository has a fix for an inherited package, the refresh
opens the upgrades PR (`base-image-refresh/upgrades`) before a new digest of the
OS image comes. It does not run a full `apk upgrade` or `apt-get upgrade`:

- Alpine: `ALPINE_UPGRADES` lists `pkg>=version`. A version passes the gate when
  its build time in the APKINDEX is older than the gate on amd64 and arm64.
- Debian: every apt command of the base reads snapshot.debian.org at
  `DEBIAN_SNAPSHOT`, so the same commit always installs the same packages. The
  snapshot moves to `now - UPSTREAM_GATE_HOURS` when it fixes a finding, and
  `DEBIAN_UPGRADES` lists the inherited packages as `pkg=version`. The snapshot
  is never older than the build time of `DEBIAN_IMAGE`.

A change of these build args builds the base again, and the chain PR pins it.
When a new digest of the OS image has the fix, the package leaves the list.

The Alpine runners image builds on `PYTHON_IMAGE`, not on `n8nio/base`. The
refresh writes its list, `PYTHON_ALPINE_UPGRADES`, with the same format and the
same package gate, from the findings of `PYTHON_IMAGE`. It leaves out the
packages that the Dockerfile removes with `apk del apk-tools`. If you change that
command, update `removes` in `base-image-upgrades.mjs`. The list has its own PR
(`base-image-refresh/runners-upgrades`), because it can go to a release branch,
and the lists of `n8nio/base` cannot. The next build of the runners image takes a
change of the list. No pin PR is necessary. A package leaves the list on master
when `PYTHON_IMAGE` has the fix. The backport labels copy the removal to the
release branches too. If the backport of `PYTHON_IMAGE` stops, that branch can lose
the fix. `#updates-security` gets an alert for the stopped backport.

The branch of a refresh PR tells whether it auto-merges. A PR on
`base-image-refresh/review` or `base-image-refresh/review-*` waits for a person.
Any other refresh PR auto-merges after its Docker smoke test. If you add a
refresh PR, add its branch to the lists in `base-image-alerts.mjs`.

The refresh sets the backport labels of its PRs, and `backport.yml` copies each
merged PR to the release branches:

- The digest, Node and Python PRs and the upgrades PR of the runners get
  `Backport to v2`, `Backport to Beta` and `Backport to Stable`. 3.7 has no
  `PYTHON_ALPINE_UPGRADES`, because its runners build runs `apk upgrade`. Close
  the backport of the runners upgrades to 3.7.
- The chain and rebuild PRs get the same labels only when the Dockerfiles in
  `docker/images/n8n-base` or `docker/images/node-pc` did not change between the
  old pin and the new pin. Otherwise the PR body tells the reason, and a person
  decides how the release branches get the images.
- The upgrades PR of `n8nio/base` gets no label, because its lists exist only on
  master.

Update Python and distroless pins in one PR. The refresh checks the distroless
signature and the SLSA provenance of Docker Official Images on both platforms.
For a newer Python patch or minor of the same major,
`sec-base-image-refresh.yml` opens a PR (`build: Update Python to <version>`)
that changes `PYTHON_IMAGE` and `DEBIAN_PYTHON_IMAGE` together, when both
images publish the version. A newer minor comes first, at its newest patch,
and also changes `.python-version` of `@n8n/task-runner-python`. A person
reviews a newer minor. A new major stays a manual change.

Docker imports `debian:<codename>-slim` from OCI artifacts. If there is no
provenance, the refresh checks the index digest and compares both platform
manifests with `<codename>/slim/oci/index.json` at the commits in the
[official catalog](https://github.com/docker-library/official-images/blob/master/library/debian).
This verifies the imported content, not the build process. If the catalog and
registry disagree, the refresh sends an alert and does not open a PR for that
digest. Docker Hub gives a push time only for the current tag digest. The
refresh waits for the upstream gate rather than use an older digest without that evidence.
A manual run skips only the age check, not the publisher check.
