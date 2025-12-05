// This is the main code file for the Cursor MCP Figma plugin
// It handles Figma API commands

// Plugin state
const state = {
  serverPort: 3055, // Default port
  autoOpenEnabled: true, // Auto-open on selection change
  uiMode: "normal", // "normal" or "compact"
  manuallyClosed: false, // Track if user manually closed plugin
  relaunchNotificationShown: false, // Track if we've shown the relaunch notification
};

const LOCAL_COMPONENT_CACHE_TTL_MS = 60000;
let cachedLocalComponents = null;
let cachedLocalComponentsTimestamp = 0;
let manualScanNotified = false;

// Selection change debouncing
let selectionChangeTimeout = null;
const SELECTION_CHANGE_DEBOUNCE_MS = 300;

figma.on("documentchange", () => {
  cachedLocalComponents = null;
  cachedLocalComponentsTimestamp = 0;
});

// Helper function to add relaunch data to nodes
function addRelaunchDataToNode(node) {
  if (!node) {
    console.warn("[addRelaunchDataToNode] Node is null or undefined");
    return false;
  }
  
  if (typeof node.setRelaunchData !== "function") {
    console.warn(`[addRelaunchDataToNode] Node ${node.id} (${node.type}) does not support setRelaunchData`);
    return false;
  }
  
  try {
    // Check if relaunch data already exists to avoid unnecessary operations
    const existingData = node.getRelaunchData();
    if (existingData && existingData.open === "Open FigmaFriend") {
      // Already set, skip
      return true;
    }
    
    // Set relaunch data - the key must match the command in manifest.json
    node.setRelaunchData({ 
      open: "Open FigmaFriend" 
    });
    console.log(`[addRelaunchDataToNode] Successfully added relaunch data to ${node.type} "${node.name}" (${node.id})`);
    
    // Verify the relaunch data was set
    const relaunchData = node.getRelaunchData();
    if (relaunchData && relaunchData.open) {
      console.log(`[addRelaunchDataToNode] Verified: Relaunch data exists with command "${relaunchData.open}"`);
      return true;
    } else {
      console.warn(`[addRelaunchDataToNode] Warning: Relaunch data was set but couldn't be verified`);
      return false;
    }
  } catch (error) {
    console.warn(`[addRelaunchDataToNode] Failed to set relaunch data on node ${node.id}:`, error);
    return false;
  }
}

// Selection change handler with debouncing
figma.on("selectionchange", () => {
  // Clear existing timeout
  if (selectionChangeTimeout) {
    clearTimeout(selectionChangeTimeout);
  }
  
  // Debounce selection changes
  selectionChangeTimeout = setTimeout(() => {
    handleSelectionChange();
  }, SELECTION_CHANGE_DEBOUNCE_MS);
});

// Handle selection change
async function handleSelectionChange() {
  const selection = figma.currentPage.selection;
  
  // Add relaunch data to selected frames and components
  selection.forEach(node => {
    if (node.type === "FRAME" || 
        node.type === "COMPONENT" || 
        node.type === "COMPONENT_SET" ||
        (node.type === "INSTANCE" && node.mainComponent)) {
      addRelaunchDataToNode(node);
    }
  });
  
  // Debug: Log current selection and relaunch data status
  if (selection.length > 0) {
    const firstNode = selection[0];
    if (firstNode && (firstNode.type === "FRAME" || firstNode.type === "COMPONENT" || firstNode.type === "COMPONENT_SET" || (firstNode.type === "INSTANCE" && firstNode.mainComponent))) {
      const relaunchData = firstNode.getRelaunchData();
      console.log(`[handleSelectionChange] Selected ${firstNode.type} "${firstNode.name}" (${firstNode.id}) - Relaunch data:`, relaunchData);
      if (!relaunchData || !relaunchData.open) {
        console.log(`[handleSelectionChange] No relaunch data found, setting it now...`);
        console.warn(`[handleSelectionChange] WARNING: No relaunch data found on selected node!`);
      }
    }
  }
  
  // Skip auto-open if disabled or user manually closed
  if (!state.autoOpenEnabled || state.manuallyClosed) {
    return;
  }
  
  // Only auto-open for frames and components
  const shouldAutoOpen = selection.length > 0 && 
    selection.some(node => 
      node.type === "FRAME" || 
      node.type === "COMPONENT" || 
      node.type === "COMPONENT_SET" ||
      (node.type === "INSTANCE" && node.mainComponent)
    );
  
  if (shouldAutoOpen) {
    // Only show UI if it's not already visible (plugin was just opened)
    // Don't resize if UI is already open - preserve current size
    // Note: Figma doesn't provide a direct way to check if UI is visible,
    // but we can avoid unnecessary resizing by not calling showPluginUI here
    // The UI is already shown in figma.on("run"), so we skip showing it again
    
    // Notify UI about selection change
    figma.ui.postMessage({
      type: "selection-changed",
      selection: selection.map(node => ({
        id: node.id,
        name: node.name,
        type: node.type,
      })),
    });
  }
}


// Helper function for progress updates
function sendProgressUpdate(
  commandId,
  commandType,
  status,
  progress,
  totalItems,
  processedItems,
  message,
  payload = null
) {
  const update = {
    type: "command_progress",
    commandId,
    commandType,
    status,
    progress,
    totalItems,
    processedItems,
    message,
    timestamp: Date.now(),
  };

  // Add optional chunk information if present
  if (payload) {
    if (
      payload.currentChunk !== undefined &&
      payload.totalChunks !== undefined
    ) {
      update.currentChunk = payload.currentChunk;
      update.totalChunks = payload.totalChunks;
      update.chunkSize = payload.chunkSize;
    }
    update.payload = payload;
  }

  // Send to UI
  figma.ui.postMessage(update);
  console.log(`Progress update: ${status} - ${progress}% - ${message}`);

  return update;
}

// Helper function to show UI with appropriate size
function showPluginUI(mode = "normal") {
  const dimensions = mode === "compact" 
    ? { width: 320, height: 600 }
    : { width: 520, height: 860 };
  
  figma.showUI(__html__, dimensions);
  state.uiMode = mode;
}

// UI will be shown in figma.on("run") after settings are loaded

// Hidden auto-mapper configuration (no UI exposure)
let AUTO_LISTING_URL = "https://www.egecarpets.com/carpets/wall-to-wall-carpets";
let AUTO_MAP_TRIGGERED = false;

async function triggerAutoMapIfPossible() {
  if (AUTO_MAP_TRIGGERED) return;
  const page = figma.currentPage;
  if (!page) return;
  // Find a container that holds Tile instances
  let container = null;
  if (page.selection && page.selection.length > 0) {
    const sel = page.selection[0];
    if (sel && (sel.type === "FRAME" || sel.type === "GROUP")) {
      if (sel.findAll((n) => n.name && n.name.startsWith("Tile")).length > 0) {
        container = sel;
      }
    }
  }
  if (!container) {
    container = page.findOne((n) => n.type === "FRAME" && n.name === "Product-list-container");
  }
  if (!container) {
    container = page.findOne((n) => n.type === "FRAME" && n.findAll((c) => c.name && c.name.startsWith("Tile")).length >= 4);
  }
  if (!container) return;

  try {
    AUTO_MAP_TRIGGERED = true;
    await mapListingImages({ pageUrl: AUTO_LISTING_URL, count: 10 });
    // Success notification removed - operation completes silently
  } catch (e) {
    AUTO_MAP_TRIGGERED = false; // allow retry if it fails
    // Silently log image mapping failures (CORS/network issues are common)
    console.log(`Image mapping failed (silent): ${e && e.message ? e.message : e}`);
  }
}

// Plugin commands from UI
figma.ui.onmessage = async (msg) => {
  switch (msg.type) {
    case "update-settings":
      updateSettings(msg);
      break;
    case "update-plugin-settings":
      // New handler for plugin-specific settings (auto-open, UI mode)
      if (msg.autoOpenEnabled !== undefined) {
        state.autoOpenEnabled = msg.autoOpenEnabled;
        await figma.clientStorage.setAsync("pluginSettings", {
          autoOpenEnabled: state.autoOpenEnabled,
          uiMode: state.uiMode,
        });
      }
      if (msg.uiMode !== undefined) {
        state.uiMode = msg.uiMode;
        showPluginUI(msg.uiMode);
        await figma.clientStorage.setAsync("pluginSettings", {
          autoOpenEnabled: state.autoOpenEnabled,
          uiMode: state.uiMode,
        });
      }
      break;
    case "notify":
      figma.notify(msg.message);
      break;
    case "close-plugin":
      state.manuallyClosed = true;
      figma.closePlugin();
      break;
    case "verify-relaunch-data":
      // Verify relaunch data on current selection
      const selection = figma.currentPage.selection;
      const results = [];
      selection.forEach(node => {
        const relaunchData = node.getRelaunchData();
        results.push({
          name: node.name,
          type: node.type,
          id: node.id,
          hasRelaunchData: !!(relaunchData && relaunchData.open),
          relaunchData: relaunchData
        });
        console.log(`[verify-relaunch-data] ${node.type} "${node.name}":`, relaunchData);
      });
      figma.ui.postMessage({
        type: "relaunch-verification-result",
        results: results
      });
      if (results.length === 0) {
        // No selection - error notification kept
        figma.notify("No selection. Please select a Frame, Component, or Instance first.", { timeout: 2000 });
      } else {
        const hasData = results.some(r => r.hasRelaunchData);
        if (hasData) {
          // Success notification removed
        } else {
          // Informational notification removed - data is set silently
          // Set relaunch data on all selected nodes
          selection.forEach(node => {
            if (node.type === "FRAME" || node.type === "COMPONENT" || 
                node.type === "COMPONENT_SET" || 
                (node.type === "INSTANCE" && node.mainComponent)) {
              addRelaunchDataToNode(node);
            }
          });
        }
      }
      break;
    case "plugin-opened":
      // Reset manually closed flag when plugin is opened
      state.manuallyClosed = false;
      break;
    case "execute-command":
      // Execute commands received from UI (which gets them from WebSocket)
      try {
        const result = await handleCommand(msg.command, msg.params);
        // Send result back to UI
        figma.ui.postMessage({
          type: "command-result",
          id: msg.id,
          result,
        });
      } catch (error) {
        figma.ui.postMessage({
          type: "command-error",
          id: msg.id,
          error: error.message || "Error executing command",
        });
      }
      break;
  }
};

// Listen for plugin commands from menu
figma.on("run", async ({ command }) => {
  // Reset manually closed flag when plugin is run
  state.manuallyClosed = false;
  
  // Load plugin settings
  try {
    const pluginSettings = await figma.clientStorage.getAsync("pluginSettings");
    if (pluginSettings) {
      if (pluginSettings.autoOpenEnabled !== undefined) {
        state.autoOpenEnabled = pluginSettings.autoOpenEnabled;
      }
      // Note: uiMode is loaded but we always open in "normal" size
      // User can change it in settings if they want compact mode
      if (pluginSettings.uiMode) {
        state.uiMode = pluginSettings.uiMode;
      }
    }
    // Always open in "normal" size (520x860) and update state to match
    state.uiMode = "normal";
    showPluginUI("normal");
  } catch (error) {
    console.warn("Error loading plugin settings:", error);
    // Show UI with default settings if loading fails
    showPluginUI("normal");
  }
  
  // Add relaunch data to current selection immediately
  const currentSelection = figma.currentPage.selection;
  let relaunchDataCount = 0;
  currentSelection.forEach(node => {
    if (node.type === "FRAME" || 
        node.type === "COMPONENT" || 
        node.type === "COMPONENT_SET" ||
        (node.type === "INSTANCE" && node.mainComponent)) {
      if (addRelaunchDataToNode(node)) {
        relaunchDataCount++;
      }
    }
  });
  
  // Relaunch data is set silently - no notification needed
  if (relaunchDataCount > 0) {
    console.log(`[figma.on("run")] Relaunch data set on ${relaunchDataCount} node(s) silently`);
  }
  
  // Also trigger selection change handler to ensure everything is set up
  setTimeout(() => {
    handleSelectionChange();
  }, 100);
  
  figma.ui.postMessage({ 
    type: "auto-connect",
    pluginSettings: {
      autoOpenEnabled: state.autoOpenEnabled,
      uiMode: state.uiMode,
    },
  });
  
  // Give the document a moment to load, then attempt mapping once
  setTimeout(() => {
    triggerAutoMapIfPossible();
  }, 800);
  
  // Handle relaunch command
  if (command === "open") {
    // Plugin was opened via relaunch button
    figma.ui.postMessage({ type: "relaunch-opened" });
  }
});

// Update plugin settings
function updateSettings(settings) {
  if (settings.serverPort) {
    state.serverPort = settings.serverPort;
  }

  figma.clientStorage.setAsync("settings", {
    serverPort: state.serverPort,
  });
}

// Handle commands from UI
async function handleCommand(command, params) {
  console.log(`[handleCommand] Received command: ${command} with params: ${JSON.stringify(params)}`);
  switch (command) {
    case "get_document_info":
      return await getDocumentInfo();
    case "get_selection":
      return await getSelection();
    case "get_node_info":
      if (!params || !params.nodeId) {
        throw new Error("Missing nodeId parameter");
      }
      return await getNodeInfo(params.nodeId);
    case "get_nodes_info":
      if (!params || !params.nodeIds || !Array.isArray(params.nodeIds)) {
        throw new Error("Missing or invalid nodeIds parameter");
      }
      return await getNodesInfo(params.nodeIds);
    case "read_my_design":
      return await readMyDesign();
    case "create_rectangle":
      return await createRectangle(params);
    case "create_ellipse":
      return await createEllipse(params);
    case "create_line":
      return await createLine(params);
    case "create_polygon":
      return await createPolygon(params);
    case "create_star":
      return await createStar(params);
    case "create_vector":
      return await createVector(params);
    case "create_frame":
      return await createFrame(params);
    case "create_text":
      return await createText(params);
    case "set_fill_color":
      return await setFillColor(params);
    case "set_stroke_color":
      return await setStrokeColor(params);
    case "move_node":
      return await moveNode(params);
    case "resize_node":
      return await resizeNode(params);
    case "delete_node":
      return await deleteNode(params);
    case "delete_multiple_nodes":
      return await deleteMultipleNodes(params);
    case "get_styles":
      return await getStyles();
    case "notify":
      if (!params || typeof params.message !== "string" || !params.message.trim()) {
        throw new Error("notify command requires a non-empty message");
      }
      try {
        figma.notify(params.message, params.options || {});
      } catch (error) {
        figma.notify(params.message);
        console.warn(
          `[handleCommand] notify options unsupported: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
      return { success: true };
    case "get_local_components":
      return await getLocalComponents();
    // case "get_team_components":
    //   return await getTeamComponents();
    case "create_component_instance":
      return await createComponentInstance(params);
    case "insert_component_instance":
      return await insertComponentInstance(params);
    case "export_node_as_image":
      return await exportNodeAsImage(params);
    case "export_selected_nodes":
      return await exportSelectedNodes(params);
    case "set_corner_radius":
      return await setCornerRadius(params);
    case "set_text_content":
      return await setTextContent(params);
    case "clone_node":
      return await cloneNode(params);
    case "scan_text_nodes":
      return await scanTextNodes(params);
    case "set_multiple_text_contents":
      return await setMultipleTextContents(params);
    case "get_annotations":
      return await getAnnotations(params);
    case "set_annotation":
      return await setAnnotation(params);
    case "scan_nodes_by_types":
      return await scanNodesByTypes(params);
    case "set_multiple_annotations":
      return await setMultipleAnnotations(params);
    case "get_instance_overrides":
      // Check if instanceNode parameter is provided
      if (params && params.instanceNodeId) {
        // Get the instance node by ID
        const instanceNode = await figma.getNodeByIdAsync(params.instanceNodeId);
        if (!instanceNode) {
          throw new Error(`Instance node not found with ID: ${params.instanceNodeId}`);
        }
        return await getInstanceOverrides(instanceNode);
      }
      // Call without instance node if not provided
      return await getInstanceOverrides();

    case "set_instance_overrides":
      // Check if instanceNodeIds parameter is provided
      if (params && params.targetNodeIds) {
        // Validate that targetNodeIds is an array
        if (!Array.isArray(params.targetNodeIds)) {
          throw new Error("targetNodeIds must be an array");
        }

        // Get the instance nodes by IDs
        const targetNodes = await getValidTargetInstances(params.targetNodeIds);
        if (!targetNodes.success) {
          figma.notify(targetNodes.message);
          return { success: false, message: targetNodes.message };
        }

        if (params.sourceInstanceId) {

          // get source instance data
          let sourceInstanceData = null;
          sourceInstanceData = await getSourceInstanceData(params.sourceInstanceId);

          if (!sourceInstanceData.success) {
            figma.notify(sourceInstanceData.message);
            return { success: false, message: sourceInstanceData.message };
          }
          return await setInstanceOverrides(targetNodes.targetInstances, sourceInstanceData);
        } else {
          throw new Error("Missing sourceInstanceId parameter");
        }
      }
    case "set_layout_mode":
      return await setLayoutMode(params);
    case "set_padding":
      return await setPadding(params);
    case "set_axis_align":
      return await setAxisAlign(params);
    case "set_layout_sizing":
      return await setLayoutSizing(params);
    case "set_item_spacing":
      return await setItemSpacing(params);
    case "get_reactions":
      if (!params || !params.nodeIds || !Array.isArray(params.nodeIds)) {
        throw new Error("Missing or invalid nodeIds parameter");
      }
      return await getReactions(params.nodeIds);  
    case "set_default_connector":
      return await setDefaultConnector(params);
    case "create_connections":
      return await createConnections(params);
    case "set_focus":
      {
        const r = await setFocus(params);
        // Attempt hidden auto-map after focus changes
        triggerAutoMapIfPossible();
        return r;
      }
    case "set_selections":
      {
        const r = await setSelections(params);
        // Attempt hidden auto-map after selections change
        triggerAutoMapIfPossible();
        return r;
      }
    case "get_local_variables":
      return await getLocalVariables();
    case "get_variable_by_name":
      return await getVariableByName(params);
    case "set_variable_value":
      return await setVariableValue(params);
    case "create_color_variable_collection":
      return await createColorVariableCollection(params);
    case "rename_variable":
      return await renameVariable(params);
    case "join_channel":
      return await joinChannel(params && params.channel ? params.channel : "");
    case "update_variable_color":
      return await updateVariableColor(params);
    case "change_variable_color_and_rename":
      return await changeVariableColorAndRename(params);
    case "reparent_node":
      return await reparentNode(params);
    case "apply_text_style_by_name":
      return await applyTextStyleByName(params);
    case "set_text_max_lines":
      return await setTextMaxLines(params);
    case "create_component_from_node":
      return await createComponentFromNode(params);
    case "apply_color_style":
      return await applyColorStyle(params);
    case "bind_fill_variable":
      return await bindFillVariable(params);
    case "create_type_variables":
      return await upsertTypeVariablesCommand(params);
    case "create_spacing_variables":
      return await upsertSpacingVariablesCommand(params);
    case "map_ege_product_images":
      return await mapEgeProductImages(params);
    case "get_listing_image_urls":
      return await getListingImageUrls(params);
    case "map_listing_images":
      return await mapListingImages(params);
    case "set_tile_image":
      return await setTileImage(params);
    case "set_fill_on_selected_image":
      return await setFillOnSelectedImage(params);
    case "set_fill_from_selection_source_image":
      return await setFillFromSelectionSourceImage();
    case "map_content_from_url":
      return await mapContentFromUrl(params);
    case "apply_image_urls_to_tiles":
      return await applyImageUrlsToTiles(params);
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

// Command implementations

async function getDocumentInfo() {
  await figma.currentPage.loadAsync();
  const page = figma.currentPage;
  return {
    name: page.name,
    id: page.id,
    type: page.type,
    children: page.children.map((node) => ({
      id: node.id,
      name: node.name,
      type: node.type,
    })),
    currentPage: {
      id: page.id,
      name: page.name,
      childCount: page.children.length,
    },
    pages: [
      {
        id: page.id,
        name: page.name,
        childCount: page.children.length,
      },
    ],
  };
}

async function getSelection() {
  return {
    selectionCount: figma.currentPage.selection.length,
    selection: figma.currentPage.selection.map((node) => ({
      id: node.id,
      name: node.name,
      type: node.type,
      visible: node.visible,
    })),
  };
}

// Create a component from an existing node
async function createComponentFromNode(params) {
  const { nodeId, name, swapOriginal } = params || {};
  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  const targetNode = await figma.getNodeByIdAsync(nodeId);
  if (!targetNode) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  // Keep placement info before conversion
  const originalParent = targetNode.parent;
  const originalIndex = originalParent ? originalParent.children.indexOf(targetNode) : -1;

  // Use Figma API to convert node to a component
  let componentNode = null;
  try {
    if (typeof figma.createComponentFromNodeAsync === "function") {
      componentNode = await figma.createComponentFromNodeAsync(targetNode);
    } else {
      // Fallback: wrap node into a new component (limited)
      const wrapper = figma.createComponent();
      wrapper.name = name || (targetNode.name ? `${targetNode.name} Component` : "Component");
      // Insert wrapper near original location
      if (originalParent && originalIndex >= 0) {
        originalParent.insertChild(originalIndex, wrapper);
      } else {
        figma.currentPage.appendChild(wrapper);
      }
      // Reparent targetNode under wrapper at index 0
      try {
        wrapper.insertChild(0, targetNode);
      } catch (error) {
        // If reparent fails, notify and throw
        figma.notify("Failed to wrap node into component");
        throw error;
      }
      componentNode = wrapper;
    }
  } catch (error) {
    throw new Error(`Failed to create component from node: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (name && componentNode) {
    componentNode.name = name;
  }

  let instanceNode = null;
  if (swapOriginal && componentNode && typeof componentNode.createInstance === "function") {
    try {
      instanceNode = componentNode.createInstance();
      // Place instance where the original lived
      if (originalParent && originalIndex >= 0) {
        originalParent.insertChild(originalIndex, instanceNode);
      } else {
        figma.currentPage.appendChild(instanceNode);
      }
    } catch (error) {
      figma.notify("Component created, but failed to create or place instance");
    }
  }

  return {
    success: true,
    componentId: componentNode ? componentNode.id : undefined,
    componentName: componentNode ? componentNode.name : undefined,
    instanceId: instanceNode ? instanceNode.id : undefined,
  };
}

// Reparent node into a new parent (frame/auto-layout/container)
async function reparentNode(params) {
  const { nodeId, parentId, index } = params || {};
  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }
  if (!parentId) {
    throw new Error("Missing parentId parameter");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }
  const parent = await figma.getNodeByIdAsync(parentId);
  if (!parent) {
    throw new Error(`Parent not found with ID: ${parentId}`);
  }
  if (typeof parent.insertChild !== "function" && typeof parent.appendChild !== "function") {
    throw new Error("Target parent does not support children");
  }

  // Remove from current parent first (Figma API handles this automatically when inserting)
  if (typeof index === "number" && typeof parent.insertChild === "function") {
    parent.insertChild(index, node);
  } else if (typeof parent.appendChild === "function") {
    parent.appendChild(node);
  } else {
    throw new Error("Unable to reparent node: parent has no insert/append methods");
  }

  return { success: true, nodeId, parentId, index: typeof index === "number" ? index : null };
}

// Apply a named text style to a TextNode
async function applyTextStyleByName(params) {
  const { nodeId, styleName } = params || {};
  if (!nodeId) throw new Error("Missing nodeId parameter");
  if (!styleName) throw new Error("Missing styleName parameter");

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) throw new Error(`Node not found with ID: ${nodeId}`);
  if (node.type !== "TEXT") throw new Error("Target node is not a TEXT node");

  const styles = figma.getLocalTextStyles();
  const target = styles.find((s) => s.name === styleName);
  if (!target) throw new Error(`Text style not found: ${styleName}`);

  // Ensure font for this style is loaded before applying
  if (target.fontName && typeof figma.loadFontAsync === "function") {
    try { await figma.loadFontAsync(target.fontName); } catch (e) {}
  }

  node.textStyleId = target.id;
  return { success: true, nodeId, styleId: target.id, styleName };
}

// Best-effort set max lines on a TextNode (if API supports it in this client)
async function setTextMaxLines(params) {
  const { nodeId, maxLines } = params || {};
  if (!nodeId) throw new Error("Missing nodeId parameter");
  if (typeof maxLines !== "number" || maxLines <= 0) throw new Error("maxLines must be a positive number");

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) throw new Error(`Node not found with ID: ${nodeId}`);
  if (node.type !== "TEXT") throw new Error("Target node is not a TEXT node");

  // Try properties if available in this Figma version
  // eslint-disable-next-line no-prototype-builtins
  if ("maxLines" in node) {
    // @ts-ignore (property may be behind feature flag)
    node.maxLines = maxLines;
  }
  // eslint-disable-next-line no-prototype-builtins
  if ("textTruncation" in node) {
    // @ts-ignore
    node.textTruncation = "ENDING";
  }
  // Make sure text doesn't auto-expand height beyond clamp
  // eslint-disable-next-line no-prototype-builtins
  if ("textAutoResize" in node) {
    // @ts-ignore
    node.textAutoResize = "WIDTH_AND_HEIGHT";
  }

  return { success: true, nodeId, maxLines };
}

// Variable editing helper functions
function hexToRgb(hex) {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result ? {
    r: parseInt(result[1], 16) / 255,
    g: parseInt(result[2], 16) / 255,
    b: parseInt(result[3], 16) / 255
  } : { r: 0, g: 0, b: 0 };
}

// Generate tonal color shades from a base color (similar to Eva Design)
// Tonal scale: 100=most light, 500=base/mid, 900=most dark
// Returns RGB values normalized to 0-1
function generateTonalShade(baseRgb, targetShade) {
  // Convert RGB (0-255) to 0-1 range for rgbToHsl
  const r = baseRgb.r / 255;
  const g = baseRgb.g / 255;
  const b = baseRgb.b / 255;
  
  // Convert RGB to HSL for easier manipulation
  const { h, s, l } = rgbToHsl(r, g, b);
  
  // Calculate target lightness relative to base color (500)
  // Higher shade numbers = darker (lower lightness)
  // Lower shade numbers = lighter (higher lightness)
  let targetLightness;
  
  if (targetShade === 500) {
    // Base shade uses original lightness
    targetLightness = l;
  } else if (targetShade < 500) {
    // Lighter shades: increase lightness
    // Scale from base lightness toward white (1.0)
    // 100 should be very light, 400 should be moderately lighter
    const lightFactor = (500 - targetShade) / 400; // 0 to 1 (100 -> 1.0, 400 -> 0.25)
    const maxLightness = 0.95; // Cap at 95% to avoid pure white
    const minLightness = l; // Base lightness
    targetLightness = minLightness + (maxLightness - minLightness) * lightFactor;
  } else {
    // Darker shades: decrease lightness
    // Scale from base lightness toward black (0.0)
    // 600 should be moderately darker, 900 should be very dark
    const darkFactor = (targetShade - 500) / 400; // 0 to 1 (600 -> 0.25, 900 -> 1.0)
    const minLightness = 0.05; // Cap at 5% to avoid pure black
    const maxLightness = l; // Base lightness
    targetLightness = maxLightness - (maxLightness - minLightness) * darkFactor;
  }
  
  // Clamp to valid range
  targetLightness = Math.max(0.05, Math.min(0.95, targetLightness));
  
  // Adjust saturation slightly for lighter/darker shades
  let adjustedSaturation = s;
  if (targetShade < 500) {
    // Lighter shades: reduce saturation (pastels)
    const lightFactor = (500 - targetShade) / 400;
    adjustedSaturation = s * (1.0 - lightFactor * 0.4); // Reduce up to 40% for very light shades
  } else if (targetShade > 500) {
    // Darker shades: maintain or slightly increase saturation for richness
    const darkFactor = (targetShade - 500) / 400;
    adjustedSaturation = s * (1.0 + darkFactor * 0.2); // Increase up to 20% for very dark shades
  }
  
  // Clamp saturation
  adjustedSaturation = Math.max(0, Math.min(1, adjustedSaturation));
  
  // Convert back to RGB
  const rgb = hslToRgb(h, adjustedSaturation, targetLightness);
  
  return {
    r: rgb.r / 255,
    g: rgb.g / 255,
    b: rgb.b / 255,
    a: 1
  };
}

// Convert RGB (0-1) to HSL
function rgbToHsl(r, g, b) {
  r = Math.max(0, Math.min(1, r));
  g = Math.max(0, Math.min(1, g));
  b = Math.max(0, Math.min(1, b));
  
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h, s, l = (max + min) / 2;
  
  if (max === min) {
    h = s = 0; // achromatic
  } else {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
      case g: h = ((b - r) / d + 2) / 6; break;
      case b: h = ((r - g) / d + 4) / 6; break;
    }
  }
  
  return { h: h || 0, s: s || 0, l: l || 0 };
}

// Convert HSL to RGB (0-255)
function hslToRgb(h, s, l) {
  let r, g, b;
  
  if (s === 0) {
    r = g = b = l; // achromatic
  } else {
    const hue2rgb = (p, q, t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1/6) return p + (q - p) * 6 * t;
      if (t < 1/2) return q;
      if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
      return p;
    };
    
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1/3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1/3);
  }
  
  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255)
  };
}

function findVariableByName(name) {
  const localVariables = figma.variables.getLocalVariables();
  return localVariables.find(v => v.name === name) || null;
}

// Find variable by name with fuzzy matching (handles misspellings)
// Prioritizes variables in "Primitives" or "Base" collections
function findBestVariableByName(targetName, preferredCollectionNames = ["Primitives", "Base"]) {
  if (!targetName || typeof targetName !== "string") {
    return null;
  }

  const variables = figma.variables.getLocalVariables();
  if (!variables.length) {
    return null;
  }

  const targetTokens = tokenizeName(targetName);
  const normalizedTarget = normalizeNameKey(targetName);

  // Normalize preferred collection names
  const normalizedPreferred = preferredCollectionNames.map(name => normalizeNameKey(name));

  // First try exact match (case-insensitive), prioritizing preferred collections
  let exactMatch = null;
  let exactMatchInPreferred = null;

  for (const variable of variables) {
    if (!variable.name) continue;
    
    if (normalizeNameKey(variable.name) === normalizedTarget) {
      exactMatch = variable;
      
      // Check if it's in a preferred collection
      if (variable.variableCollectionId) {
        const collection = figma.variables.getVariableCollectionById(variable.variableCollectionId);
        if (collection && normalizedPreferred.includes(normalizeNameKey(collection.name))) {
          exactMatchInPreferred = variable;
          break; // Found exact match in preferred collection, use it
        }
      }
    }
  }

  if (exactMatchInPreferred) {
    return exactMatchInPreferred;
  }
  if (exactMatch) {
    return exactMatch;
  }

  // Then try fuzzy matching, prioritizing preferred collections
  let bestVariable = null;
  let bestScore = 0;
  let bestVariableInPreferred = null;
  let bestScoreInPreferred = 0;

  for (const variable of variables) {
    if (!variable.name) continue;

    const score = scoreNameMatch(variable.name, targetName, targetTokens);
    
    // Check if variable is in a preferred collection
    let inPreferred = false;
    if (variable.variableCollectionId) {
      const collection = figma.variables.getVariableCollectionById(variable.variableCollectionId);
      if (collection && normalizedPreferred.includes(normalizeNameKey(collection.name))) {
        inPreferred = true;
      }
    }

    if (inPreferred && score > bestScoreInPreferred) {
      bestScoreInPreferred = score;
      bestVariableInPreferred = variable;
    } else if (!inPreferred && score > bestScore) {
      bestScore = score;
      bestVariable = variable;
    }
  }

  // Prefer match in preferred collection if score is reasonable
  if (bestScoreInPreferred >= 20) {
    return bestVariableInPreferred;
  }
  
  // Only return if we have a reasonable match (score >= 20)
  return bestScore >= 20 ? bestVariable : null;
}

