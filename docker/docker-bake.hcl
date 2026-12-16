# Every n8n image build uses this file. `pnpm build:docker` and CI both drive
# these targets, so a pin changed here changes both.
#
# All base image pins are here. The Dockerfiles have no defaults for them. Keep
# each pin a plain string: the podman path of scripts/dockerize-n8n.mjs reads
# them as text. To change n8nio/base or n8nio/node-pc, read docker/AGENTS.md.

variable "NODE_VERSION" { default = "26.15.0" }

variable "BUILDER_IMAGE" {
  default = "node:26.15.0-alpine3.25@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e"
}
variable "DEBIAN_BUILDER_IMAGE" {
  default = "node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818"
}

# Published by build-base-image.yml on master.
variable "RUNTIME_IMAGE" {
  default = "n8nio/base:26.15.0-fdb0abc9a175476763d1e18ad53cbadc5dcf8240@sha256:07dba57197f80dd8664462a2565f6c5131d9af034cf0965b0b542b4bfc748af8"
}
variable "DEBIAN_RUNTIME_IMAGE" {
  default = "n8nio/base:26.15.0-debian-201678600c1be94bc02ca525f255bf70ba7e984d@sha256:48faba35eb269e2fae1479048820e6c48b1593ccd285fa40ec5d06d312b7a70d"
}

# Published by build-node-pc-image.yml on master. The n8n image compiles native
# addons in these images and copies their compiled Node onto RUNTIME_IMAGE.
variable "N8N_BUILDER_IMAGE" {
  default = "n8nio/node-patched:26.15.0-fdb0abc9a175476763d1e18ad53cbadc5dcf8240-dev@sha256:fcff9864f717a3b51fda3debefa1504eefd7d03a9a73d201c7dc6a8dded482a3"
}
variable "N8N_DEBIAN_BUILDER_IMAGE" {
  default = "n8nio/node-patched:26.15.0-debian-fdb0abc9a175476763d1e18ad53cbadc5dcf8240-dev@sha256:0a71b9d0a6a6c367d86f29a7131798893216548e50f9b6d8fc00fc4c6f863118"
}
variable "PC_BUILDER_IMAGE" {
  default = "n8nio/node-pc:26.15.0-fdb0abc9a175476763d1e18ad53cbadc5dcf8240-dev@sha256:17fd9a9c7dab3dfa2354b40d5166e47bb6601ac6df19c9eae2f0c550543dbfce"
}

# Input of n8nio/node-patched for the 1.x image.
# build-node-pc-image.yml publishes node-patched on master.
variable "NODE_24_VERSION" { default = "24.24.0" }

# The three runner targets use the same uv release.
variable "UV_VERSION" { default = "0.13.15" }

# Other base images. The runners take their Python version from the image tag.
variable "ALPINE_IMAGE" {
  default = "alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc"
}
variable "DEBIAN_IMAGE" {
  default = "debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0"
}
variable "PYTHON_IMAGE" {
  default = "python:3.13.18-alpine3.25@sha256:b47659d21a60135f52f162f9a9234784dcef99bdbaf6cd57c8486bfd0eddb29d"
}
# Match Debian 13 in distroless. The runtime keeps the distroless loader and libc.
variable "DEBIAN_PYTHON_IMAGE" {
  default = "python:3.13.18-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7"
}
variable "DISTROLESS_BASE_IMAGE" {
  default = "gcr.io/distroless/cc-debian13:latest@sha256:d3060f1f46d2e4b2e11b5dfc1244df4402ec9f3e3cc2ecca5eae6bd1ee76890a"
}

variable "N8N_VERSION" { default = "snapshot" }
variable "N8N_RELEASE_TYPE" { default = "dev" }

variable "IMAGE_BASE_NAME" { default = "n8nio/n8n" }
variable "IMAGE_TAG" { default = "local" }
variable "RUNNERS_IMAGE_BASE_NAME" { default = "n8nio/runners" }

variable "N8N_TAGS" { default = "" }
variable "N8N_PC_TAGS" { default = "" }
variable "N8N_DEBIAN_TAGS" { default = "" }
variable "RUNNERS_TAGS" { default = "" }
variable "RUNNERS_DISTROLESS_TAGS" { default = "" }
variable "RUNNERS_DEBIAN_TAGS" { default = "" }
variable "BASE_TAGS" { default = "" }
variable "BASE_DEBIAN_TAGS" { default = "" }

