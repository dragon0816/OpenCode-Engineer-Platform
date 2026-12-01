import base64
import os

from oep_plugin import BrokerError, call


def error(method, **params):
    try:
        call(method, **params)
    except BrokerError as exc:
        return str(exc)
    raise AssertionError("Expected broker rejection")


def run(value):
    if value.get("checkEnvironment"):
        assert error("knowledge.editions.list") == "runtime-forbidden"
        return {"credentials": sorted(name for name in os.environ if name.startswith("OEP_CREDENTIAL_"))}
    token = os.environ["OEP_CREDENTIAL_SYNTHETIC_DEPLOY"]
    assert "OEP_CREDENTIAL_SYNTHETIC_OTHER" not in os.environ
    denied = error("network.request", url="https://undeclared.example.invalid/blocked")
    assert denied == "runtime-forbidden"
    assert error("network.request", url="https://deploy.example.invalid/redirect") == "network-failed"
    response = call("network.request", url="https://deploy.example.invalid/update", method="POST",
                    headers={"Authorization": "Bearer " + token},
                    bodyBase64=base64.b64encode(b"synthetic dashboard bytes").decode())
    assert response["status"] == 201
    assert base64.b64decode(response["bodyBase64"]) == b"synthetic receipt"
    assert error("event.post", type="knowledge.edition.activated", payload={}) == "event-undeclared"
    event = value.get("event")
    edition = event["payload"] if event else call("knowledge.editions.list")["editions"][0]
    page = call("knowledge.cards.list", editionId=edition["editionId"], limit=1)
    card_id = page["cards"][0]["id"]
    if event:
        draft = call("drafts.create", reviewType="oep.synthetic.review", title="Synthetic derived edition")
        proposal = {"title": "Synthetic derived card", "fields": {"measurement": {"value": "amber", "quote": "card-1"}}}
        assert error("reviews.propose", draft=draft["id"], editionId=edition["editionId"], cardIds=["missing"],
                     proposal=proposal) == "runtime-forbidden"
        assert call("reviews.propose", draft=draft["id"], editionId=edition["editionId"], cardIds=[card_id],
                    proposal=proposal)["queued"] is True
    return {"card": card_id, "nextCursor": page["nextCursor"],
            "echo": token, "wrapped": base64.b64encode(("wrapped=" + token).encode()).decode()}
