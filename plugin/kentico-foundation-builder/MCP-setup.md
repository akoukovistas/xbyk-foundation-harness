# MCP server setup

This plugin uses the MCP servers listed below. Add them to your AI coding assistant **before** the session in which you build, and restart the assistant after adding them.

| Server | Provides | Status |
|---|---|---|
| [Kentico Docs MCP server](https://docs.kentico.com/x/mcp_server_xp) | Search and retrieval over the official Xperience by Kentico documentation | Required: the builders verify APIs against it |
| [Figma MCP server](https://help.figma.com/hc/en-us/articles/32132100833559) | Variables, frames, and text from a Figma file | Required for `foundation-figma-input` only |

The build's headless Claude Code sessions load the MCP servers configured for your user, not only the ones in your current folder. Register the Docs MCP at user scope (or connect it as a claude.ai connector), and complete its sign-in: a server that reports "connected" without authorisation fails every tool call, and the build's preflight blocks on it. `foundation-doctor` checks both.

The Kentico Management MCP server is not configured here. The foundation tool writes it into each generated workspace, pointed at that workspace's site.

In assistants that read a workspace configuration file, the definitions go in `.mcp.json` at your workspace root. Create the file if it doesn't exist:

```json
{
  "mcpServers": {
    "kentico.docs.mcp": {
      "type": "http",
      "url": "https://docs.kentico.com/mcp"
    },
    "figma": {
      "type": "http",
      "url": "https://mcp.figma.com/mcp"
    }
  }
}
```

In Claude Code, add the Docs MCP for your user so the build's sessions see it:

```text
claude mcp add --scope user --transport http kentico.docs.mcp https://docs.kentico.com/mcp
```

Then run `/mcp` in a new session and authorise it.

Plugin installation does not create this configuration. `kfb doctor --fix` registers the servers it can for your user; run it, then restart the assistant.

These are standard HTTP MCP servers. For the equivalent configuration and its location, see your assistant's MCP documentation.