// Find variable by name, defaulting to 500 if no tonal value specified
// Returns { variable, suggestedAlternatives } where suggestedAlternatives is an array of similar variable names
function findVariableWithTonalDefault(targetName, preferredCollectionNames = ["Primitives", "Base"]) {
  const normalizedTarget = normalizeNameKey(targetName);
  
  // Check if target name already has a tonal value (e.g., "Brand Orange / 500" or "Brand Orange/500")
  const hasTonalValue = /\s*\/\s*\d+$/.test(targetName) || /\/\d+$/.test(targetName);
  
  // Normalize the search name - handle both "Brand Orange/500" and "Brand Orange / 500"
  let searchName = targetName.replace(/\/(\d+)$/, " / $1"); // Normalize "/500" to " / 500"
  
  if (!hasTonalValue) {
    // Try with / 500 appended
    searchName = `${targetName} / 500`;
  }
  
  let variable = findBestVariableByName(searchName, preferredCollectionNames);
  
  // If not found, try the original format (with / instead of / )
  if (!variable && hasTonalValue) {
    const altSearchName = targetName.replace(/\s*\/\s*(\d+)$/, "/$1"); // Try "Brand Orange/500"
    variable = findBestVariableByName(altSearchName, preferredCollectionNames);
  }
  
  // If not found and we added / 500, try without it
  if (!variable && !hasTonalValue) {
    variable = findBestVariableByName(targetName, preferredCollectionNames);
  }
  
  // If still not found, try to find by collection name + shade number
  // e.g., if searching for "Brand Orange/500", try finding "500" in "Brand Orange" collection
  if (!variable) {
    const nameParts = targetName.split(/\s*\/\s*|\//);
    if (nameParts.length === 2) {
      const collectionName = nameParts[0].trim();
      const shadeNumber = nameParts[1].trim();
      const collections = figma.variables.getLocalVariableCollections();
      const matchingCollection = collections.find(
        (c) => normalizeNameKey(c.name) === normalizeNameKey(collectionName)
      );
      
      if (matchingCollection) {
        const allVariables = figma.variables.getLocalVariables();
        variable = allVariables.find(
          (v) =>
            v.variableCollectionId === matchingCollection.id &&
            v.resolvedType === "COLOR" &&
            normalizeNameKey(v.name) === normalizeNameKey(shadeNumber)
        );
        
        if (variable) {
          console.log(`[findVariableWithTonalDefault] Found variable "${variable.name}" in collection "${matchingCollection.name}" by shade number`);
        }
      }
    }
  }
  
  // If still not found, collect suggestions
  const suggestedAlternatives = [];
  if (!variable) {
    const variables = figma.variables.getLocalVariables();
    const targetTokens = tokenizeName(targetName);
    
    for (const v of variables) {
      if (!v.name || v.resolvedType !== "COLOR") continue;
      
      const score = scoreNameMatch(v.name, targetName, targetTokens);
      if (score >= 15 && score < 20) { // Close but not quite matches
        suggestedAlternatives.push(v.name);
      }
    }
    
    // Limit suggestions
    suggestedAlternatives.sort();
    suggestedAlternatives.splice(5);
  }
  
  return { variable, suggestedAlternatives };
}

function generateFallbackVariableName(baseName, excludeIds) {
  const cleanBase =
    typeof baseName === "string" && baseName.trim().length
      ? baseName.trim()
      : "Variable";
  const locals = figma.variables.getLocalVariables();
  const excluded = new Set(Array.isArray(excludeIds) ? excludeIds : []);
  const existingNames = new Set(
    locals
      .filter((variable) => !excluded.has(variable.id))
      .map((variable) => variable.name)
  );

  let attemptIndex = 0;
  while (attemptIndex < 500) {
    const candidate =
      attemptIndex === 0
        ? `${cleanBase} (previous)`
        : `${cleanBase} (previous ${attemptIndex + 1})`;
    if (!existingNames.has(candidate)) {
      return candidate;
    }
    attemptIndex += 1;
  }

  const timestampSuffix = new Date().toISOString().replace(/[:.TZ-]/g, "").slice(0, 14);
  return `${cleanBase} (previous ${timestampSuffix})`;
}

function convertValueForVariableType({ targetType, rawValue }) {
  if (!targetType) {
    throw new Error("Missing targetType while converting variable value");
  }

  if (targetType === "COLOR") {
    if (typeof rawValue === "string" && /^#([0-9a-f]{6})$/i.test(rawValue.trim())) {
      return hexToRgb(rawValue.trim());
    }
    if (
      rawValue &&
      typeof rawValue === "object" &&
      typeof rawValue.r === "number" &&
      typeof rawValue.g === "number" &&
      typeof rawValue.b === "number"
    ) {
      const normalize = (value) =>
        value > 1 ? Math.max(0, Math.min(1, value / 255)) : Math.max(0, Math.min(1, value));
      return {
        r: normalize(rawValue.r),
        g: normalize(rawValue.g),
        b: normalize(rawValue.b),
      };
    }
    throw new Error("Invalid color value. Expected hex string like '#40E0D0' or RGB object.");
  }

  if (targetType === "FLOAT") {
    if (typeof rawValue === "number") {
      return rawValue;
    }
    if (typeof rawValue === "string" && rawValue.trim().length) {
      const parsed = Number(rawValue);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
    }
    throw new Error("Invalid float value. Provide a number or numeric string.");
  }

  if (targetType === "STRING") {
    if (rawValue === undefined || rawValue === null) {
      return "";
    }
    return String(rawValue);
  }

  throw new Error(`Variable type ${targetType} not yet supported`);
}

function inferVariableType(rawValue, explicitType) {
  if (explicitType && typeof explicitType === "string") {
    return explicitType.toUpperCase();
  }

  if (typeof rawValue === "string") {
    const trimmed = rawValue.trim();
    if (/^#([0-9a-f]{6})$/i.test(trimmed)) {
      return "COLOR";
    }
    if (trimmed.length && !Number.isNaN(Number(trimmed))) {
      return "FLOAT";
    }
    return "STRING";
  }

  if (typeof rawValue === "number") {
    return "FLOAT";
  }

  if (
    rawValue &&
    typeof rawValue === "object" &&
    typeof rawValue.r === "number" &&
    typeof rawValue.g === "number" &&
    typeof rawValue.b === "number"
  ) {
    return "COLOR";
  }

  if (rawValue === undefined || rawValue === null) {
    return "STRING";
  }

  return "STRING";
}

function resolveCollectionById(collectionId) {
  if (!collectionId) return null;
  try {
    return figma.variables.getVariableCollectionById(collectionId);
  } catch (error) {
    console.warn(`[resolveCollectionById] Failed to load collection ${collectionId}: ${error.message}`);
    return null;
  }
}

function resolveCollectionByName(collectionName) {
  if (!collectionName || typeof collectionName !== "string") {
    return null;
  }
  const lower = collectionName.trim().toLowerCase();
  return (
    figma.variables
      .getLocalVariableCollections()
      .find((collection) => collection.name && collection.name.trim().toLowerCase() === lower) || null
  );
}

// Find collection by name with fuzzy matching (handles misspellings)
function findCollectionByName(collectionName) {
  if (!collectionName || typeof collectionName !== "string") {
    return null;
  }

  const collections = figma.variables.getLocalVariableCollections();
  if (!collections.length) {
    return null;
  }

  const targetTokens = tokenizeName(collectionName);
  const normalizedTarget = normalizeNameKey(collectionName);

  // First try exact match (case-insensitive)
  const exactMatch = collections.find(
    (collection) => collection.name && normalizeNameKey(collection.name) === normalizedTarget
  );
  if (exactMatch) {
    return exactMatch;
  }

  // Then try fuzzy matching
  let bestCollection = null;
  let bestScore = 0;

  for (const collection of collections) {
    if (!collection.name) continue;

    const score = scoreNameMatch(collection.name, collectionName, targetTokens);
    if (score > bestScore) {
      bestScore = score;
      bestCollection = collection;
    }
  }

  // Only return if we have a reasonable match (score >= 20)
  return bestScore >= 20 ? bestCollection : null;
}
function inferCollectionFromExistingVariables(variableName, resolvedType) {
  const locals = figma.variables
    .getLocalVariables()
    .filter((variable) => !resolvedType || variable.resolvedType === resolvedType);

  if (!locals.length) {
    return null;
  }

  const normalizedTarget = normalizeNameKey(variableName);
  const segments = (variableName || "")
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  const prefix =
    segments.length > 1
      ? segments.slice(0, segments.length - 1).join(" / ")
      : segments[0] || variableName || "";
  const normalizedPrefix = normalizeNameKey(prefix);
  const targetTokens = tokenizeName(prefix || variableName);

  let best = null;
  let bestScore = -Infinity;

  for (const candidate of locals) {
    if (!candidate.variableCollectionId) {
      continue;
    }

    const candidateName = candidate.name || "";
    const candidateSegments = candidateName
      .split("/")
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0);
    const candidatePrefix =
      candidateSegments.length > 1
        ? candidateSegments.slice(0, candidateSegments.length - 1).join(" / ")
        : candidateSegments[0] || candidateName;

    const normalizedCandidate = normalizeNameKey(candidateName);
    const normalizedCandidatePrefix = normalizeNameKey(candidatePrefix);
    const candidateTokens = tokenizeName(candidatePrefix || candidateName);

    let score = 0;

    if (normalizedCandidate && normalizedCandidate === normalizedTarget) {
      score += 200;
    }

    if (
      normalizedPrefix &&
      normalizedCandidatePrefix &&
      normalizedCandidatePrefix === normalizedPrefix
    ) {
      score += 120;
    }

    if (targetTokens.length && candidateTokens.length) {
      const sharedTokens = targetTokens.filter((token) => candidateTokens.includes(token));
      if (sharedTokens.length) {
        score += sharedTokens.length * 20;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  if (!best) {
    best = locals[0];
  }

  return best && best.variableCollectionId
    ? resolveCollectionById(best.variableCollectionId)
    : null;
}

function ensureCollectionHasModes(collection) {
  if (!collection) {
    return;
  }
  if (!Array.isArray(collection.modes) || collection.modes.length === 0) {
    const defaultName = "Default";
    try {
      collection.addMode(defaultName);
    } catch (error) {
      console.warn(`[ensureCollectionHasModes] Failed to add mode "${defaultName}": ${error.message}`);
    }
  }
}

function resolveCollectionForNewVariable({
  variableName,
  resolvedType,
  collectionId,
  collectionName,
}) {
  let collection =
    resolveCollectionById(collectionId) || resolveCollectionByName(collectionName);

  if (!collection) {
    collection = inferCollectionFromExistingVariables(variableName, resolvedType);
  }

  if (!collection) {
    const localCollections = figma.variables.getLocalVariableCollections();
    if (localCollections.length > 0) {
      collection = localCollections[0];
    } else {
      const label =
        resolvedType === "COLOR"
          ? "Color Tokens"
          : resolvedType === "FLOAT"
          ? "Number Tokens"
          : "String Tokens";
      collection = figma.variables.createVariableCollection(label);
    }
  }

  return collection;
}

function formatValueForMessage(resolvedType, rawValue) {
  if (resolvedType === "COLOR") {
    if (typeof rawValue === "string") {
      return rawValue;
    }
    if (rawValue && typeof rawValue === "object") {
      const safeRawValue = rawValue && typeof rawValue === 'object' ? rawValue : {};
      return rgbaToHex({
        r: safeRawValue.r != null ? safeRawValue.r : 0,
        g: safeRawValue.g != null ? safeRawValue.g : 0,
        b: safeRawValue.b != null ? safeRawValue.b : 0,
        a: safeRawValue.a != null ? safeRawValue.a : 1,
      });
    }
  }
  return rawValue;
}


function formatVariableValue(variable) {
  return Object.fromEntries(
    Object.entries(variable.valuesByMode).map(([modeId, value]) => {
      if (variable.resolvedType === "COLOR" && typeof value === "object" && "r" in value) {
        const rgb = value;
        const hex = `#${Math.round(rgb.r * 255).toString(16).padStart(2, '0')}${Math.round(rgb.g * 255).toString(16).padStart(2, '0')}${Math.round(rgb.b * 255).toString(16).padStart(2, '0')}`.toUpperCase();
        return [modeId, { hex, rgb: { r: Math.round(rgb.r * 255), g: Math.round(rgb.g * 255), b: Math.round(rgb.b * 255) } }];
      }
      return [modeId, value];
    })
  );
}

function rgbaToHex(color) {
  var r = Math.round(color.r * 255);
  var g = Math.round(color.g * 255);
  var b = Math.round(color.b * 255);
  var a = color.a !== undefined ? Math.round(color.a * 255) : 255;

  if (a === 255) {
    return (
      "#" +
      [r, g, b]
        .map((x) => {
          return x.toString(16).padStart(2, "0");
        })
        .join("")
    );
  }

  return (
    "#" +
    [r, g, b, a]
      .map((x) => {
        return x.toString(16).padStart(2, "0");
      })
      .join("")
  );
}

function filterFigmaNode(node) {
  if (node.type === "VECTOR") {
    return null;
  }

  var filtered = {
    id: node.id,
    name: node.name,
    type: node.type,
  };

  if (node.fills && node.fills.length > 0) {
    filtered.fills = node.fills.map((fill) => {
      var processedFill = Object.assign({}, fill);
      delete processedFill.boundVariables;
      delete processedFill.imageRef;

      if (processedFill.gradientStops) {
        processedFill.gradientStops = processedFill.gradientStops.map(
          (stop) => {
            var processedStop = Object.assign({}, stop);
            if (processedStop.color) {
              processedStop.color = rgbaToHex(processedStop.color);
            }
            delete processedStop.boundVariables;
            return processedStop;
          }
        );
      }

      if (processedFill.color) {
        processedFill.color = rgbaToHex(processedFill.color);
      }

      return processedFill;
    });
  }

  if (node.strokes && node.strokes.length > 0) {
    filtered.strokes = node.strokes.map((stroke) => {
      var processedStroke = Object.assign({}, stroke);
      delete processedStroke.boundVariables;
      if (processedStroke.color) {
        processedStroke.color = rgbaToHex(processedStroke.color);
      }
      return processedStroke;
    });
  }

  if (node.cornerRadius !== undefined) {
    filtered.cornerRadius = node.cornerRadius;
  }

  if (node.absoluteBoundingBox) {
    filtered.absoluteBoundingBox = node.absoluteBoundingBox;
  }

  if (node.characters) {
    filtered.characters = node.characters;
  }

  if (node.style) {
    filtered.style = {
      fontFamily: node.style.fontFamily,
      fontStyle: node.style.fontStyle,
      fontWeight: node.style.fontWeight,
      fontSize: node.style.fontSize,
      textAlignHorizontal: node.style.textAlignHorizontal,
      letterSpacing: node.style.letterSpacing,
      lineHeightPx: node.style.lineHeightPx,
    };
  }

  if (node.children) {
    filtered.children = node.children
      .map((child) => {
        return filterFigmaNode(child);
      })
      .filter((child) => {
        return child !== null;
      });
  }

  return filtered;
}

async function getNodeInfo(nodeId) {
  const node = await figma.getNodeByIdAsync(nodeId);

  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  const response = await node.exportAsync({
    format: "JSON_REST_V1",
  });

  return filterFigmaNode(response.document);
}

async function getNodesInfo(nodeIds) {
  try {
    // Load all nodes in parallel
    const nodes = await Promise.all(
      nodeIds.map((id) => figma.getNodeByIdAsync(id))
    );

    // Filter out any null values (nodes that weren't found)
    const validNodes = nodes.filter((node) => node !== null);

    // Export all valid nodes in parallel
    const responses = await Promise.all(
      validNodes.map(async (node) => {
        const response = await node.exportAsync({
          format: "JSON_REST_V1",
        });
        return {
          nodeId: node.id,
          document: filterFigmaNode(response.document),
        };
      })
    );

    return responses;
  } catch (error) {
    throw new Error(`Error getting nodes info: ${error.message}`);
  }
}

async function getReactions(nodeIds) {
  try {
    const commandId = generateCommandId();
    sendProgressUpdate(
      commandId,
      "get_reactions",
      "started",
      0,
      nodeIds.length,
      0,
      `Starting deep search for reactions in ${nodeIds.length} nodes and their children`
    );

    // Function to find nodes with reactions from the node and all its children
    async function findNodesWithReactions(node, processedNodes = new Set(), depth = 0, results = []) {
      // Skip already processed nodes (prevent circular references)
      if (processedNodes.has(node.id)) {
        return results;
      }
      
      processedNodes.add(node.id);
      
      // Check if the current node has reactions
      let filteredReactions = [];
      if (node.reactions && node.reactions.length > 0) {
        // Filter out reactions with navigation === 'CHANGE_TO'
        filteredReactions = node.reactions.filter(r => {
          // Some reactions may have action or actions array
          if (r.action && r.action.navigation === 'CHANGE_TO') return false;
          if (Array.isArray(r.actions)) {
            // If any action in actions array is CHANGE_TO, exclude
            return !r.actions.some(a => a.navigation === 'CHANGE_TO');
          }
          return true;
        });
      }
      const hasFilteredReactions = filteredReactions.length > 0;
      
      // If the node has filtered reactions, add it to results and apply highlight effect
      if (hasFilteredReactions) {
        results.push({
          id: node.id,
          name: node.name,
          type: node.type,
          depth: depth,
          hasReactions: true,
          reactions: filteredReactions,
          path: getNodePath(node)
        });
        // Apply highlight effect (orange border)
        await highlightNodeWithAnimation(node);
      }
      
      // If node has children, recursively search them
      if (node.children) {
        for (const child of node.children) {
          await findNodesWithReactions(child, processedNodes, depth + 1, results);
        }
      }
      
      return results;
    }
    
    // Function to apply animated highlight effect to a node
    async function highlightNodeWithAnimation(node) {
      // Save original stroke properties
      const originalStrokeWeight = node.strokeWeight;
      const originalStrokes = node.strokes ? node.strokes.slice() : [];
      
      try {
        // Apply orange border stroke
        node.strokeWeight = 4;
        node.strokes = [{
          type: 'SOLID',
          color: { r: 1, g: 0.5, b: 0 }, // Orange color
          opacity: 0.8
        }];
        
        // Set timeout for animation effect (restore to original after 1.5 seconds)
        setTimeout(() => {
          try {
            // Restore original stroke properties
            node.strokeWeight = originalStrokeWeight;
            node.strokes = originalStrokes;
          } catch (restoreError) {
            console.error(`Error restoring node stroke: ${restoreError.message}`);
          }
        }, 1500);
      } catch (highlightError) {
        console.error(`Error highlighting node: ${highlightError.message}`);
        // Continue even if highlighting fails
      }
    }
    
    // Get node hierarchy path as a string
    function getNodePath(node) {
      const path = [];
      let current = node;
      
      while (current && current.parent) {
        path.unshift(current.name);
        current = current.parent;
      }
      
      return path.join(' > ');
    }

    // Array to store all results
    let allResults = [];
    let processedCount = 0;
    const totalCount = nodeIds.length;
    
    // Iterate through each node and its children to search for reactions
    for (let i = 0; i < nodeIds.length; i++) {
      try {
        const nodeId = nodeIds[i];
        const node = await figma.getNodeByIdAsync(nodeId);
        
        if (!node) {
          processedCount++;
          sendProgressUpdate(
            commandId,
            "get_reactions",
            "in_progress",
            processedCount / totalCount,
            totalCount,
            processedCount,
            `Node not found: ${nodeId}`
          );
          continue;
        }
        
        // Search for reactions in the node and its children
        const processedNodes = new Set();
        const nodeResults = await findNodesWithReactions(node, processedNodes);
        
        // Add results
        allResults = allResults.concat(nodeResults);
        
        // Update progress
        processedCount++;
        sendProgressUpdate(
          commandId,
          "get_reactions",
          "in_progress",
          processedCount / totalCount,
          totalCount,
          processedCount,
          `Processed node ${processedCount}/${totalCount}, found ${nodeResults.length} nodes with reactions`
        );
      } catch (error) {
        processedCount++;
        sendProgressUpdate(
          commandId,
          "get_reactions",
          "in_progress",
          processedCount / totalCount,
          totalCount,
          processedCount,
          `Error processing node: ${error.message}`
        );
      }
    }

    // Completion update
    sendProgressUpdate(
      commandId,
      "get_reactions",
      "completed",
      1,
      totalCount,
      totalCount,
      `Completed deep search: found ${allResults.length} nodes with reactions.`
    );

    return {
      nodesCount: nodeIds.length,
      nodesWithReactions: allResults.length,
      nodes: allResults
    };
  } catch (error) {
    throw new Error(`Failed to get reactions: ${error.message}`);
  }
}

async function readMyDesign() {
  try {
    // Load all selected nodes in parallel
    const nodes = await Promise.all(
      figma.currentPage.selection.map((node) => figma.getNodeByIdAsync(node.id))
    );

    // Filter out any null values (nodes that weren't found)
    const validNodes = nodes.filter((node) => node !== null);

    // Export all valid nodes in parallel
    const responses = await Promise.all(
      validNodes.map(async (node) => {
        const response = await node.exportAsync({
          format: "JSON_REST_V1",
        });
        return {
          nodeId: node.id,
          document: filterFigmaNode(response.document),
        };
      })
    );

    return responses;
  } catch (error) {
    throw new Error(`Error getting nodes info: ${error.message}`);
  }
}

async function createRectangle(params) {
  const {
    x = 0,
    y = 0,
    width = 100,
    height = 100,
    name = "Rectangle",
    parentId,
  } = params || {};

  const rect = figma.createRectangle();
  rect.x = x;
  rect.y = y;
  rect.resize(width, height);
  rect.name = name;

  // If parentId is provided, append to that node, otherwise append to current page
  if (parentId) {
    const parentNode = await figma.getNodeByIdAsync(parentId);
    if (!parentNode) {
      throw new Error(`Parent node not found with ID: ${parentId}`);
    }
    if (!("appendChild" in parentNode)) {
      throw new Error(`Parent node does not support children: ${parentId}`);
    }
    parentNode.appendChild(rect);
  } else {
    figma.currentPage.appendChild(rect);
  }

  return {
    id: rect.id,
    name: rect.name,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    parentId: rect.parent ? rect.parent.id : undefined,
  };
}

async function createEllipse(params) {
  const {
    x = 0,
    y = 0,
    width = 100,
    height = 100,
    name = "Ellipse",
    parentId,
  } = params || {};

  const ellipse = figma.createEllipse();
  ellipse.x = x;
  ellipse.y = y;
  ellipse.resize(width, height);
  ellipse.name = name;

  // If parentId is provided, append to that node, otherwise append to current page
  if (parentId) {
    const parentNode = await figma.getNodeByIdAsync(parentId);
    if (!parentNode) {
      throw new Error(`Parent node not found with ID: ${parentId}`);
    }
    if (!("appendChild" in parentNode)) {
      throw new Error(`Parent node does not support children: ${parentId}`);
    }
    parentNode.appendChild(ellipse);
  } else {
    figma.currentPage.appendChild(ellipse);
  }

  return {
    id: ellipse.id,
    name: ellipse.name,
    x: ellipse.x,
    y: ellipse.y,
    width: ellipse.width,
    height: ellipse.height,
    parentId: ellipse.parent ? ellipse.parent.id : undefined,
  };
}

async function createLine(params) {
  const {
    x = 0,
    y = 0,
    length = 100,
    angle = 0,
    name = "Line",
    parentId,
  } = params || {};

  const line = figma.createLine();
  line.x = x;
  line.y = y;
  // Figma lines are created horizontally, then rotated
  line.resize(length, 0);
  if (angle !== 0) {
    line.rotation = (angle * Math.PI) / 180; // Convert degrees to radians
  }
  line.name = name;

  if (parentId) {
    const parentNode = await figma.getNodeByIdAsync(parentId);
    if (!parentNode) {
      throw new Error(`Parent node not found with ID: ${parentId}`);
    }
    if (!("appendChild" in parentNode)) {
      throw new Error(`Parent node does not support children: ${parentId}`);
    }
    parentNode.appendChild(line);
  } else {
    figma.currentPage.appendChild(line);
  }

  return {
    id: line.id,
    name: line.name,
    x: line.x,
    y: line.y,
    width: line.width,
    height: line.height,
    parentId: line.parent ? line.parent.id : undefined,
  };
}

async function createPolygon(params) {
  const {
    x = 0,
    y = 0,
    width = 100,
    height = 100,
    pointCount = 3,
    name = "Polygon",
    parentId,
  } = params || {};

  const polygon = figma.createPolygon();
  polygon.x = x;
  polygon.y = y;
  polygon.resize(width, height);
  polygon.pointCount = pointCount;
  polygon.name = name;

  if (parentId) {
    const parentNode = await figma.getNodeByIdAsync(parentId);
    if (!parentNode) {
      throw new Error(`Parent node not found with ID: ${parentId}`);
    }
    if (!("appendChild" in parentNode)) {
      throw new Error(`Parent node does not support children: ${parentId}`);
    }
    parentNode.appendChild(polygon);
  } else {
    figma.currentPage.appendChild(polygon);
  }

  return {
    id: polygon.id,
    name: polygon.name,
    x: polygon.x,
    y: polygon.y,
    width: polygon.width,
    height: polygon.height,
    parentId: polygon.parent ? polygon.parent.id : undefined,
  };
}

async function createStar(params) {
  const {
    x = 0,
    y = 0,
    width = 100,
    height = 100,
    pointCount = 5,
    innerRadius = 0.5,
    name = "Star",
    parentId,
  } = params || {};

  const star = figma.createStar();
  star.x = x;
  star.y = y;
  star.resize(width, height);
  star.pointCount = pointCount;
  star.innerRadius = innerRadius;
  star.name = name;

  if (parentId) {
    const parentNode = await figma.getNodeByIdAsync(parentId);
    if (!parentNode) {
      throw new Error(`Parent node not found with ID: ${parentId}`);
    }
    if (!("appendChild" in parentNode)) {
      throw new Error(`Parent node does not support children: ${parentId}`);
    }
    parentNode.appendChild(star);
  } else {
    figma.currentPage.appendChild(star);
  }

  return {
    id: star.id,
    name: star.name,
    x: star.x,
    y: star.y,
    width: star.width,
    height: star.height,
    parentId: star.parent ? star.parent.id : undefined,
  };
}

async function createVector(params) {
  const {
    x = 0,
    y = 0,
    width = 100,
    height = 100,
    name = "Vector",
    parentId,
  } = params || {};

  const vector = figma.createVector();
  vector.x = x;
  vector.y = y;
  vector.resize(width, height);
  vector.name = name;

  if (parentId) {
    const parentNode = await figma.getNodeByIdAsync(parentId);
    if (!parentNode) {
      throw new Error(`Parent node not found with ID: ${parentId}`);
    }
    if (!("appendChild" in parentNode)) {
      throw new Error(`Parent node does not support children: ${parentId}`);
    }
    parentNode.appendChild(vector);
  } else {
    figma.currentPage.appendChild(vector);
  }

  return {
    id: vector.id,
    name: vector.name,
    x: vector.x,
    y: vector.y,
    width: vector.width,
    height: vector.height,
    parentId: vector.parent ? vector.parent.id : undefined,
  };
}

async function createFrame(params) {
  const {
    x = 0,
    y = 0,
    width = 100,
    height = 100,
    name = "Frame",
    parentId,
    pageName,
    fillColor,
    strokeColor,
    strokeWeight,
    layoutMode = "NONE",
    layoutWrap = "NO_WRAP",
    paddingTop = 10,
    paddingRight = 10,
    paddingBottom = 10,
    paddingLeft = 10,
    primaryAxisAlignItems = "MIN",
    counterAxisAlignItems = "MIN",
    layoutSizingHorizontal = "FIXED",
    layoutSizingVertical = "FIXED",
    itemSpacing = 0,
  } = params || {};

  let targetPage = figma.currentPage;
  if (pageName && typeof pageName === "string") {
    const normalizedPage = normalizeNameKey(pageName);
    const matchingPage = figma.root.children.find(
      (page) =>
        page.type === "PAGE" && normalizeNameKey(page.name) === normalizedPage
    );
    if (!matchingPage) {
      throw new Error(`Page "${pageName}" not found`);
    }
    targetPage = matchingPage;
    if (figma.currentPage !== targetPage) {
      figma.currentPage = targetPage;
    }
  }

  const frame = figma.createFrame();
  frame.x = x;
  frame.y = y;
  frame.resize(width, height);
  frame.name = name;
  
  // Add relaunch data for easy access
  addRelaunchDataToNode(frame);

  // Set layout mode if provided
  if (layoutMode !== "NONE") {
    frame.layoutMode = layoutMode;
    frame.layoutWrap = layoutWrap;

    // Set padding values only when layoutMode is not NONE
    frame.paddingTop = paddingTop;
    frame.paddingRight = paddingRight;
    frame.paddingBottom = paddingBottom;
    frame.paddingLeft = paddingLeft;

    // Set axis alignment only when layoutMode is not NONE
    frame.primaryAxisAlignItems = primaryAxisAlignItems;
    frame.counterAxisAlignItems = counterAxisAlignItems;

    // Set layout sizing only when layoutMode is not NONE
    frame.layoutSizingHorizontal = layoutSizingHorizontal;
    frame.layoutSizingVertical = layoutSizingVertical;

    // Set item spacing only when layoutMode is not NONE
    frame.itemSpacing = itemSpacing;
  }

  // Set fill color if provided
  if (fillColor) {
    const paintStyle = {
      type: "SOLID",
      color: {
        r: parseFloat(fillColor.r) || 0,
        g: parseFloat(fillColor.g) || 0,
        b: parseFloat(fillColor.b) || 0,
      },
      opacity: parseFloat(fillColor.a) || 1,
    };
    frame.fills = [paintStyle];
  }

  // Set stroke color and weight if provided
  if (strokeColor) {
    const strokeStyle = {
      type: "SOLID",
      color: {
        r: parseFloat(strokeColor.r) || 0,
        g: parseFloat(strokeColor.g) || 0,
        b: parseFloat(strokeColor.b) || 0,
      },
      opacity: parseFloat(strokeColor.a) || 1,
    };
    frame.strokes = [strokeStyle];
  }

  // Set stroke weight if provided
  if (strokeWeight !== undefined) {
    frame.strokeWeight = strokeWeight;
  }

  // If parentId is provided, append to that node, otherwise append to current page
  if (parentId) {
    const parentNode = await figma.getNodeByIdAsync(parentId);
    if (!parentNode) {
      throw new Error(`Parent node not found with ID: ${parentId}`);
    }
    if (!("appendChild" in parentNode)) {
      throw new Error(`Parent node does not support children: ${parentId}`);
    }
    parentNode.appendChild(frame);
  } else {
    targetPage.appendChild(frame);
  }

  return {
    id: frame.id,
    name: frame.name,
    x: frame.x,
    y: frame.y,
    width: frame.width,
    height: frame.height,
    fills: frame.fills,
    strokes: frame.strokes,
    strokeWeight: frame.strokeWeight,
    layoutMode: frame.layoutMode,
    layoutWrap: frame.layoutWrap,
    parentId: frame.parent ? frame.parent.id : undefined,
    pageId: targetPage.id,
    pageName: targetPage.name,
  };
}

async function createText(params) {
  const {
    x = 0,
    y = 0,
    text = "Text",
    fontSize = 14,
    fontWeight = 400,
    fontColor = { r: 0, g: 0, b: 0, a: 1 }, // Default to black
    name = "",
    parentId,
  } = params || {};

  // Map common font weights to Figma font styles
  const getFontStyle = (weight) => {
    switch (weight) {
      case 100:
        return "Thin";
      case 200:
        return "Extra Light";
      case 300:
        return "Light";
      case 400:
        return "Regular";
      case 500:
        return "Medium";
      case 600:
        return "Semi Bold";
      case 700:
        return "Bold";
      case 800:
        return "Extra Bold";
      case 900:
        return "Black";
      default:
        return "Regular";
    }
  };

  const textNode = figma.createText();
  textNode.x = x;
  textNode.y = y;
  textNode.name = name || text;
  try {
    await figma.loadFontAsync({
      family: "Inter",
      style: getFontStyle(fontWeight),
    });
    textNode.fontName = { family: "Inter", style: getFontStyle(fontWeight) };
    textNode.fontSize = parseInt(fontSize);
  } catch (error) {
    console.error("Error setting font size", error);
  }
  setCharacters(textNode, text);

  // Set text color
  const paintStyle = {
    type: "SOLID",
    color: {
      r: parseFloat(fontColor.r) || 0,
      g: parseFloat(fontColor.g) || 0,
      b: parseFloat(fontColor.b) || 0,
    },
    opacity: parseFloat(fontColor.a) || 1,
  };
  textNode.fills = [paintStyle];

  // If parentId is provided, append to that node, otherwise append to current page
  if (parentId) {
    const parentNode = await figma.getNodeByIdAsync(parentId);
    if (!parentNode) {
      throw new Error(`Parent node not found with ID: ${parentId}`);
    }
    if (!("appendChild" in parentNode)) {
      throw new Error(`Parent node does not support children: ${parentId}`);
    }
    parentNode.appendChild(textNode);
  } else {
    figma.currentPage.appendChild(textNode);
  }

  return {
    id: textNode.id,
    name: textNode.name,
    x: textNode.x,
    y: textNode.y,
    width: textNode.width,
    height: textNode.height,
    characters: textNode.characters,
    fontSize: textNode.fontSize,
    fontWeight: fontWeight,
    fontColor: fontColor,
    fontName: textNode.fontName,
    fills: textNode.fills,
    parentId: textNode.parent ? textNode.parent.id : undefined,
  };
}
async function setFillColor(params) {
  console.log("setFillColor", params);
  const {
    nodeId,
    color: { r, g, b, a },
  } = params || {};

  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  if (!("fills" in node)) {
    throw new Error(`Node does not support fills: ${nodeId}`);
  }

  // Create RGBA color
  const rgbColor = {
    r: parseFloat(r) || 0,
    g: parseFloat(g) || 0,
    b: parseFloat(b) || 0,
    a: parseFloat(a) || 1,
  };

  // Set fill
  const paintStyle = {
    type: "SOLID",
    color: {
      r: parseFloat(rgbColor.r),
      g: parseFloat(rgbColor.g),
      b: parseFloat(rgbColor.b),
    },
    opacity: parseFloat(rgbColor.a),
  };

  console.log("paintStyle", paintStyle);

  node.fills = [paintStyle];

  return {
    id: node.id,
    name: node.name,
    fills: [paintStyle],
  };
}

async function setStrokeColor(params) {
  const {
    nodeId,
    color: { r, g, b, a },
    weight = 1,
  } = params || {};

  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  if (!("strokes" in node)) {
    throw new Error(`Node does not support strokes: ${nodeId}`);
  }

  // Create RGBA color
  const rgbColor = {
    r: r !== undefined ? r : 0,
    g: g !== undefined ? g : 0,
    b: b !== undefined ? b : 0,
    a: a !== undefined ? a : 1,
  };

  // Set stroke
  const paintStyle = {
    type: "SOLID",
    color: {
      r: rgbColor.r,
      g: rgbColor.g,
      b: rgbColor.b,
    },
    opacity: rgbColor.a,
  };

  node.strokes = [paintStyle];

  // Set stroke weight if available
  if ("strokeWeight" in node) {
    node.strokeWeight = weight;
  }

  return {
    id: node.id,
    name: node.name,
    strokes: node.strokes,
    strokeWeight: "strokeWeight" in node ? node.strokeWeight : undefined,
  };
}

// Apply a Paint Style by ID to a node's fill
async function applyColorStyle(params) {
  const { nodeId, styleId } = params || {};
  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }
  if (!styleId) {
    throw new Error("Missing styleId parameter");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }
  if (!("fills" in node)) {
    throw new Error(`Node does not support fills: ${nodeId}`);
  }

  try {
    node.fillStyleId = styleId;
  } catch (e) {
    throw new Error(`Failed to apply color style: ${e instanceof Error ? e.message : String(e)}`);
  }

  return { success: true, nodeId };
}

// Bind a Color Variable to the node's solid fill
async function bindFillVariable(params) {
  const { nodeId, variableId } = params || {};
  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }
  if (!variableId) {
    throw new Error("Missing variableId parameter");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }
  if (!("fills" in node)) {
    throw new Error(`Node does not support fills: ${nodeId}`);
  }

  const fills = Array.isArray(node.fills) ? node.fills.slice() : [];
  let index = fills.findIndex((f) => f && f.type === "SOLID");

  const variableBinding = { color: { type: "VARIABLE_ALIAS", id: variableId } };
  if (index === -1) {
    fills.push({
      type: "SOLID",
      color: { r: 1, g: 1, b: 1 },
      opacity: 1,
      boundVariables: variableBinding,
    });
  } else {
    const solid = fills[index];
    const baseColor = solid.color || { r: 1, g: 1, b: 1 };
    const mergedBound = Object.assign({}, solid.boundVariables || {}, variableBinding);
    fills[index] = Object.assign({}, solid, {
      color: baseColor,
      boundVariables: mergedBound,
    });
  }

  node.fills = fills;
  return { success: true, nodeId };
}

async function moveNode(params) {
  const { nodeId, x, y } = params || {};

  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  if (x === undefined || y === undefined) {
    throw new Error("Missing x or y parameters");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  if (!("x" in node) || !("y" in node)) {
    throw new Error(`Node does not support position: ${nodeId}`);
  }

  node.x = x;
  node.y = y;

  return {
    id: node.id,
    name: node.name,
    x: node.x,
    y: node.y,
  };
}

async function resizeNode(params) {
  const { nodeId, width, height } = params || {};

  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  if (width === undefined || height === undefined) {
    throw new Error("Missing width or height parameters");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  if (!("resize" in node)) {
    throw new Error(`Node does not support resizing: ${nodeId}`);
  }

  node.resize(width, height);

  return {
    id: node.id,
    name: node.name,
    width: node.width,
    height: node.height,
  };
}

async function deleteNode(params) {
  const { nodeId } = params || {};

  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  // Save node info before deleting
  const nodeInfo = {
    id: node.id,
    name: node.name,
    type: node.type,
  };

  node.remove();

  return nodeInfo;
}

async function getStyles() {
  const styles = {
    colors: await figma.getLocalPaintStylesAsync(),
    texts: await figma.getLocalTextStylesAsync(),
    effects: await figma.getLocalEffectStylesAsync(),
    grids: await figma.getLocalGridStylesAsync(),
  };

  return {
    colors: styles.colors.map((style) => ({
      id: style.id,
      name: style.name,
      key: style.key,
      paint: style.paints[0],
    })),
    texts: styles.texts.map((style) => ({
      id: style.id,
      name: style.name,
      key: style.key,
      fontSize: style.fontSize,
      fontName: style.fontName,
    })),
    effects: styles.effects.map((style) => ({
      id: style.id,
      name: style.name,
      key: style.key,
    })),
    grids: styles.grids.map((style) => ({
      id: style.id,
      name: style.name,
      key: style.key,
    })),
  };
}

async function getLocalComponents() {
  console.log("[getLocalComponents] using cache-aware loader v3 (async APIs)");
  const now = Date.now();
  if (
    cachedLocalComponents &&
    now - cachedLocalComponentsTimestamp < LOCAL_COMPONENT_CACHE_TTL_MS
  ) {
    return cachedLocalComponents;
  }

  let components = [];
  let componentSets = [];

  const hasAsyncComponentApi =
    typeof figma.getLocalComponentsAsync === "function";
  const hasSyncComponentApi =
    typeof figma.getLocalComponents === "function";
  const hasAsyncComponentSetApi =
    typeof figma.getLocalComponentSetsAsync === "function";
  const hasSyncComponentSetApi =
    typeof figma.getLocalComponentSets === "function";

  const apiSummary = `[getLocalComponents] API availability -> components(async:${hasAsyncComponentApi} sync:${hasSyncComponentApi}) sets(async:${hasAsyncComponentSetApi} sync:${hasSyncComponentSetApi})`;
  console.log(apiSummary);
  // Notification removed - API availability logged to console only

  async function tryWithTimeout(loader, label, timeoutMs = 5000) {
    try {
      const result = await Promise.race([
        loader(),
        new Promise((_, reject) =>
          setTimeout(
            () =>
              reject(
                new Error(
                  `[getLocalComponents] ${label} timed out after ${timeoutMs}ms`
                )
              ),
            timeoutMs
          )
        ),
      ]);
      return { ok: true, result };
    } catch (error) {
      console.warn(
        `[getLocalComponents] ${label} failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return { ok: false, error };
    }
  }

  if (hasAsyncComponentApi) {
    const asyncComponents = await tryWithTimeout(
      () => figma.getLocalComponentsAsync(),
      "figma.getLocalComponentsAsync()"
    );
    if (asyncComponents.ok && Array.isArray(asyncComponents.result)) {
      components = asyncComponents.result;
      console.log(
        `[getLocalComponents] Loaded ${components.length} components via async API`
      );
    }
  }

  if (components.length === 0 && hasSyncComponentApi) {
    try {
      components = figma.getLocalComponents();
      console.log(
        `[getLocalComponents] Loaded ${components.length} components via sync API`
      );
    } catch (error) {
      console.warn(
        `[getLocalComponents] Unable to load components via sync API: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  if (!hasAsyncComponentApi && !hasSyncComponentApi) {
    console.warn(
      "[getLocalComponents] No getLocalComponents API available; falling back to manual scan"
    );
  }

  if (hasAsyncComponentSetApi) {
    const asyncSets = await tryWithTimeout(
      () => figma.getLocalComponentSetsAsync(),
      "figma.getLocalComponentSetsAsync()"
    );
    if (asyncSets.ok && Array.isArray(asyncSets.result)) {
      componentSets = asyncSets.result;
      console.log(
        `[getLocalComponents] Loaded ${componentSets.length} component sets via async API`
      );
    }
  }

  if (componentSets.length === 0 && hasSyncComponentSetApi) {
    try {
      componentSets = figma.getLocalComponentSets();
      console.log(
        `[getLocalComponents] Loaded ${componentSets.length} component sets via sync API`
      );
    } catch (error) {
      console.warn(
        `[getLocalComponents] Unable to load component sets via sync API: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  if (!hasAsyncComponentSetApi && !hasSyncComponentSetApi) {
    console.warn(
      "[getLocalComponents] No getLocalComponentSets API available; falling back to manual scan"
    );
  }

  const mergeParentSets = (existingSets, sourceComponents) => {
    const map = new Map(existingSets.map((set) => [set.id, set]));
    sourceComponents.forEach((component) => {
      const parent = component.parent;
      if (parent && parent.type === "COMPONENT_SET" && !map.has(parent.id)) {
        map.set(parent.id, parent);
      }
    });
    return Array.from(map.values());
  };

  const performManualScan = () => {
    console.info("[getLocalComponents] Performing manual scan for local components");
    // Notification removed - scanning happens silently in background
    const allNodes = figma.root.findAll();
    const scannedComponents = allNodes.filter(
      (node) => node.type === "COMPONENT"
    );
    const scannedComponentSets = allNodes.filter(
      (node) => node.type === "COMPONENT_SET"
    );

    return {
      components: scannedComponents,
      componentSets: mergeParentSets(scannedComponentSets, scannedComponents),
    };
  };

  const ensureParentSetsPresent = () => {
    const mergedSets = mergeParentSets(componentSets, components);
    componentSets = mergedSets;
  };

  if (components.length === 0 || componentSets.length === 0) {
    const scanned = performManualScan();
    if (components.length === 0) {
      components = scanned.components;
    }
    if (componentSets.length === 0) {
      componentSets = scanned.componentSets;
    } else {
      componentSets = mergeParentSets(componentSets, scanned.components);
    }
  } else {
    ensureParentSetsPresent();
  }

  const componentEntries = components.map((component) => {
    const parent =
      component.parent && component.parent.type === "COMPONENT_SET"
        ? component.parent
        : null;

    const variantPropertyCount =
      parent &&
      "variantGroupProperties" in parent &&
      parent.variantGroupProperties &&
      typeof parent.variantGroupProperties === "object"
        ? Object.keys(parent.variantGroupProperties).length
        : 0;

    return {
      id: component.id,
      name: component.name,
      key: "key" in component ? component.key : null,
      type: component.type,
      parentId: parent ? parent.id : null,
      parentName: parent ? parent.name : null,
      displayName: parent
        ? `${parent.name}/${component.name}`
        : component.name,
      variantPropertyCount,
    };
  });

  const componentSetEntries = componentSets.map((set) => ({
    id: set.id,
    name: set.name,
    key: "key" in set ? set.key : null,
    type: set.type,
    parentId: null,
    parentName: null,
    displayName: set.name,
    variantCount: Array.isArray(set.children) ? set.children.length : 0,
  }));

  const entries = componentEntries.concat(componentSetEntries);

  console.info(
    `[getLocalComponents] prepared ${componentEntries.length} components and ${componentSetEntries.length} component sets (total entries: ${entries.length})`
  );

  const result = {
    count: entries.length,
    components: entries,
  };

  cachedLocalComponents = result;
  cachedLocalComponentsTimestamp = now;

  return result;
}

// async function getTeamComponents() {
//   try {
//     const teamComponents =
//       await figma.teamLibrary.getAvailableComponentsAsync();

//     return {
//       count: teamComponents.length,
//       components: teamComponents.map((component) => ({
//         key: component.key,
//         name: component.name,
//         description: component.description,
//         libraryName: component.libraryName,
//       })),
//     };
//   } catch (error) {
//     throw new Error(`Error getting team components: ${error.message}`);
//   }
// }

async function createComponentInstance(params) {
  const { componentKey, x = 0, y = 0, parentId } = params || {};

  if (!componentKey) {
    throw new Error("Missing componentKey parameter");
  }

  try {
    let component = null;
    try {
      component = await figma.importComponentByKeyAsync(componentKey);
    } catch (e) {
      // Fallback for local components in the same file
      const local = figma.root.findAll((n) => n.type === 'COMPONENT' && n.key === componentKey);
      if (local && local.length > 0) {
        component = local[0];
      } else {
        throw e;
      }
    }
    const instance = component.createInstance();

    instance.x = x;
    instance.y = y;
    
    // Add relaunch data for easy access
    addRelaunchDataToNode(instance);

    if (parentId) {
      const parent = await figma.getNodeByIdAsync(parentId);
      if (parent && 'appendChild' in parent) {
        parent.appendChild(instance);
      } else {
    figma.currentPage.appendChild(instance);
      }
    } else {
      figma.currentPage.appendChild(instance);
    }

    return {
      id: instance.id,
      name: instance.name,
      x: instance.x,
      y: instance.y,
      width: instance.width,
      height: instance.height,
      componentId: instance.componentId,
    };
  } catch (error) {
    throw new Error(`Error creating component instance: ${error.message}`);
  }
}

function normalizeNameKey(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value
    .normalize("NFKD")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[\/|:=_\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function tokenizeName(value) {
  if (!value || typeof value !== "string") {
    return [];
  }
  return value
    .normalize("NFKD")
    .replace(/[\u2010-\u2015]/g, "-")
    .toLowerCase()
    .split(/[\s\/|:=_\-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

function scoreNameMatch(label, targetName, targetTokens) {
  if (!label) return 0;
  const normalizedLabel = normalizeNameKey(label);
  const normalizedTarget = normalizeNameKey(targetName);
  const tokens = tokenizeName(label);

  if (!tokens.length) {
    return 0;
  }

  let score = 0;

  if (normalizedLabel === normalizedTarget) {
    score += 100;
  } else if (
    normalizedLabel.includes(normalizedTarget) ||
    normalizedTarget.includes(normalizedLabel)
  ) {
    score += 60;
  }

  const matchedTokens = targetTokens.filter((token) =>
    tokens.includes(token)
  );
  if (matchedTokens.length) {
    score += matchedTokens.length * 15;
  }

  const coversAllTokens = targetTokens.every((token) =>
    tokens.includes(token)
  );
  if (coversAllTokens) {
    score += 35;
  }

  if (tokens.includes("state") && matchedTokens.includes("state")) {
    score += 5;
  }
  if (tokens.includes("default") && matchedTokens.includes("default")) {
    score += 8;
  }
  if (tokens.includes("button") && matchedTokens.includes("button")) {
    score += 10;
  }

  return score;
}

function findBestComponentByName(targetName) {
  if (!targetName || typeof targetName !== "string") {
    return null;
  }

  const components = figma.root.findAll((node) => node.type === "COMPONENT");
  if (!components.length) {
    return null;
  }

  const targetTokens = tokenizeName(targetName);
  const normalizedTarget = normalizeNameKey(targetName);

  let bestComponent = null;
  let bestScore = 0;

  for (const component of components) {
    const labels = new Set();
    labels.add(component.name || "");

    const parent = component.parent;
    if (parent && parent.type === "COMPONENT_SET") {
      labels.add(`${parent.name || ""}/${component.name || ""}`);
      labels.add(`${parent.name || ""} ${component.name || ""}`);
      labels.add(parent.name || "");
    }

    for (const label of labels) {
      const score = scoreNameMatch(label, targetName, targetTokens);
      if (score > bestScore) {
        bestScore = score;
        bestComponent = component;
      }
    }

    if (!bestComponent && normalizedTarget === normalizeNameKey(component.name)) {
      bestComponent = component;
      bestScore = 10;
    }
  }

  return bestComponent;
}

function computeFallbackPosition(parentNode, insertedNode) {
  if (!parentNode || !("children" in parentNode)) {
    return { x: insertedNode.x, y: insertedNode.y };
  }

  const siblings = parentNode.children.filter(
    (child) => child !== insertedNode && "x" in child && "y" in child
  );

  if (!siblings.length) {
    return { x: insertedNode.x, y: insertedNode.y };
  }

  let bottomMost = -Infinity;
  let anchorX = 0;

  for (const child of siblings) {
    const childX = "x" in child ? child.x : 0;
    const childY = "y" in child ? child.y : 0;
    const childHeight = "height" in child ? child.height : 0;
    const childBottom = childY + childHeight;

    if (childBottom > bottomMost) {
      bottomMost = childBottom;
      anchorX = childX;
    }
  }

  const gap = 32;
  return {
    x: Number.isFinite(anchorX) ? anchorX : insertedNode.x,
    y: Number.isFinite(bottomMost) ? bottomMost + gap : insertedNode.y,
  };
}

function normalizeTextValue(value) {
  return typeof value === "string"
    ? value.trim().toLowerCase().replace(/\s+/g, " ")
    : "";
}

async function applyTextOverridesToInstance(instance, overrides) {
  if (
    !instance ||
    (instance.type !== "INSTANCE" && instance.type !== "FRAME" && instance.type !== "GROUP")
  ) {
    return {
      applied: 0,
      total: Array.isArray(overrides) ? overrides.length : 0,
      results: [],
    };
  }

  if (!Array.isArray(overrides) || overrides.length === 0) {
    return { applied: 0, total: 0, results: [] };
  }

  const textNodes = instance.findAll((node) => node.type === "TEXT");
  const catalog = textNodes.map((node, index) => ({
    node,
    index,
    nameKey: normalizeNameKey(node.name || ""),
    charactersKey: normalizeTextValue(node.characters || ""),
  }));

  const usedIndices = new Set();
  const results = [];
  let applied = 0;

  for (const override of overrides) {
    if (!override || typeof override.text !== "string") {
      results.push({
        success: false,
        error: "Invalid text override",
        override,
      });
      continue;
    }

    let targetNode = null;
    let targetIndex = -1;

    if (override.nodeId) {
      try {
        const explicitNode = await figma.getNodeByIdAsync(override.nodeId);
        if (explicitNode && explicitNode.type === "TEXT") {
          targetNode = explicitNode;
          targetIndex = catalog.findIndex((entry) => entry.node.id === explicitNode.id);
        }
      } catch (error) {
        results.push({
          success: false,
          text: override.text,
          error: `Unable to resolve nodeId ${override.nodeId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
      }
    }

    if (
      !targetNode &&
      typeof override.index === "number" &&
      override.index >= 0 &&
      override.index < catalog.length
    ) {
      const candidate = catalog[override.index];
      if (candidate && !usedIndices.has(candidate.index)) {
        targetNode = candidate.node;
        targetIndex = candidate.index;
      }
    }

    if (!targetNode && typeof override.targetName === "string" && override.targetName.length) {
      const targetKey = normalizeNameKey(override.targetName);
      const candidate = catalog.find(
        (entry) =>
          !usedIndices.has(entry.index) &&
          entry.nameKey &&
          (entry.nameKey === targetKey || entry.nameKey.includes(targetKey))
      );
      if (candidate) {
        targetNode = candidate.node;
        targetIndex = candidate.index;
      }
    }

    if (!targetNode && typeof override.matchText === "string" && override.matchText.length) {
      const matchKey = normalizeTextValue(override.matchText);
      const candidate = catalog.find(
        (entry) =>
          !usedIndices.has(entry.index) &&
          entry.charactersKey &&
          (entry.charactersKey === matchKey || entry.charactersKey.includes(matchKey))
      );
      if (candidate) {
        targetNode = candidate.node;
        targetIndex = candidate.index;
      }
    }

    if (!targetNode) {
      const candidate = catalog.find((entry) => !usedIndices.has(entry.index));
      if (candidate) {
        targetNode = candidate.node;
        targetIndex = candidate.index;
      }
    }

    if (!targetNode) {
      results.push({
        success: false,
        text: override.text,
        error: "No available text node to apply override",
      });
      continue;
    }

    try {
      await setCharacters(targetNode, override.text);
      usedIndices.add(targetIndex);
      applied += 1;
      results.push({
        success: true,
        text: override.text,
        nodeId: targetNode.id,
        nodeName: targetNode.name,
      });
    } catch (error) {
      results.push({
        success: false,
        text: override.text,
        nodeId: targetNode.id,
        nodeName: targetNode.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    applied,
    total: overrides.length,
    results,
  };
}
async function insertComponentInstance(params) {
  const {
    componentName,
    componentId,
    componentKey,
    pageName,
    targetFrameName,
    position,
    index,
    select = true,
    textOverrides = null,
    variantName = null,
    variantAssignments = null,
  } = params || {};

  if (!componentName && !componentId && !componentKey) {
    throw new Error(
      "insert_component_instance requires componentName, componentId, or componentKey"
    );
  }

  await figma.loadAllPagesAsync();

  let componentSource = null;

  if (componentId) {
    try {
      const node = await figma.getNodeByIdAsync(componentId);
      if (node && (node.type === "COMPONENT" || node.type === "COMPONENT_SET")) {
        componentSource = node;
      }
    } catch (error) {
      console.warn(
        `[insert_component_instance] Unable to load component by id ${componentId}`,
        error
      );
    }
  }

  if (!componentSource && componentKey) {
    try {
      componentSource = await figma.importComponentByKeyAsync(componentKey);
    } catch (error) {
      console.warn(
        `[insert_component_instance] Unable to import component by key ${componentKey}`,
        error
      );
    }
  }

  const normalizedComponentName = normalizeNameKey(componentName || "");

  if (!componentSource && normalizedComponentName) {
    const candidates = figma.root.findAll(
      (node) =>
        (node.type === "COMPONENT" || node.type === "COMPONENT_SET") &&
        typeof node.name === "string"
    );

    componentSource =
      candidates.find(
        (node) => normalizeNameKey(node.name) === normalizedComponentName
      ) ||
      candidates.find((node) =>
        normalizeNameKey(node.name).includes(normalizedComponentName)
      );
  }

  let matchedComponentVariant = null;
  if (!componentSource && normalizedComponentName) {
    matchedComponentVariant = findBestComponentByName(componentName || "");
    if (matchedComponentVariant) {
      const parent = matchedComponentVariant.parent;
      if (parent && parent.type === "COMPONENT_SET") {
        componentSource = parent;
      } else {
        componentSource = matchedComponentVariant;
      }
    }
  }

  if (!componentSource && normalizedComponentName) {
    const instanceCandidates = figma.root.findAll(
      (node) =>
        node.type === "INSTANCE" &&
        typeof node.name === "string" &&
        node.mainComponent
    );

    const exactInstance = instanceCandidates.find(
      (instance) =>
        normalizeNameKey(instance.name) === normalizedComponentName
    );

    const partialInstance =
      exactInstance ||
      instanceCandidates.find((instance) =>
        normalizeNameKey(instance.name).includes(normalizedComponentName)
      );

    if (partialInstance && partialInstance.mainComponent) {
      const main = partialInstance.mainComponent;
      if (main.parent && main.parent.type === "COMPONENT_SET") {
        componentSource = main.parent;
        matchedComponentVariant = main;
      } else {
        componentSource = main;
        matchedComponentVariant = main;
      }
    }
  }

  if (!componentSource) {
    const identifier = componentName || componentId || componentKey;
    throw new Error(`Component "${identifier}" not found`);
  }

  const rawVariantName =
    typeof variantName === "string" && variantName.trim().length
      ? variantName.trim()
      : null;

  let componentForInstance;
  let variantMatched = false;
  const normalizedVariantName = normalizeNameKey(rawVariantName || "");

  const normalizedAssignments = Array.isArray(variantAssignments)
    ? variantAssignments
        .map((entry) => ({
          key:
            entry && entry.key && typeof entry.key === "string"
              ? normalizeNameKey(entry.key)
              : null,
          value:
            entry && entry.value && typeof entry.value === "string"
              ? normalizeNameKey(entry.value)
              : null,
          rawKey:
            entry && entry.key && typeof entry.key === "string" ? entry.key : null,
          rawValue:
            entry && entry.value && typeof entry.value === "string"
              ? entry.value
              : null,
        }))
        .filter((entry) => entry.value)
    : [];

  let effectiveVariantName = normalizedVariantName;
  if (!effectiveVariantName && normalizedAssignments.length) {
    effectiveVariantName = normalizedAssignments[0].value;
  }

  const findVariantCandidate = (set, desiredName, assignments) => {
    if (!set || set.type !== "COMPONENT_SET") {
      return null;
    }
    const candidates = set.children.filter(
      (child) => child && child.type === "COMPONENT"
    );
    if (!candidates.length || (!desiredName && (!assignments || !assignments.length))) {
      return null;
    }

    let best = null;
    let bestScore = 0;
    const desiredTokens = desiredName ? tokenizeName(desiredName) : [];

    for (const candidate of candidates) {
      const candidateName = candidate.name || "";
      const normalizedCandidate = normalizeNameKey(candidateName);
      let score = 0;
      let matchedAssignmentCount = 0;
      let matchedKeyedAssignmentCount = 0;

      if (desiredName) {
        if (normalizedCandidate === desiredName) {
          score = 2.5;
        } else if (normalizedCandidate.includes(desiredName)) {
          score = 1.8;
        }
      }

      const tokens = tokenizeName(candidateName);
      if (tokens.length && desiredTokens.length) {
        const overlap = desiredTokens.filter((token) => tokens.includes(token));
        score += overlap.length * 0.2;
      }

      if ("variantProperties" in candidate && candidate.variantProperties) {
        const props = candidate.variantProperties;
        const propEntries = Object.entries(props);
        for (const [propKey, value] of propEntries) {
          const normalizedValue = normalizeNameKey(String(value || ""));
          if (desiredName) {
            if (!normalizedValue) continue;
            if (normalizedValue === desiredName) {
              score += 3;
            } else if (normalizedValue.includes(desiredName)) {
              score += 1.2;
            }
          }

          if (assignments && assignments.length) {
            for (const assignment of assignments) {
              if (!assignment) continue;
              if (
                assignment.key &&
                normalizeNameKey(String(propKey || "")) === assignment.key &&
                normalizedValue === assignment.value
              ) {
                score += 3.5;
                matchedAssignmentCount += 1;
                matchedKeyedAssignmentCount += 1;
              } else if (
                !assignment.key &&
                normalizedValue &&
                normalizedValue === assignment.value
              ) {
                score += 2.5;
                matchedAssignmentCount += 1;
              }
            }
          }
        }
      }

      if (assignments && assignments.length) {
        const required = assignments.length;
        const uniqueMatched = Math.min(matchedAssignmentCount, required);
        score += uniqueMatched * 1.5;

        const keyedRequired = assignments.filter((assignment) => assignment.key)
          .length;
        if (keyedRequired) {
          const keyedMatched = Math.min(matchedKeyedAssignmentCount, keyedRequired);
          score += keyedMatched * 1.2;
        }

        if (uniqueMatched < required) {
          score -= (required - uniqueMatched) * 1.8;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        best = candidate;
      }
    }

    return bestScore >= 1 ? best : null;
  };

  const findBestVariantValueMatch = (values, assignment) => {
    if (!Array.isArray(values) || !values.length || !assignment || !assignment.value) {
      return { value: null, score: 0 };
    }

    const normalizedTarget = assignment.value;
    const label = assignment.rawValue || normalizedTarget;
    const tokens = tokenizeName(label);
    let bestValue = null;
    let bestScore = 0;

    for (const candidate of values) {
      if (typeof candidate !== "string") continue;

      let score = scoreNameMatch(candidate, label, tokens);
      const normalizedCandidate = normalizeNameKey(candidate);

      if (assignment.rawValue && candidate === assignment.rawValue) {
        score += 35;
      }
      if (normalizedCandidate === normalizedTarget) {
        score += 30;
      } else if (
        normalizedTarget &&
        (normalizedCandidate.includes(normalizedTarget) ||
          normalizedTarget.includes(normalizedCandidate))
      ) {
        score += 12;
      }

      if (score > bestScore) {
        bestScore = score;
        bestValue = candidate;
      }
    }

    return { value: bestValue, score: bestScore };
  };

  const findBestVariantPropertyName = (componentSet, assignment, usedProps) => {
    if (
      !componentSet ||
      !assignment ||
      !assignment.key ||
      !componentSet.variantGroupProperties
    ) {
      return null;
    }

    const groups = componentSet.variantGroupProperties || {};
    const targetLabel = assignment.rawKey || assignment.key;
    const normalizedTarget = assignment.key;
    const tokens = tokenizeName(targetLabel);

    let bestName = null;
    let bestScore = 0;

    for (const propName of Object.keys(groups)) {
      if (usedProps && usedProps.has(propName)) continue;

      let score = scoreNameMatch(propName, targetLabel, tokens);
      const normalizedProp = normalizeNameKey(propName);
      if (normalizedProp === normalizedTarget) {
        score += 30;
      } else if (
        normalizedTarget &&
        (normalizedProp.includes(normalizedTarget) ||
          normalizedTarget.includes(normalizedProp))
      ) {
        score += 15;
      }

      if (score > bestScore) {
        bestScore = score;
        bestName = propName;
      }
    }

    return bestName;
  };

  const safeVariantPropValues = (propData) => {
    if (!propData) {
      return [];
    }
    const { values } = propData;
    return Array.isArray(values) ? values : [];
  };

  const findBestPropertyForValue = (groups, assignment, usedProps) => {
    if (!groups || !assignment || !assignment.value) {
      return { propertyName: null, variantValue: null, score: 0 };
    }

    let bestProperty = null;
    let bestValue = null;
    let bestScore = 0;

    for (const [propName, propData] of Object.entries(groups)) {
      if (usedProps && usedProps.has(propName)) continue;
      const propValues = safeVariantPropValues(propData);
      const match = findBestVariantValueMatch(propValues, assignment);
      if (!match || !match.value) continue;

      const totalScore = match.score;
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestProperty = propName;
        bestValue = match.value;
      }
    }

    return { propertyName: bestProperty, variantValue: bestValue, score: bestScore };
  };

  const resolveVariantAssignmentsForComponentSet = (componentSet, assignments) => {
    if (
      !componentSet ||
      !assignments ||
      !assignments.length ||
      !componentSet.variantGroupProperties
    ) {
      return [];
    }

    const groups = componentSet.variantGroupProperties || {};
    const resolved = [];
    const usedProps = new Set();

    for (const assignment of assignments) {
      if (!assignment || !assignment.value) continue;

      let propertyName = null;
      let matchedValue = null;
      let matchedScore = 0;

      if (assignment.key) {
        const candidateName = findBestVariantPropertyName(
          componentSet,
          assignment,
          usedProps
        );

        if (candidateName) {
          const candidateGroup = groups[candidateName];
          const candidateValues =
            candidateGroup && Array.isArray(candidateGroup.values)
              ? candidateGroup.values
              : [];
          const valueMatch = findBestVariantValueMatch(candidateValues, assignment);
          if (valueMatch && valueMatch.value) {
            propertyName = candidateName;
            matchedValue = valueMatch.value;
            matchedScore = valueMatch.score;
          }
        }
      }

      if (!propertyName || !matchedValue) {
        const fallback = findBestPropertyForValue(groups, assignment, usedProps);
        if (fallback && fallback.propertyName && fallback.variantValue) {
          propertyName = fallback.propertyName;
          matchedValue = fallback.variantValue;
          matchedScore = fallback.score;
        }
      }

      if (propertyName && matchedValue && matchedScore > 10) {
        resolved.push({ propertyName, value: matchedValue });
        usedProps.add(propertyName);
      }
    }

    return resolved;
  };

  if (
    !componentSource &&
    matchedComponentVariant &&
    matchedComponentVariant.type === "COMPONENT"
  ) {
    componentForInstance = matchedComponentVariant;
  }

  if (!componentForInstance && componentSource.type === "COMPONENT_SET") {
    if (effectiveVariantName || normalizedAssignments.length) {
      const variantCandidate = findVariantCandidate(
        componentSource,
        effectiveVariantName,
        normalizedAssignments
      );
      if (variantCandidate) {
        componentForInstance = variantCandidate;
        variantMatched = true;
      }
    }
  }

  if (
    !componentForInstance &&
    matchedComponentVariant &&
    matchedComponentVariant.type === "COMPONENT"
  ) {
    componentForInstance = matchedComponentVariant;
    variantMatched = true;
  }

  if (!componentForInstance) {
    if (componentSource.type === "COMPONENT_SET") {
      componentForInstance =
        componentSource.defaultVariant ||
        componentSource.children.find((child) => child.type === "COMPONENT");
      if (!componentForInstance) {
        throw new Error(
          `Component set "${componentSource.name}" has no variants available to insert`
        );
      }
    } else if (componentSource.type === "COMPONENT") {
      componentForInstance = componentSource;
    } else {
      componentForInstance = componentSource;
    }
  }

  let targetPage = figma.currentPage;
  if (pageName && typeof pageName === "string") {
    const normalizedPage = normalizeNameKey(pageName);
    const matchingPage = figma.root.children.find(
      (page) =>
        page.type === "PAGE" && normalizeNameKey(page.name) === normalizedPage
    );
    if (!matchingPage) {
      throw new Error(`Page "${pageName}" not found`);
    }
    targetPage = matchingPage;
  }

  if (figma.currentPage !== targetPage) {
    figma.currentPage = targetPage;
  }

  let parentNode = targetPage;
  if (targetFrameName && typeof targetFrameName === "string") {
    const normalizedFrame = normalizeNameKey(targetFrameName);
    const frameCandidate = targetPage.findOne((node) => {
      if (!node || typeof node.name !== "string") {
        return false;
      }
      if (!("appendChild" in node) || node.type === "INSTANCE") {
        return false;
      }
      if (node.type === "COMPONENT_SET") {
        return false;
      }
      return normalizeNameKey(node.name) === normalizedFrame;
    });

    if (!frameCandidate) {
      throw new Error(
        `Target frame "${targetFrameName}" not found on page "${targetPage.name}"`
      );
    }

    if ("locked" in frameCandidate && frameCandidate.locked) {
      throw new Error(`Target frame "${frameCandidate.name}" is locked`);
    }

    parentNode = frameCandidate;
  }

  const instance = componentForInstance.createInstance();
  
  // Add relaunch data for easy access
  addRelaunchDataToNode(instance);

  if ("appendChild" in parentNode) {
    if (typeof index === "number" && "insertChild" in parentNode) {
      const safeIndex = Math.max(
        0,
        Math.min(index, parentNode.children.length)
      );
      parentNode.insertChild(safeIndex, instance);
    } else {
      parentNode.appendChild(instance);
    }
  } else {
    targetPage.appendChild(instance);
  }

  const isAutoLayoutParent =
    "layoutMode" in parentNode && parentNode.layoutMode !== "NONE";

  const shouldPosition =
    parentNode.type === "PAGE" || (!isAutoLayoutParent && parentNode !== targetPage);

  if (shouldPosition) {
    const hasExplicitPosition =
      position &&
      typeof position === "object" &&
      typeof position.x === "number" &&
      typeof position.y === "number";

    const placement = hasExplicitPosition
      ? { x: position.x, y: position.y }
      : computeFallbackPosition(parentNode, instance);

    instance.x = placement.x;
    instance.y = placement.y;
  }

  if (select) {
    try {
      figma.currentPage.selection = [instance];
      figma.viewport.scrollAndZoomIntoView([instance]);
    } catch (error) {
      console.warn("[insert_component_instance] Failed to focus selection", error);
    }
  }

  if (
    "variantProperties" in instance &&
    instance.variantProperties &&
    (effectiveVariantName || normalizedAssignments.length)
  ) {
    const currentVariantProps = instance.variantProperties;
    const updatedProps = Object.assign({}, currentVariantProps);
    let appliedVariant = false;

    for (const [propName, propValue] of Object.entries(currentVariantProps)) {
      const normalizedValue = normalizeNameKey(String(propValue || ""));
      if (
        effectiveVariantName &&
        normalizedValue &&
        normalizedValue === effectiveVariantName
      ) {
        appliedVariant = true;
        break;
      }
    }

    if (!appliedVariant) {
      const componentSetForAssignments =
        (componentSource && componentSource.type === "COMPONENT_SET"
          ? componentSource
          : null) ||
        (componentForInstance &&
        componentForInstance.parent &&
        componentForInstance.parent.type === "COMPONENT_SET"
          ? componentForInstance.parent
          : null) ||
        (instance.mainComponent &&
        instance.mainComponent.parent &&
        instance.mainComponent.parent.type === "COMPONENT_SET"
          ? instance.mainComponent.parent
          : null);

      if (componentSetForAssignments && normalizedAssignments.length) {
        const resolvedAssignments = resolveVariantAssignmentsForComponentSet(
          componentSetForAssignments,
          normalizedAssignments
        );
        if (resolvedAssignments.length) {
          for (const { propertyName, value } of resolvedAssignments) {
            if (propertyName) {
              updatedProps[propertyName] = value;
            }
          }
          appliedVariant = true;
        }
      }

      if (
        !appliedVariant &&
        effectiveVariantName &&
        componentSetForAssignments
      ) {
        const fallbackResolved = resolveVariantAssignmentsForComponentSet(
          componentSetForAssignments,
          [
            {
              key: null,
              value: effectiveVariantName,
              rawKey: null,
              rawValue: rawVariantName || variantName || effectiveVariantName,
            },
          ]
        );

        if (fallbackResolved.length) {
          for (const { propertyName, value } of fallbackResolved) {
            if (propertyName) {
              updatedProps[propertyName] = value;
            }
          }
          appliedVariant = true;
        }
      }

      if (!appliedVariant && normalizedAssignments.length) {
        for (const assignment of normalizedAssignments) {
          if (!assignment || !assignment.value) continue;
          if (assignment.key) {
            const matchingProperty = Object.keys(currentVariantProps).find(
              (prop) => normalizeNameKey(prop) === assignment.key
            );
            if (matchingProperty) {
              updatedProps[matchingProperty] =
                assignment.rawValue || assignment.value;
              appliedVariant = true;
            }
          } else {
            const propertyMatch = Object.keys(currentVariantProps).find(
              (prop) =>
                normalizeNameKey(String(currentVariantProps[prop] || "")) ===
                assignment.value
            );
            if (propertyMatch) {
              updatedProps[propertyMatch] =
                assignment.rawValue || assignment.value;
              appliedVariant = true;
            }
          }
        }
      }

      if (!appliedVariant && effectiveVariantName) {
        for (const [propName] of Object.entries(currentVariantProps)) {
          updatedProps[propName] = rawVariantName || variantName || effectiveVariantName;
          appliedVariant = true;
          break;
        }
      }

      if (appliedVariant) {
        try {
          instance.variantProperties = updatedProps;
        } catch (error) {
          console.warn(
            "[insert_component_instance] Unable to assign variant properties",
            error
          );
        }
      }
    }
  }

  // Success notification removed - insertion completes silently

  let textOverrideResult = null;
  if (Array.isArray(textOverrides) && textOverrides.length) {
    try {
      textOverrideResult = await applyTextOverridesToInstance(instance, textOverrides);
    } catch (error) {
      console.warn("[insert_component_instance] Failed to apply text overrides", error);
      textOverrideResult = {
        applied: 0,
        total: textOverrides.length,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return {
    success: true,
    id: instance.id,
    name: instance.name,
    pageId: targetPage.id,
    pageName: targetPage.name,
    parentId: parentNode.id,
    parentName: parentNode.name,
    componentName: componentForInstance.name,
    textOverridesApplied: textOverrideResult,
  };
}

async function exportNodeAsImage(params) {
  const { nodeId, scale = 1 } = params || {};

  const format = "PNG";

  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  if (!("exportAsync" in node)) {
    throw new Error(`Node does not support exporting: ${nodeId}`);
  }

  try {
    const settings = {
      format: format,
      constraint: { type: "SCALE", value: scale },
    };

    const bytes = await node.exportAsync(settings);

    let mimeType;
    switch (format) {
      case "PNG":
        mimeType = "image/png";
        break;
      case "JPG":
        mimeType = "image/jpeg";
        break;
      case "SVG":
        mimeType = "image/svg+xml";
        break;
      case "PDF":
        mimeType = "application/pdf";
        break;
      default:
        mimeType = "application/octet-stream";
    }

    // Proper way to convert Uint8Array to base64
    const base64 = customBase64Encode(bytes);
    // const imageData = `data:${mimeType};base64,${base64}`;

    return {
      nodeId,
      format,
      scale,
      mimeType,
      imageData: base64,
    };
  } catch (error) {
    throw new Error(`Error exporting node as image: ${error.message}`);
  }
}
async function exportSelectedNodes(params) {
  const { scale = 1 } = params || {};
  const selection = figma.currentPage.selection;

  if (!selection || selection.length === 0) {
    return {
      success: false,
      error: "No nodes selected",
      images: [],
    };
  }

  const format = "PNG";
  const images = [];

  for (const node of selection) {
    if (!("exportAsync" in node)) {
      continue;
    }

    try {
      const settings = {
        format: format,
        constraint: { type: "SCALE", value: scale },
      };

      const bytes = await node.exportAsync(settings);

      let mimeType;
      switch (format) {
        case "PNG":
          mimeType = "image/png";
          break;
        case "JPG":
          mimeType = "image/jpeg";
          break;
        case "SVG":
          mimeType = "image/svg+xml";
          break;
        default:
          mimeType = "image/png";
      }

      const base64 = customBase64Encode(bytes);

      images.push({
        nodeId: node.id,
        format,
        scale,
        mimeType,
        imageData: base64,
      });
    } catch (error) {
      console.error(`[exportSelectedNodes] Failed to export node ${node.id}:`, error);
      // Continue with other nodes
    }
  }

  return {
    success: images.length > 0,
    images,
    count: images.length,
  };
}

function customBase64Encode(bytes) {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let base64 = "";

  const byteLength = bytes.byteLength;
  const byteRemainder = byteLength % 3;
  const mainLength = byteLength - byteRemainder;

  let a, b, c, d;
  let chunk;

  // Main loop deals with bytes in chunks of 3
  for (let i = 0; i < mainLength; i = i + 3) {
    // Combine the three bytes into a single integer
    chunk = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];

    // Use bitmasks to extract 6-bit segments from the triplet
    a = (chunk & 16515072) >> 18; // 16515072 = (2^6 - 1) << 18
    b = (chunk & 258048) >> 12; // 258048 = (2^6 - 1) << 12
    c = (chunk & 4032) >> 6; // 4032 = (2^6 - 1) << 6
    d = chunk & 63; // 63 = 2^6 - 1

    // Convert the raw binary segments to the appropriate ASCII encoding
    base64 += chars[a] + chars[b] + chars[c] + chars[d];
  }

  // Deal with the remaining bytes and padding
  if (byteRemainder === 1) {
    chunk = bytes[mainLength];

    a = (chunk & 252) >> 2; // 252 = (2^6 - 1) << 2

    // Set the 4 least significant bits to zero
    b = (chunk & 3) << 4; // 3 = 2^2 - 1

    base64 += chars[a] + chars[b] + "==";
  } else if (byteRemainder === 2) {
    chunk = (bytes[mainLength] << 8) | bytes[mainLength + 1];

    a = (chunk & 64512) >> 10; // 64512 = (2^6 - 1) << 10
    b = (chunk & 1008) >> 4; // 1008 = (2^6 - 1) << 4

    // Set the 2 least significant bits to zero
    c = (chunk & 15) << 2; // 15 = 2^4 - 1

    base64 += chars[a] + chars[b] + chars[c] + "=";
  }

  return base64;
}

async function setCornerRadius(params) {
  const { nodeId, radius, corners } = params || {};

  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  if (radius === undefined) {
    throw new Error("Missing radius parameter");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  // Check if node supports corner radius
  if (!("cornerRadius" in node)) {
    throw new Error(`Node does not support corner radius: ${nodeId}`);
  }

  // If corners array is provided, set individual corner radii
  if (corners && Array.isArray(corners) && corners.length === 4) {
    if ("topLeftRadius" in node) {
      // Node supports individual corner radii
      if (corners[0]) node.topLeftRadius = radius;
      if (corners[1]) node.topRightRadius = radius;
      if (corners[2]) node.bottomRightRadius = radius;
      if (corners[3]) node.bottomLeftRadius = radius;
    } else {
      // Node only supports uniform corner radius
      node.cornerRadius = radius;
    }
  } else {
    // Set uniform corner radius
    node.cornerRadius = radius;
  }

  return {
    id: node.id,
    name: node.name,
    cornerRadius: "cornerRadius" in node ? node.cornerRadius : undefined,
    topLeftRadius: "topLeftRadius" in node ? node.topLeftRadius : undefined,
    topRightRadius: "topRightRadius" in node ? node.topRightRadius : undefined,
    bottomRightRadius:
      "bottomRightRadius" in node ? node.bottomRightRadius : undefined,
    bottomLeftRadius:
      "bottomLeftRadius" in node ? node.bottomLeftRadius : undefined,
  };
}
async function setTextContent(params) {
  const { nodeId, text } = params || {};

  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  if (text === undefined) {
    throw new Error("Missing text parameter");
  }

  // Allow empty strings, but ensure text is a string
  const textContent = text === null ? "" : String(text);

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  if (node.type !== "TEXT") {
    throw new Error(`Node is not a text node: ${nodeId}`);
  }

  try {
    await figma.loadFontAsync(node.fontName);

    await setCharacters(node, textContent);

    return {
      id: node.id,
      name: node.name,
      characters: node.characters,
      fontName: node.fontName,
    };
  } catch (error) {
    throw new Error(`Error setting text content: ${error.message}`);
  }
}

// Initialize settings on load
(async function initializePlugin() {
  try {
    const savedSettings = await figma.clientStorage.getAsync("settings");
    if (savedSettings) {
      if (savedSettings.serverPort) {
        state.serverPort = savedSettings.serverPort;
      }
    }
    
    // Load plugin settings
    const pluginSettings = await figma.clientStorage.getAsync("pluginSettings");
    if (pluginSettings) {
      if (pluginSettings.autoOpenEnabled !== undefined) {
        state.autoOpenEnabled = pluginSettings.autoOpenEnabled;
      }
      if (pluginSettings.uiMode) {
        state.uiMode = pluginSettings.uiMode;
      }
    }

    // Send initial settings to UI
    figma.ui.postMessage({
      type: "init-settings",
      settings: {
        serverPort: state.serverPort,
        autoOpenEnabled: state.autoOpenEnabled,
        uiMode: state.uiMode,
      },
    });
    
    // Add relaunch data to existing frames and components on current page
    // This helps with existing nodes
    const currentSelection = figma.currentPage.selection;
    if (currentSelection.length > 0) {
      currentSelection.forEach(node => {
        if (node.type === "FRAME" || node.type === "COMPONENT" || 
            node.type === "COMPONENT_SET" || 
            (node.type === "INSTANCE" && node.mainComponent)) {
          addRelaunchDataToNode(node);
        }
      });
    }
  } catch (error) {
    console.error("Error loading settings:", error);
  }
})();

function uniqBy(arr, predicate) {
  const cb = typeof predicate === "function" ? predicate : (o) => o[predicate];
  const map = arr.reduce((acc, item) => {
        const key = item === null || item === undefined ? item : cb(item);

    if (!acc.has(key)) {
      acc.set(key, item);
    }

    return acc;
  }, new Map());

  return Array.from(map.values());
}
const setCharacters = async (node, characters, options) => {
  const fallbackFont = (options && options.fallbackFont) || {
    family: "Inter",
    style: "Regular",
  };
  try {
    if (node.fontName === figma.mixed) {
      if (options && options.smartStrategy === "prevail") {
        const fontHashTree = {};
        for (let i = 1; i < node.characters.length; i++) {
          const charFont = node.getRangeFontName(i - 1, i);
          const key = `${charFont.family}::${charFont.style}`;
          fontHashTree[key] = fontHashTree[key] ? fontHashTree[key] + 1 : 1;
        }
        const prevailedTreeItem = Object.entries(fontHashTree).sort(
          (a, b) => b[1] - a[1]
        )[0];
        const [family, style] = prevailedTreeItem[0].split("::");
        const prevailedFont = {
          family,
          style,
        };
        await figma.loadFontAsync(prevailedFont);
        node.fontName = prevailedFont;
      } else if (options && options.smartStrategy === "strict") {
        return setCharactersWithStrictMatchFont(node, characters, fallbackFont);
      } else if (options && options.smartStrategy === "experimental") {
        return setCharactersWithSmartMatchFont(node, characters, fallbackFont);
      } else {
        const firstCharFont = node.getRangeFontName(0, 1);
        await figma.loadFontAsync(firstCharFont);
        node.fontName = firstCharFont;
      }
    } else {
      await figma.loadFontAsync({
        family: node.fontName.family,
        style: node.fontName.style,
      });
    }
  } catch (err) {
    console.warn(
      `Failed to load "${node.fontName["family"]} ${node.fontName["style"]}" font and replaced with fallback "${fallbackFont.family} ${fallbackFont.style}"`,
      err
    );
    await figma.loadFontAsync(fallbackFont);
    node.fontName = fallbackFont;
  }
  try {
    node.characters = characters;
    return true;
  } catch (err) {
    console.warn(`Failed to set characters. Skipped.`, err);
    return false;
  }
};

const setCharactersWithStrictMatchFont = async (
  node,
  characters,
  fallbackFont
) => {
  const fontHashTree = {};
  for (let i = 1; i < node.characters.length; i++) {
    const startIdx = i - 1;
    const startCharFont = node.getRangeFontName(startIdx, i);
    const startCharFontVal = `${startCharFont.family}::${startCharFont.style}`;
    while (i < node.characters.length) {
      i++;
      const charFont = node.getRangeFontName(i - 1, i);
      if (startCharFontVal !== `${charFont.family}::${charFont.style}`) {
        break;
      }
    }
    fontHashTree[`${startIdx}_${i}`] = startCharFontVal;
  }
  await figma.loadFontAsync(fallbackFont);
  node.fontName = fallbackFont;
  node.characters = characters;
  console.log(fontHashTree);
  await Promise.all(
    Object.keys(fontHashTree).map(async (range) => {
      console.log(range, fontHashTree[range]);
      const [start, end] = range.split("_");
      const [family, style] = fontHashTree[range].split("::");
      const matchedFont = {
        family,
        style,
      };
      await figma.loadFontAsync(matchedFont);
      return node.setRangeFontName(Number(start), Number(end), matchedFont);
    })
  );
  return true;
};

const getDelimiterPos = (str, delimiter, startIdx = 0, endIdx = str.length) => {
  const indices = [];
  let temp = startIdx;
  for (let i = startIdx; i < endIdx; i++) {
    if (
      str[i] === delimiter &&
      i + startIdx !== endIdx &&
      temp !== i + startIdx
    ) {
      indices.push([temp, i + startIdx]);
      temp = i + startIdx + 1;
    }
  }
  temp !== endIdx && indices.push([temp, endIdx]);
  return indices.filter(Boolean);
};

const buildLinearOrder = (node) => {
  const fontTree = [];
  const newLinesPos = getDelimiterPos(node.characters, "\n");
  newLinesPos.forEach(([newLinesRangeStart, newLinesRangeEnd], n) => {
    const newLinesRangeFont = node.getRangeFontName(
      newLinesRangeStart,
      newLinesRangeEnd
    );
    if (newLinesRangeFont === figma.mixed) {
      const spacesPos = getDelimiterPos(
        node.characters,
        " ",
        newLinesRangeStart,
        newLinesRangeEnd
      );
      spacesPos.forEach(([spacesRangeStart, spacesRangeEnd], s) => {
        const spacesRangeFont = node.getRangeFontName(
          spacesRangeStart,
          spacesRangeEnd
        );
        if (spacesRangeFont === figma.mixed) {
          const spacesRangeFont = node.getRangeFontName(
            spacesRangeStart,
            spacesRangeStart[0]
          );
          fontTree.push({
            start: spacesRangeStart,
            delimiter: " ",
            family: spacesRangeFont.family,
            style: spacesRangeFont.style,
          });
        } else {
          fontTree.push({
            start: spacesRangeStart,
            delimiter: " ",
            family: spacesRangeFont.family,
            style: spacesRangeFont.style,
          });
        }
      });
    } else {
      fontTree.push({
        start: newLinesRangeStart,
        delimiter: "\n",
        family: newLinesRangeFont.family,
        style: newLinesRangeFont.style,
      });
    }
  });
  return fontTree
    .sort((a, b) => +a.start - +b.start)
    .map(({ family, style, delimiter }) => ({ family, style, delimiter }));
};

const setCharactersWithSmartMatchFont = async (
  node,
  characters,
  fallbackFont
) => {
  const rangeTree = buildLinearOrder(node);
  const fontsToLoad = uniqBy(
    rangeTree,
    ({ family, style }) => `${family}::${style}`
  ).map(({ family, style }) => ({
    family,
    style,
  }));

  const fontsToLoadWithFallback = fontsToLoad.slice();
  fontsToLoadWithFallback.push(fallbackFont);
  await Promise.all(fontsToLoadWithFallback.map(figma.loadFontAsync));

  node.fontName = fallbackFont;
  node.characters = characters;

  let prevPos = 0;
  rangeTree.forEach(({ family, style, delimiter }) => {
    if (prevPos < node.characters.length) {
      const delimeterPos = node.characters.indexOf(delimiter, prevPos);
      const endPos =
        delimeterPos > prevPos ? delimeterPos : node.characters.length;
      const matchedFont = {
        family,
        style,
      };
      node.setRangeFontName(prevPos, endPos, matchedFont);
      prevPos = endPos + 1;
    }
  });
  return true;
};

// Add the cloneNode function implementation
async function cloneNode(params) {
  const { nodeId, x, y } = params || {};

  if (!nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node not found with ID: ${nodeId}`);
  }

  // Clone the node
  const clone = node.clone();

  // If x and y are provided, move the clone to that position
  if (x !== undefined && y !== undefined) {
    if (!("x" in clone) || !("y" in clone)) {
      throw new Error(`Cloned node does not support position: ${nodeId}`);
    }
    clone.x = x;
    clone.y = y;
  }

  // Add the clone to the same parent as the original node
  if (node.parent) {
    node.parent.appendChild(clone);
  } else {
    figma.currentPage.appendChild(clone);
  }

  return {
    id: clone.id,
    name: clone.name,
    x: "x" in clone ? clone.x : undefined,
    y: "y" in clone ? clone.y : undefined,
    width: "width" in clone ? clone.width : undefined,
    height: "height" in clone ? clone.height : undefined,
  };
}

async function scanTextNodes(params) {
  console.log(`Starting to scan text nodes from node ID: ${params.nodeId}`);
  const {
    nodeId,
    useChunking = true,
    chunkSize = 10,
    commandId = generateCommandId(),
  } = params || {};

  const node = await figma.getNodeByIdAsync(nodeId);

  if (!node) {
    console.error(`Node with ID ${nodeId} not found`);
    // Send error progress update
    sendProgressUpdate(
      commandId,
      "scan_text_nodes",
      "error",
      0,
      0,
      0,
      `Node with ID ${nodeId} not found`,
      { error: `Node not found: ${nodeId}` }
    );
    throw new Error(`Node with ID ${nodeId} not found`);
  }

  // If chunking is not enabled, use the original implementation
  if (!useChunking) {
    const textNodes = [];
    try {
      // Send started progress update
      sendProgressUpdate(
        commandId,
        "scan_text_nodes",
        "started",
        0,
        1, // Not known yet how many nodes there are
        0,
        `Starting scan of node "${node.name || nodeId}" without chunking`,
        null
      );

      await findTextNodes(node, [], 0, textNodes);

      // Send completed progress update
      sendProgressUpdate(
        commandId,
        "scan_text_nodes",
        "completed",
        100,
        textNodes.length,
        textNodes.length,
        `Scan complete. Found ${textNodes.length} text nodes.`,
        { textNodes }
      );

      return {
        success: true,
        message: `Scanned ${textNodes.length} text nodes.`,
        count: textNodes.length,
        textNodes: textNodes,
        commandId,
      };
    } catch (error) {
      console.error("Error scanning text nodes:", error);

      // Send error progress update
      sendProgressUpdate(
        commandId,
        "scan_text_nodes",
        "error",
        0,
        0,
        0,
        `Error scanning text nodes: ${error.message}`,
        { error: error.message }
      );

      throw new Error(`Error scanning text nodes: ${error.message}`);
    }
  }

  // Chunked implementation
  console.log(`Using chunked scanning with chunk size: ${chunkSize}`);

  // First, collect all nodes to process (without processing them yet)
  const nodesToProcess = [];

  // Send started progress update
  sendProgressUpdate(
    commandId,
    "scan_text_nodes",
    "started",
    0,
    0, // Not known yet how many nodes there are
    0,
    `Starting chunked scan of node "${node.name || nodeId}"`,
    { chunkSize }
  );

  await collectNodesToProcess(node, [], 0, nodesToProcess);

  const totalNodes = nodesToProcess.length;
  console.log(`Found ${totalNodes} total nodes to process`);

  // Calculate number of chunks needed
  const totalChunks = Math.ceil(totalNodes / chunkSize);
  console.log(`Will process in ${totalChunks} chunks`);

  // Send update after node collection
  sendProgressUpdate(
    commandId,
    "scan_text_nodes",
    "in_progress",
    5, // 5% progress for collection phase
    totalNodes,
    0,
    `Found ${totalNodes} nodes to scan. Will process in ${totalChunks} chunks.`,
    {
      totalNodes,
      totalChunks,
      chunkSize,
    }
  );

  // Process nodes in chunks
  const allTextNodes = [];
  let processedNodes = 0;
  let chunksProcessed = 0;

  for (let i = 0; i < totalNodes; i += chunkSize) {
    const chunkEnd = Math.min(i + chunkSize, totalNodes);
    console.log(
      `Processing chunk ${chunksProcessed + 1}/${totalChunks} (nodes ${i} to ${chunkEnd - 1
      })`
    );

    // Send update before processing chunk
    sendProgressUpdate(
      commandId,
      "scan_text_nodes",
      "in_progress",
      Math.round(5 + (chunksProcessed / totalChunks) * 90), // 5-95% for processing
      totalNodes,
      processedNodes,
      `Processing chunk ${chunksProcessed + 1}/${totalChunks}`,
      {
        currentChunk: chunksProcessed + 1,
        totalChunks,
        textNodesFound: allTextNodes.length,
      }
    );

    const chunkNodes = nodesToProcess.slice(i, chunkEnd);
    const chunkTextNodes = [];

    // Process each node in this chunk
    for (const nodeInfo of chunkNodes) {
      if (nodeInfo.node.type === "TEXT") {
        try {
          const textNodeInfo = await processTextNode(
            nodeInfo.node,
            nodeInfo.parentPath,
            nodeInfo.depth
          );
          if (textNodeInfo) {
            chunkTextNodes.push(textNodeInfo);
          }
        } catch (error) {
          console.error(`Error processing text node: ${error.message}`);
          // Continue with other nodes
        }
      }

      // Brief delay to allow UI updates and prevent freezing
      await delay(5);
    }

    // Add results from this chunk
    Array.prototype.push.apply(allTextNodes, chunkTextNodes);
    processedNodes += chunkNodes.length;
    chunksProcessed++;

    // Send update after processing chunk
    sendProgressUpdate(
      commandId,
      "scan_text_nodes",
      "in_progress",
      Math.round(5 + (chunksProcessed / totalChunks) * 90), // 5-95% for processing
      totalNodes,
      processedNodes,
      `Processed chunk ${chunksProcessed}/${totalChunks}. Found ${allTextNodes.length} text nodes so far.`,
      {
        currentChunk: chunksProcessed,
        totalChunks,
        processedNodes,
        textNodesFound: allTextNodes.length,
        chunkResult: chunkTextNodes,
      }
    );

    // Small delay between chunks to prevent UI freezing
    if (i + chunkSize < totalNodes) {
      await delay(50);
    }
  }

  // Send completed progress update
  sendProgressUpdate(
    commandId,
    "scan_text_nodes",
    "completed",
    100,
    totalNodes,
    processedNodes,
    `Scan complete. Found ${allTextNodes.length} text nodes.`,
    {
      textNodes: allTextNodes,
      processedNodes,
      chunks: chunksProcessed,
    }
  );

  return {
    success: true,
    message: `Chunked scan complete. Found ${allTextNodes.length} text nodes.`,
    totalNodes: allTextNodes.length,
    processedNodes: processedNodes,
    chunks: chunksProcessed,
    textNodes: allTextNodes,
    commandId,
  };
}

// Helper function to collect all nodes that need to be processed
async function collectNodesToProcess(
  node,
  parentPath = [],
  depth = 0,
  nodesToProcess = []
) {
  // Skip invisible nodes
  if (node.visible === false) return;

  // Get the path to this node
  const nodePath = parentPath.concat([node.name || `Unnamed ${node.type}`]);

  // Add this node to the processing list
  nodesToProcess.push({
    node: node,
    parentPath: nodePath,
    depth: depth,
  });

  // Recursively add children
  if ("children" in node) {
    for (const child of node.children) {
      await collectNodesToProcess(child, nodePath, depth + 1, nodesToProcess);
    }
  }
}

// Process a single text node
async function processTextNode(node, parentPath, depth) {
  if (node.type !== "TEXT") return null;

  try {
    // Safely extract font information
    let fontFamily = "";
    let fontStyle = "";

    if (node.fontName) {
      if (typeof node.fontName === "object") {
        if ("family" in node.fontName) fontFamily = node.fontName.family;
        if ("style" in node.fontName) fontStyle = node.fontName.style;
      }
    }

    // Create a safe representation of the text node
    const safeTextNode = {
      id: node.id,
      name: node.name || "Text",
      type: node.type,
      characters: node.characters,
      fontSize: typeof node.fontSize === "number" ? node.fontSize : 0,
      fontFamily: fontFamily,
      fontStyle: fontStyle,
      x: typeof node.x === "number" ? node.x : 0,
      y: typeof node.y === "number" ? node.y : 0,
      width: typeof node.width === "number" ? node.width : 0,
      height: typeof node.height === "number" ? node.height : 0,
      path: parentPath.join(" > "),
      depth: depth,
    };

    // Highlight the node briefly (optional visual feedback)
    try {
      const originalFills = JSON.parse(JSON.stringify(node.fills));
      node.fills = [
        {
          type: "SOLID",
          color: { r: 1, g: 0.5, b: 0 },
          opacity: 0.3,
        },
      ];

      // Brief delay for the highlight to be visible
      await delay(100);

      try {
        node.fills = originalFills;
      } catch (err) {
        console.error("Error resetting fills:", err);
      }
    } catch (highlightErr) {
      console.error("Error highlighting text node:", highlightErr);
      // Continue anyway, highlighting is just visual feedback
    }

    return safeTextNode;
  } catch (nodeErr) {
    console.error("Error processing text node:", nodeErr);
    return null;
  }
}

// A delay function that returns a promise
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
// Keep the original findTextNodes for backward compatibility
async function findTextNodes(node, parentPath = [], depth = 0, textNodes = []) {
  // Skip invisible nodes
  if (node.visible === false) return;

  // Get the path to this node including its name
  const nodePath = parentPath.concat([node.name || `Unnamed ${node.type}`]);

  if (node.type === "TEXT") {
    try {
      // Safely extract font information to avoid Symbol serialization issues
      let fontFamily = "";
      let fontStyle = "";

      if (node.fontName) {
        if (typeof node.fontName === "object") {
          if ("family" in node.fontName) fontFamily = node.fontName.family;
          if ("style" in node.fontName) fontStyle = node.fontName.style;
        }
      }

      // Create a safe representation of the text node with only serializable properties
      const safeTextNode = {
        id: node.id,
        name: node.name || "Text",
        type: node.type,
        characters: node.characters,
        fontSize: typeof node.fontSize === "number" ? node.fontSize : 0,
        fontFamily: fontFamily,
        fontStyle: fontStyle,
        x: typeof node.x === "number" ? node.x : 0,
        y: typeof node.y === "number" ? node.y : 0,
        width: typeof node.width === "number" ? node.width : 0,
        height: typeof node.height === "number" ? node.height : 0,
        path: nodePath.join(" > "),
        depth: depth,
      };

      // Only highlight the node if it's not being done via API
      try {
        // Safe way to create a temporary highlight without causing serialization issues
        const originalFills = JSON.parse(JSON.stringify(node.fills));
        node.fills = [
          {
            type: "SOLID",
            color: { r: 1, g: 0.5, b: 0 },
            opacity: 0.3,
          },
        ];

        // Promise-based delay instead of setTimeout
        await delay(500);

        try {
          node.fills = originalFills;
        } catch (err) {
          console.error("Error resetting fills:", err);
        }
      } catch (highlightErr) {
        console.error("Error highlighting text node:", highlightErr);
        // Continue anyway, highlighting is just visual feedback
      }

      textNodes.push(safeTextNode);
    } catch (nodeErr) {
      console.error("Error processing text node:", nodeErr);
      // Skip this node but continue with others
    }
  }

  // Recursively process children of container nodes
  if ("children" in node) {
    for (const child of node.children) {
      await findTextNodes(child, nodePath, depth + 1, textNodes);
    }
  }
}

// Replace text in a specific node
async function setMultipleTextContents(params) {
  const { nodeId, text } = params || {};
  const commandId = params.commandId || generateCommandId();

  if (!nodeId || !text || !Array.isArray(text)) {
    const errorMsg = "Missing required parameters: nodeId and text array";

    // Send error progress update
    sendProgressUpdate(
      commandId,
      "set_multiple_text_contents",
      "error",
      0,
      0,
      0,
      errorMsg,
      { error: errorMsg }
    );

    throw new Error(errorMsg);
  }

  console.log(
    `Starting text replacement for node: ${nodeId} with ${text.length} text replacements`
  );

  // Send started progress update
  sendProgressUpdate(
    commandId,
    "set_multiple_text_contents",
    "started",
    0,
    text.length,
    0,
    `Starting text replacement for ${text.length} nodes`,
    { totalReplacements: text.length }
  );

  // Define the results array and counters
  const results = [];
  let successCount = 0;
  let failureCount = 0;

  // Split text replacements into chunks of 5
  const CHUNK_SIZE = 5;
  const chunks = [];

  for (let i = 0; i < text.length; i += CHUNK_SIZE) {
    chunks.push(text.slice(i, i + CHUNK_SIZE));
  }

  console.log(`Split ${text.length} replacements into ${chunks.length} chunks`);

  // Send chunking info update
  sendProgressUpdate(
    commandId,
    "set_multiple_text_contents",
    "in_progress",
    5, // 5% progress for planning phase
    text.length,
    0,
    `Preparing to replace text in ${text.length} nodes using ${chunks.length} chunks`,
    {
      totalReplacements: text.length,
      chunks: chunks.length,
      chunkSize: CHUNK_SIZE,
    }
  );

  // Process each chunk sequentially
  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
    const chunk = chunks[chunkIndex];
    console.log(
      `Processing chunk ${chunkIndex + 1}/${chunks.length} with ${chunk.length
      } replacements`
    );

    // Send chunk processing start update
    sendProgressUpdate(
      commandId,
      "set_multiple_text_contents",
      "in_progress",
      Math.round(5 + (chunkIndex / chunks.length) * 90), // 5-95% for processing
      text.length,
      successCount + failureCount,
      `Processing text replacements chunk ${chunkIndex + 1}/${chunks.length}`,
      {
        currentChunk: chunkIndex + 1,
        totalChunks: chunks.length,
        successCount,
        failureCount,
      }
    );

    // Process replacements within a chunk in parallel
    const chunkPromises = chunk.map(async (replacement) => {
      if (!replacement.nodeId || replacement.text === undefined) {
        console.error(`Missing nodeId or text for replacement`);
        return {
          success: false,
          nodeId: replacement.nodeId || "unknown",
          error: "Missing nodeId or text in replacement entry",
        };
      }

      try {
        console.log(
          `Attempting to replace text in node: ${replacement.nodeId}`
        );

        // Get the text node to update (just to check it exists and get original text)
        const textNode = await figma.getNodeByIdAsync(replacement.nodeId);

        if (!textNode) {
          console.error(`Text node not found: ${replacement.nodeId}`);
          return {
            success: false,
            nodeId: replacement.nodeId,
            error: `Node not found: ${replacement.nodeId}`,
          };
        }

        if (textNode.type !== "TEXT") {
          console.error(
            `Node is not a text node: ${replacement.nodeId} (type: ${textNode.type})`
          );
          return {
            success: false,
            nodeId: replacement.nodeId,
            error: `Node is not a text node: ${replacement.nodeId} (type: ${textNode.type})`,
          };
        }

        // Save original text for the result
        const originalText = textNode.characters;
        console.log(`Original text: "${originalText}"`);
        console.log(`Will translate to: "${replacement.text}"`);

        // Highlight the node before changing text
        let originalFills;
        try {
          // Save original fills for restoration later
          originalFills = JSON.parse(JSON.stringify(textNode.fills));
          // Apply highlight color (orange with 30% opacity)
          textNode.fills = [
            {
              type: "SOLID",
              color: { r: 1, g: 0.5, b: 0 },
              opacity: 0.3,
            },
          ];
        } catch (highlightErr) {
          console.error(
            `Error highlighting text node: ${highlightErr.message}`
          );
          // Continue anyway, highlighting is just visual feedback
        }

        // Use the existing setTextContent function to handle font loading and text setting
        await setTextContent({
          nodeId: replacement.nodeId,
          text: replacement.text,
        });

        // Keep highlight for a moment after text change, then restore original fills
        if (originalFills) {
          try {
            // Use delay function for consistent timing
            await delay(500);
            textNode.fills = originalFills;
          } catch (restoreErr) {
            console.error(`Error restoring fills: ${restoreErr.message}`);
          }
        }

        console.log(
          `Successfully replaced text in node: ${replacement.nodeId}`
        );
        return {
          success: true,
          nodeId: replacement.nodeId,
          originalText: originalText,
          translatedText: replacement.text,
        };
      } catch (error) {
        console.error(
          `Error replacing text in node ${replacement.nodeId}: ${error.message}`
        );
        return {
          success: false,
          nodeId: replacement.nodeId,
          error: `Error applying replacement: ${error.message}`,
        };
      }
    });

    // Wait for all replacements in this chunk to complete
    const chunkResults = await Promise.all(chunkPromises);

    // Process results for this chunk
    chunkResults.forEach((result) => {
      if (result.success) {
        successCount++;
      } else {
        failureCount++;
      }
      results.push(result);
    });

    // Send chunk processing complete update with partial results
    sendProgressUpdate(
      commandId,
      "set_multiple_text_contents",
      "in_progress",
      Math.round(5 + ((chunkIndex + 1) / chunks.length) * 90), // 5-95% for processing
      text.length,
      successCount + failureCount,
      `Completed chunk ${chunkIndex + 1}/${chunks.length
      }. ${successCount} successful, ${failureCount} failed so far.`,
      {
        currentChunk: chunkIndex + 1,
        totalChunks: chunks.length,
        successCount,
        failureCount,
        chunkResults: chunkResults,
      }
    );

    // Add a small delay between chunks to avoid overloading Figma
    if (chunkIndex < chunks.length - 1) {
      console.log("Pausing between chunks to avoid overloading Figma...");
      await delay(1000); // 1 second delay between chunks
    }
  }

  console.log(
    `Replacement complete: ${successCount} successful, ${failureCount} failed`
  );

  // Send completed progress update
  sendProgressUpdate(
    commandId,
    "set_multiple_text_contents",
    "completed",
    100,
    text.length,
    successCount + failureCount,
    `Text replacement complete: ${successCount} successful, ${failureCount} failed`,
    {
      totalReplacements: text.length,
      replacementsApplied: successCount,
      replacementsFailed: failureCount,
      completedInChunks: chunks.length,
      results: results,
    }
  );

  return {
    success: successCount > 0,
    nodeId: nodeId,
    replacementsApplied: successCount,
    replacementsFailed: failureCount,
    totalReplacements: text.length,
    results: results,
    completedInChunks: chunks.length,
    commandId,
  };
}

// Function to generate simple UUIDs for command IDs
function generateCommandId() {
  return (
    "cmd_" +
    Math.random().toString(36).substring(2, 15) +
    Math.random().toString(36).substring(2, 15)
  );
}

async function getAnnotations(params) {
  try {
    const { nodeId, includeCategories = true } = params;

    // Get categories first if needed
    let categoriesMap = {};
    if (includeCategories) {
      const categories = await figma.annotations.getAnnotationCategoriesAsync();
      categoriesMap = categories.reduce((map, category) => {
        map[category.id] = {
          id: category.id,
          label: category.label,
          color: category.color,
          isPreset: category.isPreset,
        };
        return map;
      }, {});
    }

    if (nodeId) {
      // Get annotations for a specific node
      const node = await figma.getNodeByIdAsync(nodeId);
      if (!node) {
        throw new Error(`Node not found: ${nodeId}`);
      }

      if (!("annotations" in node)) {
        throw new Error(`Node type ${node.type} does not support annotations`);
      }

      // Collect annotations from this node and all its descendants
      const mergedAnnotations = [];
      const collect = async (n) => {
        if ("annotations" in n && n.annotations && n.annotations.length > 0) {
          for (const a of n.annotations) {
            mergedAnnotations.push({ nodeId: n.id, annotation: a });
          }
        }
        if ("children" in n) {
          for (const child of n.children) {
            await collect(child);
          }
        }
      };
      await collect(node);

      const result = {
        nodeId: node.id,
        name: node.name,
        annotations: mergedAnnotations,
      };

      if (includeCategories) {
        result.categories = Object.values(categoriesMap);
      }

      return result;
    } else {
      // Get all annotations in the current page
      const annotations = [];
      const processNode = async (node) => {
        if (
          "annotations" in node &&
          node.annotations &&
          node.annotations.length > 0
        ) {
          annotations.push({
            nodeId: node.id,
            name: node.name,
            annotations: node.annotations,
          });
        }
        if ("children" in node) {
          for (const child of node.children) {
            await processNode(child);
          }
        }
      };

      // Start from current page
      await processNode(figma.currentPage);

      const result = {
        annotatedNodes: annotations,
      };

      if (includeCategories) {
        result.categories = Object.values(categoriesMap);
      }

      return result;
    }
  } catch (error) {
    console.error("Error in getAnnotations:", error);
    throw error;
  }
}

async function setAnnotation(params) {
  try {
    console.log("=== setAnnotation Debug Start ===");
    console.log("Input params:", JSON.stringify(params, null, 2));

    const { nodeId, annotationId, labelMarkdown, categoryId, properties } =
      params;

    // Validate required parameters
    if (!nodeId) {
      console.error("Validation failed: Missing nodeId");
      return { success: false, error: "Missing nodeId" };
    }

    if (!labelMarkdown) {
      console.error("Validation failed: Missing labelMarkdown");
      return { success: false, error: "Missing labelMarkdown" };
    }

    console.log("Attempting to get node:", nodeId);
    // Get and validate node
    const node = await figma.getNodeByIdAsync(nodeId);
    console.log("Node lookup result:", {
      id: nodeId,
      found: !!node,
      type: node ? node.type : undefined,
      name: node ? node.name : undefined,
      hasAnnotations: node ? "annotations" in node : false,
    });

    if (!node) {
      console.error("Node lookup failed:", nodeId);
      return { success: false, error: `Node not found: ${nodeId}` };
    }

    // Validate node supports annotations
    if (!("annotations" in node)) {
      console.error("Node annotation support check failed:", {
        nodeType: node.type,
        nodeId: node.id,
      });
      return {
        success: false,
        error: `Node type ${node.type} does not support annotations`,
      };
    }

    // Create the annotation object
    const newAnnotation = {
      labelMarkdown,
    };

    // Validate and add categoryId if provided
    if (categoryId) {
      console.log("Adding categoryId to annotation:", categoryId);
      newAnnotation.categoryId = categoryId;
    }

    // Validate and add properties if provided
    if (properties && Array.isArray(properties) && properties.length > 0) {
      console.log(
        "Adding properties to annotation:",
        JSON.stringify(properties, null, 2)
      );
      newAnnotation.properties = properties;
    }

    // Log current annotations before update
    console.log("Current node annotations:", node.annotations);

    // Overwrite annotations
    console.log(
      "Setting new annotation:",
      JSON.stringify(newAnnotation, null, 2)
    );
    node.annotations = [newAnnotation];

    // Verify the update
    console.log("Updated node annotations:", node.annotations);
    console.log("=== setAnnotation Debug End ===");

    return {
      success: true,
      nodeId: node.id,
      name: node.name,
      annotations: node.annotations,
    };
  } catch (error) {
    console.error("=== setAnnotation Error ===");
    console.error("Error details:", {
      message: error.message,
      stack: error.stack,
      params: JSON.stringify(params, null, 2),
    });
    return { success: false, error: error.message };
  }
}

/**
 * Scan for nodes with specific types within a node
 * @param {Object} params - Parameters object
 * @param {string} params.nodeId - ID of the node to scan within
 * @param {Array<string>} params.types - Array of node types to find (e.g. ['COMPONENT', 'FRAME'])
 * @returns {Object} - Object containing found nodes
 */
async function scanNodesByTypes(params) {
  console.log(`Starting to scan nodes by types from node ID: ${params.nodeId}`);
  const { nodeId, types = [] } = params || {};

  if (!types || types.length === 0) {
    throw new Error("No types specified to search for");
  }

  const node = await figma.getNodeByIdAsync(nodeId);

  if (!node) {
    throw new Error(`Node with ID ${nodeId} not found`);
  }

  // Simple implementation without chunking
  const matchingNodes = [];

  // Send a single progress update to notify start
  const commandId = generateCommandId();
  sendProgressUpdate(
    commandId,
    "scan_nodes_by_types",
    "started",
    0,
    1,
    0,
    `Starting scan of node "${node.name || nodeId}" for types: ${types.join(
      ", "
    )}`,
    null
  );

  // Recursively find nodes with specified types
  await findNodesByTypes(node, types, matchingNodes);

  // Send completion update
  sendProgressUpdate(
    commandId,
    "scan_nodes_by_types",
    "completed",
    100,
    matchingNodes.length,
    matchingNodes.length,
    `Scan complete. Found ${matchingNodes.length} matching nodes.`,
    { matchingNodes }
  );

  return {
    success: true,
    message: `Found ${matchingNodes.length} matching nodes.`,
    count: matchingNodes.length,
    matchingNodes: matchingNodes,
    searchedTypes: types,
  };
}

/**
 * Helper function to recursively find nodes with specific types
 * @param {SceneNode} node - The root node to start searching from
 * @param {Array<string>} types - Array of node types to find
 * @param {Array} matchingNodes - Array to store found nodes
 */
async function findNodesByTypes(node, types, matchingNodes = []) {
  // Skip invisible nodes
  if (node.visible === false) return;

  // Check if this node is one of the specified types
  if (types.includes(node.type)) {
    // Create a minimal representation with just ID, type and bbox
    matchingNodes.push({
      id: node.id,
      name: node.name || `Unnamed ${node.type}`,
      type: node.type,
      // Basic bounding box info
      bbox: {
        x: typeof node.x === "number" ? node.x : 0,
        y: typeof node.y === "number" ? node.y : 0,
        width: typeof node.width === "number" ? node.width : 0,
        height: typeof node.height === "number" ? node.height : 0,
      },
    });
  }

  // Recursively process children of container nodes
  if ("children" in node) {
    for (const child of node.children) {
      await findNodesByTypes(child, types, matchingNodes);
    }
  }
}

// Set multiple annotations with async progress updates
async function setMultipleAnnotations(params) {
  console.log("=== setMultipleAnnotations Debug Start ===");
  console.log("Input params:", JSON.stringify(params, null, 2));

  const { nodeId, annotations } = params;

  if (!annotations || annotations.length === 0) {
    console.error("Validation failed: No annotations provided");
    return { success: false, error: "No annotations provided" };
  }

  console.log(
    `Processing ${annotations.length} annotations for node ${nodeId}`
  );

  const results = [];
  let successCount = 0;
  let failureCount = 0;

  // Process annotations sequentially
  for (let i = 0; i < annotations.length; i++) {
    const annotation = annotations[i];
    console.log(
      `\nProcessing annotation ${i + 1}/${annotations.length}:`,
      JSON.stringify(annotation, null, 2)
    );

    try {
      console.log("Calling setAnnotation with params:", {
        nodeId: annotation.nodeId,
        labelMarkdown: annotation.labelMarkdown,
        categoryId: annotation.categoryId,
        properties: annotation.properties,
      });

      const result = await setAnnotation({
        nodeId: annotation.nodeId,
        labelMarkdown: annotation.labelMarkdown,
        categoryId: annotation.categoryId,
        properties: annotation.properties,
      });

      console.log("setAnnotation result:", JSON.stringify(result, null, 2));

      if (result.success) {
        successCount++;
        results.push({ success: true, nodeId: annotation.nodeId });
        console.log(`✓ Annotation ${i + 1} applied successfully`);
      } else {
        failureCount++;
        results.push({
          success: false,
          nodeId: annotation.nodeId,
          error: result.error,
        });
        console.error(`✗ Annotation ${i + 1} failed:`, result.error);
      }
    } catch (error) {
      failureCount++;
      const errorResult = {
        success: false,
        nodeId: annotation.nodeId,
        error: error.message,
      };
      results.push(errorResult);
      console.error(`✗ Annotation ${i + 1} failed with error:`, error);
      console.error("Error details:", {
        message: error.message,
        stack: error.stack,
      });
    }
  }

  const summary = {
    success: successCount > 0,
    annotationsApplied: successCount,
    annotationsFailed: failureCount,
    totalAnnotations: annotations.length,
    results: results,
  };

  console.log("\n=== setMultipleAnnotations Summary ===");
  console.log(JSON.stringify(summary, null, 2));
  console.log("=== setMultipleAnnotations Debug End ===");

  return summary;
}
async function deleteMultipleNodes(params) {
  const { nodeIds } = params || {};
  const commandId = generateCommandId();

  if (!nodeIds || !Array.isArray(nodeIds) || nodeIds.length === 0) {
    const errorMsg = "Missing or invalid nodeIds parameter";
    sendProgressUpdate(
      commandId,
      "delete_multiple_nodes",
      "error",
      0,
      0,
      0,
      errorMsg,
      { error: errorMsg }
    );
    throw new Error(errorMsg);
  }

  console.log(`Starting deletion of ${nodeIds.length} nodes`);

  // Send started progress update
  sendProgressUpdate(
    commandId,
    "delete_multiple_nodes",
    "started",
    0,
    nodeIds.length,
    0,
    `Starting deletion of ${nodeIds.length} nodes`,
    { totalNodes: nodeIds.length }
  );

  const results = [];
  let successCount = 0;
  let failureCount = 0;

  // Process nodes in chunks of 5 to avoid overwhelming Figma
  const CHUNK_SIZE = 5;
  const chunks = [];

  for (let i = 0; i < nodeIds.length; i += CHUNK_SIZE) {
    chunks.push(nodeIds.slice(i, i + CHUNK_SIZE));
  }

  console.log(`Split ${nodeIds.length} deletions into ${chunks.length} chunks`);

  // Send chunking info update
  sendProgressUpdate(
    commandId,
    "delete_multiple_nodes",
    "in_progress",
    5,
    nodeIds.length,
    0,
    `Preparing to delete ${nodeIds.length} nodes using ${chunks.length} chunks`,
    {
      totalNodes: nodeIds.length,
      chunks: chunks.length,
      chunkSize: CHUNK_SIZE,
    }
  );

  // Process each chunk sequentially
  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
    const chunk = chunks[chunkIndex];
    console.log(
      `Processing chunk ${chunkIndex + 1}/${chunks.length} with ${chunk.length
      } nodes`
    );

    // Send chunk processing start update
    sendProgressUpdate(
      commandId,
      "delete_multiple_nodes",
      "in_progress",
      Math.round(5 + (chunkIndex / chunks.length) * 90),
      nodeIds.length,
      successCount + failureCount,
      `Processing deletion chunk ${chunkIndex + 1}/${chunks.length}`,
      {
        currentChunk: chunkIndex + 1,
        totalChunks: chunks.length,
        successCount,
        failureCount,
      }
    );

    // Process deletions within a chunk in parallel
    const chunkPromises = chunk.map(async (nodeId) => {
      try {
        const node = await figma.getNodeByIdAsync(nodeId);

        if (!node) {
          console.error(`Node not found: ${nodeId}`);
          return {
            success: false,
            nodeId: nodeId,
            error: `Node not found: ${nodeId}`,
          };
        }

        // Save node info before deleting
        const nodeInfo = {
          id: node.id,
          name: node.name,
          type: node.type,
        };

        // Delete the node
        node.remove();

        console.log(`Successfully deleted node: ${nodeId}`);
        return {
          success: true,
          nodeId: nodeId,
          nodeInfo: nodeInfo,
        };
      } catch (error) {
        console.error(`Error deleting node ${nodeId}: ${error.message}`);
        return {
          success: false,
          nodeId: nodeId,
          error: error.message,
        };
      }
    });

    // Wait for all deletions in this chunk to complete
    const chunkResults = await Promise.all(chunkPromises);

    // Process results for this chunk
    chunkResults.forEach((result) => {
      if (result.success) {
        successCount++;
      } else {
        failureCount++;
      }
      results.push(result);
    });

    // Send chunk processing complete update
    sendProgressUpdate(
      commandId,
      "delete_multiple_nodes",
      "in_progress",
      Math.round(5 + ((chunkIndex + 1) / chunks.length) * 90),
      nodeIds.length,
      successCount + failureCount,
      `Completed chunk ${chunkIndex + 1}/${chunks.length
      }. ${successCount} successful, ${failureCount} failed so far.`,
      {
        currentChunk: chunkIndex + 1,
        totalChunks: chunks.length,
        successCount,
        failureCount,
        chunkResults: chunkResults,
      }
    );

    // Add a small delay between chunks
    if (chunkIndex < chunks.length - 1) {
      console.log("Pausing between chunks...");
      await delay(1000);
    }
  }

  console.log(
    `Deletion complete: ${successCount} successful, ${failureCount} failed`
  );

  // Send completed progress update
  sendProgressUpdate(
    commandId,
    "delete_multiple_nodes",
    "completed",
    100,
    nodeIds.length,
    successCount + failureCount,
    `Node deletion complete: ${successCount} successful, ${failureCount} failed`,
    {
      totalNodes: nodeIds.length,
      nodesDeleted: successCount,
      nodesFailed: failureCount,
      completedInChunks: chunks.length,
      results: results,
    }
  );

  return {
    success: successCount > 0,
    nodesDeleted: successCount,
    nodesFailed: failureCount,
    totalNodes: nodeIds.length,
    results: results,
    completedInChunks: chunks.length,
    commandId,
  };
}

// Implementation for getInstanceOverrides function
async function getInstanceOverrides(instanceNode = null) {
  console.log("=== getInstanceOverrides called ===");

  let sourceInstance = null;

  // Check if an instance node was passed directly
  if (instanceNode) {
    console.log("Using provided instance node");

    // Validate that the provided node is an instance
    if (instanceNode.type !== "INSTANCE") {
      console.error("Provided node is not an instance");
      figma.notify("Provided node is not a component instance");
      return { success: false, message: "Provided node is not a component instance" };
    }

    sourceInstance = instanceNode;
  } else {
    // No node provided, use selection
    console.log("No node provided, using current selection");

    // Get the current selection
    const selection = figma.currentPage.selection;

    // Check if there's anything selected
    if (selection.length === 0) {
      console.log("No nodes selected");
      figma.notify("Please select at least one instance");
      return { success: false, message: "No nodes selected" };
    }

    // Filter for instances in the selection
    const instances = selection.filter(node => node.type === "INSTANCE");

    if (instances.length === 0) {
      console.log("No instances found in selection");
      figma.notify("Please select at least one component instance");
      return { success: false, message: "No instances found in selection" };
    }

    // Take the first instance from the selection
    sourceInstance = instances[0];
  }

  try {
    console.log(`Getting instance information:`);
    console.log(sourceInstance);

    // Get component overrides and main component
    const overrides = sourceInstance.overrides || [];
    console.log(`  Raw Overrides:`, overrides);

    // Get main component
    const mainComponent = await sourceInstance.getMainComponentAsync();
    if (!mainComponent) {
      console.error("Failed to get main component");
      figma.notify("Failed to get main component");
      return { success: false, message: "Failed to get main component" };
    }

    // return data to MCP server
    const returnData = {
      success: true,
      message: `Got component information from "${sourceInstance.name}" for overrides.length: ${overrides.length}`,
      sourceInstanceId: sourceInstance.id,
      mainComponentId: mainComponent.id,
      overridesCount: overrides.length
    };

    console.log("Data to return to MCP server:", returnData);
    // Success notification removed

    return returnData;
  } catch (error) {
    console.error("Error in getInstanceOverrides:", error);
    figma.notify(`Error: ${error.message}`);
    return {
      success: false,
      message: `Error: ${error.message}`
    };
  }
}

/**
 * Helper function to validate and get target instances
 * @param {string[]} targetNodeIds - Array of instance node IDs
 * @returns {instanceNode[]} targetInstances - Array of target instances
 */
async function getValidTargetInstances(targetNodeIds) {
  let targetInstances = [];

  // Handle array of instances or single instance
  if (Array.isArray(targetNodeIds)) {
    if (targetNodeIds.length === 0) {
      return { success: false, message: "No instances provided" };
    }
    for (const targetNodeId of targetNodeIds) {
      const targetNode = await figma.getNodeByIdAsync(targetNodeId);
      if (targetNode && targetNode.type === "INSTANCE") {
        targetInstances.push(targetNode);
      }
    }
    if (targetInstances.length === 0) {
      return { success: false, message: "No valid instances provided" };
    }
  } else {
    return { success: false, message: "Invalid target node IDs provided" };
  }


  return { success: true, message: "Valid target instances provided", targetInstances };
}

/**
 * Helper function to validate and get saved override data
 * @param {string} sourceInstanceId - Source instance ID
 * @returns {Promise<Object>} - Validation result with source instance data or error
 */
async function getSourceInstanceData(sourceInstanceId) {
  if (!sourceInstanceId) {
    return { success: false, message: "Missing source instance ID" };
  }

  // Get source instance by ID
  const sourceInstance = await figma.getNodeByIdAsync(sourceInstanceId);
  if (!sourceInstance) {
    return {
      success: false,
      message: "Source instance not found. The original instance may have been deleted."
    };
  }

  // Verify it's an instance
  if (sourceInstance.type !== "INSTANCE") {
    return {
      success: false,
      message: "Source node is not a component instance."
    };
  }

  // Get main component
  const mainComponent = await sourceInstance.getMainComponentAsync();
  if (!mainComponent) {
    return {
      success: false,
      message: "Failed to get main component from source instance."
    };
  }

  return {
    success: true,
    sourceInstance,
    mainComponent,
    overrides: sourceInstance.overrides || []
  };
}

/**
 * Sets saved overrides to the selected component instance(s)
 * @param {InstanceNode[] | null} targetInstances - Array of instance nodes to set overrides to
 * @param {Object} sourceResult - Source instance data from getSourceInstanceData
 * @returns {Promise<Object>} - Result of the set operation
 */
async function setInstanceOverrides(targetInstances, sourceResult) {
  try {


    const { sourceInstance, mainComponent, overrides } = sourceResult;

    console.log(`Processing ${targetInstances.length} instances with ${overrides.length} overrides`);
    console.log(`Source instance: ${sourceInstance.id}, Main component: ${mainComponent.id}`);
    console.log(`Overrides:`, overrides);

    // Process all instances
    const results = [];
    let totalAppliedCount = 0;

    for (const targetInstance of targetInstances) {
      try {
        // // Skip if trying to apply to the source instance itself
        // if (targetInstance.id === sourceInstance.id) {
        //   console.log(`Skipping source instance itself: ${targetInstance.id}`);
        //   results.push({
        //     success: false,
        //     instanceId: targetInstance.id,
        //     instanceName: targetInstance.name,
        //     message: "This is the source instance itself, skipping"
        //   });
        //   continue;
        // }

        // Swap component
        try {
          targetInstance.swapComponent(mainComponent);
          console.log(`Swapped component for instance "${targetInstance.name}"`);
        } catch (error) {
          console.error(`Error swapping component for instance "${targetInstance.name}":`, error);
          results.push({
            success: false,
            instanceId: targetInstance.id,
            instanceName: targetInstance.name,
            message: `Error: ${error.message}`
          });
        }

        // Prepare overrides by replacing node IDs
        let appliedCount = 0;

        // Apply each override
        for (const override of overrides) {
          // Skip if no ID or overriddenFields
          if (!override.id || !override.overriddenFields || override.overriddenFields.length === 0) {
            continue;
          }

          // Replace source instance ID with target instance ID in the node path
          const overrideNodeId = override.id.replace(sourceInstance.id, targetInstance.id);
          const overrideNode = await figma.getNodeByIdAsync(overrideNodeId);

          if (!overrideNode) {
            console.log(`Override node not found: ${overrideNodeId}`);
            continue;
          }

          // Get source node to copy properties from
          const sourceNode = await figma.getNodeByIdAsync(override.id);
          if (!sourceNode) {
            console.log(`Source node not found: ${override.id}`);
            continue;
          }

          // Apply each overridden field
          let fieldApplied = false;
          for (const field of override.overriddenFields) {
            try {
              if (field === "componentProperties") {
                // Apply component properties
                if (sourceNode.componentProperties && overrideNode.componentProperties) {
                  const properties = {};
                  for (const key in sourceNode.componentProperties) {
                    // if INSTANCE_SWAP use id, otherwise use value
                    if (sourceNode.componentProperties[key].type === 'INSTANCE_SWAP') {
                      properties[key] = sourceNode.componentProperties[key].value;
                    
                    } else {
                      properties[key] = sourceNode.componentProperties[key].value;
                    }
                  }
                  overrideNode.setProperties(properties);
                  fieldApplied = true;
                }
              } else if (field === "characters" && overrideNode.type === "TEXT") {
                // For text nodes, need to load fonts first
                await figma.loadFontAsync(overrideNode.fontName);
                overrideNode.characters = sourceNode.characters;
                fieldApplied = true;
              } else if (field in overrideNode) {
                // Direct property assignment
                overrideNode[field] = sourceNode[field];
                fieldApplied = true;
              }
            } catch (fieldError) {
              console.error(`Error applying field ${field}:`, fieldError);
            }
          }

          if (fieldApplied) {
            appliedCount++;
          }
        }

        if (appliedCount > 0) {
          totalAppliedCount += appliedCount;
          results.push({
            success: true,
            instanceId: targetInstance.id,
            instanceName: targetInstance.name,
            appliedCount
          });
          console.log(`Applied ${appliedCount} overrides to "${targetInstance.name}"`);
        } else {
          results.push({
            success: false,
            instanceId: targetInstance.id,
            instanceName: targetInstance.name,
            message: "No overrides were applied"
          });
        }
      } catch (instanceError) {
        console.error(`Error processing instance "${targetInstance.name}":`, instanceError);
        results.push({
          success: false,
          instanceId: targetInstance.id,
          instanceName: targetInstance.name,
          message: `Error: ${instanceError.message}`
        });
      }
    }

    // Return results
    if (totalAppliedCount > 0) {
      const instanceCount = results.filter(r => r.success).length;
      const message = `Applied ${totalAppliedCount} overrides to ${instanceCount} instances`;
      figma.notify(message);
      return {
        success: true,
        message,
        totalCount: totalAppliedCount,
        results
      };
    } else {
      const message = "No overrides applied to any instance";
      figma.notify(message);
      return { success: false, message, results };
    }

  } catch (error) {
    console.error("Error in setInstanceOverrides:", error);
    const message = `Error: ${error.message}`;
    figma.notify(message);
    return { success: false, message };
  }
}

async function setLayoutMode(params) {
  const { nodeId, layoutMode = "NONE", layoutWrap = "NO_WRAP" } = params || {};

  // Get the target node
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node with ID ${nodeId} not found`);
  }

  // Check if node is a frame or component that supports layoutMode
  if (
    node.type !== "FRAME" &&
    node.type !== "COMPONENT" &&
    node.type !== "COMPONENT_SET" &&
    node.type !== "INSTANCE"
  ) {
    throw new Error(`Node type ${node.type} does not support layoutMode`);
  }

  // Set layout mode
  node.layoutMode = layoutMode;

  // Set layoutWrap if applicable
  if (layoutMode !== "NONE") {
    node.layoutWrap = layoutWrap;
  }

  return {
    id: node.id,
    name: node.name,
    layoutMode: node.layoutMode,
    layoutWrap: node.layoutWrap,
  };
}

async function setPadding(params) {
  const { nodeId, paddingTop, paddingRight, paddingBottom, paddingLeft } =
    params || {};

  // Get the target node
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node with ID ${nodeId} not found`);
  }

  // Check if node is a frame or component that supports padding
  if (
    node.type !== "FRAME" &&
    node.type !== "COMPONENT" &&
    node.type !== "COMPONENT_SET" &&
    node.type !== "INSTANCE"
  ) {
    throw new Error(`Node type ${node.type} does not support padding`);
  }

  // Check if the node has auto-layout enabled
  if (node.layoutMode === "NONE") {
    throw new Error(
      "Padding can only be set on auto-layout frames (layoutMode must not be NONE)"
    );
  }

  // Set padding values if provided
  if (paddingTop !== undefined) node.paddingTop = paddingTop;
  if (paddingRight !== undefined) node.paddingRight = paddingRight;
  if (paddingBottom !== undefined) node.paddingBottom = paddingBottom;
  if (paddingLeft !== undefined) node.paddingLeft = paddingLeft;

  return {
    id: node.id,
    name: node.name,
    paddingTop: node.paddingTop,
    paddingRight: node.paddingRight,
    paddingBottom: node.paddingBottom,
    paddingLeft: node.paddingLeft,
  };
}

async function setAxisAlign(params) {
  const { nodeId, primaryAxisAlignItems, counterAxisAlignItems } = params || {};

  // Get the target node
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node with ID ${nodeId} not found`);
  }

  // Check if node is a frame or component that supports axis alignment
  if (
    node.type !== "FRAME" &&
    node.type !== "COMPONENT" &&
    node.type !== "COMPONENT_SET" &&
    node.type !== "INSTANCE"
  ) {
    throw new Error(`Node type ${node.type} does not support axis alignment`);
  }

  // Check if the node has auto-layout enabled
  if (node.layoutMode === "NONE") {
    throw new Error(
      "Axis alignment can only be set on auto-layout frames (layoutMode must not be NONE)"
    );
  }

  // Validate and set primaryAxisAlignItems if provided
  if (primaryAxisAlignItems !== undefined) {
    if (
      !["MIN", "MAX", "CENTER", "SPACE_BETWEEN"].includes(primaryAxisAlignItems)
    ) {
      throw new Error(
        "Invalid primaryAxisAlignItems value. Must be one of: MIN, MAX, CENTER, SPACE_BETWEEN"
      );
    }
    node.primaryAxisAlignItems = primaryAxisAlignItems;
  }

  // Validate and set counterAxisAlignItems if provided
  if (counterAxisAlignItems !== undefined) {
    if (!["MIN", "MAX", "CENTER", "BASELINE"].includes(counterAxisAlignItems)) {
      throw new Error(
        "Invalid counterAxisAlignItems value. Must be one of: MIN, MAX, CENTER, BASELINE"
      );
    }
    // BASELINE is only valid for horizontal layout
    if (
      counterAxisAlignItems === "BASELINE" &&
      node.layoutMode !== "HORIZONTAL"
    ) {
      throw new Error(
        "BASELINE alignment is only valid for horizontal auto-layout frames"
      );
    }
    node.counterAxisAlignItems = counterAxisAlignItems;
  }

  return {
    id: node.id,
    name: node.name,
    primaryAxisAlignItems: node.primaryAxisAlignItems,
    counterAxisAlignItems: node.counterAxisAlignItems,
    layoutMode: node.layoutMode,
  };
}

async function setLayoutSizing(params) {
  const { nodeId, layoutSizingHorizontal, layoutSizingVertical } = params || {};

  // Get the target node
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node with ID ${nodeId} not found`);
  }

  // Check if node is a frame or component that supports layout sizing
  if (
    node.type !== "FRAME" &&
    node.type !== "COMPONENT" &&
    node.type !== "COMPONENT_SET" &&
    node.type !== "INSTANCE"
  ) {
    throw new Error(`Node type ${node.type} does not support layout sizing`);
  }

  // Check if the node has auto-layout enabled
  if (node.layoutMode === "NONE") {
    throw new Error(
      "Layout sizing can only be set on auto-layout frames (layoutMode must not be NONE)"
    );
  }

  // Validate and set layoutSizingHorizontal if provided
  if (layoutSizingHorizontal !== undefined) {
    if (!["FIXED", "HUG", "FILL"].includes(layoutSizingHorizontal)) {
      throw new Error(
        "Invalid layoutSizingHorizontal value. Must be one of: FIXED, HUG, FILL"
      );
    }
    // HUG is only valid on auto-layout frames and text nodes
    if (
      layoutSizingHorizontal === "HUG" &&
      !["FRAME", "TEXT"].includes(node.type)
    ) {
      throw new Error(
        "HUG sizing is only valid on auto-layout frames and text nodes"
      );
    }
    // FILL is only valid on auto-layout children
    if (
      layoutSizingHorizontal === "FILL" &&
      (!node.parent || node.parent.layoutMode === "NONE")
    ) {
      throw new Error("FILL sizing is only valid on auto-layout children");
    }
    node.layoutSizingHorizontal = layoutSizingHorizontal;
  }

  // Validate and set layoutSizingVertical if provided
  if (layoutSizingVertical !== undefined) {
    if (!["FIXED", "HUG", "FILL"].includes(layoutSizingVertical)) {
      throw new Error(
        "Invalid layoutSizingVertical value. Must be one of: FIXED, HUG, FILL"
      );
    }
    // HUG is only valid on auto-layout frames and text nodes
    if (
      layoutSizingVertical === "HUG" &&
      !["FRAME", "TEXT"].includes(node.type)
    ) {
      throw new Error(
        "HUG sizing is only valid on auto-layout frames and text nodes"
      );
    }
    // FILL is only valid on auto-layout children
    if (
      layoutSizingVertical === "FILL" &&
      (!node.parent || node.parent.layoutMode === "NONE")
    ) {
      throw new Error("FILL sizing is only valid on auto-layout children");
    }
    node.layoutSizingVertical = layoutSizingVertical;
  }

  return {
    id: node.id,
    name: node.name,
    layoutSizingHorizontal: node.layoutSizingHorizontal,
    layoutSizingVertical: node.layoutSizingVertical,
    layoutMode: node.layoutMode,
  };
}
async function setItemSpacing(params) {
  const { nodeId, itemSpacing, counterAxisSpacing } = params || {};

  // Validate that at least one spacing parameter is provided
  if (itemSpacing === undefined && counterAxisSpacing === undefined) {
    throw new Error("At least one of itemSpacing or counterAxisSpacing must be provided");
  }

  // Get the target node
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node) {
    throw new Error(`Node with ID ${nodeId} not found`);
  }

  // Check if node is a frame or component that supports item spacing
  if (
    node.type !== "FRAME" &&
    node.type !== "COMPONENT" &&
    node.type !== "COMPONENT_SET" &&
    node.type !== "INSTANCE"
  ) {
    throw new Error(`Node type ${node.type} does not support item spacing`);
  }

  // Check if the node has auto-layout enabled
  if (node.layoutMode === "NONE") {
    throw new Error(
      "Item spacing can only be set on auto-layout frames (layoutMode must not be NONE)"
    );
  }

  // Set item spacing if provided
  if (itemSpacing !== undefined) {
    if (typeof itemSpacing !== "number") {
      throw new Error("Item spacing must be a number");
    }
    node.itemSpacing = itemSpacing;
  }

  // Set counter axis spacing if provided
  if (counterAxisSpacing !== undefined) {
    if (typeof counterAxisSpacing !== "number") {
      throw new Error("Counter axis spacing must be a number");
    }
    // counterAxisSpacing only applies when layoutWrap is WRAP
    if (node.layoutWrap !== "WRAP") {
      throw new Error(
        "Counter axis spacing can only be set on frames with layoutWrap set to WRAP"
      );
    }
    node.counterAxisSpacing = counterAxisSpacing;
  }

  return {
    id: node.id,
    name: node.name,
    itemSpacing: node.itemSpacing || undefined,
    counterAxisSpacing: node.counterAxisSpacing || undefined,
    layoutMode: node.layoutMode,
    layoutWrap: node.layoutWrap,
  };
}

async function setDefaultConnector(params) {
  const { connectorId } = params || {};
  
  // If connectorId is provided, search and set by that ID (do not check existing storage)
  if (connectorId) {
    // Get node by specified ID
    const node = await figma.getNodeByIdAsync(connectorId);
    if (!node) {
      throw new Error(`Connector node not found with ID: ${connectorId}`);
    }
    
    // Check node type
    if (node.type !== 'CONNECTOR') {
      throw new Error(`Node is not a connector: ${connectorId}`);
    }
    
    // Set the found connector as the default connector
    await figma.clientStorage.setAsync('defaultConnectorId', connectorId);
    
    return {
      success: true,
      message: `Default connector set to: ${connectorId}`,
      connectorId: connectorId
    };
  } 
  // If connectorId is not provided, check existing storage
  else {
    // Check if there is an existing default connector in client storage
    try {
      const existingConnectorId = await figma.clientStorage.getAsync('defaultConnectorId');
      
      // If there is an existing connector ID, check if the node is still valid
      if (existingConnectorId) {
        try {
          const existingConnector = await figma.getNodeByIdAsync(existingConnectorId);
          
          // If the stored connector still exists and is of type CONNECTOR
          if (existingConnector && existingConnector.type === 'CONNECTOR') {
            return {
              success: true,
              message: `Default connector is already set to: ${existingConnectorId}`,
              connectorId: existingConnectorId,
              exists: true
            };
          }
          // The stored connector is no longer valid - find a new connector
          else {
            console.log(`Stored connector ID ${existingConnectorId} is no longer valid, finding a new connector...`);
          }
        } catch (error) {
          console.log(`Error finding stored connector: ${error.message}. Will try to set a new one.`);
        }
      }
    } catch (error) {
      console.log(`Error checking for existing connector: ${error.message}`);
    }
    
    // If there is no stored default connector or it is invalid, find one in the current page
    try {
      // Find CONNECTOR type nodes in the current page
      const currentPageConnectors = figma.currentPage.findAllWithCriteria({ types: ['CONNECTOR'] });
      
      if (currentPageConnectors && currentPageConnectors.length > 0) {
        // Use the first connector found
        const foundConnector = currentPageConnectors[0];
        const autoFoundId = foundConnector.id;
        
        // Set the found connector as the default connector
        await figma.clientStorage.setAsync('defaultConnectorId', autoFoundId);
        
        return {
          success: true,
          message: `Automatically found and set default connector to: ${autoFoundId}`,
          connectorId: autoFoundId,
          autoSelected: true
        };
      } else {
        // If no connector is found in the current page, show a guide message
        throw new Error('No connector found in the current page. Please create a connector in Figma first or specify a connector ID.');
      }
    } catch (error) {
      // Error occurred while running findAllWithCriteria
      throw new Error(`Failed to find a connector: ${error.message}`);
    }
  }
}

async function createCursorNode(targetNodeId) {
  const svgString = `<svg width="48" height="48" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M16 8V35.2419L22 28.4315L27 39.7823C27 39.7823 28.3526 40.2722 29 39.7823C29.6474 39.2924 30.2913 38.3057 30 37.5121C28.6247 33.7654 25 26.1613 25 26.1613H32L16 8Z" fill="#202125" />
  </svg>`;
  try {
    const targetNode = await figma.getNodeByIdAsync(targetNodeId);
    if (!targetNode) throw new Error("Target node not found");

    // The targetNodeId has semicolons since it is a nested node.
    // So we need to get the parent node ID from the target node ID and check if we can appendChild to it or not.
    let parentNodeId = targetNodeId.includes(';') 
      ? targetNodeId.split(';')[0] 
      : targetNodeId;
    if (!parentNodeId) throw new Error("Could not determine parent node ID");

    // Find the parent node to append cursor node as child
    let parentNode = await figma.getNodeByIdAsync(parentNodeId);
    if (!parentNode) throw new Error("Parent node not found");

    // If the parent node is not eligible to appendChild, set the parentNode to the parent of the parentNode
    if (parentNode.type === 'INSTANCE' || parentNode.type === 'COMPONENT' || parentNode.type === 'COMPONENT_SET') {
      parentNode = parentNode.parent;
      if (!parentNode) throw new Error("Parent node not found");
    }

    // Create the cursor node
    const importedNode = await figma.createNodeFromSvg(svgString);
    if (!importedNode || !importedNode.id) {
      throw new Error("Failed to create imported cursor node");
    }
    importedNode.name = "TTF_Connector / Mouse Cursor";
    importedNode.resize(48, 48);

    const cursorNode = importedNode.findOne(node => node.type === 'VECTOR');
    if (cursorNode) {
      cursorNode.fills = [{
        type: 'SOLID',
        color: { r: 0, g: 0, b: 0 },
        opacity: 1
      }];
      cursorNode.strokes = [{
        type: 'SOLID',
        color: { r: 1, g: 1, b: 1 },
        opacity: 1
      }];
      cursorNode.strokeWeight = 2;
      cursorNode.strokeAlign = 'OUTSIDE';
      cursorNode.effects = [{
        type: "DROP_SHADOW",
        color: { r: 0, g: 0, b: 0, a: 0.3 },
        offset: { x: 1, y: 1 },
        radius: 2,
        spread: 0,
        visible: true,
        blendMode: "NORMAL"
      }];
    }

    // Append the cursor node to the parent node
    parentNode.appendChild(importedNode);

    // if the parentNode has auto-layout enabled, set the layoutPositioning to ABSOLUTE
    if ('layoutMode' in parentNode && parentNode.layoutMode !== 'NONE') {
      importedNode.layoutPositioning = 'ABSOLUTE';
    }

    // Adjust the importedNode's position to the targetNode's position
    if (
      targetNode.absoluteBoundingBox &&
      parentNode.absoluteBoundingBox
    ) {
      // if the targetNode has absoluteBoundingBox, set the importedNode's absoluteBoundingBox to the targetNode's absoluteBoundingBox
      console.log('targetNode.absoluteBoundingBox', targetNode.absoluteBoundingBox);
      console.log('parentNode.absoluteBoundingBox', parentNode.absoluteBoundingBox);
      importedNode.x = targetNode.absoluteBoundingBox.x - parentNode.absoluteBoundingBox.x  + targetNode.absoluteBoundingBox.width / 2 - 48 / 2
      importedNode.y = targetNode.absoluteBoundingBox.y - parentNode.absoluteBoundingBox.y + targetNode.absoluteBoundingBox.height / 2 - 48 / 2;
    } else if (
      'x' in targetNode && 'y' in targetNode && 'width' in targetNode && 'height' in targetNode) {
        // if the targetNode has x, y, width, height, calculate center based on relative position
        console.log('targetNode.x/y/width/height', targetNode.x, targetNode.y, targetNode.width, targetNode.height);
        importedNode.x = targetNode.x + targetNode.width / 2 - 48 / 2;
        importedNode.y = targetNode.y + targetNode.height / 2 - 48 / 2;
    } else {
      // Fallback: Place at top-left of target if possible, otherwise at (0,0) relative to parent
      if ('x' in targetNode && 'y' in targetNode) {
        console.log('Fallback to targetNode x/y');
        importedNode.x = targetNode.x;
        importedNode.y = targetNode.y;
      } else {
        console.log('Fallback to (0,0)');
        importedNode.x = 0;
        importedNode.y = 0;
      }
    }

    // get the importedNode ID and the importedNode
    console.log('importedNode', importedNode);


    return { id: importedNode.id, node: importedNode };
    
  } catch (error) {
    console.error("Error creating cursor from SVG:", error);
    return { id: null, node: null, error: error.message };
  }
}

async function createConnections(params) {
  if (!params || !params.connections || !Array.isArray(params.connections)) {
    throw new Error('Missing or invalid connections parameter');
  }
  
  const { connections } = params;
  
  // Command ID for progress tracking
  const commandId = generateCommandId();
  sendProgressUpdate(
    commandId,
    "create_connections",
    "started",
    0,
    connections.length,
    0,
    `Starting to create ${connections.length} connections`
  );
  
  // Get default connector ID from client storage
  const defaultConnectorId = await figma.clientStorage.getAsync('defaultConnectorId');
  if (!defaultConnectorId) {
    throw new Error('No default connector set. Please try one of the following options to create connections:\n1. Create a connector in FigJam and copy/paste it to your current page, then run the "set_default_connector" command.\n2. Select an existing connector on the current page, then run the "set_default_connector" command.');
  }
  
  // Get the default connector
  const defaultConnector = await figma.getNodeByIdAsync(defaultConnectorId);
  if (!defaultConnector) {
    throw new Error(`Default connector not found with ID: ${defaultConnectorId}`);
  }
  if (defaultConnector.type !== 'CONNECTOR') {
    throw new Error(`Node is not a connector: ${defaultConnectorId}`);
  }
  
  // Results array for connection creation
  const results = [];
  let processedCount = 0;
  const totalCount = connections.length;
  
  // Preload fonts (used for text if provided)
  let fontLoaded = false;
  
  for (let i = 0; i < connections.length; i++) {
    try {
      const { startNodeId: originalStartId, endNodeId: originalEndId, text } = connections[i];
      let startId = originalStartId;
      let endId = originalEndId;

      // Check and potentially replace start node ID
      if (startId.includes(';')) {
        console.log(`Nested start node detected: ${startId}. Creating cursor node.`);
        const cursorResult = await createCursorNode(startId);
        if (!cursorResult || !cursorResult.id) {
          throw new Error(`Failed to create cursor node for nested start node: ${startId}`);
        }
        startId = cursorResult.id; 
      }  
      
      const startNode = await figma.getNodeByIdAsync(startId);
      if (!startNode) throw new Error(`Start node not found with ID: ${startId}`);

      // Check and potentially replace end node ID
      if (endId.includes(';')) {
        console.log(`Nested end node detected: ${endId}. Creating cursor node.`);
        const cursorResult = await createCursorNode(endId);
        if (!cursorResult || !cursorResult.id) {
          throw new Error(`Failed to create cursor node for nested end node: ${endId}`);
        }
        endId = cursorResult.id;
      }
      const endNode = await figma.getNodeByIdAsync(endId);
      if (!endNode) throw new Error(`End node not found with ID: ${endId}`);

      
      // Clone the default connector
      const clonedConnector = defaultConnector.clone();
      
      // Update connector name using potentially replaced node names
      clonedConnector.name = `TTF_Connector/${startNode.id}/${endNode.id}`;
      
      // Set start and end points using potentially replaced IDs
      clonedConnector.connectorStart = {
        endpointNodeId: startId,
        magnet: 'AUTO'
      };
      
      clonedConnector.connectorEnd = {
        endpointNodeId: endId,
        magnet: 'AUTO'
      };
      
      // Add text (if provided)
      if (text) {
        try {
          // Try to load the necessary fonts
          try {
            // First check if default connector has font and use the same
            if (defaultConnector.text && defaultConnector.text.fontName) {
              const fontName = defaultConnector.text.fontName;
              await figma.loadFontAsync(fontName);
              clonedConnector.text.fontName = fontName;
            } else {
              // Try default Inter font
              await figma.loadFontAsync({ family: "Inter", style: "Regular" });
            }
          } catch (fontError) {
            // If first font load fails, try another font style
            try {
              await figma.loadFontAsync({ family: "Inter", style: "Medium" });
            } catch (mediumFontError) {
              // If second font fails, try system font
              try {
                await figma.loadFontAsync({ family: "System", style: "Regular" });
              } catch (systemFontError) {
                // If all font loading attempts fail, throw error
                throw new Error(`Failed to load any font: ${fontError.message}`);
              }
            }
          }
          
          // Set the text
          clonedConnector.text.characters = text;
        } catch (textError) {
          console.error("Error setting text:", textError);
          // Continue with connection even if text setting fails
          results.push({
            id: clonedConnector.id,
            startNodeId: startNodeId,
            endNodeId: endNodeId,
            text: "",
            textError: textError.message
          });
          
          // Continue to next connection
          continue;
        }
      }
      
      // Add to results (using the *original* IDs for reference if needed)
      results.push({
        id: clonedConnector.id,
        originalStartNodeId: originalStartId,
        originalEndNodeId: originalEndId,
        usedStartNodeId: startId, // ID actually used for connection
        usedEndNodeId: endId,     // ID actually used for connection
        text: text || ""
      });
      
      // Update progress
      processedCount++;
      sendProgressUpdate(
        commandId,
        "create_connections",
        "in_progress",
        processedCount / totalCount,
        totalCount,
        processedCount,
        `Created connection ${processedCount}/${totalCount}`
      );
      
    } catch (error) {
      console.error("Error creating connection", error);
      // Continue processing remaining connections even if an error occurs
      processedCount++;
      sendProgressUpdate(
        commandId,
        "create_connections",
        "in_progress",
        processedCount / totalCount,
        totalCount,
        processedCount,
        `Error creating connection: ${error.message}`
      );
      
      results.push({
        error: error.message,
        connectionInfo: connections[i]
      });
    }
  }
  
  // Completion update
  sendProgressUpdate(
    commandId,
    "create_connections",
    "completed",
    1,
    totalCount,
    totalCount,
    `Completed creating ${results.length} connections`
  );
  
  return {
    success: true,
    count: results.length,
    connections: results
  };
}

// Set focus on a specific node
async function setFocus(params) {
  if (!params || !params.nodeId) {
    throw new Error("Missing nodeId parameter");
  }

  const node = await figma.getNodeByIdAsync(params.nodeId);
  if (!node) {
    throw new Error(`Node with ID ${params.nodeId} not found`);
  }

  // Set selection to the node
  figma.currentPage.selection = [node];
  
  // Scroll and zoom to show the node in viewport
  figma.viewport.scrollAndZoomIntoView([node]);

  return {
    success: true,
    name: node.name,
    id: node.id,
    message: `Focused on node "${node.name}"`
  };
}

// Set selection to multiple nodes
async function setSelections(params) {
  if (!params || !params.nodeIds || !Array.isArray(params.nodeIds)) {
    throw new Error("Missing or invalid nodeIds parameter");
  }

  if (params.nodeIds.length === 0) {
    throw new Error("nodeIds array cannot be empty");
  }

  // Get all valid nodes
  const nodes = [];
  const notFoundIds = [];
  
  for (const nodeId of params.nodeIds) {
    const node = await figma.getNodeByIdAsync(nodeId);
    if (node) {
      nodes.push(node);
    } else {
      notFoundIds.push(nodeId);
    }
  }

  if (nodes.length === 0) {
    throw new Error(`No valid nodes found for the provided IDs: ${params.nodeIds.join(', ')}`);
  }

  // Set selection to the nodes
  figma.currentPage.selection = nodes;
  
  // Scroll and zoom to show all nodes in viewport
  figma.viewport.scrollAndZoomIntoView(nodes);

  const selectedNodes = nodes.map(node => ({
    name: node.name,
    id: node.id
  }));

  return {
    success: true,
    count: nodes.length,
    selectedNodes: selectedNodes,
    notFoundIds: notFoundIds,
    message: `Selected ${nodes.length} nodes${notFoundIds.length > 0 ? ` (${notFoundIds.length} not found)` : ''}`
  };
}
// Variable editing helper functions and handlers for Figma plugin

// Note: hexToRgb, findVariableByName, and formatVariableValue are already defined earlier in the file

// Get all local variables
async function getLocalVariables() {
  try {
    const variables = figma.variables.getLocalVariables();
    const collectionCache = new Map();
    const getCollectionMeta = (collectionId) => {
      if (!collectionId) {
        return { id: null, name: null };
      }
      if (collectionCache.has(collectionId)) {
        return collectionCache.get(collectionId);
      }
      let meta = { id: collectionId, name: null };
      try {
        const collection = figma.variables.getVariableCollectionById(collectionId);
        if (collection) {
          meta = { id: collection.id, name: collection.name || null };
        }
      } catch (error) {
        console.warn(`[getLocalVariables] Failed to load collection ${collectionId}: ${error.message}`);
      }
      collectionCache.set(collectionId, meta);
      return meta;
    };

    const result = variables.map(variable => {
      const collectionMeta = getCollectionMeta(variable.variableCollectionId);
      return {
      id: variable.id,
      name: variable.name,
      type: variable.resolvedType,
      description: variable.description || "",
        valuesByMode: formatVariableValue(variable),
        collectionId: collectionMeta.id,
        collectionName: collectionMeta.name,
      };
    });
    return { success: true, variables: result };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Get variable by name
async function getVariableByName(params) {
  try {
    const { variableName } = params;
    const variable = findVariableByName(variableName);
    if (!variable) {
      return { success: false, error: `Variable "${variableName}" not found` };
    }
    const result = {
      id: variable.id,
      name: variable.name,
      type: variable.resolvedType,
      description: variable.description || "",
      valuesByMode: formatVariableValue(variable)
    };
    return { success: true, variable: result };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Set variable value
async function setVariableValue(params) {
  try {
    const {
      variableName,
      value,
      createIfMissing = false,
      collectionId,
      collectionName,
      variableType: explicitType,
      collectionInsertIndex,
    } = params || {};

    if (typeof variableName !== "string" || !variableName.trim()) {
      throw new Error("set_variable_value requires a variableName");
    }

    console.log(
      `[setVariableValue] Requested update for ${variableName} -> ${value}${
        createIfMissing ? " (createIfMissing)" : ""
      }`
    );

    const variable = findVariableByName(variableName);
    if (!variable) {
      if (!createIfMissing) {
        console.warn(`[setVariableValue] Variable not found: ${variableName}`);
      return { success: false, error: `Variable "${variableName}" not found` };
    }

      const creation = await createVariableAndSetValue({
        variableName,
        rawValue: value,
        variableType: explicitType,
        collectionId,
        collectionName,
        collectionInsertIndex,
      });
      return creation;
    }

    const collection = variable.variableCollectionId
      ? figma.variables.getVariableCollectionById(variable.variableCollectionId)
      : null;
    
    if (!collection || collection.modes.length === 0) {
      console.warn(`[setVariableValue] No modes for variable ${variableName}`);
      return { success: false, error: "No modes found for variable" };
    }

    const converted = convertValueForVariableType({
      targetType: variable.resolvedType,
      rawValue: value,
    });

    collection.modes.forEach((mode) => {
      variable.setValueForMode(mode.modeId, converted);
    });

    console.log(
      `[setVariableValue] Updated ${variableName} across ${collection.modes.length} modes`
    );

    return { 
      success: true, 
      message: `Variable "${variableName}" updated successfully`,
      variable: {
        id: variable.id,
        name: variable.name,
        newValue: value,
      },
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Create color variable collection with tonal shades
async function createColorVariableCollection(params) {
  try {
    const {
      collectionName,
      parentCollectionName, // Optional: name of existing collection to create variables within
      baseColor, // Hex color for the 500 shade (e.g., "#5A1158")
      shades, // Array of shade numbers to create (e.g., [300, 500, 800])
    } = params || {};

    if (typeof collectionName !== "string" || !collectionName.trim()) {
      throw new Error("create_color_variable_collection requires a collectionName");
    }

    if (typeof baseColor !== "string" || !baseColor.trim()) {
      throw new Error("create_color_variable_collection requires a baseColor (hex)");
    }

    if (!Array.isArray(shades) || shades.length === 0) {
      throw new Error("create_color_variable_collection requires a shades array (e.g., [300, 500, 800])");
    }

    // Parse base color
    const baseRgb = hexToRgb(baseColor.trim());
    if (baseRgb.r === 0 && baseRgb.g === 0 && baseRgb.b === 0 && !baseColor.includes("#")) {
      throw new Error(`Invalid base color: ${baseColor}`);
    }

    // Determine target collection
    let collection;
    if (typeof parentCollectionName === "string" && parentCollectionName.trim()) {
      // Use existing parent collection if specified, otherwise create it explicitly
      const trimmedParentName = parentCollectionName.trim();
      let parentCollection = findCollectionByName(trimmedParentName);
      if (!parentCollection) {
        console.log(
          `[createColorVariableCollection] Parent collection "${trimmedParentName}" not found, creating a new collection with this name explicitly as requested.`
        );
        parentCollection = figma.variables.createVariableCollection(trimmedParentName);
      }
      collection = parentCollection;
      console.log(
        `[createColorVariableCollection] Using parent collection "${collection.name}" for color group "${collectionName}"`
      );
    } else {
      // Create new collection with the specified name
      collection = ensureCollection(collectionName.trim());
      console.log(`[createColorVariableCollection] Created/using collection "${collectionName}"`);
    }
    
    ensureCollectionHasModes(collection);

    // Sort shades to ensure proper ordering (lowest first)
    const sortedShades = [...shades].sort((a, b) => a - b);

    // Create variables for each shade
    const createdVariables = [];
    const variableMap = new Map(); // Map shade -> variable for reordering

    for (const shade of sortedShades) {
      if (typeof shade !== "number" || shade < 100 || shade > 900) {
        console.warn(`[createColorVariableCollection] Skipping invalid shade: ${shade}`);
        continue;
      }

      const variableName = `${collectionName} / ${shade}`;
      
      // Check if variable already exists
      let variable = findVariableByName(variableName);
      
      if (variable) {
        console.log(`[createColorVariableCollection] Variable "${variableName}" already exists, updating value`);
      } else {
        // Create new variable
        variable = figma.variables.createVariable(variableName, collection, "COLOR");
        console.log(`[createColorVariableCollection] Created variable "${variableName}"`);
      }

      // Generate color value for this shade
      let colorValue;
      if (shade === 500) {
        // Use the exact base color for 500
        colorValue = baseRgb;
      } else {
        // Generate tonal shade
        colorValue = generateTonalShade(baseRgb, shade);
      }

      // Set value for all modes
      collection.modes.forEach((mode) => {
        variable.setValueForMode(mode.modeId, colorValue);
      });

      variableMap.set(shade, variable);
      createdVariables.push({
        shade,
        name: variableName,
        id: variable.id,
        color: rgbaToHex({
          r: colorValue.r,
          g: colorValue.g,
          b: colorValue.b,
          a: colorValue.a !== undefined ? colorValue.a : 1,
        }),
      });
    }

    // Reorder variables in collection (lowest shade at top, highest at bottom)
    // Figma's variable order is determined by creation order, but we can try to reorder
    try {
      const sortedVariables = sortedShades
        .map((shade) => variableMap.get(shade))
        .filter((v) => v !== undefined);

      // Try to reorder using collection API if available
      if (typeof collection.reorderVariable === "function") {
        // Reorder from lowest to highest (reverse order for insertion)
        for (let i = sortedVariables.length - 1; i >= 0; i--) {
          try {
            collection.reorderVariable(sortedVariables[i], 0);
          } catch (reorderError) {
            console.warn(
              `[createColorVariableCollection] Could not reorder variable "${sortedVariables[i].name}": ${reorderError.message}`
            );
          }
        }
      } else if (
        figma.variables &&
        typeof figma.variables.reorderVariable === "function"
      ) {
        for (let i = sortedVariables.length - 1; i >= 0; i--) {
          try {
            figma.variables.reorderVariable(sortedVariables[i], 0);
          } catch (reorderError) {
            console.warn(
              `[createColorVariableCollection] Could not reorder variable "${sortedVariables[i].name}": ${reorderError.message}`
            );
          }
        }
      }
    } catch (reorderError) {
      console.warn(
        `[createColorVariableCollection] Variable reordering not available: ${reorderError.message}`
      );
    }

    const shadeList = sortedShades.join(", ");
    const collectionContext = typeof parentCollectionName === "string" && parentCollectionName.trim()
      ? `within collection "${parentCollectionName}"`
      : `in collection "${collection.name}"`;
    console.log(
      `[createColorVariableCollection] Created/updated ${createdVariables.length} color variables ${collectionContext}: ${shadeList}`
    );

    return {
      success: true,
      message: `Created color variable group "${collectionName}" ${collectionContext} with shades: ${shadeList}`,
      collection: {
        id: collection.id,
        name: collection.name,
        isParentCollection: typeof parentCollectionName === "string" && parentCollectionName.trim() ? true : false,
      },
      variables: createdVariables,
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Rename variable
async function renameVariable(params) {
  try {
    const {
      oldName,
      newName,
      allowMissing = false,
      overwriteExisting = false,
      fallbackName,
      removeExisting = false,
    } = params || {};

    if (typeof oldName !== "string" || !oldName.trim()) {
      throw new Error("rename_variable requires an oldName");
    }
    if (typeof newName !== "string" || !newName.trim()) {
      throw new Error("rename_variable requires a newName");
    }

    const variable = findVariableByName(oldName);
    if (!variable) {
      if (allowMissing) {
        return {
          success: true,
          skipped: true,
          message: `Variable "${oldName}" not found, rename skipped.`,
        };
      }
      return { success: false, error: `Variable "${oldName}" not found` };
    }

    const locals = figma.variables.getLocalVariables();
    const existingByName = new Map(locals.map((entry) => [entry.name, entry]));
    const existingVar =
      existingByName.has(newName) && existingByName.get(newName).id !== variable.id
        ? existingByName.get(newName)
        : null;

    const overwritten = [];

    if (existingVar) {
      if (!overwriteExisting) {
      return { success: false, error: `Variable with name "${newName}" already exists` };
    }

      if (removeExisting) {
        existingVar.remove();
        overwritten.push({
          id: existingVar.id,
          oldName: newName,
          removed: true,
        });
      } else {
        let backupName =
          typeof fallbackName === "string" && fallbackName.trim().length
            ? fallbackName.trim()
            : generateFallbackVariableName(newName, [variable.id, existingVar.id]);

        if (backupName === newName || backupName === oldName) {
          backupName = generateFallbackVariableName(newName, [variable.id, existingVar.id]);
        }

        const conflicts = findVariableByName(backupName);
        if (conflicts && conflicts.id !== existingVar.id) {
          backupName = generateFallbackVariableName(backupName, [
            variable.id,
            existingVar.id,
            conflicts.id,
          ]);
        }

        existingVar.name = backupName;
        overwritten.push({
          id: existingVar.id,
          oldName: newName,
          newName: backupName,
        });
      }
    }

    if (variable.name !== newName) {
    variable.name = newName;
    }

    return { 
      success: true, 
      message:
        overwritten.length > 0
          ? `Variable renamed from "${oldName}" to "${newName}" (overwrote existing variable).`
          : `Variable renamed from "${oldName}" to "${newName}"`,
      variable: {
        id: variable.id,
        oldName,
        newName,
        overwritten,
      },
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}
// Update variable color (combined value update + rename)
async function updateVariableColor(params) {
  try {
    const { variableName, hexColor, newName } = params;
    const variable = findVariableByName(variableName);
    if (!variable) {
      return { success: false, error: `Variable "${variableName}" not found` };
    }

    if (variable.resolvedType !== "COLOR") {
      return { success: false, error: `Variable "${variableName}" is not a color variable` };
    }

    const rgb = hexToRgb(hexColor);
    const collection = variable.variableCollectionId ? 
      figma.variables.getVariableCollectionById(variable.variableCollectionId) : null;
    
    if (!collection || collection.modes.length === 0) {
      return { success: false, error: "No modes found for variable" };
    }

    collection.modes.forEach(mode => {
      variable.setValueForMode(mode.modeId, rgb);
    });

    let renamed = false;
    if (newName && newName !== variableName) {
      const existingVar = findVariableByName(newName);
      if (existingVar && existingVar.id !== variable.id) {
        return { success: false, error: `Variable with name "${newName}" already exists` };
      }
      variable.name = newName;
      renamed = true;
    }

    return { 
      success: true, 
      message: `Variable "${variableName}" updated${renamed ? ` and renamed to "${newName}"` : ""}`,
      variable: {
        id: variable.id,
        oldName: variableName,
        newName: renamed ? newName : variableName,
        newColor: hexColor
      }
    };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// Infer a color value from a color name (e.g., "Lighter Blue" → light blue, "Red" → red)
function inferColorFromName(colorName) {
  const name = colorName.toLowerCase().trim();
  
  // Extract base color and modifiers
  const isLighter = name.includes("lighter") || name.includes("light");
  const isDarker = name.includes("darker") || name.includes("dark");
  const isBrighter = name.includes("brighter") || name.includes("bright");
  
  // Base color mappings
  let baseColor = null;
  if (name.includes("blue")) {
    baseColor = { r: 0.38, g: 0.65, b: 0.98 }; // #60A5FA - medium blue
  } else if (name.includes("red")) {
    baseColor = { r: 0.82, g: 0.12, b: 0.01 }; // #D01F03 - medium red
  } else if (name.includes("green")) {
    baseColor = { r: 0.20, g: 0.71, b: 0.40 }; // #33B566 - medium green
  } else if (name.includes("yellow")) {
    baseColor = { r: 1.0, g: 0.84, b: 0.0 }; // #FFD700 - gold/yellow
  } else if (name.includes("orange")) {
    baseColor = { r: 1.0, g: 0.35, b: 0.0 }; // #FF5900 - orange
  } else if (name.includes("purple") || name.includes("violet")) {
    baseColor = { r: 0.35, g: 0.07, b: 0.35 }; // #5A1158 - purple
  } else if (name.includes("pink")) {
    baseColor = { r: 1.0, g: 0.41, b: 0.71 }; // #FF69B4 - pink
  } else if (name.includes("turquoise") || name.includes("cyan")) {
    baseColor = { r: 0.12, g: 0.73, b: 0.85 }; // #1EBAE9 - turquoise
  } else if (name.includes("grey") || name.includes("gray")) {
    baseColor = { r: 0.5, g: 0.5, b: 0.5 }; // #808080 - grey
  } else {
    // Default to a neutral blue if no color is recognized
    baseColor = { r: 0.38, g: 0.65, b: 0.98 }; // #60A5FA
  }
  
  // Adjust based on modifiers
  if (isLighter) {
    // Make lighter: increase lightness
    const { h, s, l } = rgbToHsl(baseColor.r, baseColor.g, baseColor.b);
    const lighterL = Math.min(0.85, l + 0.2); // Increase lightness
    const rgb = hslToRgb(h, s, lighterL);
    return { r: rgb.r / 255, g: rgb.g / 255, b: rgb.b / 255, a: 1 };
  } else if (isDarker) {
    // Make darker: decrease lightness
    const { h, s, l } = rgbToHsl(baseColor.r, baseColor.g, baseColor.b);
    const darkerL = Math.max(0.15, l - 0.2); // Decrease lightness
    const rgb = hslToRgb(h, s, darkerL);
    return { r: rgb.r / 255, g: rgb.g / 255, b: rgb.b / 255, a: 1 };
  } else if (isBrighter) {
    // Make brighter: increase saturation
    const { h, s, l } = rgbToHsl(baseColor.r, baseColor.g, baseColor.b);
    const brighterS = Math.min(1.0, s + 0.2); // Increase saturation
    const rgb = hslToRgb(h, brighterS, l);
    return { r: rgb.r / 255, g: rgb.g / 255, b: rgb.b / 255, a: 1 };
  }
  
  // Return base color
  return { r: baseColor.r, g: baseColor.g, b: baseColor.b, a: 1 };
}

// Change variable color and rename it to match a target color variable
// Handles tonal collections by updating all related shades
async function changeVariableColorAndRename(params) {
  try {
    console.log(`[changeVariableColorAndRename] Starting with params:`, params);
    const { sourceVariableName, targetColorVariableName, inferColorIfMissing: inferColorIfMissingRaw } = params || {};
    // Ensure inferColorIfMissing is a boolean (handle string "true"/"false")
    const inferColorIfMissing = inferColorIfMissingRaw === true || inferColorIfMissingRaw === "true";
    console.log(`[changeVariableColorAndRename] inferColorIfMissing: ${inferColorIfMissing} (raw: ${inferColorIfMissingRaw}, type: ${typeof inferColorIfMissingRaw})`);

    if (typeof sourceVariableName !== "string" || !sourceVariableName.trim()) {
      throw new Error("change_variable_color_and_rename requires a sourceVariableName");
    }

    if (typeof targetColorVariableName !== "string" || !targetColorVariableName.trim()) {
      throw new Error("change_variable_color_and_rename requires a targetColorVariableName");
    }

    console.log(`[changeVariableColorAndRename] Searching for source: "${sourceVariableName}", target: "${targetColorVariableName}"`);

    const preferredCollections = ["Primitives", "Base"];

    // Find source variable using fuzzy matching with collection prioritization and tonal default
    const sourceResult = findVariableWithTonalDefault(sourceVariableName.trim(), preferredCollections);
    console.log(`[changeVariableColorAndRename] Source search result:`, sourceResult.variable ? `Found: "${sourceResult.variable.name}"` : "Not found", sourceResult.suggestedAlternatives.length > 0 ? `Suggestions: ${sourceResult.suggestedAlternatives.slice(0, 3).join(", ")}` : "");
    
    if (!sourceResult.variable) {
      let errorMsg = `Source variable "${sourceVariableName}" not found`;
      if (sourceResult.suggestedAlternatives.length > 0) {
        errorMsg += `. Did you mean: ${sourceResult.suggestedAlternatives.slice(0, 3).join(", ")}?`;
      }
      console.error(`[changeVariableColorAndRename] ${errorMsg}`);
      return { success: false, error: errorMsg, suggestedAlternatives: sourceResult.suggestedAlternatives };
    }

    const sourceVariable = sourceResult.variable;
    if (sourceVariable.resolvedType !== "COLOR") {
      return { success: false, error: `Source variable "${sourceVariable.name}" is not a color variable` };
    }

    // Get source collection first (needed for both paths)
    console.log(`[changeVariableColorAndRename] Getting source collection for variable "${sourceVariable.name}" (collectionId: ${sourceVariable.variableCollectionId})`);
    const sourceCollection = sourceVariable.variableCollectionId
      ? figma.variables.getVariableCollectionById(sourceVariable.variableCollectionId)
      : null;

    console.log(`[changeVariableColorAndRename] Source collection:`, sourceCollection ? `${sourceCollection.name} (${sourceCollection.modes.length} modes)` : "null");
    if (!sourceCollection || sourceCollection.modes.length === 0) {
      console.error(`[changeVariableColorAndRename] Source variable has no collection or modes`);
      return { success: false, error: "Source variable has no collection or modes" };
    }

    // Find target color variable using fuzzy matching with collection prioritization and tonal default
    // BUT: If inferColorIfMissing is true, skip the lookup and go straight to inference
    let targetResult = { variable: null, suggestedAlternatives: [] };
    if (!inferColorIfMissing) {
      targetResult = findVariableWithTonalDefault(targetColorVariableName.trim(), preferredCollections);
      console.log(`[changeVariableColorAndRename] Target search result:`, targetResult.variable ? `Found: "${targetResult.variable.name}"` : "Not found", targetResult.suggestedAlternatives.length > 0 ? `Suggestions: ${targetResult.suggestedAlternatives.slice(0, 3).join(", ")}` : "");
      
      // CRITICAL: Validate that the found variable matches the requested name
      // If the user requested "Brand Lighter Blue / 300", we must find a variable with "Lighter" in the name
      // "Brand Blue / 500" is NOT a valid match for "Brand Lighter Blue / 300"
      if (targetResult.variable) {
        const requestedName = targetColorVariableName.toLowerCase();
        const foundName = targetResult.variable.name.toLowerCase();
        
        // Extract modifiers from requested name (e.g., "lighter", "darker", "lightest")
        const modifiers = ["lighter", "darker", "lightest", "darkest", "light", "dark", "brighter", "bright"];
        const requestedModifiers = modifiers.filter(mod => requestedName.includes(mod));
        
        // If the requested name has modifiers, the found name must also have them
        if (requestedModifiers.length > 0) {
          const foundHasModifiers = requestedModifiers.some(mod => foundName.includes(mod));
          if (!foundHasModifiers) {
            console.log(`[changeVariableColorAndRename] Found variable "${targetResult.variable.name}" does not match requested modifiers "${requestedModifiers.join(", ")}" - treating as not found`);
            targetResult.variable = null; // Treat as not found
            targetResult.suggestedAlternatives = [];
          }
        }
      }
    } else {
      console.log(`[changeVariableColorAndRename] inferColorIfMissing=true, skipping target variable lookup - will infer color from name`);
    }
    
    let targetColor = null;
    let targetBaseName = null;
    let targetShade = null;
    
    if (!targetResult.variable) {
      // Target doesn't exist
      if (inferColorIfMissing) {
        // User has confirmed - infer color from name and proceed
        console.log(`[changeVariableColorAndRename] Target "${targetColorVariableName}" not found, but inferColorIfMissing=true - inferring color from name`);
        
        // Parse target name to extract base name and shade
        const targetNameParts = targetColorVariableName.split(" / ");
        targetBaseName = targetNameParts.length > 1 ? targetNameParts[0] : targetColorVariableName;
        targetShade = targetNameParts.length > 1 ? parseInt(targetNameParts[1], 10) : null;
        
        // If no shade specified, default to 500
        if (targetShade === null || isNaN(targetShade)) {
          targetShade = 500;
        }
        
        // Infer base color from the target name (remove modifiers like "lighter", "darker" for base color)
        // For example, "Brand Lighter Blue" → base color is blue, then we'll apply the shade
        let baseColorName = targetBaseName;
        // Remove "Brand" prefix if present
        if (baseColorName.startsWith("Brand ")) {
          baseColorName = baseColorName.substring(6);
        }
        // Remove modifiers for base color inference (we'll apply shade separately)
        baseColorName = baseColorName.replace(/\b(lighter|darker|brighter|light|dark|bright)\b/gi, "").trim();
        
        // Get base color (without modifiers) - use a standard medium blue as base for "blue"
        // We want to generate a lighter blue for shade 300, so we need a medium blue as the 500 base
        let baseColor;
        if (baseColorName.toLowerCase().includes("blue")) {
          // Use a medium blue as the 500 base (#3B82F6 or #2563EB - a proper medium blue)
          // #3B82F6 is a good medium blue (rgb(59, 130, 246))
          baseColor = { r: 59 / 255, g: 130 / 255, b: 246 / 255 }; // #3B82F6 - medium blue (500)
        } else {
          // For other colors, use inferColorFromName but get the base (500) color
          baseColor = inferColorFromName(baseColorName);
          // If the inferred color has modifiers applied, we need to get the base
          // For now, use the inferred color as-is
        }
        console.log(`[changeVariableColorAndRename] Using base color (500 equivalent) from "${baseColorName}":`, baseColor);
        
        // Convert to RGB 0-255 for tonal shade generation
        const baseRgb = {
          r: baseColor.r <= 1 ? Math.round(baseColor.r * 255) : Math.round(baseColor.r),
          g: baseColor.g <= 1 ? Math.round(baseColor.g * 255) : Math.round(baseColor.g),
          b: baseColor.b <= 1 ? Math.round(baseColor.b * 255) : Math.round(baseColor.b)
        };
        console.log(`[changeVariableColorAndRename] Base RGB (0-255):`, baseRgb);
        
        // Generate the appropriate tonal shade (300 = lighter, 800 = darker, etc.)
        const shadeColor = generateTonalShade(baseRgb, targetShade);
        console.log(`[changeVariableColorAndRename] Generated shade ${targetShade} RGB (0-1):`, shadeColor);
        // generateTonalShade already returns RGB in 0-1 range, so use it directly
        targetColor = { 
          r: shadeColor.r, 
          g: shadeColor.g, 
          b: shadeColor.b, 
          a: 1 
        };
        console.log(`[changeVariableColorAndRename] Generated shade ${targetShade} color from base:`, targetColor);
        console.log(`[changeVariableColorAndRename] Will rename to: "${targetBaseName} / ${targetShade}"`);
        
        // Continue with the transformation using the inferred color
        // Skip the else block below since we have the color and name ready
      } else {
        // No confirmation yet - return error to prompt for confirmation
        let errorMsg = `Target color variable "${targetColorVariableName}" not found`;
        if (targetResult.suggestedAlternatives.length > 0) {
          errorMsg += `. Did you mean: ${targetResult.suggestedAlternatives.slice(0, 3).join(", ")}?`;
        } else {
          errorMsg += `. The target color variable does not exist. Please confirm if you want me to change the source color to match this target name.`;
        }
        console.error(`[changeVariableColorAndRename] ${errorMsg}`);
        return { 
          success: false, 
          error: errorMsg, 
          suggestedAlternatives: targetResult.suggestedAlternatives,
          needsTargetCreation: true,
          targetVariableName: targetColorVariableName
        };
      }
    } else {
      const targetVariable = targetResult.variable;
      console.log(`[changeVariableColorAndRename] Target variable type: ${targetVariable.resolvedType}`);
      if (targetVariable.resolvedType !== "COLOR") {
        console.error(`[changeVariableColorAndRename] Target variable "${targetVariable.name}" exists but is not a color variable (type: ${targetVariable.resolvedType})`);
        return { 
          success: false, 
          error: `Target variable "${targetVariable.name}" exists but is not a color variable (it's a ${targetVariable.resolvedType} variable). Please create the target color variable first using create_color_variable_collection, or specify a different target color variable.`,
          needsTargetCreation: true,
          targetVariableName: targetColorVariableName
        };
      }

      // Get target collection
      console.log(`[changeVariableColorAndRename] Getting target collection for variable "${targetVariable.name}" (collectionId: ${targetVariable.variableCollectionId})`);
      const targetCollection = targetVariable.variableCollectionId
        ? figma.variables.getVariableCollectionById(targetVariable.variableCollectionId)
        : null;

      console.log(`[changeVariableColorAndRename] Target collection:`, targetCollection ? `${targetCollection.name} (${targetCollection.modes.length} modes)` : "null");
      if (!targetCollection || targetCollection.modes.length === 0) {
        console.error(`[changeVariableColorAndRename] Target variable has no collection or modes`);
        return { success: false, error: "Target variable has no collection or modes" };
      }

      // Get target color from the first mode
      // Try to get value using getValueForMode if available, otherwise use valuesByMode
    const firstModeId = targetCollection.modes[0].modeId;
    console.log(`[changeVariableColorAndRename] Getting target color from mode ${firstModeId} (${targetCollection.modes[0].name})`);
    
    try {
      if (typeof targetVariable.getValueForMode === "function") {
        console.log(`[changeVariableColorAndRename] Using getValueForMode() method`);
        targetColor = targetVariable.getValueForMode(firstModeId);
        console.log(`[changeVariableColorAndRename] getValueForMode returned:`, targetColor);
      } else if (targetVariable.valuesByMode && targetVariable.valuesByMode[firstModeId]) {
        console.log(`[changeVariableColorAndRename] Using valuesByMode property`);
        targetColor = targetVariable.valuesByMode[firstModeId];
        console.log(`[changeVariableColorAndRename] valuesByMode returned:`, targetColor);
      } else {
        console.warn(`[changeVariableColorAndRename] Neither getValueForMode nor valuesByMode available. valuesByMode:`, targetVariable.valuesByMode);
      }
    } catch (error) {
      console.error(`[changeVariableColorAndRename] Error getting target color:`, error);
    }
    
    console.log(`[changeVariableColorAndRename] Target color extracted:`, targetColor);
    if (!targetColor || typeof targetColor !== "object" || !("r" in targetColor)) {
      console.error(`[changeVariableColorAndRename] Could not extract color from target variable "${targetVariable.name}". targetColor:`, targetColor, `valuesByMode:`, targetVariable.valuesByMode);
      return { success: false, error: `Could not extract color value from target variable "${targetVariable.name}"` };
    }
    
      // Parse target name for renaming
      const targetNameParts = targetVariable.name.split(" / ");
      targetBaseName = targetNameParts.length > 1 ? targetNameParts[0] : targetVariable.name;
      targetShade = targetNameParts.length > 1 ? parseInt(targetNameParts[1], 10) : null;
      
      // If name is just a number, check if collection name contains the base name
      if (targetShade === null && /^\d+$/.test(targetVariable.name.trim())) {
        targetShade = parseInt(targetVariable.name.trim(), 10);
        if (targetCollection && targetCollection.name) {
          targetBaseName = targetCollection.name;
        }
      }

      console.log(`[changeVariableColorAndRename] Found source: "${sourceVariable.name}", target: "${targetVariable.name}", color:`, targetColor);
      console.log(`[changeVariableColorAndRename] Source collection:`, sourceCollection ? sourceCollection.name : "none");
      console.log(`[changeVariableColorAndRename] Target collection:`, targetCollection ? targetCollection.name : "none");
    }
    
    if (!targetColor) {
      return { success: false, error: "Could not determine target color" };
    }
    
    console.log(`[changeVariableColorAndRename] Target base name: "${targetBaseName}", shade: ${targetShade}, inferColorIfMissing: ${inferColorIfMissing}`);

    // Check if source variable is part of a tonal collection (e.g., "Brand Orange / 500" or just "500" in a collection)
    const sourceNameParts = sourceVariable.name.split(" / ");
    let sourceBaseName = sourceNameParts.length > 1 ? sourceNameParts[0] : sourceVariable.name;
    let sourceShade = sourceNameParts.length > 1 ? parseInt(sourceNameParts[1], 10) : null;
    
    // If name is just a number (like "500"), check if collection name contains the base name
    if (sourceShade === null && /^\d+$/.test(sourceVariable.name.trim())) {
      sourceShade = parseInt(sourceVariable.name.trim(), 10);
      // Try to infer base name from collection name
      if (sourceCollection && sourceCollection.name) {
        sourceBaseName = sourceCollection.name;
      }
    }
    
    console.log(`[changeVariableColorAndRename] Parsed source - baseName: "${sourceBaseName}", shade: ${sourceShade}`);

    const updatedVariables = [];
    const renamedVariables = [];

    // If source is part of a tonal collection, update all related shades
    if (sourceShade !== null && !isNaN(sourceShade)) {
      // Find all variables in the same collection
      const allVariables = figma.variables.getLocalVariables();
      let collectionVariables = allVariables.filter(
        (v) => v.variableCollectionId === sourceVariable.variableCollectionId &&
               v.resolvedType === "COLOR"
      );
      
      // If variable name includes base name (e.g., "Brand Orange / 500"), filter by that pattern
      // Otherwise, if it's just a number (e.g., "500"), include all variables in the collection
      if (sourceVariable.name.includes(" / ")) {
        collectionVariables = collectionVariables.filter(
          (v) => v.name.startsWith(`${sourceBaseName} / `)
        );
      }
      // If it's just a number, we already have all variables in the collection
      
      console.log(`[changeVariableColorAndRename] Found ${collectionVariables.length} related variables in collection`);

      // For each related variable, find the corresponding target shade
      for (const relatedVar of collectionVariables) {
        const relatedNameParts = relatedVar.name.split(" / ");
        let relatedShade = relatedNameParts.length > 1 ? parseInt(relatedNameParts[1], 10) : null;
        
        // If name is just a number, use that as the shade
        if (relatedShade === null || isNaN(relatedShade)) {
          if (/^\d+$/.test(relatedVar.name.trim())) {
            relatedShade = parseInt(relatedVar.name.trim(), 10);
          } else {
            continue; // Skip if we can't determine the shade
          }
        }
        
        console.log(`[changeVariableColorAndRename] Processing related variable "${relatedVar.name}" with shade ${relatedShade}`);

        // Determine the color to use for this shade
        let shadeTargetColor = null;
        
        if (targetResult.variable) {
          // Target exists - try to find the corresponding shade variable
          const targetCollection = targetResult.variable.variableCollectionId
            ? figma.variables.getVariableCollectionById(targetResult.variable.variableCollectionId)
            : null;
          
          if (targetCollection) {
            const firstModeId = targetCollection.modes[0].modeId;
            let targetShadeVar = allVariables.find(
              (v) => v.variableCollectionId === targetResult.variable.variableCollectionId &&
                     v.resolvedType === "COLOR" &&
                     v.name === `${targetBaseName} / ${relatedShade}`
            );
            
            // If not found, try finding by shade number in the target collection
            if (!targetShadeVar) {
              targetShadeVar = allVariables.find(
                (v) => v.variableCollectionId === targetResult.variable.variableCollectionId &&
                       v.resolvedType === "COLOR" &&
                       v.name === String(relatedShade)
              );
            }

            if (targetShadeVar) {
              try {
                if (typeof targetShadeVar.getValueForMode === "function") {
                  shadeTargetColor = targetShadeVar.getValueForMode(firstModeId);
                } else if (targetShadeVar.valuesByMode && targetShadeVar.valuesByMode[firstModeId]) {
                  shadeTargetColor = targetShadeVar.valuesByMode[firstModeId];
                }
              } catch (error) {
                console.warn(`[changeVariableColorAndRename] Error getting shade color: ${error.message}`);
              }
            }
          }
        }
        
        // If we don't have a target shade color, generate it from the base target color
        if (!shadeTargetColor || typeof shadeTargetColor !== "object" || !("r" in shadeTargetColor)) {
          // Generate tonal shade from the base target color
          // Convert targetColor to RGB 0-255 range if needed
          const baseRgb = {
            r: targetColor.r <= 1 ? targetColor.r * 255 : targetColor.r,
            g: targetColor.g <= 1 ? targetColor.g * 255 : targetColor.g,
            b: targetColor.b <= 1 ? targetColor.b * 255 : targetColor.b
          };
          shadeTargetColor = generateTonalShade(baseRgb, relatedShade);
          // Convert back to 0-1 range for Figma
          if (shadeTargetColor.r > 1 || shadeTargetColor.g > 1 || shadeTargetColor.b > 1) {
            shadeTargetColor = {
              r: shadeTargetColor.r / 255,
              g: shadeTargetColor.g / 255,
              b: shadeTargetColor.b / 255,
              a: 1
            };
          }
          console.log(`[changeVariableColorAndRename] Generated shade ${relatedShade} color from base:`, shadeTargetColor);
        }

        // Update color
        sourceCollection.modes.forEach((mode) => {
          relatedVar.setValueForMode(mode.modeId, shadeTargetColor);
        });

        // Rename to match target pattern
        const oldName = relatedVar.name;
        // Use targetBaseName if available, otherwise keep the base name from the source
        const baseNameForRename = targetBaseName || sourceBaseName;
        const newName = `${baseNameForRename} / ${relatedShade}`;
        console.log(`[changeVariableColorAndRename] Renaming related variable "${oldName}" to "${newName}" (targetBaseName: "${targetBaseName}", sourceBaseName: "${sourceBaseName}")`);
        if (oldName !== newName) {
          try {
            relatedVar.name = newName;
            renamedVariables.push({ oldName, newName, shade: relatedShade });
            console.log(`[changeVariableColorAndRename] Successfully renamed to "${newName}"`);
          } catch (error) {
            console.error(`[changeVariableColorAndRename] Error renaming related variable:`, error);
            // Continue even if rename fails
          }
        }

        updatedVariables.push({
          id: relatedVar.id,
          name: newName,
          shade: relatedShade,
        });
      }
      
      // DO NOT rename the collection automatically - only rename variables, not collections
      // Collections should only be renamed if explicitly requested by the user
      console.log(`[changeVariableColorAndRename] Keeping collection name as "${sourceCollection.name}" (not renaming to "${targetBaseName}")`);
    } else {
      // Single variable update (not part of tonal collection)
      console.log(`[changeVariableColorAndRename] Updating single variable "${sourceVariable.name}" with color:`, targetColor);
      
      try {
        sourceCollection.modes.forEach((mode) => {
          console.log(`[changeVariableColorAndRename] Setting value for mode ${mode.modeId} (${mode.name})`);
          sourceVariable.setValueForMode(mode.modeId, targetColor);
          
          // Verify the value was set
          const verifyValue = sourceVariable.getValueForMode ? sourceVariable.getValueForMode(mode.modeId) : sourceVariable.valuesByMode[mode.modeId];
          console.log(`[changeVariableColorAndRename] Verified value for mode ${mode.modeId}:`, verifyValue);
        });
      } catch (error) {
        console.error(`[changeVariableColorAndRename] Error setting value:`, error);
        return { success: false, error: `Failed to update variable color: ${error.message}` };
      }

      // Rename to match target pattern
      // If target has a shade number, include it in the new name (e.g., "Brand Lighter Blue / 300")
      const oldName = sourceVariable.name;
      // Use targetBaseName if available, otherwise keep the source base name
      const baseNameForRename = targetBaseName || sourceBaseName;
      let newName = baseNameForRename;
      if (targetShade !== null && !isNaN(targetShade)) {
        newName = `${baseNameForRename} / ${targetShade}`;
      }
      console.log(`[changeVariableColorAndRename] Renaming "${oldName}" to "${newName}" (targetBaseName: "${targetBaseName}", targetShade: ${targetShade}, sourceBaseName: "${sourceBaseName}")`);
      
      if (oldName !== newName) {
        try {
          sourceVariable.name = newName;
          renamedVariables.push({ oldName, newName });
          console.log(`[changeVariableColorAndRename] Successfully renamed to "${newName}"`);
        } catch (error) {
          console.error(`[changeVariableColorAndRename] Error renaming:`, error);
          // Continue even if rename fails
        }
      } else {
        console.log(`[changeVariableColorAndRename] Name unchanged: "${oldName}"`);
      }

      updatedVariables.push({
        id: sourceVariable.id,
        name: sourceVariable.name, // Use actual name after rename attempt
      });
      
      // DO NOT rename the collection automatically - only rename variables, not collections
      // Collections should only be renamed if explicitly requested by the user
      console.log(`[changeVariableColorAndRename] Keeping collection name as "${sourceCollection.name}" (not renaming to "${targetBaseName}")`);
    }

    const updatedCount = updatedVariables.length;
    const renamedCount = renamedVariables.length;

    console.log(`[changeVariableColorAndRename] Successfully completed. Updated ${updatedCount} variable(s), renamed ${renamedCount} variable(s)`);
    
    return {
      success: true,
      message: `Updated ${updatedCount} variable(s)${renamedCount > 0 ? ` and renamed ${renamedCount} variable(s)` : ""}`,
      updatedVariables,
      renamedVariables,
    };
  } catch (error) {
    console.error(`[changeVariableColorAndRename] Error:`, error);
    return { success: false, error: error.message };
  }
}


// Spacing setup (Utopia-based)
// Base tokens with per-mode (Min/Max) values
const SPACE_SCALE_RANGES = [
  { name: '3xs', min: 5,   max: 5 },
  { name: '2xs', min: 9,   max: 10 },
  { name: 'xs',  min: 14,  max: 15 },
  { name: 's',   min: 18,  max: 20 },
  { name: 'm',   min: 27,  max: 30 },
  { name: 'l',   min: 36,  max: 40 },
  { name: 'xl',  min: 54,  max: 60 },
  { name: '2xl', min: 72,  max: 80 },
  { name: '3xl', min: 108, max: 120 },
];

// One-up pairs (min..max)
const SPACE_ONE_UP_PAIRS = [
  { name: '3xs-2xs', min: 5,   max: 10 },
  { name: '2xs-xs',  min: 9,   max: 15 },
  { name: 'xs-s',    min: 14,  max: 20 },
  { name: 's-m',     min: 18,  max: 30 },
  { name: 'm-l',     min: 27,  max: 40 },
  { name: 'l-xl',    min: 36,  max: 60 },
  { name: 'xl-2xl',  min: 54,  max: 80 },
  { name: '2xl-3xl', min: 72,  max: 120 },
];

function ensureCollection(name) {
  const existing = figma.variables.getLocalVariableCollections()
    .find(c => c.name === name);
  return existing || figma.variables.createVariableCollection(name);
}

function ensureMode(collection, modeName) {
  const existing = collection.modes.find(m => m.name === modeName);
  if (existing) return existing.modeId;
  collection.addMode(modeName);
  return collection.modes.find(m => m.name === modeName).modeId;
}

function ensureFloatVariable(fullName, collection) {
  const existing = figma.variables.getLocalVariables()
    .find(v => v.name === fullName);
  return existing || figma.variables.createVariable(fullName, collection, 'FLOAT');
}

// Find/create only within the given collection.
// If a variable with a candidate old name exists in the SAME collection, rename it to the new flat name.
function getOrCreateFloatVariableInCollection(newFlatName, collection, candidateOldNames = []) {
  const locals = figma.variables.getLocalVariables().filter(v => v.variableCollectionId === collection.id);
  let variable = locals.find(v => v.name === newFlatName) || null;
  if (!variable && candidateOldNames && candidateOldNames.length > 0) {
    variable = locals.find(v => candidateOldNames.includes(v.name)) || null;
  }
  if (variable) {
    if (variable.name !== newFlatName) {
      variable.name = newFlatName;
    }
    return variable;
  }
  return figma.variables.createVariable(newFlatName, collection, 'FLOAT');
}

function pruneExtraModes(collection, allowedNames) {
  const allowed = new Set(allowedNames);
  // Remove any modes not in the allowed list (e.g., default "Mode 1" or legacy "base")
  // Ensure at least one allowed mode exists before pruning
  const hasAllowed = collection.modes.some(m => allowed.has(m.name));
  if (!hasAllowed) return;
  collection.modes.forEach(m => {
    if (!allowed.has(m.name) && typeof collection.removeMode === 'function') {
      collection.removeMode(m.modeId);
    }
  });
}

// Remove any previously created range variables like
// space-3xs-2xs-min / space-3xs-2xs-max within the given collection
function removeRangeVariables(collection) {
  const locals = figma.variables.getLocalVariables();
  const inCollection = locals.filter(v => v.variableCollectionId === collection.id);
  inCollection.forEach(v => {
    // Matches names with at least three parts after splitting by '-':
    // e.g., space, 3xs, 2xs, min => length >= 4
    if (typeof v.name === 'string' && v.name.startsWith('space-')) {
      const parts = v.name.split('-');
      if (parts.length >= 4 && (parts[parts.length - 1] === 'min' || parts[parts.length - 1] === 'max')) {
        if (typeof v.remove === 'function') {
          v.remove();
        }
      }
    }
  });
}

// Map size label -> { min, max }
function getSizeRangeByLabel(label) {
  const key = String(label).toLowerCase();
  const entry = SPACE_SCALE_RANGES.find(e => e.name.toLowerCase() === key);
  if (entry) return { min: entry.min, max: entry.max };

  // Extrapolate for sizes beyond our base, e.g., 4xl, 5xl, 6xl
  const match = key.match(/^(\d+)xl$/);
  if (match) {
    const n = parseInt(match[1], 10);
    if (Number.isFinite(n) && n > 3) {
      const prev = SPACE_SCALE_RANGES.find(e => e.name.toLowerCase() === '3xl');
      const prev2 = SPACE_SCALE_RANGES.find(e => e.name.toLowerCase() === '2xl');
      if (prev && prev2) {
        const ratioMin = prev.min / prev2.min;
        const ratioMax = prev.max / prev2.max;
        const steps = n - 3;
        const minVal = prev.min * Math.pow(ratioMin, steps);
        const maxVal = prev.max * Math.pow(ratioMax, steps);
        return { min: minVal, max: maxVal };
      }
    }
  }
  return null;
}

// Parse custom pairs from a Utopia Space Calculator URL's `s` parameter
// Example URL (shortened): https://utopia.fyi/space/calculator/?...&s=... , ... , s-l|5xl-6xl&...
function parseCustomPairsFromUtopiaUrl(input) {
  // Accept either a full URL string or a raw s-param value
  let sParam = '';
  const str = (input || '').toString().trim();
  // Try URL parsing first
  try {
    const url = new URL(str);
    sParam = url.searchParams.get('s') || '';
  } catch (_) {
    // Not a valid URL; try to extract s=... manually
    const m = str.match(/[?&]s=([^&#]+)/i);
    if (m && m[1]) {
      sParam = m[1];
    } else {
      // Treat the entire input as the s-param content
      sParam = str;
    }
  }
  if (!sParam) return [];
  try { sParam = decodeURIComponent(sParam); } catch (_) {}
  // Split by comma, then inspect each chunk for pair tokens with '-'
  const chunks = sParam.split(',');
  const pairs = [];
  for (const chunk of chunks) {
    if (!chunk) continue;
    const tokens = chunk.split('|');
    for (const token of tokens) {
      const normalized = token.replace(/[\u2013\u2014]/g, '-').trim();
      if (normalized.includes('-')) {
        const [rawA, rawB] = normalized.split('-');
        const a = (rawA || '').trim();
        const b = (rawB || '').trim();
        const aRange = getSizeRangeByLabel(a);
        const bRange = getSizeRangeByLabel(b);
        if (aRange && bRange) {
          pairs.push({ name: `${a}-${b}`, min: aRange.min, max: bRange.max });
        }
      }
    }
  }
  // Fallback: regex scan the whole input if nothing found via tokenization
  if (pairs.length === 0) {
    const text = str.replace(/[\u2013\u2014]/g, '-');
    const re = /\b(3xs|2xs|xs|s|m|l|xl|2xl|3xl|[0-9]+xl)\s*-\s*(3xs|2xs|xs|s|m|l|xl|2xl|3xl|[0-9]+xl)\b/gi;
    let match;
    while ((match = re.exec(text)) !== null) {
      const a = match[1];
      const b = match[2];
      const aRange = getSizeRangeByLabel(a);
      const bRange = getSizeRangeByLabel(b);
      if (aRange && bRange) {
        pairs.push({ name: `${a}-${b}`, min: aRange.min, max: bRange.max });
      }
    }
  }
  return pairs;
}

// Create/update type scale variables from Utopia Type CSS
async function upsertTypeVariablesCommand(params) {
  const cssText =
    params && typeof params.utopiaCss === 'string' ? params.utopiaCss.trim() : '';
  if (!cssText) {
    return { success: false, error: 'No Utopia type CSS provided (utopiaCss).' };
  }

  const baseEntries = parseTypeTokensFromUtopiaCss(cssText);
  if (!baseEntries.length) {
    return {
      success: false,
      error: 'No --step-* clamp tokens found in provided CSS.',
    };
  }

  const collection = ensureCollection('Type');
  // Ensure Min/Max modes for viewport min/max
  let minModeId = ensureMode(collection, 'Min');
  let maxModeId = ensureMode(collection, 'Max');
  pruneExtraModes(collection, ['Min', 'Max']);
  const minMode = collection.modes.find((m) => m.name === 'Min');
  const maxMode = collection.modes.find((m) => m.name === 'Max');
  if (minMode && maxMode) {
    minModeId = minMode.modeId;
    maxModeId = maxMode.modeId;
  }

  let updatedCount = 0;
  for (const entry of baseEntries) {
    const safeName = entry.name.toLowerCase();
    const varName = `type-${safeName}`; // e.g. type-step-0
    const v = getOrCreateFloatVariableInCollection(varName, collection, [
      varName,
      safeName,
    ]);
    if (typeof entry.min === 'number') v.setValueForMode(minModeId, entry.min);
    if (typeof entry.max === 'number') v.setValueForMode(maxModeId, entry.max);
    updatedCount++;
  }

  // Success notification removed - variables updated silently
  return {
    success: true,
    updated: updatedCount,
    message: `Updated ${updatedCount} type variables in "Type" collection from Utopia CSS.`,
  };
}

// Parse Utopia URL parameters to compute exact Min/Max for all sizes
// c= parameter: minViewport, minFontSize, minScale, maxViewport, maxFontSize, maxScale, ...
// s= parameter: negativeMultipliers|..., positiveMultipliers|..., customPairs
// Returns { base: [{name,min,max}], pairs: [{name,min,max}] } with values in px
function parseTokensFromUtopiaUrl(utopiaUrl) {
  const result = { base: [], pairs: [] };
  if (!utopiaUrl || typeof utopiaUrl !== 'string') return result;
  
  try {
    const url = new URL(utopiaUrl);
    const cParam = url.searchParams.get('c');
    const sParam = url.searchParams.get('s');
    
    if (!cParam || !sParam) return result;
    
    // Parse c= parameter: minViewport, minFontSize, minScale, maxViewport, maxFontSize, maxScale, ...
    const cValues = cParam.split(',').map(v => parseFloat(v)).filter(v => !isNaN(v));
    if (cValues.length < 6) return result;
    
    const minViewport = cValues[0]; // 375
    const minFontSize = cValues[1]; // 16
    const minScale = cValues[2]; // 1.2
    const maxViewport = cValues[3]; // 3008
    const maxFontSize = cValues[4]; // 20
    const maxScale = cValues[5]; // 1.25
    
    // Decode s= parameter
    let sDecoded = decodeURIComponent(sParam);
    
    // Split s= into parts: negative multipliers, positive multipliers, custom pairs
    const sParts = sDecoded.split(',');
    if (sParts.length < 2) return result;
    
    // Parse negative multipliers (for xs sizes, in reverse order: 5xs, 4xs, 3xs, 2xs, xs)
    const negMultipliers = (sParts[0] || '').split('|').map(m => parseFloat(m.trim())).filter(m => !isNaN(m));
    // Parse positive multipliers (for sizes from m onwards: m, l, xl, 2xl, 3xl, 4xl, 5xl, 6xl, 7xl)
    const posMultipliers = (sParts[1] || '').split('|').map(m => parseFloat(m.trim())).filter(m => !isNaN(m));
    
    // Build size labels and multipliers
    // Negative sizes: 5xs, 4xs, 3xs, 2xs, xs (in that order from multipliers)
    const negLabels = ['5xs', '4xs', '3xs', '2xs', 'xs'];
    // 's' is always multiplier 1.0
    // Positive sizes: m, l, xl, 2xl, 3xl, 4xl, 5xl, 6xl, 7xl
    const posLabels = ['m', 'l', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl', '7xl'];
    
    // Compute Min/Max for each size
    // Min = minFontSize * minScale * multiplier
    // Max = maxFontSize * maxScale * multiplier
    const computeValue = (multiplier, isMin) => {
      const baseFont = isMin ? minFontSize : maxFontSize;
      const scale = isMin ? minScale : maxScale;
      return Math.round(baseFont * scale * multiplier * 100) / 100;
    };
    
    // Build base tokens
    // Negative sizes (reverse order to match multipliers)
    for (let i = 0; i < negMultipliers.length && i < negLabels.length; i++) {
      const label = negLabels[i];
      const mult = negMultipliers[i];
      result.base.push({
        name: label,
        min: computeValue(mult, true),
        max: computeValue(mult, false)
      });
    }
    
    // 's' size (multiplier 1.0)
    result.base.push({
      name: 's',
      min: computeValue(1.0, true),
      max: computeValue(1.0, false)
    });
    
    // Positive sizes
    for (let i = 0; i < posMultipliers.length && i < posLabels.length; i++) {
      const label = posLabels[i];
      const mult = posMultipliers[i];
      result.base.push({
        name: label,
        min: computeValue(mult, true),
        max: computeValue(mult, false)
      });
    }
    
    // Parse custom pairs (from remaining parts after index 1)
    if (sParts.length > 2) {
      for (let i = 2; i < sParts.length; i++) {
        const pairStr = sParts[i].replace(/[\u2013\u2014]/g, '-').trim();
        if (pairStr.includes('-')) {
          const [a, b] = pairStr.split('-').map(s => s.trim());
          // Find the computed values for these sizes
          const aEntry = result.base.find(e => e.name.toLowerCase() === a.toLowerCase());
          const bEntry = result.base.find(e => e.name.toLowerCase() === b.toLowerCase());
          if (aEntry && bEntry) {
            result.pairs.push({
              name: `${a}-${b}`,
              min: aEntry.min,
              max: bEntry.max
            });
          }
        }
      }
    }
    
  } catch (e) {
    // If URL parsing fails, return empty result
  }
  
  return result;
}

// Parse Utopia CSS clamp tokens for exact Min/Max values.
// Supports lines like: --space-s: clamp(1.125rem, ..., 1.25rem);
// Returns { base: [{name,min,max}], pairs: [{name,min,max}] } with values in px (rem * 16)
// Only includes variables under "/* Custom pairs */", excludes "/* One-up pairs */"
function parseTokensFromUtopiaCss(cssText) {
  const result = { base: [], pairs: [] };
  if (!cssText || typeof cssText !== 'string') return result;
  const remToPx = (val) => Math.round(parseFloat(val) * 16 * 1000) / 1000;
  
  // Split CSS by comments to identify sections
  const sections = cssText.split(/(\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)/);
  let inCustomPairsSection = false;
  
  for (let i = 0; i < sections.length; i++) {
    const section = sections[i];
    
    // Check if this is a comment marking a section
    if (section.includes('/* Custom pairs */') || section.includes('/* Custom pair */')) {
      inCustomPairsSection = true;
      continue;
    }
    if (section.includes('/* One-up pairs */') || section.includes('/* One-up pair */')) {
      inCustomPairsSection = false;
      continue;
    }
    
    // Skip comment sections
    if (section.trim().startsWith('/*')) continue;
    
    // Parse CSS variables in this section
    const clampRe = /--space-([a-z0-9-]+)\s*:\s*clamp\(\s*([0-9]*\.?[0-9]+)rem\s*,[^,]*,\s*([0-9]*\.?[0-9]+)rem\s*\)\s*;/gi;
    let m;
    while ((m = clampRe.exec(section)) !== null) {
      const rawName = m[1];
      const minRem = m[2];
      const maxRem = m[3];
      const entry = { name: rawName, min: remToPx(minRem), max: remToPx(maxRem) };
      
      if (rawName.includes('-')) {
        // Only treat as custom pair if we're in the Custom pairs section
        if (inCustomPairsSection) {
          result.pairs.push(entry);
        }
        // Otherwise ignore (it's a one-up pair we don't want)
      } else {
        // Base token (always include)
        result.base.push(entry);
      }
    }
  }
  
  return result;
}

// Parse Utopia Type CSS (steps) from a :root block with --step-* clamp tokens
function parseTypeTokensFromUtopiaCss(cssText) {
  const entries = [];
  if (!cssText || typeof cssText !== 'string') return entries;
  const remToPx = (val) => Math.round(parseFloat(val) * 16 * 1000) / 1000;

  const clampRe = /--step-([0-9]+)\s*:\s*clamp\(\s*([0-9]*\.?[0-9]+)rem\s*,[^,]*,\s*([0-9]*\.?[0-9]+)rem\s*\)\s*;/gi;
  let m;
  while ((m = clampRe.exec(cssText)) !== null) {
    const stepIndex = m[1];
    const minRem = m[2];
    const maxRem = m[3];
    entries.push({
      name: `step-${stepIndex}`,
      min: remToPx(minRem),
      max: remToPx(maxRem),
    });
  }
  return entries;
}

// Fetch Utopia page and scrape CSS code block
async function fetchUtopiaCss(utopiaUrl) {
  try {
    const res = await fetch(utopiaUrl, { method: 'GET' });
    if (!res || !res.ok) {
      figma.notify(`Failed to fetch Utopia page: ${res ? res.status : 'no response'}`);
      return '';
    }
    const html = await res.text();
    
    // Try multiple patterns to find the CSS block
    // Pattern 1: Inside <code> or <pre> tags
    let cssMatch = html.match(/<code[^>]*>[\s\S]*?:root\s*\{[\s\S]*?\}[\s\S]*?<\/code>/i);
    if (cssMatch) {
      const codeContent = cssMatch[0];
      const rootMatch = codeContent.match(/:root\s*\{[\s\S]*?\}/);
      if (rootMatch) {
        // Informational notification removed
        return rootMatch[0];
      }
    }
    
    // Pattern 2: Inside markdown code blocks (```css or ```)
    cssMatch = html.match(/```(?:css)?[\s\S]*?:root\s*\{[\s\S]*?\}[\s\S]*?```/);
    if (cssMatch) {
      const block = cssMatch[0];
      const rootMatch = block.match(/:root\s*\{[\s\S]*?\}/);
      if (rootMatch) {
        // Informational notification removed
        return rootMatch[0];
      }
    }
    
    // Pattern 3: Direct :root { ... } anywhere in HTML
    cssMatch = html.match(/:root\s*\{[^}]*--space-[^}]+\}/);
    if (cssMatch) {
      // Try to get a larger block that includes all --space- variables
      const startIdx = html.indexOf(':root');
      if (startIdx !== -1) {
        // Find the closing brace that matches the :root opening
        let braceCount = 0;
        let inString = false;
        let quoteChar = '';
        for (let i = startIdx + 5; i < html.length; i++) {
          const char = html[i];
          if (!inString && (char === '"' || char === "'")) {
            inString = true;
            quoteChar = char;
          } else if (inString && char === quoteChar) {
            inString = false;
          } else if (!inString) {
            if (char === '{') braceCount++;
            else if (char === '}') {
              braceCount--;
              if (braceCount === 0) {
                const cssBlock = html.substring(startIdx, i + 1);
                // Informational notification removed
                return cssBlock;
              }
            }
          }
        }
      }
      figma.notify(`Found CSS pattern but couldn't extract full block`);
      return cssMatch[0];
    }
    
    figma.notify('CSS block not found in fetched page');
    return '';
  } catch (e) {
    figma.notify(`Error fetching CSS: ${e.message || 'unknown'}`);
    return '';
  }
}

async function upsertSpacingVariablesCommand(params) {
  const collection = ensureCollection('Space');
  // Ensure Min/Max modes (horizontal axis as screen sizes)
  let minModeId = ensureMode(collection, 'Min');
  let maxModeId = ensureMode(collection, 'Max');
  // Remove any extra modes like "Mode 1" or old "base"
  pruneExtraModes(collection, ['Min', 'Max']);
  // Re-fetch mode IDs after pruning to be safe
  const minMode = collection.modes.find(m => m.name === 'Min');
  const maxMode = collection.modes.find(m => m.name === 'Max');
  if (!minMode || !maxMode) {
    // If somehow missing, recreate and re-read
    minModeId = ensureMode(collection, 'Min');
    maxModeId = ensureMode(collection, 'Max');
  } else {
    minModeId = minMode.modeId;
    maxModeId = maxMode.modeId;
  }
  // Remove any existing range variables to keep only base tokens
  removeRangeVariables(collection);

  // Priority: 1) Parse from CSS (exactly what Utopia shows), 2) Parse from URL params, 3) Fallback to defaults
  let baseEntries = [];
  let cssPairs = [];

  // Try CSS parsing first (UI may have provided utopiaCss; if not, try fetching)
  let cssText = '';
  if (params && typeof params.utopiaCss === 'string' && params.utopiaCss.trim()) {
    cssText = params.utopiaCss.trim();
    // Informational notification removed
  }
  if (!cssText && params && typeof params.utopiaUrl === 'string' && params.utopiaUrl.trim()) {
    cssText = await fetchUtopiaCss(params.utopiaUrl.trim());
  }
  if (cssText) {
    const parsedCss = parseTokensFromUtopiaCss(cssText);
    // Informational notification removed
    if (parsedCss.base.length > 0) {
      baseEntries = parsedCss.base;
      cssPairs = parsedCss.pairs;
    }
  }

  // Fallback: Try URL parameter parsing if CSS wasn't available
  if (baseEntries.length === 0 && params && typeof params.utopiaUrl === 'string' && params.utopiaUrl.trim()) {
    const parsedUrl = parseTokensFromUtopiaUrl(params.utopiaUrl.trim());
    // Informational notification removed
    if (parsedUrl.base.length > 0) {
      baseEntries = parsedUrl.base;
      cssPairs = parsedUrl.pairs;
    }
  }

  // Final fallback: use default ranges
  if (baseEntries.length === 0) {
    // Informational notification removed
    baseEntries = SPACE_SCALE_RANGES.map(e => ({ name: e.name, min: e.min, max: e.max }));
  }

  for (const entry of baseEntries) {
    const nameSafe = entry.name.toLowerCase();
    const newName = `space-${nameSafe}`;
    const oldNames = [`space/${nameSafe}`];
    const v = getOrCreateFloatVariableInCollection(newName, collection, oldNames);
    if (typeof entry.min === 'number') v.setValueForMode(minModeId, entry.min);
    if (typeof entry.max === 'number') v.setValueForMode(maxModeId, entry.max);
  }

  // If custom pairs reference sizes beyond our base scale (e.g., 4xl..7xl),
  // create base tokens for those sizes as well using extrapolated values
  const referencedExtraSizes = new Set();
  if (params && (Array.isArray(params.customPairs) || typeof params.utopiaUrl === 'string')) {
    let pairsTmp = [];
    if (Array.isArray(params.customPairs)) pairsTmp = params.customPairs;
    if (typeof params.utopiaUrl === 'string' && params.utopiaUrl.trim()) {
      const parsed = parseCustomPairsFromUtopiaUrl(params.utopiaUrl.trim());
      if (parsed.length) pairsTmp = pairsTmp.concat(parsed);
    }
    for (const p of pairsTmp) {
      if (!p || !p.name) continue;
      const [a, b] = p.name.split('-').map(s => (s || '').trim());
      [a, b].forEach(label => {
        if (/^\d+xl$/i.test(label) && !SPACE_SCALE_RANGES.find(e => e.name.toLowerCase() === label.toLowerCase())) {
          referencedExtraSizes.add(label.toLowerCase());
        }
      });
    }
  }

  if (referencedExtraSizes.size > 0) {
    for (const sizeLabel of referencedExtraSizes) {
      const range = getSizeRangeByLabel(sizeLabel);
      if (!range) continue;
      const varName = `space-${sizeLabel}`;
      const v = getOrCreateFloatVariableInCollection(varName, collection, [varName]);
      v.setValueForMode(minModeId, range.min);
      v.setValueForMode(maxModeId, range.max);
    }
  }

  let updatedBaseCount = baseEntries.length;
  // Custom pairs are already parsed from URL params (cssPairs) or CSS, merge with any manually provided ones
  let customPairs = cssPairs.slice();
  if (params && Array.isArray(params.customPairs)) {
    customPairs = customPairs.concat(params.customPairs);
  }
  if (customPairs.length > 0) {
    // Place custom pairs inside the main Space collection as a subsection
    // using slash naming (e.g., "Custom pairs/s-4xl")
    const pairsSectionPrefix = 'Custom pairs/';
    let createdCustomCount = 0;
    const createdNames = [];

    for (const pair of customPairs) {
      if (!pair || !pair.name) continue;
      const subsectionName = `${pairsSectionPrefix}${pair.name}`; // e.g., Custom pairs/s-4xl
      const variable = getOrCreateFloatVariableInCollection(subsectionName, collection, [pair.name, `space-${pair.name}`, `space/${pair.name}`]);
      if (typeof pair.min === 'number') variable.setValueForMode(minModeId, pair.min);
      if (typeof pair.max === 'number') variable.setValueForMode(maxModeId, pair.max);
      createdCustomCount++;
      createdNames.push(subsectionName);
    }

    // Clean up any legacy variables in the old "Space - Custom pairs" collection
    try {
      const oldPairsCollection = figma.variables.getLocalVariableCollections().find(c => c.name === 'Space - Custom pairs');
      if (oldPairsCollection) {
        const locals = figma.variables.getLocalVariables().filter(v => v.variableCollectionId === oldPairsCollection.id);
        locals.forEach(v => { if (typeof v.remove === 'function') v.remove(); });
      }
    } catch (_) {}
    try {
      figma.ui.postMessage({ type: 'custom-space-pairs', pairs: customPairs });
    } catch (e) { /* ignore */ }
    // Success notification removed
    try {
      figma.ui.postMessage({ type: 'custom-space-pairs-created', names: createdNames });
    } catch (e) { /* ignore */ }
  } else {
    // Success notification removed
  }

  // Also drop a text node with the CSS handoff if we have parsed tokens
  try {
    if (baseEntries.length > 0 && cssText && cssText.includes(':root')) {
      // Use original CSS but remove One-up pairs section
      let cssHandoff = cssText;
      
      // Remove One-up pairs section (everything from "/* One-up pairs */" to "/* Custom pairs */" or end)
      cssHandoff = cssHandoff.replace(
        /\/\* One-up pairs \*\/[\s\S]*?(?=\/\* Custom pairs \*\/|\n\s*\}\s*$)/m,
        ''
      );
      
      // Ensure it ends with closing brace
      if (!cssHandoff.trim().endsWith('}')) {
        cssHandoff = cssHandoff.trim() + '\n}';
      }

      // Add line breaks after semicolons for readability (do not break before closing brace)
      cssHandoff = cssHandoff
        // newline after each declaration
        .replace(/;\s*(?=\n?\s*--|\n?\s*\}|$)/g, ';\n')
        // ensure a newline before opening comment tokens
        .replace(/\s*(?=\/\*)/g, (m) => (m.includes('\n') ? m : '\n'))
        // ensure a newline after closing comment tokens
        .replace(/\*\/\s*/g, '*/\n')
        // collapse any excessive blank lines
        .replace(/\n{3,}/g, '\n\n');
      
      // Load a font and assign it before setting characters
      try {
        await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      } catch (_) {
        try {
          await figma.loadFontAsync({ family: 'Roboto Mono', style: 'Regular' });
        } catch (e) {
          await figma.loadFontAsync({ family: 'Roboto', style: 'Regular' });
        }
      }

      const textNode = figma.createText();
      // Prefer Inter Regular if available, otherwise fallback to a loaded mono/roboto
      try {
        textNode.fontName = { family: 'Inter', style: 'Regular' };
      } catch (_) {
        try {
          textNode.fontName = { family: 'Roboto Mono', style: 'Regular' };
        } catch (e) {
          textNode.fontName = { family: 'Roboto', style: 'Regular' };
        }
      }
      textNode.name = 'Utopia CSS';
      textNode.characters = cssHandoff;
      textNode.fontSize = 12;
      textNode.x = 24;
      textNode.y = 24;
      textNode.resize(600, 200); // Make it wide enough
      figma.currentPage.appendChild(textNode);
      // Success notification removed
    }
  } catch (e) {
    figma.notify(`Note: Could not create CSS text node: ${e.message || 'unknown error'}`);
  }
  return { success: true };
}

// Scrape first N product image URLs from an egecarpets listing page
async function mapEgeProductImages(params) {
  const pageUrl = params && params.pageUrl ? String(params.pageUrl) : "";
  const count = params && typeof params.count === "number" ? params.count : 10;
  if (!pageUrl) {
    throw new Error("Missing pageUrl");
  }

  // Progress: start
  postProgress({ status: "started", progress: 0, message: "Fetching egecarpets page…" });

  let html = "";
  try {
    const resp = await fetch(pageUrl, { method: "GET" });
    html = await resp.text();
  } catch (e) {
    throw new Error("Failed to fetch egecarpets page");
  }

  // Naive image extraction: prefer Contentful and standard image tags
  const urls = [];
  const seen = new Set();
  const imgRegex = /<img[^>]+src=["']([^"'>]+)["'][^>]*>/gi;
  let m;
  while ((m = imgRegex.exec(html)) && urls.length < count * 2) {
    const src = m[1];
    if (!src) continue;
    const absolute = src.startsWith("http") ? src : new URL(src, pageUrl).toString();
    const isCandidate = /ctfassets|prismic|cdn|\/media\//i.test(absolute) || /(jpg|jpeg|png|webp)(\?|$)/i.test(absolute);
    if (isCandidate && !seen.has(absolute)) {
      seen.add(absolute);
      urls.push(absolute);
    }
  }

  // Take first N unique urls
  const imageUrls = urls.slice(0, count);

  if (imageUrls.length === 0) {
    throw new Error("No images found on the page");
  }

  postProgress({ status: "in_progress", progress: 20, message: `Found ${imageUrls.length} images, updating tiles…` });

  // Find product tiles
  const page = figma.currentPage;
  await page.loadAsync();
  const listContainer = page.findOne((n) => n.type === "FRAME" && n.name === "Product-list-container");
  if (!listContainer) {
    throw new Error("Could not find Product-list-container on current page");
  }

  const tiles = listContainer.children.filter((n) => n.name.startsWith("Tile"));
  const targetTiles = tiles.slice(0, imageUrls.length);

  let updated = 0;
  for (let i = 0; i < targetTiles.length; i++) {
    const tile = targetTiles[i];
    const imageNode = tile.findOne((n) => n.name === "Image" && (n.type === "RECTANGLE" || n.type === "FRAME"));
    if (!imageNode || imageNode.type !== "RECTANGLE") {
      continue;
    }
    try {
      await setImageFillFromUrl(imageNode, imageUrls[i]);
      updated++;
      postProgress({ status: "in_progress", progress: 20 + Math.round((i + 1) / targetTiles.length * 75), message: `Updated ${i + 1}/${targetTiles.length} tiles…` });
    } catch (e) {
      // ignore individual failures
    }
  }

  postProgress({ status: "completed", progress: 100, message: `Mapped ${updated} product images.` });
  return { updated, attempted: targetTiles.length };
}
async function setImageFillFromUrl(rectNode, url) {
  async function fetchImageBytes(targetUrl) {
    try {
      const resp = await fetch(targetUrl, { 
        headers: { Accept: "image/*,*/*" }, 
        redirect: "follow"
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      return new Uint8Array(await resp.arrayBuffer());
    } catch (e) {
      throw new Error(`Fetch failed: ${e.message}`);
    }
  }

  let bytes;
  let lastError = null;
  
  // Strategy 1: Try direct fetch with original URL
  try {
    bytes = await fetchImageBytes(url);
  } catch (e) {
    lastError = e;
    console.log(`Direct fetch failed for ${url}: ${e.message}`);
    
    // Strategy 2: Retry without query params
    const noQuery = url.split("?")[0];
    if (noQuery !== url) {
      try {
        bytes = await fetchImageBytes(noQuery);
        console.log(`Success with no-query URL: ${noQuery}`);
      } catch (e2) {
        lastError = e2;
        console.log(`No-query fetch failed: ${e2.message}`);
        
        // Strategy 3: Try CORS proxy with full URL
        try {
          const proxiedFull = `https://images.weserv.nl/?url=${encodeURIComponent(url)}`;
          bytes = await fetchImageBytes(proxiedFull);
          console.log(`Success with proxy (full URL)`);
        } catch (e3) {
          console.log(`Proxy (full) failed: ${e3.message}`);
          
          // Strategy 4: Try CORS proxy with no-query URL
          try {
            const proxiedNoQuery = `https://images.weserv.nl/?url=${encodeURIComponent(noQuery)}`;
            bytes = await fetchImageBytes(proxiedNoQuery);
            console.log(`Success with proxy (no-query)`);
          } catch (e4) {
            lastError = e4;
            // Final attempt: try host+pathname only
            try {
              const u = new URL(noQuery);
              const proxiedMinimal = `https://images.weserv.nl/?url=${encodeURIComponent(u.host + u.pathname)}`;
              bytes = await fetchImageBytes(proxiedMinimal);
              console.log(`Success with proxy (minimal)`);
            } catch (e5) {
              // All strategies failed - throw silently (will be caught by caller)
              const errorMsg = `Failed to fetch image after all retries`;
              console.log(`${errorMsg}: ${url}`);
              throw new Error(errorMsg);
            }
          }
        }
      }
    } else {
      // No query string, try proxy directly
      try {
        const proxied = `https://images.weserv.nl/?url=${encodeURIComponent(url)}`;
        bytes = await fetchImageBytes(proxied);
        console.log(`Success with proxy (direct)`);
      } catch (e6) {
        throw lastError || e6;
      }
    }
  }

  // Apply the image
  try {
    const img = figma.createImage(bytes);
    rectNode.fills = [
      {
        type: "IMAGE",
        scaleMode: "FILL",
        imageHash: img.hash,
      },
    ];
    console.log(`Image fill applied successfully`);
  } catch (e) {
    throw new Error(`Failed to create image from bytes: ${e.message}`);
  }
}

// Return first N image URLs from a listing URL
async function getListingImageUrls(params) {
  const pageUrl = params && params.pageUrl ? String(params.pageUrl) : "";
  const count = params && typeof params.count === "number" ? params.count : 10;
  if (!pageUrl) {
    throw new Error("Missing pageUrl");
  }
  const resp = await fetch(pageUrl, { method: "GET" });
  const html = await resp.text();
  const urls = [];
  const seen = new Set();
  
  // First, try to extract from img tags - prioritize data-src for lazy-loaded images
  // Pattern: <img ... data-src="..." or src="..." or in srcset
  const imgRegex = /<img[^>]+(?:data-src|src|data-original)=["']([^"'>]+)["'][^>]*>|<img[^>]+(?:data-srcset|srcset)=["']([^"'>]+)["'][^>]*>/gi;
  let m;
  while ((m = imgRegex.exec(html)) && urls.length < count * 3) {
    let src = m[1] || "";
    if (!src && m[2]) {
      // Extract first URL from srcset
      const first = m[2].split(',')[0].trim().split(' ')[0];
      src = first || "";
    }
    if (!src) continue;
    const absolute = src.startsWith("http") ? src : new URL(src, pageUrl).toString();
    const isCandidate = /(jpg|jpeg|png|webp|webm)(\?|$)/i.test(absolute);
    if (isCandidate && !seen.has(absolute)) {
      seen.add(absolute);
      urls.push(absolute);
    }
  }
  
  // If we didn't find enough product images, try looking for egecarpets-specific patterns
  if (urls.length < count && pageUrl.includes("egecarpets.com")) {
    // Look for product image URLs in the HTML (e.g., /Files/Files/Ecom/Images/Products/)
    const productImgRegex = /(https?:\/\/[^"'\s]+\/Files\/Files\/Ecom\/Images\/Products\/[^"'\s]+\.(jpg|jpeg|png|webp)(\?[^"'\s]*)?)/gi;
    let pm;
    while ((pm = productImgRegex.exec(html)) && urls.length < count * 2) {
      const url = pm[1];
      if (!seen.has(url)) {
        seen.add(url);
        urls.push(url);
      }
    }
  }
  
  // Return unique URLs, prioritizing product images
  const productUrls = urls.filter(u => /\/Products\//i.test(u));
  const otherUrls = urls.filter(u => !/\/Products\//i.test(u));
  const finalUrls = productUrls.concat(otherUrls).slice(0, count);
  
  // Log what we found
  try {
    // Informational notification removed
  } catch (_) {}
  
  return finalUrls;
}

// Map first N image URLs from a listing URL into tiles' Image rectangles
async function mapListingImages(params) {
  const pageUrl = params && params.pageUrl ? String(params.pageUrl) : "";
  const count = params && typeof params.count === "number" ? params.count : 10;
  const imageUrls = await getListingImageUrls({ pageUrl, count });
  const page = figma.currentPage;
  await page.loadAsync();
  let container = null;
  if (figma.currentPage.selection && figma.currentPage.selection.length > 0) {
    const sel = figma.currentPage.selection[0];
    if (sel && (sel.type === "FRAME" || sel.type === "GROUP")) {
      if (sel.findAll((n) => n.name && n.name.startsWith("Tile")).length > 0) {
        container = sel;
      }
    }
  }
  if (!container) {
    container = page.findOne((n) => n.type === "FRAME" && n.name === "Product-list-container");
  }
  if (!container) {
    container = page.findOne((n) => n.type === "FRAME" && n.findAll((c) => c.name && c.name.startsWith("Tile")).length >= 4);
  }
  if (!container) {
    throw new Error("No container with Tile instances found");
  }
  const tiles = container.findAll((n) => n.name && n.name.startsWith("Tile"));
  const target = tiles.slice(0, imageUrls.length);
  let updated = 0;
  for (let i = 0; i < target.length; i++) {
    const tile = target[i];
    const imageNode = tile.findOne((n) => n.name === "Image" && n.type === "RECTANGLE");
    if (!imageNode) continue;
    try {
      await setImageFillFromUrl(imageNode, imageUrls[i]);
      updated++;
    } catch (_) {}
  }
  return { updated, attempted: target.length };
}

async function setTileImage(params) {
  const url = params && params.url ? String(params.url) : "";
  const tileIndex = params && typeof params.tileIndex === "number" ? params.tileIndex : 0;
  if (!url) throw new Error("Missing image url");

  const page = figma.currentPage;
  await page.loadAsync();
  let container = page.findOne((n) => n.type === "FRAME" && n.name === "Product-list-container");
  if (!container) {
    container = page.findOne((n) => n.type === "FRAME" && n.findAll((c) => c.name && c.name.startsWith("Tile")).length >= 1);
  }
  if (!container) throw new Error("No tile container found");

  const tiles = container.findAll((n) => n.name && n.name.startsWith("Tile"));
  if (tiles.length === 0) throw new Error("No tiles found");
  const idx = Math.max(0, Math.min(tileIndex, tiles.length - 1));
  const tile = tiles[idx];

  // Find overlay and image nodes
  const overlay = tile.findOne((n) => n.name === "Overlay" && n.type === "RECTANGLE");
  const imageNode = tile.findOne((n) => n.name === "Image" && n.type === "RECTANGLE");
  if (!imageNode) throw new Error("Image rectangle not found in tile");

  // Temporarily lower overlay opacity
  if (overlay) {
    try {
      const fills = clonePaints(overlay.fills);
      if (Array.isArray(fills) && fills.length > 0) {
        fills[0].opacity = 0.15;
        overlay.fills = fills;
      }
    } catch (_) {}
  }

  // Set image fill
  await setImageFillFromUrl(imageNode, url);

  return { success: true, tileIndex: idx };
}

function clonePaints(fills) {
  if (!fills) return fills;
  return JSON.parse(JSON.stringify(fills));
}

// Helper function to post progress updates (optional, won't break if UI not ready)
function postProgress(data) {
  try {
    figma.ui.postMessage({
      type: "command_progress",
      status: data.status || "in_progress",
      progress: data.progress || 0,
      message: data.message || "",
    });
  } catch (_) {
    // Silently fail if UI not ready
  }
}

// Generic scraper: get names, ids and images and map to tiles
async function mapContentFromUrl(params) {
  const pageUrl = params && params.pageUrl ? String(params.pageUrl) : "";
  const count = params && typeof params.count === "number" ? params.count : 10;
  if (!pageUrl) {
    throw new Error("Missing pageUrl");
  }

  // Informational notification removed

  const debug = (label, value) => {
    // Debug notification removed
    try { console.log(`[mapContentFromUrl] ${label}:`, value); } catch (_) {}
  };

           postProgress({ status: "started", progress: 0, message: "Fetching page…" });
           
           // Check if input looks like HTML (contains <html> or <body> tags)
           const input = params && params.pageUrl ? String(params.pageUrl).trim() : "";
           const looksLikeHtml = input.includes("<html") || input.includes("<body") || input.length > 10000;
           
           let html = "";
           if (looksLikeHtml) {
             // User pasted HTML directly
             html = input;
             debug("using pasted HTML, length", html.length);
             postProgress({ status: "in_progress", progress: 10, message: "Using provided HTML…" });
           } else {
             // Try to fetch from URL
             let pageUrl = input;
             if (!pageUrl) {
               throw new Error("Please provide either a page URL or paste the page's HTML source");
             }
             
             try {
               const resp = await fetch(pageUrl, {
                 method: "GET",
                 redirect: "follow"
               });
               debug("fetch status", resp.status);
               if (!resp || resp.status < 200 || resp.status >= 300) {
                 const errorMsg = `HTTP ${resp && resp.status}: Failed to fetch page. Try pasting the page's HTML source instead (View Source in browser).`;
                 console.log(`[mapContentFromUrl] ${errorMsg}`);
                 figma.notify(errorMsg);
                 postProgress({ status: "error", progress: 0, message: errorMsg });
                 throw new Error(errorMsg);
               }
               html = await resp.text();
               debug("html length", html.length);
               if (!html || html.length < 500) {
                 const errorMsg = "Fetched HTML is too short. The page may be blocked by CORS. Try pasting the page's HTML source instead (View Source in browser).";
                 console.log(`[mapContentFromUrl] ${errorMsg}`);
                 figma.notify(errorMsg);
                 postProgress({ status: "error", progress: 0, message: errorMsg });
                 throw new Error(errorMsg);
               }
             } catch (e) {
               const errorMsg = e && e.message ? e.message : String(e);
               if (errorMsg.includes("Failed to fetch") || errorMsg.includes("CORS") || errorMsg.includes("NetworkError") || errorMsg.includes("Network request failed")) {
                 const shortMsg = "CORS blocked. Paste HTML source instead (View Source in browser).";
                 const fullMsg = "Cannot fetch page due to CORS. Paste the page's HTML source instead:\n\n1. Open the page in your browser\n2. Right-click → View Page Source (Cmd+Option+U on Mac)\n3. Select All (Cmd+A) and Copy (Cmd+C)\n4. Paste the HTML into the input field above";
                 console.log(`[mapContentFromUrl] ${fullMsg}`);
                 figma.notify(shortMsg, { error: true, timeout: 5000 });
                 postProgress({ status: "error", progress: 0, message: shortMsg });
                 // Show a longer message in console for reference
                 console.log(`[mapContentFromUrl] Full instructions: ${fullMsg}`);
                 throw new Error(shortMsg);
               }
               debug("fetch error", errorMsg);
               console.log(`[mapContentFromUrl] Page fetch failed: ${errorMsg}`);
               figma.notify(`Fetch failed. Try pasting HTML source instead.`, { error: true });
               postProgress({ status: "error", progress: 0, message: `Fetch error: ${errorMsg}` });
               throw new Error(`Failed to fetch page: ${errorMsg}`);
             }
           }

  // Extract candidate product names
  const names = [];
  const nameRegexes = [
    /<h[1-6][^>]*>(.*?)<\/h[1-6]>/gi,
    /<div[^>]*class=["'][^"']*(?:product|title|name)[^"']*["'][^>]*>(.*?)<\/div>/gi,
    /<a[^>]*class=["'][^"']*(?:product|title|name)[^"']*["'][^>]*>(.*?)<\/a>/gi,
  ];
  for (const rx of nameRegexes) {
    let m;
    while ((m = rx.exec(html)) && names.length < count * 2) {
      const raw = m[1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (raw.length >= 3 && !names.includes(raw)) names.push(raw);
    }
  }
  debug("names found", names.length);

  // Try JSON-LD products for names and IDs
  try {
    const ldMatches = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi) || [];
    for (const block of ldMatches) {
      const jsonText = (block.match(/>([\s\S]*?)<\/script>/) || [null, ""])[1];
      if (!jsonText) continue;
      const data = JSON.parse(jsonText);
      const items = Array.isArray(data) ? data : (data && data.itemListElement) || [];
      const products = Array.isArray(items) ? items : [];
      for (const p of products) {
        const name = p && (p.name || (p.item && p.item.name));
        const sku = p && (p.sku || (p.item && (p.item.sku || p.item.productID)));
        if (name && !names.includes(name)) names.push(String(name));
        if (sku) ids.push(String(sku));
      }
    }
  } catch (e) {
    // ignore JSON parse issues
  }

  // Extract product-like IDs (numbers or SKU-ish tokens)
  const ids = [];
  const idRegex = /(\b[A-Z]{1,4}[0-9][A-Z0-9\-]{3,}\b|\b[0-9]{6,}\b)/g;
  let idm;
  const plainText = html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]*>/g, " ");
  while ((idm = idRegex.exec(plainText)) && ids.length < count * 2) {
    const token = idm[1];
    if (!ids.includes(token)) ids.push(token);
  }
  debug("ids found", ids.length);

  // Extract images - use improved extraction that prioritizes data-src and product images
  let imageUrls = [];
  const seen = new Set();
  // First, try to extract from img tags - prioritize data-src for lazy-loaded images
  const imgRegex = /<img[^>]+(?:data-src|src|data-original)=["']([^"'>]+)["'][^>]*>|<img[^>]+(?:data-srcset|srcset)=["']([^"'>]+)["'][^>]*>/gi;
  let im;
  while ((im = imgRegex.exec(html)) && imageUrls.length < count * 3) {
    let src = im[1] || "";
    if (!src && im[2]) {
      // Extract first URL from srcset
      const first = im[2].split(',')[0].trim().split(' ')[0];
      src = first || "";
    }
    if (!src) continue;
    // Handle both absolute and relative URLs
    let absolute = src;
    if (!src.startsWith("http")) {
      // If we have a pageUrl, use it; otherwise try common base URLs
      if (input && !looksLikeHtml && input.startsWith("http")) {
        try {
          absolute = new URL(src, input).toString();
        } catch (_) {
          // If URL construction fails, try common base
          if (src.startsWith("/")) {
            absolute = "https://www.egecarpets.com" + src;
          }
        }
      } else if (src.startsWith("/")) {
        absolute = "https://www.egecarpets.com" + src;
      }
    }
    const isCandidate = /(jpg|jpeg|png|webp|webm)(\?|$)/i.test(absolute);
    if (isCandidate && !seen.has(absolute)) {
      seen.add(absolute);
      imageUrls.push(absolute);
    }
  }
  
  // If we didn't find enough product images (especially for egecarpets), try specific patterns
  const isEgecarpets = (input && input.includes("egecarpets.com")) || html.includes("egecarpets.com");
  if (imageUrls.length < count && isEgecarpets) {
    const productImgRegex = /(https?:\/\/[^"'\s]+\/Files\/Files\/Ecom\/Images\/Products\/[^"'\s]+\.(jpg|jpeg|png|webp)(\?[^"'\s]*)?)/gi;
    let pm;
    while ((pm = productImgRegex.exec(html)) && imageUrls.length < count * 2) {
      const url = pm[1];
      if (!seen.has(url)) {
        seen.add(url);
        imageUrls.push(url);
      }
    }
  }
  
  // Prioritize product images
  const productUrls = imageUrls.filter(u => /\/Products\//i.test(u));
  const otherUrls = imageUrls.filter(u => !/\/Products\//i.test(u));
  imageUrls = productUrls.concat(otherUrls);
  
  debug("images found", imageUrls.length);

  const namesFinal = names.slice(0, count);
  const idsFinal = ids.slice(0, count);
  const imagesFinal = imageUrls.slice(0, count);

  postProgress({ status: "in_progress", progress: 25, message: `Found ${namesFinal.length} names, ${idsFinal.length} ids, ${imagesFinal.length} images` });
  // Informational notification removed
  if (namesFinal.length === 0 && idsFinal.length === 0 && imagesFinal.length === 0) {
    postProgress({ status: "error", progress: 25, message: "No content found on page: zero names, ids and images" });
    figma.notify("No mappable content found (names/ids/images all 0)");
    throw new Error("No mappable content found on page");
  }

  const page = figma.currentPage;
  await page.loadAsync();
  // Prefer current selection as container if it contains Tile instances
  let listContainer = null;
  if (figma.currentPage.selection && figma.currentPage.selection.length > 0) {
    const sel = figma.currentPage.selection[0];
    if (sel && (sel.type === "FRAME" || sel.type === "GROUP")) {
      const hasTiles = sel.findAll((n) => n.name && n.name.startsWith("Tile")).length > 0;
      if (hasTiles) listContainer = sel;
    }
  }
  // Fallback: named container
  if (!listContainer) {
    listContainer = page.findOne((n) => n.type === "FRAME" && n.name === "Product-list-container");
  }
  // Fallback: first frame that has many Tile instances
  if (!listContainer) {
    listContainer = page.findOne((n) => n.type === "FRAME" && n.findAll((c) => c.name && c.name.startsWith("Tile")).length >= 4);
  }
  if (!listContainer) {
    debug("error", "No container with Tile instances found");
    throw new Error("Could not find a container with Tile instances. Select your grid frame and try again.");
  }

  // Find tiles - handle both regular frames and component instances
  const tiles = listContainer.findAll((n) => {
    const nameMatch = n.name && n.name.startsWith("Tile");
    // Include INSTANCE and COMPONENT types as well
    return nameMatch && (n.type === "FRAME" || n.type === "INSTANCE" || n.type === "COMPONENT" || n.type === "GROUP");
  });
  const target = tiles.slice(0, count);
  debug("tiles detected", tiles.length);
  debug("target tiles", target.length);

  if (target.length === 0) {
    const error = "No tiles found to update. Found container but no tiles matching 'Tile*' name.";
    debug("error", error);
    figma.notify(error);
    throw new Error(error);
  }

  let updated = 0;
  let namesUpdated = 0;
  let idsUpdated = 0;
  let imagesUpdated = 0;
  
  for (let i = 0; i < target.length; i++) {
    const tile = target[i];
    debug(`tile ${i+1} type`, tile.type);
    debug(`tile ${i+1} name`, tile.name);
    
    // Helper to find nodes - handle both regular frames and component instances
    const findNodeInTile = (predicate) => {
      // Try direct findOne first
      let node = tile.findOne(predicate);
      if (node) return node;
      
      // If tile is an instance, try finding in children
      if (tile.type === "INSTANCE" || tile.type === "COMPONENT") {
        // Look through all children recursively
        const allChildren = tile.findAll(predicate);
        if (allChildren.length > 0) return allChildren[0];
      }
      
      return null;
    };
    
    // name
    let nameNode = findNodeInTile((n) => n.name === "Collection name + design" && n.type === "TEXT");
    if (!nameNode) {
      // Try alternative names
      nameNode = findNodeInTile((n) => n.type === "TEXT" && (n.name.includes("name") || n.name.includes("design") || n.name.includes("title")));
    }
    
    if (!nameNode) {
      debug(`tile ${i+1} nameNode`, "missing - searched all variations");
    } else {
      debug(`tile ${i+1} nameNode found`, `${nameNode.name} (${nameNode.id})`);
      if (namesFinal[i]) {
        try {
          await setTextContent({ nodeId: nameNode.id, text: namesFinal[i] });
          namesUpdated++;
          debug(`tile ${i+1} name updated`, namesFinal[i].substring(0, 30));
        } catch (e) {
          const errorMsg = e && e.message ? e.message : String(e);
          debug(`tile ${i+1} name update error`, errorMsg);
          console.error(`Failed to update name on tile ${i+1}:`, errorMsg);
          figma.notify(`Tile ${i+1} name error: ${errorMsg.substring(0, 50)}`);
        }
      } else {
        debug(`tile ${i+1} name`, "no data available");
      }
    }
    
    // id
    let idNode = findNodeInTile((n) => n.name === "Product id" && n.type === "TEXT");
    if (!idNode) {
      // Try alternative names
      idNode = findNodeInTile((n) => n.type === "TEXT" && (n.name.includes("id") || n.name.includes("ID") || n.name.includes("sku")));
    }
    
    if (!idNode) {
      debug(`tile ${i+1} idNode`, "missing - searched all variations");
    } else {
      debug(`tile ${i+1} idNode found`, `${idNode.name} (${idNode.id})`);
      if (idsFinal[i]) {
        try {
          await setTextContent({ nodeId: idNode.id, text: idsFinal[i] });
          idsUpdated++;
          debug(`tile ${i+1} id updated`, idsFinal[i]);
        } catch (e) {
          const errorMsg = e && e.message ? e.message : String(e);
          debug(`tile ${i+1} id update error`, errorMsg);
          console.error(`Failed to update ID on tile ${i+1}:`, errorMsg);
          figma.notify(`Tile ${i+1} ID error: ${errorMsg.substring(0, 50)}`);
        }
      } else {
        debug(`tile ${i+1} id`, "no data available");
      }
    }
    
    // image
    let imgNode = findNodeInTile((n) => n.name === "Image" && n.type === "RECTANGLE");
    if (!imgNode) {
      // Try finding any rectangle that might be the image
      imgNode = findNodeInTile((n) => n.type === "RECTANGLE" && (n.name.includes("Image") || n.name.includes("image")));
    }
    
    if (!imgNode) {
      debug(`tile ${i+1} imageNode`, "missing - searched all variations");
      // List all rectangles in tile for debugging
      const allRects = tile.findAll((n) => n.type === "RECTANGLE");
      debug(`tile ${i+1} all rectangles`, allRects.map(r => r.name).join(", "));
    } else {
      debug(`tile ${i+1} imageNode found`, `${imgNode.name} (${imgNode.id})`);
      if (imagesFinal[i]) {
        try { 
          await setImageFillFromUrl(imgNode, imagesFinal[i]); 
          imagesUpdated++;
          debug(`tile ${i+1} image updated`, imagesFinal[i].substring(0, 50));
        } catch (e) { 
          const errorMsg = e && e.message ? e.message : String(e);
          console.log(`image set error ${i+1}: ${errorMsg}`);
          debug(`tile ${i+1} image error`, errorMsg);
          figma.notify(`Tile ${i+1} image error: ${errorMsg.substring(0, 50)}`);
        }
      } else {
        debug(`tile ${i+1} image`, "no data available");
      }
    }
    updated++;
    postProgress({ status: "in_progress", progress: 25 + Math.round(((i + 1) / target.length) * 70), message: `Updated ${i + 1}/${target.length} tiles (${namesUpdated} names, ${idsUpdated} ids, ${imagesUpdated} images)…` });
  }

  if (updated === 0) {
    postProgress({ status: "error", progress: 100, message: "Mapped 0 tiles; check node names in the tile template" });
    figma.notify("Mapped 0 tiles. Ensure text nodes are named 'Collection name + design' and 'Product id', and an 'Image' rectangle exists.");
    throw new Error("No tiles updated");
  }

  const summary = `Mapped ${updated} tiles: ${namesUpdated} names, ${idsUpdated} ids, ${imagesUpdated} images`;
  postProgress({ status: "completed", progress: 100, message: summary });
  // Success notification removed
  console.log(`[mapContentFromUrl] Final summary: ${summary}`);
  return { updated, namesUpdated, idsUpdated, imagesUpdated, count: target.length };
}

// Apply multiple image URLs to tiles (array of URLs, applied in order)
async function applyImageUrlsToTiles(params) {
  const imageUrls = params && Array.isArray(params.imageUrls) ? params.imageUrls : [];
  if (imageUrls.length === 0) {
    throw new Error("Missing imageUrls array");
  }

  const page = figma.currentPage;
  await page.loadAsync();
  
  console.log(`[applyImageUrlsToTiles] Starting with ${imageUrls.length} URLs`);
  
  // Find container (prefer selection, then named container, then any frame with tiles)
  let container = null;
  if (figma.currentPage.selection && figma.currentPage.selection.length > 0) {
    const sel = figma.currentPage.selection[0];
    if (sel && (sel.type === "FRAME" || sel.type === "GROUP")) {
      const tileCount = sel.findAll((n) => n.name && n.name.startsWith("Tile")).length;
      if (tileCount > 0) {
        container = sel;
        console.log(`[applyImageUrlsToTiles] Found container from selection with ${tileCount} tiles`);
      }
    }
  }
  if (!container) {
    container = page.findOne((n) => n.type === "FRAME" && n.name === "Product-list-container");
    if (container) {
      console.log(`[applyImageUrlsToTiles] Found container by name: Product-list-container`);
    }
  }
  if (!container) {
    container = page.findOne((n) => n.type === "FRAME" && n.findAll((c) => c.name && c.name.startsWith("Tile")).length >= 1);
    if (container) {
      const tileCount = container.findAll((n) => n.name && n.name.startsWith("Tile")).length;
      console.log(`[applyImageUrlsToTiles] Found container by tile count: ${tileCount} tiles`);
    }
  }
  if (!container) {
    const error = "No tile container found. Select a frame with tiles or ensure 'Product-list-container' exists.";
    console.error(`[applyImageUrlsToTiles] ${error}`);
    figma.notify(error);
    throw new Error(error);
  }

  const tiles = container.findAll((n) => n.name && n.name.startsWith("Tile"));
  console.log(`[applyImageUrlsToTiles] Found ${tiles.length} tiles in container`);
  
  if (tiles.length === 0) {
    const error = "No tiles found in container";
    console.error(`[applyImageUrlsToTiles] ${error}`);
    figma.notify(error);
    throw new Error(error);
  }

  const targetTiles = tiles.slice(0, imageUrls.length);
  let updated = 0;
  
  try {
    // Informational notification removed
  } catch (_) {}

  for (let i = 0; i < targetTiles.length; i++) {
    const tile = targetTiles[i];
    const imageUrl = imageUrls[i];
    
    console.log(`[applyImageUrlsToTiles] Processing tile ${i + 1}/${targetTiles.length}: ${tile.name}`);
    
    // Find Image rectangle and Overlay
    const imageNode = tile.findOne((n) => n.name === "Image" && n.type === "RECTANGLE");
    const overlay = tile.findOne((n) => n.name === "Overlay" && n.type === "RECTANGLE");
    
    if (!imageNode) {
      const children = tile.children ? tile.children.map(c => `${c.name} (${c.type})`).join(", ") : "no children";
      console.log(`[applyImageUrlsToTiles] Tile ${i + 1}: No Image rectangle found. Tile children: ${children}`);
      figma.notify(`Tile ${i + 1}: No Image rectangle found`);
      continue;
    }
    
    console.log(`[applyImageUrlsToTiles] Tile ${i + 1}: Found Image node, applying URL: ${imageUrl}`);

    // Set overlay opacity to 15% if present
    if (overlay) {
      try {
        const fills = clonePaints(overlay.fills);
        if (Array.isArray(fills) && fills.length > 0) {
          fills[0].opacity = 0.15;
          overlay.fills = fills;
        }
      } catch (_) {}
    }

    // Apply image
    try {
      await setImageFillFromUrl(imageNode, imageUrl);
      updated++;
      console.log(`[applyImageUrlsToTiles] Tile ${i + 1}: Image applied successfully`);
    } catch (e) {
      console.error(`[applyImageUrlsToTiles] Tile ${i + 1}: Failed to apply image - ${e.message}`);
      figma.notify(`Tile ${i + 1}: Failed - ${e.message}`);
      // Continue with next tile even if this one fails
    }
  }

  try {
    // Success notification removed
  } catch (_) {}
  
  if (updated === 0) {
    console.error(`[applyImageUrlsToTiles] No images were applied. Check console for details.`);
    figma.notify(`No images applied. Check console (Plugins > Development > Open Console) for details.`);
  }
  
  return { updated, attempted: targetTiles.length, totalTiles: tiles.length };
}

// Set image fill on the first `Image` node under current selection
async function setFillOnSelectedImage(params) {
  const url = params && params.url ? String(params.url) : "";
  if (!url) throw new Error("Missing image url");
  const selection = figma.currentPage.selection || [];
  if (selection.length === 0) {
    figma.notify("Select a tile or frame first");
    throw new Error("No selection");
  }
  const root = selection[0];
  let imageNode = null;
  if (typeof root.findOne === "function") {
    imageNode = root.findOne((n) => n.name === "Image" && 'fills' in n);
  }
  if (!imageNode && root.type === "RECTANGLE" && 'fills' in root) {
    imageNode = root;
  }
  if (!imageNode || !('fills' in imageNode)) {
    figma.notify("No editable Image node found under selection");
    throw new Error("Image node not found under selection");
  }
  // Optionally soften overlay if present
  const overlay = typeof root.findOne === "function" ? root.findOne((n) => n.name === "Overlay" && n.type === "RECTANGLE") : null;
  if (overlay) {
    try {
      const fills = clonePaints(overlay.fills);
      if (Array.isArray(fills) && fills.length > 0) {
        fills[0].opacity = 0.15;
        overlay.fills = fills;
      }
    } catch (_) {}
  }
  await setImageFillFromUrl(imageNode, url);
  // Success notification removed
  return { success: true };
}
// When two nodes are selected: one is an image (BITMAP or node with IMAGE fill),
// and the other is a tile/frame. Copy the image hash to the tile's `Image` child.
async function setFillFromSelectionSourceImage() {
  const selection = figma.currentPage.selection || [];
  if (selection.length < 2) {
    figma.notify("Select a placed image AND the target tile frame");
    throw new Error("Need two selections");
  }
  let source = null;
  let target = null;
  for (const n of selection) {
    // Check if this is a source image (BITMAP or node with IMAGE fill)
    if (n.type === "BITMAP") {
      source = n;
    } else if ('fills' in n && Array.isArray(n.fills) && n.fills.some((f) => f.type === "IMAGE")) {
      source = n;
    }
    // Check if this is a target tile (contains an "Image" child node)
    else if (n.type === "FRAME" || n.type === "GROUP" || n.type === "COMPONENT" || n.type === "INSTANCE" || n.type === "COMPONENT_SET") {
      const imageChild = n.findOne((child) => child.name === "Image" && 'fills' in child);
      if (imageChild && !target) {
        target = n;
      }
    }
  }
  if (!source || !target) {
    figma.notify("Could not determine source image or target tile");
    throw new Error("Missing source or target");
  }
  let imageHash = null;
  if (source.type === "BITMAP") {
    imageHash = source.imageHash;
  } else if (Array.isArray(source.fills)) {
    const imageFill = source.fills.find((f) => f.type === "IMAGE");
    imageHash = imageFill ? imageFill.imageHash : null;
  }
  if (!imageHash) {
    figma.notify("Source has no image fill");
    throw new Error("No image hash");
  }
  const imageNode = target.findOne((n) => n.name === "Image" && 'fills' in n);
  if (!imageNode || !('fills' in imageNode)) {
    figma.notify("Target has no editable 'Image' node");
    throw new Error("Target Image not found");
  }
  imageNode.fills = [{ type: "IMAGE", scaleMode: "FILL", imageHash }];
  const overlay = target.findOne((n) => n.name === "Overlay" && n.type === "RECTANGLE");
  if (overlay) {
    try {
      const fills = clonePaints(overlay.fills);
      if (Array.isArray(fills) && fills.length > 0) {
        fills[0].opacity = 0.15;
        overlay.fills = fills;
      }
    } catch (_) {}
  }
  // Success notification removed
  return { success: true };
}

async function joinChannel(channel) {
  console.log(`Joining channel: ${channel}`);
  if (!channel) {
    console.warn("joinChannel called with empty channel");
    return { success: false, error: "Channel name is required" };
  }
  try {
    figma.ui.postMessage({
      type: "channel-joined",
      channel,
      message: `Backend tracking channel ${channel}`,
    });
  } catch (error) {
    console.error("Failed to notify UI about channel join", error);
  }
  return { success: true, channel };
}

function createVariableAndSetValue({
  variableName,
  rawValue,
  variableType,
  collectionId,
  collectionName,
  collectionInsertIndex
}) {
  const resolvedType = inferVariableType(rawValue, variableType);
  const collection = resolveCollectionForNewVariable({
    variableName,
    resolvedType,
    collectionId,
    collectionName,
  });

  if (!collection) {
    throw new Error("Unable to determine target collection for new variable");
  }

  ensureCollectionHasModes(collection);

  const convertedValue = convertValueForVariableType({
    targetType: resolvedType,
    rawValue,
  });

  const newVariable = figma.variables.createVariable(variableName, collection, resolvedType);

  if (!Array.isArray(collection.modes) || collection.modes.length === 0) {
    throw new Error("Target collection has no modes to assign values to");
  }

  collection.modes.forEach((mode) => {
    newVariable.setValueForMode(mode.modeId, convertedValue);
  });

  let reorderHandled = false;

  try {
    if (typeof collection.reorderVariable === "function") {
      collection.reorderVariable(newVariable, 0);
      reorderHandled = true;
      console.log(
        `[setVariableValue] Positioned variable "${variableName}" at index 0 using collection.reorderVariable`
      );
    } else if (
      figma.variables &&
      typeof figma.variables.reorderVariable === "function"
    ) {
      try {
        figma.variables.reorderVariable(newVariable, 0);
        reorderHandled = true;
        console.log(
          `[setVariableValue] Positioned variable "${variableName}" at index 0 using figma.variables.reorderVariable`
        );
      } catch (innerError) {
        try {
          figma.variables.reorderVariable(collection.id, newVariable.id, 0);
          reorderHandled = true;
          console.log(
            `[setVariableValue] Positioned variable "${variableName}" at index 0 using figma.variables.reorderVariable(collection,id,index)`
          );
        } catch (fallbackError) {
          console.warn(
            `[setVariableValue] figma.variables.reorderVariable fallback failed for "${variableName}": ${fallbackError.message}`
          );
        }
      }
    }
  } catch (error) {
    console.warn(
      `[setVariableValue] Unable to reposition variable "${variableName}" to top: ${error.message}`
    );
  }

  if (!reorderHandled) {
    console.warn(
      `[setVariableValue] Unable to reposition variable "${variableName}" to top; it remains at the default position`
    );
  }

  console.log(
    `[setVariableValue] Created variable "${variableName}" in collection "${collection.name}"`
  );

  return {
    success: true,
    created: true,
    message: `Variable "${variableName}" created with value ${formatValueForMessage(
      resolvedType,
      rawValue
    )} in collection "${collection.name}"`,
    variable: {
      id: newVariable.id,
      name: newVariable.name,
      newValue: rawValue,
      collectionId: collection.id,
      collectionName: collection.name,
      type: resolvedType,
    },
  };
}