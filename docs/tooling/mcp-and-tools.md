# Free MCP servers and tools (optional)

Only free and open-source tools. Versions and install commands change, so check each project's page before installing. Never connect any of these to production data or real customer data.

| Tool | Why | Cost | Works in |
|---|---|---|---|
| **Context7 MCP** | Gives the agent up-to-date library docs so it stops guessing APIs (very useful for Gemini) | Free tier | Claude Code, Antigravity |
| **Playwright MCP** | Agent can open the app, click through screens and check the UI | Free, open source | Claude Code, Antigravity |
| **GitHub CLI (`gh`)** | PRs, issues, checks from the terminal. Often better than a GitHub MCP, uses fewer tokens | Free | Both |
| **Postgres MCP (read-only)** | Lets the agent inspect the local dev database schema. Use a read-only user on the dev DB only | Free, open source | Both |

## Setup notes
- Claude Code: project-level MCP servers go in `.mcp.json` at the repo root. A sample is in `.mcp.json.example`. Rename it to `.mcp.json` when you are ready and review each server first.
- Antigravity: add MCP servers from its MCP settings (it keeps them in `mcp_config.json` under your `~/.gemini/` folder). Copy the same `command` and `args` from the sample.
- Do not put API keys in the repo. Put them in your environment.

## Already built-in, no install needed
Both tools can read and edit files, run shell commands and search the repo. Skills in `.agents/skills/` give them the project workflows.

## Not recommended now
Paid plugins, MCP servers that need a paid plan, anything that sends source code or customer data to an unknown service.
