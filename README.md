# FigmaFriend - Figma Plugin

AI-powered design assistant for Figma that connects to your MCP server for intelligent design operations.

## Features

- 🤖 AI-powered design commands
- 🎨 Component and variable management
- 🔄 Auto-open on selection
- 🎯 Relaunch buttons in Properties panel
- ⚙️ Customizable UI (Normal/Compact mode)

## Installation

### Method 1: From GitHub (Recommended)

1. **Clone or download this repository**
   ```bash
   git clone <your-repo-url>
   cd Figma-Talk-Plugin/local-plugin-modification
   ```

2. **Open Figma Desktop App**
   - Go to `Plugins` → `Development` → `Import plugin from manifest...`
   - Navigate to the plugin folder and select `manifest.json`

3. **Start the MCP Server** (Required)
   ```bash
   # Navigate to the MCP server directory
   cd src/talk_to_figma_mcp
   
   # Install dependencies (if not already done)
   npm install
   # or
   bun install
   
   # Start the server
   npm start
   # or
   bun run start
   ```

4. **Configure the Plugin**
   - Open the plugin in Figma
   - Go to Settings (gear icon)
   - Ensure the server port matches your MCP server (default: 3055)

### Method 2: From ZIP File

1. Download the latest release ZIP from GitHub
2. Extract the ZIP file
3. In Figma: `Plugins` → `Development` → `Import plugin from manifest...`
4. Select the `manifest.json` file from the extracted folder

## Updating the Plugin

### If installed from GitHub:

1. **Pull the latest changes**
   ```bash
   cd Figma-Talk-Plugin/local-plugin-modification
   git pull origin main
   ```

2. **Reload the plugin in Figma**
   - Go to `Plugins` → `Development` → `Cursor MCP Plugin` → `Reload`

### If installed from ZIP:

1. Download the latest ZIP
2. Extract and replace the old plugin files
3. Reload the plugin in Figma

## Requirements

- **Figma Desktop App** (required for local plugins)
- **Node.js** or **Bun** (for MCP server)
- **MCP Server** running on `localhost:3055` (default)

## Configuration

### MCP Server Port

The plugin connects to the MCP server on port `3055` by default. To change this:

1. Open plugin settings (gear icon)
2. Update the server port
3. Restart the MCP server with the new port

### UI Mode

- **Normal**: 520x860px (default)
- **Compact**: 320x600px

Change in plugin settings.

## Usage

1. **Open the Plugin**
   - Select a Frame, Component, or Instance
   - The plugin auto-opens (if enabled)
   - Or use the "Open FigmaFriend" button in the Properties panel

2. **Run Commands**
   - Type commands in the chat interface
   - Examples:
     - "Add a button default component & Secondary, Hover"
     - "Create a blue star"
     - "Change brand orange to a lighter Blue"

3. **Relaunch Button**
   - Close the plugin
   - Select a Frame/Component
   - Scroll to bottom of Properties panel
   - Click "Open FigmaFriend"

## Development

### Project Structure

```
local-plugin-modification/
├── manifest.json      # Plugin configuration
├── code.js            # Main plugin code
├── ui.html            # Plugin UI
├── src/
│   └── talk_to_figma_mcp/
│       └── server.ts   # MCP server
└── regression/
    └── run.ts         # Regression tests
```

### Building

The plugin uses plain JavaScript/HTML, so no build step is required for the plugin itself.

For the MCP server:
```bash
cd src/talk_to_figma_mcp
npm run build
# or
bun run build
```

### Testing

Run regression tests:
```bash
bun run regression
```

## Troubleshooting

### Plugin won't connect to MCP server

1. Ensure the MCP server is running on the correct port
2. Check firewall settings
3. Verify the server port in plugin settings

### Relaunch button not appearing

1. Close the plugin completely
2. Select a Frame, Component, or Instance
3. Scroll to the very bottom of the Properties panel
4. The button only appears when the plugin is closed

### Plugin opens in wrong size

- The plugin always opens in "normal" size (520x860)
- You can change to compact mode in settings, but it won't affect initial open size

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Submit a pull request

## License

[Add your license here]

## Support

For issues and questions:
- Open an issue on GitHub
- Check the troubleshooting section above

## Changelog

### Latest Version
- Fixed plugin size consistency
- Removed informational notifications (errors only)
- Improved relaunch button functionality
- Added auto-open on selection feature

