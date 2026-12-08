# Synthetic plugin fixtures

Claude Code-format plugins (外掛) for the phase 2 install tests. All content is synthetic.

- `synthetic-notes`: two Skills (one uses `${CLAUDE_PLUGIN_ROOT}` and a text resource), one command, one agent template,
  one stdio MCP server (`servers/echo.mjs`), `hooks/hooks.json` with two events, a `bin/` file and an unknown manifest key.
  The hook script would write `hook-ran.marker`; tests check that it never appears.
- `synthetic-remote`: one remote MCP server with a `${user_config.token}` header. The host `mcp.example.invalid` is never contacted.
- `bad/*`: install errors. The tests add the junction (`bad/symlink`) and the oversized file (`bad/oversize`) at run time,
  in a temporary copy, so the repository holds neither.
