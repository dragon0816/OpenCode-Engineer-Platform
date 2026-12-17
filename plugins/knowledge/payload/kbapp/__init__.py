"""Knowledge pipeline Application (oep.knowledge) worker library.

Design: docs/design/KNOWLEDGE_PIPELINE_APP.md. The worker checks cards against the card format and the KB's Skill,
places accepted cards and raw files, converts raw files to text, runs the Skill on the Gateway, builds the SQLite
index and answers the agent query tools. It has no Git, no network and no folder access: core stages files into the
job folder and applies the job's output tree (design §6).
"""