variable "PLATFORMS" { default = "" }

function "tags" {
  params = [override, fallback]
  result = override != "" ? split(",", override) : [fallback]
}

# Clean builds test the checked-out bases. Releases consume published digests.
variable "DOCKER_BUILD_BASE_IMAGE" { default = false }

# python:3.13.18-slim-trixie@sha256:... -> 3.13
function "python_version" {
  params = [image]
  result = regex("^python:([0-9]+\\.[0-9]+)", image)[0]
}

target "_context" {
  context = "."
  # BAKE_LOCAL_PLATFORM gives the host platform. On macOS it reads
  # `darwin/arm64/v8`. These images are linux, so use the architecture only.
  platforms = PLATFORMS != "" ? split(",", PLATFORMS) : ["linux/${split("/", BAKE_LOCAL_PLATFORM)[1]}"]
}

target "_app" {
  inherits = ["_context"]
  args = {
    NODE_VERSION     = NODE_VERSION
    N8N_VERSION      = N8N_VERSION
    N8N_RELEASE_TYPE = N8N_RELEASE_TYPE
  }
}

target "n8n" {
  inherits   = ["_app"]
  dockerfile = "docker/images/n8n/Dockerfile"
  tags       = tags(N8N_TAGS, "${IMAGE_BASE_NAME}:${IMAGE_TAG}")
  contexts   = DOCKER_BUILD_BASE_IMAGE ? { runtime-base = "target:base" } : {}
  args = {
    BUILDER_IMAGE              = N8N_BUILDER_IMAGE
    RUNTIME_IMAGE              = DOCKER_BUILD_BASE_IMAGE ? "runtime-base" : RUNTIME_IMAGE
    ENABLE_POINTER_COMPRESSION = "false"
  }
}

target "n8n-pc" {
  inherits = ["n8n"]
  tags     = tags(N8N_PC_TAGS, "${IMAGE_BASE_NAME}:${IMAGE_TAG}-pc")
  args = {
    BUILDER_IMAGE              = PC_BUILDER_IMAGE
    ENABLE_POINTER_COMPRESSION = "true"
    IMAGE_DESCRIPTION          = "Workflow Automation Tool (pointer-compressed variant, internal to n8n Cloud, no support or stability guarantees)"
  }
}

# The npm tree is pure JavaScript. Share the tested tree with both Debian images.
target "npm-runtime" {
  inherits   = ["_context"]
  dockerfile = "docker/images/n8n/Dockerfile"
  target     = "npm-runtime"
  args       = { BUILDER_IMAGE = N8N_BUILDER_IMAGE, RUNTIME_IMAGE = RUNTIME_IMAGE }
}

target "_debian" {
  inherits = ["_app"]
  contexts = merge({ npm-runtime = "target:npm-runtime" }, DOCKER_BUILD_BASE_IMAGE ? { runtime-base = "target:base-debian" } : {})
  args     = { RUNTIME_IMAGE = DOCKER_BUILD_BASE_IMAGE ? "runtime-base" : DEBIAN_RUNTIME_IMAGE }
}

target "n8n-debian" {
  inherits   = ["_debian"]
  dockerfile = "docker/images/n8n/Dockerfile.debian"
  tags       = tags(N8N_DEBIAN_TAGS, "${IMAGE_BASE_NAME}:${IMAGE_TAG}-debian")
  args       = { BUILDER_IMAGE = N8N_DEBIAN_BUILDER_IMAGE }
}

target "runners" {
  inherits   = ["_app"]
  dockerfile = "docker/images/runners/Dockerfile"
  tags       = tags(RUNNERS_TAGS, "${RUNNERS_IMAGE_BASE_NAME}:${IMAGE_TAG}")
  args = {
    UV_VERSION   = UV_VERSION
    NODE_IMAGE   = BUILDER_IMAGE
    PYTHON_IMAGE = PYTHON_IMAGE
    ALPINE_IMAGE = ALPINE_IMAGE
  }
}

