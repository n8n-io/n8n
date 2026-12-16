# Opt in with -f docker/docker-bake.hcl -f docker/docker-bake.candidate.hcl.
# Keep the release targets and their pins intact for a same-commit comparison.
group "candidate" {
  targets = ["candidate-n8n", "candidate-n8n-pc", "candidate-n8n-debian", "candidate-runners-debian", "candidate-runners", "candidate-runners-distroless"]
}

target "_runtime" {
  inherits   = ["_context"]
  dockerfile = "docker/images/n8n-base/Dockerfile.candidate"
  args = {
    ALPINE_IMAGE         = ALPINE_IMAGE
    DEBIAN_IMAGE         = DEBIAN_IMAGE
    DEBIAN_BUILDER_IMAGE = DEBIAN_BUILDER_IMAGE
    NODE_VERSION         = NODE_VERSION
  }
}

target "runtime-alpine" {
  inherits = ["_runtime"]
  target   = "alpine"
  tags     = ["local/n8n-runtime:hardened-alpine"]
}

target "runtime-debian" {
  inherits = ["_runtime"]
  target   = "debian"
  tags     = ["local/n8n-runtime:hardened-debian"]
}

# npm is JavaScript only. Use the existing offline-tested tree for both distros.
target "runtime-npm" {
  inherits = ["n8n"]
  target   = "npm-runtime"
  tags     = ["local/n8n-runtime:hardened-npm"]
}

target "runtime-debian-runner" {
  inherits = ["_runtime"]
  contexts = { candidate-npm = "target:runtime-npm" }
  target   = "debian-runner"
  tags     = ["local/n8n-runtime:hardened-debian-runner"]
}

target "candidate-n8n" {
  inherits = ["n8n"]
  contexts = { candidate-base = "target:runtime-alpine" }
  args     = { RUNTIME_IMAGE = "candidate-base" }
  tags     = ["local/n8n:hardened"]
}

target "candidate-n8n-pc" {
  inherits = ["n8n-pc"]
  contexts = { candidate-base = "target:runtime-alpine" }
  args     = { RUNTIME_IMAGE = "candidate-base" }
  tags     = ["local/n8n:hardened-pc"]
}

target "candidate-n8n-debian" {
  inherits = ["n8n-debian"]
  contexts = {
    candidate-base = "target:runtime-debian"
    candidate-npm  = "target:runtime-npm"
  }
  args = { RUNTIME_IMAGE = "candidate-base", NPM_SOURCE = "candidate-npm" }
  tags     = ["local/n8n:hardened-debian"]
}

target "candidate-runners-debian" {
  inherits = ["runners-debian"]
  contexts = { candidate-base = "target:runtime-debian-runner" }
  args     = { RUNTIME_IMAGE = "candidate-base" }
  tags     = ["local/runners:hardened-debian"]
}

# These runner targets already use non-DHI bases. Build the matching sidecars.
target "candidate-runners" {
  inherits = ["runners"]
  tags     = ["local/runners:hardened"]
}

target "candidate-runners-distroless" {
  inherits = ["runners-distroless"]
  tags     = ["local/runners:hardened-distroless"]
}
