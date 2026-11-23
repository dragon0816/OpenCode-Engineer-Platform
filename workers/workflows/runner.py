"""Drive one OEP workflow inside the controlled Windows worker job."""

from oep_plugin import call


def run(step_count):
    for index in range(step_count):
        call("workflow.step", index=index)
    return {"steps": step_count}
