# Every n8n image build uses this file. `pnpm build:docker` and CI both drive
# these targets, so a pin changed here changes both.
#
# All base image pins are here. The Dockerfiles have no defaults for them. Keep
# each pin a plain string: the podman path of scripts/dockerize-n8n.mjs reads
# them as text. To change n8nio/base or n8nio/node-pc, read docker/AGENTS.md.

variable "NODE_VERSION" { default = "26.15.1" }

# n8nio/base builds on these. The tag of each base is the Node version of its
# DHI ref. The Node 24 base supplies the 1.x runtime image.
variable "DHI_REF" {
  default = "dhi.io/node:26.15.1-alpine3.24-dev@sha256:d9b59da285a6c5255d73d6389f68760f9b927d9c4056fc51771669b017330c6a"
}
variable "DEBIAN_DHI_REF" {
  default = "dhi.io/node:26.15.1-debian13-dev@sha256:f18d00685700b0c3400b530121ebe0b741f8b0fa0ec91ac609d1d7760ef7612f"
}
variable "NODE_22_DHI_REF" {
  default = "dhi.io/node:22.23.4-alpine3.24-dev@sha256:6074fc885bbf6a1c707d16189076cd2b9d989095abfc4f3f973dac93455bdae5"
}
variable "NODE_24_DHI_REF" {
  default = "dhi.io/node:24.22.2-alpine3.24-dev@sha256:e640b13bfdb3befe5820fde98520aba1d81de96ebb5237f1f3a166352924707a"
}

variable "BUILDER_IMAGE" {
  default = "node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33"
}
variable "DEBIAN_BUILDER_IMAGE" {
  default = "node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e"
}

# Published by build-base-image.yml on master.
variable "RUNTIME_IMAGE" {
  default = "n8nio/base:26.15.1-65f02f4c1d0e46508391b889eec4271d8b48bce8@sha256:247f0a5a983f6a7f8b10bbf91e0f1c0b8946fbf89315d078e7ba9dcc52333c7d"
}
variable "DEBIAN_RUNTIME_IMAGE" {
  default = "n8nio/base:26.15.1-debian-8e9b089a48b827c248127b1c4f818ddd65069583@sha256:ade25b0f2417ddcc5d229637039e258888a0d2ca3b595d5d4143af63e534d108"
}

# Published by build-node-pc-image.yml on master. The n8n image compiles native
# addons in these images and copies their compiled Node onto RUNTIME_IMAGE.
variable "N8N_BUILDER_IMAGE" {
  default = "n8nio/node-patched:26.15.1-817dda53c83f7904f1f24bc5f33c8bfce9a924b3-dev@sha256:0480e8be0186f2409355dde810e0c0413991b125ef71de3d4bd2740ac40df4c6"
}
variable "N8N_DEBIAN_BUILDER_IMAGE" {
  default = "n8nio/node-patched:26.15.1-debian-8e9b089a48b827c248127b1c4f818ddd65069583-dev@sha256:9ae24c129f806e240e36a7110a03baa30a05ad5fceb3820be6e2f2de2b48dbe3"
}
variable "PC_BUILDER_IMAGE" {
  default = "n8nio/node-pc:26.15.1-817dda53c83f7904f1f24bc5f33c8bfce9a924b3-dev@sha256:21db4e174c75c9f3fbd9ec9b0e7d47198b9e96c29dd1e67d7be0bea94a6cefce"
}

# Input of n8nio/node-patched for the 1.x image.
# build-node-pc-image.yml publishes node-patched on master.
variable "NODE_24_VERSION" { default = "24.22.3" }

# Other base images. The runners take their Python version from the image tag.
variable "ALPINE_IMAGE" {
  default = "alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc"
}
variable "DEBIAN_IMAGE" {
  default = "debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979"
}
variable "PYTHON_IMAGE" {
  default = "python:3.15.3-alpine3.25@sha256:13776e2caf0d34b5e76aedb7cec8682d4912b694e2cfda15ec7391124c1d211b"
}
<<<<<<< HEAD
# Debian 13, the release of the distroless runtime. That image runs the glibc
# of this Python image.
=======
# As ALPINE_UPGRADES, for the packages that the Alpine runners image inherits from
# PYTHON_IMAGE. sec-base-image-refresh.yml writes this list (see docker/AGENTS.md).
variable "PYTHON_ALPINE_UPGRADES" {
  default = "busybox>=1.38.0-r13 busybox-binsh>=1.38.0-r13 sqlite-libs>=3.54.1-r2 ssl_client>=1.38.0-r13"
}
# Match Debian 13 in distroless. The runtime keeps the distroless loader and libc.
>>>>>>> a92b57529 (build: Upgrade the OS packages of n8nio/runners that have a fix (#49104))
variable "DEBIAN_PYTHON_IMAGE" {
  default = "python:3.15.3-slim-trixie@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a"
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
