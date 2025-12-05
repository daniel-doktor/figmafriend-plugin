# Quick Installation Guide

## For End Users

### Step 1: Get the Plugin Files

**Option A: From GitHub**
```bash
git clone <repository-url>
cd Figma-Talk-Plugin/local-plugin-modification
```

**Option B: Download ZIP**
- Download the latest release ZIP
- Extract to a folder

### Step 2: Install in Figma

1. Open **Figma Desktop App** (not browser)
2. Go to `Plugins` → `Development` → `Import plugin from manifest...`
3. Navigate to the plugin folder
4. Select `manifest.json`
5. Click "Open"

### Step 3: Start MCP Server

The plugin requires the MCP server to be running:

```bash
cd src/talk_to_figma_mcp
npm install  # or bun install
npm start    # or bun run start
```

The server should start on `localhost:3055` (default).

### Step 4: Use the Plugin

1. Select a Frame or Component in Figma
2. The plugin should auto-open
3. Or use the "Open FigmaFriend" button in Properties panel

## Updating the Plugin

### If using Git:
```bash
git pull
# Then reload in Figma: Plugins → Development → Cursor MCP Plugin → Reload
```

### If using ZIP:
1. Download new ZIP
2. Replace old files
3. Reload plugin in Figma

## Troubleshooting

- **Can't connect?** Make sure MCP server is running on port 3055
- **Plugin not showing?** Make sure you're using Figma Desktop, not browser
- **Relaunch button missing?** Close plugin, select a Frame, scroll to bottom of Properties panel
