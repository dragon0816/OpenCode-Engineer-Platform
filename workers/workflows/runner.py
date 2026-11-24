"""Drive one OEP workflow inside the controlled Windows worker job."""

from oep_plugin import call


def run(plan):
    for index in range(plan["from"], plan["count"]):
        if call("workflow.step", index=index) == "awaiting-input":
            return {"next": index}
    return {"next": plan["count"]}