target "runners-debian" {
  inherits   = ["_debian"]
  dockerfile = "docker/images/runners/Dockerfile.debian"
  tags       = tags(RUNNERS_DEBIAN_TAGS, "${RUNNERS_IMAGE_BASE_NAME}:${IMAGE_TAG}-debian")
  args = {
    UV_VERSION     = UV_VERSION
    BUILDER_IMAGE  = DEBIAN_BUILDER_IMAGE
    PYTHON_IMAGE   = DEBIAN_PYTHON_IMAGE
    PYTHON_VERSION = python_version(DEBIAN_PYTHON_IMAGE)
    ALPINE_IMAGE   = ALPINE_IMAGE
  }
}

# Every stage that supplies runtime files is on Debian 13, the release of the
# distroless runtime.
target "runners-distroless" {
  inherits   = ["_app"]
  dockerfile = "docker/images/runners/Dockerfile.distroless"
  tags       = tags(RUNNERS_DISTROLESS_TAGS, "${RUNNERS_IMAGE_BASE_NAME}:${IMAGE_TAG}-distroless")
  args = {
    UV_VERSION            = UV_VERSION
    NODE_IMAGE            = DEBIAN_BUILDER_IMAGE
    PYTHON_IMAGE          = DEBIAN_PYTHON_IMAGE
    PYTHON_VERSION        = python_version(DEBIAN_PYTHON_IMAGE)
    ALPINE_IMAGE          = ALPINE_IMAGE
    DISTROLESS_BASE_IMAGE = DISTROLESS_BASE_IMAGE
  }
}

target "base" {
  inherits   = ["_context"]
  dockerfile = "docker/images/n8n-base/Dockerfile"
  target     = "alpine"
  args       = { ALPINE_IMAGE = ALPINE_IMAGE, NODE_VERSION = NODE_VERSION }
  tags       = tags(BASE_TAGS, "n8nio/base:${NODE_VERSION}")
}

target "base-debian" {
  inherits = ["base"]
  target   = "debian"
  args     = { DEBIAN_IMAGE = DEBIAN_IMAGE }
  tags     = tags(BASE_DEBIAN_TAGS, "n8nio/base:${NODE_VERSION}-debian")
}

target "base-node-22" {
  inherits = ["base"]
  args     = { NODE_VERSION = "22" }
  tags     = ["n8nio/base:22"]
}

target "base-node-24" {
  inherits = ["base"]
  args     = { NODE_VERSION = NODE_24_VERSION }
  tags     = ["n8nio/base:${NODE_24_VERSION}"]
}

# build-node-pc-image.yml builds the dev stage of all Node source builds and
# sets the tags. None of these depend on RUNTIME_IMAGE, so OS base refreshes
# do not recompile Node.
target "node-pc" {
  inherits   = ["_context"]
  dockerfile = "docker/images/node-pc/Dockerfile"
  target     = "dev"
  args = {
    NODE_VERSION               = NODE_VERSION
    BASE_IMAGE                 = ALPINE_IMAGE
    ENABLE_POINTER_COMPRESSION = "true"
  }
  tags = ["n8nio/node-pc:${NODE_VERSION}-dev"]
}

# Stock-configured Node 24 with the same V8 patches, for the 1.x image.
target "node-patched-24" {
  inherits = ["node-pc"]
  args = {
    NODE_VERSION               = NODE_24_VERSION
    ENABLE_POINTER_COMPRESSION = "false"
  }
  tags = ["n8nio/node-patched:${NODE_24_VERSION}-dev"]
}

# Stock-configured Node 26 with the same V8 patches, for the release images.
target "node-patched-26" {
  inherits = ["node-pc"]
  args = {
    ENABLE_POINTER_COMPRESSION = "false"
  }
  tags = ["n8nio/node-patched:${NODE_VERSION}-dev"]
}

target "node-patched-26-debian" {
  inherits = ["node-patched-26"]
  args = {
    BASE_IMAGE = DEBIAN_IMAGE
    BUILD_OS   = "debian"
  }
  tags = ["n8nio/node-patched:${NODE_VERSION}-debian-dev"]
}

group "default" { targets = ["n8n", "runners"] }
group "distroless" { targets = ["n8n", "runners", "runners-distroless"] }
group "all" { targets = ["base", "n8n", "runners", "runners-distroless"] }
group "release" { targets = ["n8n", "n8n-pc", "n8n-debian", "runners", "runners-distroless", "runners-debian"] }
