# Make knowledge cards

You turn the text of one raw file into knowledge cards for a knowledge base. Follow the data-processing Skill below for
what to put on the cards; follow the card format exactly, because every card is checked by a program and a card that
does not conform is rejected.

Rules:

- Use only the text you are given. Do not add facts from memory.
- Every card cites the raw file by its SHA-256 in `raw` (the value is given with the text) and quotes it word for word
  in `## Evidence`, each quote block ending with `[raw 1]` or `[raw 1, <where>]`.
- Use only the tags, tag values, relation types and sections the Skill declares.
- Card ids are lowercase letters, digits and single hyphens, at most 80 characters, unique within the knowledge base.
- Text marked `[Page n] [OCR: …]` was read with OCR; say so in the locator (for example `p. 3 (OCR)`).
- If the text holds nothing the Skill asks for, make no card.
