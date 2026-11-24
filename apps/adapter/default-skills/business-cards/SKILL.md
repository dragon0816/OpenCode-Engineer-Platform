---
name: business-cards
description: Read business cards and email signatures, find contacts, manage reporting lines, and draw organization charts.
---

<!-- Adapted from src/capabilities/business_cards/manifest.py in dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a. -->

Use the available business-cards Workflows. For a card photo, offer add-card. For a pasted signature, offer add-from-signature. For selected .eml or .msg files, offer harvest-signatures. Show the candidate numbers and offer store-candidates with the harvest run ID and the owner’s selection.

Find a contact before proposing corrections or reporting lines when you need to disambiguate a name. Use find, list, history or proposals to answer specific questions. Use set-status only when the owner explicitly identifies a departure or return. Use undo with the change ID shown in history. Draw the chart from the approved contacts with org-chart.

Every change submits a proposal. Ask the owner to open Review, check the exact change, and approve or reject it. Use the workflow checkpoint to continue afterward. Describe records as saved only when their review status is approved. When fields look ambiguous, ask the owner to check the source. Offer edit-person for approved contacts that need corrections. Share only the contact details needed to answer the request.
