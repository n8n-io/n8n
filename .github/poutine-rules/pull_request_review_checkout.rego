# METADATA
# title: Pull Request Review Checkout Without Base Ref
# description: |-
#   Workflows triggered by pull_request_review run in the base repository context.
#   Pin actions/checkout to the base ref so the job does not check out PR code.
# custom:
#   level: error
package rules.pull_request_review_checkout

import data.poutine
import rego.v1

rule := poutine.rule(rego.metadata.chain())

has_pull_request_review_trigger(workflow) if {
	event := workflow.events[_]
	event.name == "pull_request_review"
}

is_checkout_step(step) if {
	startswith(step.uses, "actions/checkout@")
}

is_safe_base_ref(ref) if {
	contains(ref, "pull_request.base")
}

is_safe_base_ref(ref) if {
	ref == "master"
}

is_safe_base_ref(ref) if {
	ref == "refs/heads/master"
}

is_untrusted_ref(step) if {
	not step.with_ref
}

is_untrusted_ref(step) if {
	step.with_ref == ""
}

is_untrusted_ref(step) if {
	ref := step.with_ref
	ref != ""
	not is_safe_base_ref(ref)
}

results contains poutine.finding(rule, pkg.purl, {
	"path": workflow.path,
	"job": job.id,
	"step": i,
	"details": "actions/checkout on pull_request_review must pin to a trusted base ref",
}) if {
	pkg := input.packages[_]
	workflow := pkg.github_actions_workflows[_]
	has_pull_request_review_trigger(workflow)
	job := workflow.jobs[_]
	step := job.steps[i]
	is_checkout_step(step)
	is_untrusted_ref(step)
}
