# Every n8n image build uses this file. `pnpm build:docker` and CI both drive
# these targets, so a pin changed here changes both.
#
# All base image pins are here. The Dockerfiles have no defaults for them. Keep
# each pin a plain string: the podman path of scripts/dockerize-n8n.mjs reads
# them as text. To change n8nio/base or n8nio/node-pc, read docker/AGENTS.md.

variable "NODE_VERSION" { default = "26.13.1" }

# n8nio/base builds on these. The tag of each base is the Node version of its
# DHI ref. The Node 24 base supplies the 1.x runtime image.
variable "DHI_REF" {
  default = "dhi.io/node:26.13.1-alpine3.24-dev@sha256:412e3bc9b800be259ad2896295f9ed7379e1a2e4a8711b73d6fb00f4afcb25aa"
}
variable "DEBIAN_DHI_REF" {
  default = "dhi.io/node:26.13.1-debian13-dev@sha256:aa3cbc788649f30572305085360fb709e3a16eee16a533de71c671d88a9c5a3b"
}
variable "NODE_22_DHI_REF" {
  default = "dhi.io/node:22.23.4-alpine3.24-dev@sha256:6074fc885bbf6a1c707d16189076cd2b9d989095abfc4f3f973dac93455bdae5"
}
variable "NODE_24_DHI_REF" {
  default = "dhi.io/node:24.22.2-alpine3.24-dev@sha256:e640b13bfdb3befe5820fde98520aba1d81de96ebb5237f1f3a166352924707a"
}

variable "BUILDER_IMAGE" {
  default = "node:26.13.1-alpine3.24@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5"
}
variable "DEBIAN_BUILDER_IMAGE" {
  default = "node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5"
}

# Published by build-base-image.yml on master.
variable "RUNTIME_IMAGE" {
  default = "n8nio/base:26.13.1-5a2083cbed85fb0715f7adbf1b8f855848057f29@sha256:9b98fef7dc786a6dc49af6ae08759e750afa381e9d0ec9d5d28820983c96e206"
}
variable "DEBIAN_RUNTIME_IMAGE" {
  default = "n8nio/base:26.13.1-debian-3c9adfcdfbf49322e5b048473ab5a2675a59e534@sha256:65c9c1c2e332940225c81db3e6ae3422eaaebe535408aab5a1fa282701467dd5"
}

# Published by build-node-pc-image.yml on master. The n8n image compiles native
# addons in these images and copies their compiled Node onto RUNTIME_IMAGE.
variable "N8N_BUILDER_IMAGE" {
  default = "n8nio/node-patched:26.13.1-5a2083cbed85fb0715f7adbf1b8f855848057f29-dev@sha256:2230e51db7466ee424020c2877aeaeb0699cba7e463910ecaf3b08e66669f8f8"
}
variable "N8N_DEBIAN_BUILDER_IMAGE" {
  default = "n8nio/node-patched:26.13.1-debian-5a77469a2f8a5de378cb0a4a361168208cfc6aee-dev@sha256:bf87d668cd7564035fc9759fd5dd406a7ca694ad62e5f0d24ee53b841522c50e"
}
variable "PC_BUILDER_IMAGE" {
  default = "n8nio/node-pc:26.13.1-5a2083cbed85fb0715f7adbf1b8f855848057f29-dev@sha256:86bb45b9601c977cc56eadb08698d1f8639a01524b835151f396ff55cc746fde"
}

# Input of n8nio/node-patched for the 1.x image.
# build-node-pc-image.yml publishes node-patched on master.
variable "NODE_24_VERSION" { default = "24.22.3" }

# Other base images. The runners take their Python version from the image tag.
variable "ALPINE_IMAGE" {
  default = "alpine:3.24.3@sha256:be2656061b536c1883c4034790e21d0a09c5aaaf51968b89368a3c0371ea2c9a"
}
variable "DEBIAN_IMAGE" {
  default = "debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0"
}
variable "PYTHON_IMAGE" {
  default = "python:3.13.18-alpine3.24@sha256:7984cf56ceaddebe4fefeb75d64000b9f45d8b77b11a09b24524da6cdc3af0c8"
}
# Debian 13, the release of the distroless runtime. That image runs the glibc
# of this Python image.
variable "DEBIAN_PYTHON_IMAGE" {
  default = "python:3.13.18-slim-trixie@sha256:7249d5587b78209a006dc4a3b5340678f84ea729239193aa559962cd8c1fce50"
}
variable "DISTROLESS_BASE_IMAGE" {
  default = "gcr.io/distroless/cc-debian13:latest@sha256:2ff50a5ca32d33e00b1889977ea63e1baec14ae20cc6e0d4eb7559cf788934a0"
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

# dhi.io/node:26.13.0-alpine3.24-dev@sha256:... -> 26.13.0
function "dhi_node_version" {
  params = [ref]
  result = regex("^dhi\\.io/node:([0-9.]+)-", ref)[0]
}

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
  args = {
    BUILDER_IMAGE              = N8N_BUILDER_IMAGE
    RUNTIME_IMAGE              = RUNTIME_IMAGE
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

target "n8n-debian" {
  inherits   = ["_app"]
  dockerfile = "docker/images/n8n/Dockerfile.debian"
  tags       = tags(N8N_DEBIAN_TAGS, "${IMAGE_BASE_NAME}:${IMAGE_TAG}-debian")
  args = {
    BUILDER_IMAGE = N8N_DEBIAN_BUILDER_IMAGE
    RUNTIME_IMAGE = DEBIAN_RUNTIME_IMAGE
  }
}

target "runners" {
  inherits   = ["_app"]
  dockerfile = "docker/images/runners/Dockerfile"
  tags       = tags(RUNNERS_TAGS, "${RUNNERS_IMAGE_BASE_NAME}:${IMAGE_TAG}")
  args = {
    NODE_IMAGE   = BUILDER_IMAGE
    PYTHON_IMAGE = PYTHON_IMAGE
    ALPINE_IMAGE = ALPINE_IMAGE
  }
}

target "runners-debian" {
  inherits   = ["_app"]
  dockerfile = "docker/images/runners/Dockerfile.debian"
  tags       = tags(RUNNERS_DEBIAN_TAGS, "${RUNNERS_IMAGE_BASE_NAME}:${IMAGE_TAG}-debian")
  args = {
    BUILDER_IMAGE  = DEBIAN_BUILDER_IMAGE
    RUNTIME_IMAGE  = DEBIAN_RUNTIME_IMAGE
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
  args       = { DHI_REF = DHI_REF }
  tags       = tags(BASE_TAGS, "n8nio/base:${dhi_node_version(DHI_REF)}")
}

target "base-debian" {
  inherits   = ["_context"]
  dockerfile = "docker/images/n8n-base/Dockerfile.debian"
  args = {
    DHI_REF      = DEBIAN_DHI_REF
    ALPINE_IMAGE = ALPINE_IMAGE
  }
  tags = tags(BASE_DEBIAN_TAGS, "n8nio/base:${dhi_node_version(DEBIAN_DHI_REF)}-debian")
}

target "base-node-22" {
  inherits = ["base"]
  args     = { DHI_REF = NODE_22_DHI_REF }
  tags     = ["n8nio/base:22"]
}

target "base-node-24" {
  inherits = ["base"]
  args     = { DHI_REF = NODE_24_DHI_REF }
  tags     = ["n8nio/base:${dhi_node_version(NODE_24_DHI_REF)}"]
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
