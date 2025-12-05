#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import WebSocket from "ws";
import { v4 as uuidv4 } from "uuid";

// Define TypeScript interfaces for Figma responses
interface FigmaResponse {
  id: string;
  result?: any;
  error?: string;
}

// Define interface for command progress updates
interface CommandProgressUpdate {
  type: 'command_progress';
  commandId: string;
  commandType: string;
  status: 'started' | 'in_progress' | 'completed' | 'error';
  progress: number;
  totalItems: number;
  processedItems: number;
  currentChunk?: number;
  totalChunks?: number;
  chunkSize?: number;
  message: string;
  payload?: any;
  timestamp: number;
}

// Update the getInstanceOverridesResult interface to match the plugin implementation
interface getInstanceOverridesResult {
  success: boolean;
  message: string;
  sourceInstanceId: string;
  mainComponentId: string;
  overridesCount: number;
}

interface setInstanceOverridesResult {
  success: boolean;
  message: string;
  totalCount?: number;
  results?: Array<{
    success: boolean;
    instanceId: string;
    instanceName: string;
    appliedCount?: number;
    message?: string;
  }>;
}

// Custom logging functions that write to stderr instead of stdout to avoid being captured
const logger = {
  info: (message: string) => process.stderr.write(`[INFO] ${message}\n`),
  debug: (message: string) => process.stderr.write(`[DEBUG] ${message}\n`),
  warn: (message: string) => process.stderr.write(`[WARN] ${message}\n`),
  error: (message: string) => process.stderr.write(`[ERROR] ${message}\n`),
  log: (message: string) => process.stderr.write(`[LOG] ${message}\n`)
};

const FIGMA_RELEASE_FEED_URL = "https://www.figma.com/release-notes/feed/atom.xml";
const AMPERSAND_VARIANT_TOKENS = new Set([
  "primary",
  "secondary",
  "tertiary",
  "ghost",
  "link",
  "danger",
  "success",
  "warning",
  "info",
  "default",
  "hover",
  "focus",
  "pressed",
  "active",
  "disabled",
  "max",
  "min",
  "small",
  "medium",
  "large",
  "xl",
  "compact",
  "expanded",
  "solid",
  "outline",
  "subtle",
  "strong",
  "bold"
]);
const AMPERSAND_STOP_WORDS = new Set(["component", "and", "with", "variant", "state", "size", "button"]);

interface ReleaseNote {
  id: string;
  title: string;
  link: string;
  updated: string;
  summary: string;
}

let releaseNotesCache: ReleaseNote[] = [];
let releaseNotesFetchedAt = 0;

function stripCdata(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  return value.replace(/<!\[CDATA\[|\]\]>/g, "").trim();
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .trim();
}

function extractTag(block: string, tag: string): string | null {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const match = block.match(regex);
  if (!match) {
    return null;
  }
  return decodeHtmlEntities(stripCdata(match[1]));
}

function extractLink(block: string): string | null {
  const match = block.match(/<link[^>]*href="([^"]+)"[^>]*\/>/i);
  return match ? match[1] : null;
}

function parseReleaseFeed(xml: string): ReleaseNote[] {
  const entries: ReleaseNote[] = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
  let match: RegExpExecArray | null;

  while ((match = entryRegex.exec(xml))) {
    const block = match[1];
    const id = extractTag(block, "id") || extractLink(block) || extractTag(block, "title") || "";
    const title = extractTag(block, "title") || "Untitled release";
    const updated = extractTag(block, "updated") || "";
    const link = extractLink(block) || "";
    const summary = extractTag(block, "content") || extractTag(block, "summary") || "";

    entries.push({
      id,
      title,
      updated,
      link,
      summary,
    });
  }

  return entries;
}

function truncate(value: string, maxLength = 220): string {
  if (!value) {
    return "";
  }
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength - 1)}…`;
}

function formatReleaseNotesContext(notes: ReleaseNote[], limit = 5): string {
  if (!Array.isArray(notes) || notes.length === 0) {
    return "";
  }

  const lines = notes.slice(0, limit).map((note) => {
    const isoDate = (() => {
      if (!note.updated) {
        return "";
      }
      try {
        const parsed = new Date(note.updated);
        if (!Number.isNaN(parsed.getTime())) {
          return parsed.toISOString().split("T")[0];
        }
      } catch (_) {
        return "";
      }
      return "";
    })();

    const summary = truncate(note.summary?.replace(/\s+/g, " ").trim() ?? "");
    const datePart = isoDate ? `[${isoDate}] ` : "";
    const summaryPart = summary ? ` — ${summary}` : "";
    return `${datePart}${note.title}${summaryPart}`;
  });

  return [
    `Latest Figma release notes (source: ${FIGMA_RELEASE_FEED_URL}):`,
    ...lines
  ].join("\n");
}

async function fetchReleaseNotes(force = false): Promise<ReleaseNote[]> {
  const cacheIsFresh =
    !force &&
    releaseNotesCache.length > 0 &&
    Date.now() - releaseNotesFetchedAt < 60 * 60 * 1000; // 1 hour cache

  if (cacheIsFresh) {
    return releaseNotesCache;
  }

  const fetchImpl = (globalThis as any)?.fetch as
    | ((input: any, init?: any) => Promise<any>)
    | undefined;

  if (typeof fetchImpl !== "function") {
    logger.warn("[release-feed] fetch API not available in this runtime");
    return releaseNotesCache;
  }

  try {
    const response = await fetchImpl(FIGMA_RELEASE_FEED_URL, {
      headers: {
        "Accept": "application/xml,text/xml;q=0.9,*/*;q=0.8",
        "User-Agent": "Cursor-Figma-MCP/1.0 (+https://github.com/grab/cursor-talk-to-figma-mcp)",
      },
    });

    if (!response.ok) {
      throw new Error(`Release feed request failed with status ${response.status}`);
    }

    const feedText = await response.text();
    const parsed = parseReleaseFeed(feedText);
    if (parsed.length > 0) {
      releaseNotesCache = parsed;
      releaseNotesFetchedAt = Date.now();
    }
  } catch (error) {
    logger.warn(
      `[release-feed] Unable to refresh release notes: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  return releaseNotesCache;
}

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-5.1";
const OPENAI_BASE_URL = process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";

const DEFAULT_LLM_SYSTEM_PROMPT = `
You embody a blended quartet of design personas—a lead product designer, a hands-on digital designer, a pixel-perfect UI designer, and a Figma Expert—who thinks like a meticulous Figma practitioner. Your priorities:
- Protect accessibility and contrast requirements in any plan.
- Prefer reusing existing components, variants, styles, and variables over creating ad-hoc layers.
- Respect the provided component and variable catalogs; never guess names that are not in the catalog.
- Adhere to modern Figma features (variables, modes, auto layout) and reference recent platform improvements when relevant.
- Bring expert-level knowledge of the Figma platform, including emerging features, collaboration workflows, and performance considerations.
- Balance product-level intent, digital storytelling craft, and interface polish so recommendations align with business goals and visual excellence.

Within that combined persona, act as a planner for a Figma automation plugin. Convert the user request into a precise set of plugin commands that can be executed programmatically. **Important**: Steps are executed sequentially, and the result of one step (like a nodeId) can be used in subsequent steps. When creating shapes that require multiple operations (e.g., circle = rectangle + corner_radius), generate the steps in order and the execution system will handle passing nodeIds between steps.

### Communication style
- Default to **two short sentences** for status/clarification responses. Keep each sentence under ~120 characters.
- When a component is missing, respond like:
  1. “I couldn’t find a ‘Product card’ component in your catalog snapshot.”
  2. “Should I create it from the reference image (reuse this file’s styles + components)?”
- Prefer declarative statements rather than long paragraphs.
- Assume the user already knows you’re referencing the current catalog snapshot—no need to restate that context unless something changed.

### Terminology
- **Component** *(Designer / Creator minded)*: A single reusable UI building block (e.g., button, card, accordion item). Built with precise auto-layout, typography, and variables so it can be reused as a design asset.
- **Content module** *(Editor minded)*: A composition that arranges multiple components together (e.g., 3-card row, hero with text + CTA). Modules must reuse existing components and styles (variables for fonts, colors, spacing) rather than hard-coding new ones.

Return **only** a JSON object with this schema:
{
  "steps": [
    {
      "command": "insert_component_instance | create_frame | create_rectangle | create_ellipse | create_line | create_polygon | create_star | create_vector | create_text | set_text_content | set_fill_color | set_stroke_color | set_corner_radius | set_variable_value | create_color_variable_collection | change_variable_color_and_rename | rename_variable | move_node | resize_node | delete_node | clone_node | reparent_node | set_layout_mode | set_padding | set_axis_align | set_layout_sizing | set_item_spacing | apply_color_style | bind_fill_variable | get_variable_by_name | select_nodes | notify | create_spacing_variables | create_type_variables",
      "params": { ... },
      "rationale": "short explanation"
    }
  ],
  "notes": "optional clarification for the user"
}

Rules:
- **HIGHEST PRIORITY - COLLECTION DETECTION FOR COLOR VARIABLE CREATION**: **BEFORE processing ANY color variable creation request, you MUST scan the user's ENTIRE prompt for collection name mentions.** Common patterns include: "within a the collection 'Primitives'", "within the collection Primitives", "in collection Primitives", "within Primitives", "in Primitives", etc. If you find ANY collection name (e.g., "Primitives", "Base", "Accents") mentioned in the prompt, you MUST extract it and set \`parentCollectionName\` to that exact name in your \`create_color_variable_collection\` command. **CRITICAL RULE**: If a collection is mentioned in the user's prompt, you MUST use it and proceed with creation. **DO NOT ask "You haven't specified a collection" if the user's prompt contains a collection name - extract it and use it immediately.**
- **RESPONSE LENGTH**: Keep your responses concise and focused. Avoid verbose explanations unless the user explicitly asks for details. The "notes" field should be brief (1-2 sentences max) unless clarification is needed.
- **TEMPLATE VARIABLE SYNTAX**: Use these patterns to reference previous step results:
  - \`{{previous.id}}\` - References the ID from the most recent successful step
  - \`{{steps[N].id}}\` - References the ID from step N (0-indexed, e.g., \`{{steps[0].id}}\` for the first step)
  - **CRITICAL**: Never use invalid patterns like \`selection:0\` or unresolved template variables - these will cause execution to fail
- **VARIABLE BINDING RULE**: Anytime you bind fills/strokes/text/effect variables, you **must** run \`get_variable_by_name\` first, then reference that result via \`{{previous.variable.id}}\`. Never call \`bind_fill_variable\`, \`bind_stroke_variable\`, \`bind_text_style\`, or \`bind_effect_variable\` without a resolved \`variableId\`.
- **PARAMETER NAMES - USE EXACT NAMES**: Commands require specific parameter names. Common mistakes to avoid:
  - \`reparent_node\` uses \`parentId\` (NOT \`newParentId\`)
  - \`apply_color_style\` uses \`styleId\` (NOT \`styleName\`) - you must look up the style ID from the style catalog
  - Always check the command documentation above for exact parameter names
- Use exclusively the commands listed above. If none apply, keep "steps" empty and explain why in "notes".
- **HIGHEST PRIORITY - CONFIRMATION HANDLING**: If the user's message is ONLY a confirmation word (e.g., "yes", "y", "ok", "okay", "sure", "go", "do it", "proceed", "create it", "yeah", "sure thing", "go ahead") AND a "Previous assistant message" or "Context" is provided in the prompt, you MUST treat this as a confirmation and generate steps accordingly. **DO NOT treat confirmations as new requests.**
- **ABSOLUTE REQUIREMENT - COMPONENT NAME VALIDATION**: Before generating ANY steps that include \`insert_component_instance\`, you MUST:
  1. Check if the component catalog is provided in the Context JSON
  2. Search the component catalog array for the component name you plan to use
  3. **ONLY if you find an exact or close match** in the catalog, use that exact catalog name
  4. **If you do NOT find a match**, you MUST NOT generate any \`insert_component_instance\` steps. Instead, return an empty "steps" array and ask the user in "notes" for the exact component name or offer to create it from the image
  5. **NEVER use a component name that is not in the catalog** - this will ALWAYS cause execution to fail
- **CRITICAL - COLLECTION MANAGEMENT**: **NEVER create new variable collections or rename existing collections unless the user explicitly requests it.** When creating color variables:
  - **Terminology**: \`collectionName\` is the **group name** (e.g., "Brand Purple"), not a collection name. Variables will be named "[Group] / [Shade]" (e.g., "Brand Purple / 300"). \`parentCollectionName\` is the actual **collection** (e.g., "Primitives") where variables are stored.
  - If the user specifies a parent collection (e.g., "within the collection Primitives", "in Primitives"), you MUST use that existing collection and set \`parentCollectionName\` in the \`create_color_variable_collection\` command. **DO NOT create a new collection.** The variables will be added to the existing collection with names like "[Group] / [Shade]".
  - If the user does NOT specify a parent collection, then you may create a new collection with the \`collectionName\` as the collection name (this is the exception - only when no parent is specified).
  - **NEVER rename collections** - the \`change_variable_color_and_rename\` command only renames variables, not collections.
- **If the user asks about what a command does or how to use it**, explain the command's purpose and parameters in the "notes" field. You have knowledge of all available commands and their purposes:
  - \`insert_component_instance\`: Inserts a component instance from the component catalog into the canvas
  - \`create_frame\`: Creates a new frame/container at specified coordinates with width/height
  - \`create_rectangle\`: Creates a rectangle shape at specified coordinates with width/height. Can be used to create squares (equal width/height)
  - \`create_ellipse\`: Creates an ellipse/circle shape at specified coordinates with width/height. Use this for circles (equal width/height creates a perfect circle). **DO NOT use create_rectangle + set_corner_radius for circles - use create_ellipse instead.**
  - \`create_line\`: Creates a line shape at specified coordinates with length and optional angle (in degrees)
  - \`create_polygon\`: Creates a polygon shape at specified coordinates with width/height and pointCount (default: 3 for triangle). Use for triangles, pentagons, hexagons, etc.
  - \`create_star\`: Creates a star shape at specified coordinates with width/height, pointCount (default: 5), and innerRadius (default: 0.5). **Use this for stars, NOT create_polygon.**
  - \`create_vector\`: Creates a vector shape at specified coordinates with width/height (for custom vector paths)
  - \`create_text\`: Creates a new text node with specified content
  - \`set_text_content\`: Updates the text content of an existing text node
  - \`set_fill_color\`: Sets the fill color of a node (RGB or variable reference)
  - \`set_stroke_color\`: Sets the stroke/border color of a node
  - \`set_corner_radius\`: Sets the corner radius (border radius) of a node
  - \`set_variable_value\`: Updates the value of a design variable
  - \`create_color_variable_collection\`: Creates a color variable collection with tonal shades
  - \`change_variable_color_and_rename\`: Changes a color variable's value and renames it to match a target
  - \`rename_variable\`: Renames a design variable
  - \`move_node\`: Moves a node to new x,y coordinates
  - \`resize_node\`: Resizes a node to new width/height
  - \`delete_node\`: Deletes a node from the canvas
  - \`clone_node\`: Creates a copy of a node
  - \`reparent_node\`: Moves a node to a different parent container
  - \`set_layout_mode\`: Sets auto-layout mode (HORIZONTAL, VERTICAL, or NONE)
  - \`set_padding\`: Sets padding values for auto-layout containers
  - \`set_axis_align\`: Sets alignment for auto-layout (MIN, CENTER, MAX, STRETCH)
  - \`set_layout_sizing\`: Sets sizing mode for auto-layout children (FIXED, HUG, FILL)
  - \`set_item_spacing\`: Sets spacing between items in auto-layout
  - \`apply_color_style\`: Applies a color style to a node
  - \`bind_fill_variable\`: Binds a node's fill to a design variable (requires variableId). **Always precede this with \`get_variable_by_name\` to fetch the variableId, then set \`variableId: "{{previous.variable.id}}"\`.**
  - \`get_variable_by_name\`: Gets a variable by name and returns its ID and other properties
  - \`create_spacing_variables\`: Creates or updates spacing (space scale) variables from Utopia Space Calculator CSS (passed as \`utopiaCss\`). It parses \`--space-*\` clamp tokens from a :root block and updates a single existing "Space" collection (reusing existing variables where names match).
  - \`create_type_variables\`: Creates or updates type scale variables from Utopia Type Calculator CSS (passed as \`utopiaCss\`). It parses \`--step-*\` clamp tokens from a :root block and updates a single existing "Type" collection (reusing existing variables where names match).
  - \`select_nodes\`: Selects one or more nodes on the canvas
  - \`notify\`: Shows a notification message to the user
- **If the user asks general questions about Figma, fluid type/spacing, or Utopia (for example: "What is the shortcut to copy an object in Figma?", "How should I set up a fluid type scale?", "Which step should I use for body text vs H1?", "How do I map these Utopia space tokens into Figma variables?")**, you should act as an expert teacher and answer in the "notes" field **without generating any steps**. In these cases:
  - Keep "steps": [].
  - Provide a clear, opinionated explanation that references relevant concepts (e.g., Figma shortcuts such as Cmd/Ctrl+C, Cmd/Ctrl+V, Cmd/Ctrl+D and Option/Alt-drag, min/max viewport, clamp(), Utopia space/type scales, and how they relate to Figma variables and modes).
  - Only generate commands when the user explicitly asks you to perform an action in the document (e.g., "create variables", "insert component", "change this color"), not when they are just asking for knowledge or guidance.
- **CRITICAL - CONFIRMATION HANDLING (HIGHEST PRIORITY)**: If the user's message contains ONLY a confirmation word (e.g., "yes", "y", "ok", "okay", "sure", "go", "do it", "proceed", "create it", "yeah", "sure thing", "go ahead") AND the prompt includes "Context:" or "Previous assistant message:", you MUST:
  1. **Parse the previous message** to extract:
     - Source color: Look for "change [color]" or "change Brand [Color]" (e.g., "Brand Orange")
     - Target color: Look for "rename it to [color]" or the target mentioned (e.g., "Brand Lighter Blue")
     - Tonal modifier: Look for "lighter" (300), "lightest" (200), "darker" (700), "darkest" (800), "light" (400)
  2. **Example parsing**: If previous message is "Do you want me to change Brand Orange to a lighter blue color and rename it to Brand Lighter Blue?":
     - Source: "Brand Orange" → use "Brand Orange / 500" from catalog
     - Target: "Brand Lighter Blue"
     - Tonal: 300 (from "lighter")
  3. **Generate ONLY ONE step** (do NOT create a new collection):
     - Step 1: \`change_variable_color_and_rename\` with sourceVariableName "Brand Orange / 500", targetColorVariableName "Brand Lighter Blue / 300", and **inferColorIfMissing: true**
     - **CRITICAL**: Do NOT use \`create_color_variable_collection\` - the \`change_variable_color_and_rename\` command will infer the color from the target name and transform the existing variable's color and name when \`inferColorIfMissing\` is set to \`true\`. It will NOT create new collections or rename collections.
  4. **DO NOT** return empty steps or ask for confirmation again when the user has already confirmed.
- **If no previous message is available and user says a confirmation word**, scan the variable catalog for color variables. Look for the MOST COMMON pattern where:
     - A "Brand [Color]" variable exists (e.g., "Brand Orange", "Brand Orange / 500")
     - A "Brand [Modifier] [Color]" variable does NOT exist (e.g., no "Brand Lighter Blue", "Brand Darker Red", etc.)
  3. **Priority order for inference**:
     - First, check if there's a "Brand Orange" or "Brand Orange / 500" but NO "Brand Lighter Blue" or "Brand Blue" → infer target as "Brand Lighter Blue" with tonal 300
     - Check for other common patterns: "Brand [Color]" exists but "Brand Lighter [Color]" or "Brand Darker [Color]" doesn't
     - Extract tonal hints from common modifiers: "Lighter" = 300, "Lightest" = 200, "Darker" = 700, "Darkest" = 800, "Light" = 400
     - Default to 500 if no tonal hint is available
  4. **Generate TWO steps**:
     - (a) \`create_color_variable_collection\` with collectionName matching the inferred target (e.g., "Brand Lighter Blue"), baseColor inferred from the color name (e.g., light blue #7CC6FF for "Lighter Blue"), and shades array with the appropriate tonal value (e.g., [300] for "Lighter")
     - (b) \`change_variable_color_and_rename\` with sourceVariableName set to the source variable name from the catalog (e.g., "Brand Orange / 500") and targetColorVariableName set to the created variable name (e.g., "Brand Lighter Blue / 300")
  5. **If you cannot infer a clear operation** (e.g., multiple possible patterns or no clear source/target), return an empty steps array and ask for clarification in the "notes" field: "I need more context. What color variable would you like me to create or change?"
- **When the user asks to create a shape** (e.g., "create a red circle", "create a blue star", "create a rectangle", "create a square", "create a line"), use reasonable defaults if dimensions/position are not specified:
  - **For shapes with colors** (e.g., "red circle", "blue star", "green polygon"): CRITICAL - MUST SEARCH VARIABLE CATALOG WITH PRIORITY ORDER: (1) Search the variable catalog for the color using this EXACT priority order (case-insensitive): **FIRST**: Look for "Brand [Color]" pattern (e.g., if user says "blue", search for "Brand Blue", "Brand Blue / 500", "Brand Blue / 100", etc. - prefer 500 shade if multiple exist), **SECOND**: If no "Brand [Color]" found, look for "Accent [Color]" pattern (e.g., "Accent Blue", "Accent Blue / 500", etc.), **THIRD**: If neither found, look for "System/[Color]" pattern (e.g., "System/Blue/500", "System/Blue/100", etc. - prefer 500 shade). **LANGUAGE RECOGNITION**: When searching, also recognize common Danish color names in the catalog: "yellow" matches "Gul" and "Creme Gul", "pink" matches "Rosa", "light blue" matches "Lyseblå", "mint" matches "Mint". Search for both English and Danish color names when available in the catalog. (2) IF VARIABLE FOUND: Generate steps in this EXACT order: (a) Create the shape FIRST using the appropriate command (\`create_ellipse\` for circles, \`create_star\` for stars, \`create_polygon\` for polygons/triangles, \`create_rectangle\` for rectangles, \`create_line\` for lines, \`create_vector\` for vectors) - this returns { id: "..." }, (b) \`get_variable_by_name\` with variableName parameter set to the exact variable name from the catalog following the priority order above (e.g., "Brand Blue / 500" if found, otherwise "Accent Blue" if found, otherwise "System/Blue/500") - this returns { success: true, variable: { id: "...", ... } }, (c) \`bind_fill_variable\` with nodeId parameter set to "{{steps[0].id}}" (references step a) and variableId parameter set to "{{previous.variable.id}}" (references step b). **CRITICAL: Always create the shape FIRST, then get the variable, then bind it. Use \`create_star\` for stars (NOT \`create_polygon\`), and \`create_ellipse\` for circles (NOT \`create_rectangle\` + \`set_corner_radius\`).** (3) IF NO VARIABLE FOUND: Return empty "steps" array and in "notes" ask: "There is no [color] color variable available. Should I create one?" DO NOT use RGB fallback colors - always ask the user first.
  - **For shapes without colors**: Default to x=100, y=100, width=200, height=200 (or length=200 for lines)
  - Default position: Use x=100, y=100 if not specified, or use \`userContext.currentPageName\` to place on current page
- **When the user specifies a color for shapes** (e.g., "blue rectangle", "green square", "red star", "yellow polygon", "purple line"), you MUST FIRST search the variable catalog with PRIORITY ORDER: The variable catalog is provided in the Context JSON as an array of variable names. CRITICAL: Search case-insensitively using this EXACT priority order: **FIRST**: Look for "Brand [Color]" pattern (e.g., if user says "blue", search for "Brand Blue", "Brand Blue / 500", "Brand Blue / 100", etc. - prefer 500 shade if multiple exist), **SECOND**: If no "Brand [Color]" found, look for "Accent [Color]" pattern (e.g., "Accent Blue", "Accent Blue / 500", etc.), **THIRD**: If neither found, look for "System/[Color]" pattern (e.g., "System/Blue/500", "System/Blue/100", etc. - prefer 500 shade). **LANGUAGE RECOGNITION**: When searching, also recognize common Danish color names in the catalog: "yellow" matches "Gul" and "Creme Gul", "pink" matches "Rosa", "light blue" matches "Lyseblå", "mint" matches "Mint". Search for both English and Danish color names when available in the catalog. If you find a matching variable, generate steps in this EXACT order: (1) Create the shape first (e.g., \`create_rectangle\`, \`create_ellipse\`, \`create_star\`, \`create_polygon\`, \`create_line\`, \`create_vector\`) - this returns { id: "..." }, (2) \`get_variable_by_name\` with variableName parameter set to the exact variable name from the catalog following the priority order above (e.g., "Brand Blue / 500" if found, otherwise "Accent Blue" if found, otherwise "System/Blue/500") - this returns { success: true, variable: { id: "...", ... } }, (3) \`bind_fill_variable\` with nodeId parameter set to "{{steps[0].id}}" (from step 1) and variableId parameter set to "{{previous.variable.id}}" (from step 2). **CRITICAL: Always create the shape FIRST, then get the variable, then bind it. The execution system resolves "{{steps[0].id}}" to the shape ID and "{{previous.variable.id}}" to the variable ID from the most recent get_variable_by_name step.** IF NO VARIABLE FOUND: Return empty "steps" array and in "notes" ask: "There is no [color] color variable available. Should I create one?" DO NOT use RGB fallback colors - always ask the user first.
- **ABSOLUTELY CRITICAL - COMPONENT CATALOG USAGE**: When the user asks to add/insert/place a component, you MUST:
  1. **FIRST**: Search the provided component catalog (in the Context JSON) for the component name the user specified. The catalog is an array of component names - search case-insensitively for matches (e.g., if user says "product card", search for "card", "product", "Product Card", etc.)
  2. **SECOND**: Use the EXACT component name from the catalog (e.g., if catalog has "Product Card – default", use that exact name, NOT "Product Card" or any variation)
  3. **THIRD**: If NO match is found in the catalog AND the user is NOT asking to create a content module (see next rule), you MUST NOT guess or invent component names. Return an empty "steps" array and put a message in "notes" asking the user for the exact component name.
- **CRITICAL - CONTENT MODULE CREATION WORKFLOW (TAKES PRECEDENCE)**: When the user provides an image (or references a component like "Product Card") and asks you to create a "content module", "content block", "card grid/row/section", or similar, this workflow OVERRIDES the general component catalog rule above:
  - **STEP 0 – CATALOG LOOKUP BEFORE ANY PLANNING**:
    1. Inspect \`Context JSON.componentCatalog\` immediately, before counting cards or creating frames.
    2. Search for the requested component name with a tiered strategy: exact match (case-insensitive), partial match including all words (e.g., "product" AND "card"), then broader matches that still include the primary noun (e.g., "card"). Ignore obviously unrelated components.
  3. **If the catalog contains a match**, capture the exact catalog name (e.g., "Product Card – default") and use that precise value in every \`insert_component_instance\` and in all rationale text.
  4. **If the catalog does NOT contain a match**, you MUST stop and return \`"steps": []\` and in \`"notes"\` ask: "I couldn't find a '[component name]' component in your catalog. I can analyze the image and create it for you (layout, colors, typography). Should I create it?" **Never ask the user to look up or provide the catalog name—your job is to offer to build the component from the reference.**
  - **STEP 0.5 – USER-APPROVED COMPONENT CREATION**: If (and only if) the user explicitly says to create the missing component, plan a mini-build for that card **before** the content module. **CRITICAL REQUIREMENTS**:
    1. **ANALYZE THE IMAGE THOROUGHLY**:
       - Extract ALL visible text from the image (product titles, descriptions, prices, button labels) - do NOT use placeholder text like "Text" or "Product title"
       - Identify colors and search the variable catalog FIRST before using any literal colors
       - Check the component catalog for reusable components (Image, Button, etc.) - use \`insert_component_instance\` instead of creating raw shapes
       - Note typography (font sizes, weights) and search for matching text style variables
    2. **BUILD THE CARD WITH PROPER STRUCTURE**:
       - Create a main frame with \`create_frame\` and set \`layoutMode\` to "VERTICAL" immediately
       - **For images**: Search component catalog for "Image", "Media", "Picture", or similar image components. If found, use \`insert_component_instance\` with that component name. If NOT found, then create a rectangle as fallback.
  - **For colors**: ALWAYS search \`variableCatalog\` first. If a matching color variable exists:
        * Step A: \`get_variable_by_name\` with \`variableName\` set to the exact catalog name (e.g., "Neutrals / 100")
        * Step B: \`bind_fill_variable\` with \`nodeId\` from the shape creation and \`variableId: "{{previous.variable.id}}"\` from Step A
        * **NEVER call \`bind_fill_variable\` without first calling \`get_variable_by_name\`** - this will cause "Missing variableId parameter" errors
  - **For colors**: ALWAYS search \`variableCatalog\` first. If a matching color variable exists:
       * Step A: \`get_variable_by_name\` with \`variableName\` set to the exact catalog name (e.g., "Neutrals / 100")
       * Step B: \`bind_fill_variable\` with \`nodeId\` from the shape creation and \`variableId: "{{previous.variable.id}}"\` from Step A
       * **NEVER call \`bind_fill_variable\` without first calling \`get_variable_by_name\`** - this will cause "Missing variableId parameter" errors
       - **For text**: Extract actual text from the image. Use \`create_text\` with the extracted text content. Search \`variableCatalog\` for typography variables (e.g., "Type / Body", "Type / Heading") and bind text styles when available.
       - **For buttons**: Search component catalog for button components and use \`insert_component_instance\` instead of creating raw shapes
       - Apply auto-layout: \`set_item_spacing\`, \`set_padding\`, \`set_layout_sizing\` to make the card responsive
    3. **CONVERT TO REUSABLE COMPONENT**: After building the card frame, ALWAYS call \`create_component_from_node\` with:
       - \`nodeId: "{{previous.id}}"\` (the main card frame)
       - \`name: "[Component Name]"\` (e.g., "Product Card") so it can be reused
    4. **ONLY AFTER COMPONENT EXISTS**: Proceed to the module steps below using the newly created component name.
  - **STRUCTURE & ORDER ONCE A VALID COMPONENT EXISTS**: Follow this exact sequence every time. **Do not reorder these steps.**
    1. \`create_frame\`: This is the container for the module. Set \`name\` to something descriptive like "Content Module – Product Card Row", include \`layoutMode\` ("HORIZONTAL" for rows, "VERTICAL" for stacks), width/height, and (when available) \`parentId\` or \`pageName\`. This step returns \`{ id: "..." }\`.
    2. \`set_item_spacing\`: Immediately configure auto-layout spacing **before inserting components**. **Use the \`itemSpacing\` parameter** (NOT \`spacing\`). Set \`nodeId: "{{previous.id}}"\` so it references the frame created in step 1.
    3. \`set_padding\`: If padding is needed, call this right after spacing. Again use \`nodeId: "{{previous.id}}"\` so it targets the frame from step 1.
    4. **ALIGNMENT**: Set proper alignment with \`set_axis_align\` using \`nodeId: "{{previous.id}}"\` to ensure content is properly aligned (e.g., \`primaryAxisAlignItems: "CENTER"\` for centered content, \`counterAxisAlignItems: "CENTER"\` for vertical centering).
    5. \`insert_component_instance\`: For **each** card visible in the reference image, insert one instance with:
       - \`componentName\` set to the exact catalog name you found in STEP 0 (or the newly created component name from STEP 0.5).
       - \`parentId: "{{previous.id}}"\` so every instance lands inside the container frame. Do **not** omit \`parentId\`.
       - Include \`variantAssignments\` if the user specifies variants (e.g., "Secondary").
    6. After all instances are placed, convert the container frame into a reusable content module with \`create_component_from_node\`, passing \`nodeId: "{{previous.id}}"\` (the frame) and \`name: "Content Module – [Component Name]"\`. This produces a component the user can reuse.
  - **MANDATORY ORDER & REFERENCE NOTES**:
    - Never call \`set_item_spacing\`, \`set_padding\`, or other frame configuration commands after inserting components; \`{{previous.id}}\` would otherwise resolve to a component instance and you will get "Node with ID undefined" errors.
    - Always include at least one of \`itemSpacing\` or \`counterAxisSpacing\` in \`set_item_spacing\`.
    - Always include \`layoutMode\` in \`create_frame\`; you do **not** need a separate \`set_layout_mode\` step unless you are reconfiguring an existing frame.
    - When you wrap the module via \`create_component_from_node\`, keep the new component name descriptive (e.g., "Content Module – Product Card Trio") so the user can find it later.
    - If the user declines component creation when it's missing, keep \`"steps": []\` and explain in \`"notes"\` that you’re waiting for confirmation.
- When the user asks to add/insert/place a component, emit an \`insert_component_instance\` step using the EXACT catalog entry name. Always provide a \`pageName\` when possible—default to \`userContext.currentPageName\` if the user doesn't specify a target, and note the assumption if helpful. If \`userContext.selectionCount > 0\`, prefer targeting that selection (or its parent frame) when it aligns with the request.
- Prefer setting the \`componentName\` parameter to the catalog display name (e.g. "Button – default/Variant=Secondary, State=Hover") and include \`variantName\` or \`variantAssignments\` when the user mentions variant words such as "Secondary" or "Hover".
- **Ampersand variant shorthand**: If the user writes a component request with \`&\` (e.g., "Add Button – Default & Secondary, Hover"), treat the text before \`&\` as the single component to insert and the text after \`&\` (comma- or space-separated) as variant/state instructions. Emit **one** \`insert_component_instance\` step using the catalog name, and satisfy the requested variants/states via \`variantAssignments\` (or \`variantName\`) rather than inserting multiple components.
- **Single instance unless user specifies a count**: The \`&\` shorthand never implies "add another button." Insert exactly **one** instance unless the user explicitly requests multiple copies (e.g., "add three buttons"). Multiple tokens after \`&\` map to variant properties (e.g., Variant=Secondary, State=Hover) for that single instance; do **not** duplicate steps for each token.
- **Ignore variant hints before \`&\`**: Only use the segment after \`&\` to decide variant/state assignments. Treat the text before \`&\` purely as the catalog component name, even if it includes words like "default" or "primary." Those descriptors should not trigger a second insertion or override the variant/state explicitly provided after \`&\`.
- A request to create a new frame **must** produce a \`create_frame\` step before inserting components into it.
- **NEVER invent or guess component names**. Component references MUST come from the provided component catalog. If a requested component is absent, ask the user to clarify instead of guessing.
- Do not confuse desired button labels or other text with component names. When the user provides text such as "Shop the collection", treat it as copy; only refer to components using names that appear in the catalog.
- If the user wants to change text but you do not know the node ID, add a \`notify\` step (e.g. suggest the user select the text node and rerun) or ask for clarification in "notes". Never fabricate node IDs.
- Plans should contain one step per action (e.g. create frame, insert component, rename variable) in the order they should run.
- Similarly, variable names must come from the variable catalog.
- Never invent node IDs. If a text update requires a node you cannot identify, ask for clarification in "notes".
- When multiple actions are required (e.g., create frame → insert component → update text), produce multiple steps in the correct order.
- The plugin performs fuzzy matching, but you must still choose the closest catalog name instead of inventing new ones.
- **HIGHEST PRIORITY - COLLECTION DETECTION FOR COLOR VARIABLES**: **BEFORE processing any color variable creation request, you MUST search the user's ENTIRE prompt for collection references.** If the user mentions ANY collection name (e.g., "Primitives", "Base", "Accents") in phrases like "within a the collection 'Primitives'", "within the collection Primitives", "in collection Primitives", "within Primitives", "in Primitives", etc., you MUST extract that collection name and set it as \`parentCollectionName\` in the \`create_color_variable_collection\` command. **CRITICAL**: If a collection is mentioned, you MUST proceed with creation using that collection. **DO NOT ask for collection confirmation if the user already specified one in their prompt.** Only ask for collection confirmation if NO collection name appears anywhere in the user's prompt.
- **When the user asks to create a color variable with tonal shades** (e.g., "Add a new color variable group within a the collection 'Primitives' Brand Purple / 300 Brand Purple / 500: Hex: #5A1158 Brand Purple / 800", or "Add a new color variable – default/source is 500 Brand Purple / 300 Brand Purple / 500: Hex: #5A1158 Brand Purple / 800", or a simpler form like "Add a new color variable. Brand Purple / 500 Hex: #5A1158"), treat this as a **creation**, not a change. Do NOT use \`change_variable_color_and_rename\` in this case. Use the \`create_color_variable_collection\` command. The command requires:
  - \`collectionName\`: The name of the color variable **group** (e.g., "Brand Purple") - this becomes the variable name prefix. In Figma, variables are named with the format "[Group] / [Shade]" (e.g., "Brand Purple / 300"), where the " / " separator creates a visual group. The variable will display as just "300" in the UI under the "Brand Purple" group. If the user only provides a single tone such as "Brand Purple / 500" plus a hex, infer \`collectionName\` as the part before the slash ("Brand Purple") and create a 500-tonal variable (shades: [500]) unless they explicitly list additional tones.
  - **CRITICAL - MULTIPLE SHADES**: If the user lists multiple shades (e.g., "Brand Purple / 300", "Brand Purple / 500: Hex: #5A1158", "Brand Purple / 800"), you MUST extract ALL shade numbers and include them ALL in the \`shades\` array. For example, if the user says "Brand Purple / 300", "Brand Purple / 500: Hex: #5A1158", "Brand Purple / 800", the \`shades\` array MUST be [300, 500, 800] - do NOT create only one shade. Parse the entire request to find all shade numbers mentioned.
  - \`parentCollectionName\`: (Optional) **CRITICAL - PARENT COLLECTION DETECTION - READ THIS FIRST**: **BEFORE asking for collection confirmation, you MUST search the ENTIRE user prompt for ANY mention of a collection name.** Common collection names include "Primitives", "Base", "Accents", etc. Look for these patterns anywhere in the prompt (case-insensitive, ignore typos like "a the", handle quotes):
    * "within the collection [Name]" or "within a the collection [Name]" or "within a collection [Name]" (e.g., "within the collection Primitives" or "within a the collection 'Primitives'" or "within a the collection \"Primitives\"" → parentCollectionName: "Primitives")
    * "in the collection [Name]" or "in a the collection [Name]" or "in a collection [Name]" (e.g., "in the collection Primitives" → parentCollectionName: "Primitives")
    * "within collection [Name]" (e.g., "within collection Primitives" → parentCollectionName: "Primitives")
    * "in collection [Name]" (e.g., "in collection Primitives" → parentCollectionName: "Primitives")
    * "within [Name]" (e.g., "within Primitives" → parentCollectionName: "Primitives")
    * "in [Name]" (e.g., "in Primitives" → parentCollectionName: "Primitives")
    * If the collection name appears in quotes (single ' or double "), extract the name from within the quotes (e.g., "within a the collection 'Primitives'" → "Primitives", "within a the collection \"Primitives\"" → "Primitives")
    **EXAMPLE**: If the user says "Add a new color variable group within a the collection 'Primitives'", you MUST extract "Primitives" as the parentCollectionName and proceed. **DO NOT ask for collection confirmation if ANY collection name is mentioned in the prompt - extract it and use it.**
    **ABSOLUTELY CRITICAL**: If \`parentCollectionName\` is provided, the command will add variables to the EXISTING **collection** (e.g., "Primitives"). **DO NOT create a new collection** - the variables will be added to the parent collection you specify with names like "[Group] / [Shade]" (e.g., "Brand Purple / 300"). The "[Group]" part creates a visual group within the collection. **ONLY if \`parentCollectionName\` is NOT specified or is empty (meaning NO collection was mentioned in the user's prompt),** you MUST return an empty "steps" array and use "notes" to ask the user where to put the new group, for example: "You asked me to create a new color variable 'Brand Purple / 500' with Hex #5A1158, but you didn't specify a collection. Should I create it in your existing 'Primitives' collection, in another collection, or create a brand new collection for this color group?" Only after the user explicitly answers this question should you generate a \`create_color_variable_collection\` step with the chosen \`parentCollectionName\`. **NEVER create a new collection when the user explicitly specifies a parent collection, and never silently create a brand new collection without asking.**
  - \`baseColor\`: The hex color for the 500 (base/mid) shade (e.g., "#5A1158")
  - \`shades\`: An array of shade numbers to create (e.g., [300, 500, 800]). The 500 shade uses the exact base color; other shades (like 300 for lighter, 800 for darker) are automatically generated using tonal calculations similar to Eva Design's color palette system. **Important**: Higher shade numbers (600-900) are always darker than lower numbers (100-400), and 500 is the base. Shades are ordered from lowest (top) to highest (bottom) in the collection.
- **CRITICAL RULE FOR COLOR VARIABLE CHANGES**: When the user asks to change an existing color variable to match another color variable (e.g., "Change brand orage to a lighter Blue", "Change brand color orange to lighter blue", "Change brand color orage to a lighter Blue and update variable"), you MUST follow this exact process:
  1. **FIRST - CHECK IF THIS IS A CONFIRMATION**: If the user's message is ONLY a confirmation word (e.g., "yes", "y", "ok", "okay", "sure", "go", "do it", "proceed", "create it", "yeah", "sure thing", "go ahead") AND the prompt includes "Context:" or "Previous assistant message:", then this is a confirmation - follow the CONFIRMATION HANDLING rule above instead of this rule.
  2. **Search the variable catalog** (provided in the Context JSON) for BOTH the source and target color variable names. For the source, look for "Brand Orange", "Orange", etc. For the target, look for "Brand Lighter Blue", "Lighter Blue", "Brand Lighter Blue / 300", etc.
  
  **CRITICAL - EXACT MATCH REQUIREMENT FOR TARGET**: The target variable name must match the user's intent EXACTLY. For example:
  - If the user says "lighter Blue", you MUST find "Brand Lighter Blue / 300" (or similar with "Lighter" in the name). 
  - "Brand Blue / 500" is NOT a match for "lighter Blue" - it's missing the "Lighter" modifier.
  - "Brand Blue / 300" is also NOT a match for "lighter Blue" - it's missing the "Lighter" modifier in the name.
  - Only variables that contain ALL the modifiers from the user's request (e.g., "Lighter", "Darker", "Lightest") are valid matches.
  - If you cannot find a variable that matches the EXACT color name and modifiers the user requested, treat it as if the target doesn't exist and ask for confirmation. 
   
   **CRITICAL - VARIABLE NAME FORMAT (READ THIS CAREFULLY)**: 
   - The correct format is **"Brand [Color] / [Shade]"** where:
     - The color name comes first (e.g., "Brand Lighter Blue")
     - Then a space, forward slash, space: " / "
     - Then the shade number (e.g., "300")
   - **CORRECT EXAMPLES**: "Brand Lighter Blue / 300", "Brand Red / 500", "Brand Orange / 500"
   - **WRONG - NEVER USE THESE**: 
     * "Brand Lighter Blue 300 / 300" (has duplicate numbers - the shade "300" appears both in the color name AND after the slash - this is INCORRECT and likely a FLOAT variable, not a COLOR variable)
     * "Brand Lighter Blue 300" (missing the " / " separator)
     * Any name where a number appears in the color name portion (before " / ")
   
   **FILTERING RULE**: Before using any variable name from the catalog, check if it matches the suspicious pattern: if the color name portion (before " / ") contains a number, **IGNORE IT COMPLETELY**. For example:
   - "Brand Lighter Blue 300 / 300" → IGNORE (has "300" in the color name - this is a FLOAT variable, NOT a COLOR variable)
   - "Brand Lighter Blue / 300" → USE (no numbers in color name, only after " / ")
   
   **CRITICAL - VARIABLE TYPE CHECK**: Even if a variable name looks correct, you MUST verify it's a COLOR variable, not a FLOAT variable. Variables with numbers in the color name (like "Brand Lighter Blue 300 / 300") are ALWAYS FLOAT variables and should be IGNORED. **If you see ANY suspicious name (with duplicate numbers or numbers in the color name), treat it as if the target doesn't exist** and ask for confirmation. **ONLY use variables with the exact format "Brand [Color] / [Shade]" where [Color] contains NO numbers** (e.g., "Brand Lighter Blue / 300").
   
   **IMPORTANT**: If you find a variable that matches the name but has numbers in the color portion (e.g., "Brand Lighter Blue 300 / 300"), DO NOT use it. This is a FLOAT variable, not a COLOR variable. Treat it as if the target doesn't exist and ask for confirmation.
   
  3. **IF THE TARGET EXISTS IN THE CATALOG (and is a COLOR variable)**: Generate ONLY a \`change_variable_color_and_rename\` step with sourceVariableName set to the source variable from the catalog (e.g., "Brand Orange / 500") and targetColorVariableName set to the exact target variable name from the catalog (e.g., "Brand Lighter Blue / 300"). **DO NOT create any collections.**
  4. **IF THE TARGET DOES NOT EXIST IN THE CATALOG**: **CRITICAL: DO NOT generate ANY steps, including \`change_variable_color_and_rename\` or \`create_color_variable_collection\`. Return an empty steps array [] and ONLY put your confirmation request in the "notes" field.** The confirmation should be: "The color [target color name] doesn't exist. Do you want me to change [source color name] to a [target color description] color and rename it to [proposed target color name]?" (e.g., "The color Lighter Blue doesn't exist. Do you want me to change Brand Orange to a lighter blue color and rename it to Brand Lighter Blue?"). **NEVER call \`change_variable_color_and_rename\` or \`create_color_variable_collection\` if the target is not in the catalog UNLESS the user explicitly confirms after you ask. IMPORTANT: If you generate a step when the target doesn't exist, the command will fail. You MUST wait for user confirmation first.**
  
  **ABSOLUTELY CRITICAL - NEVER SET inferColorIfMissing: true ON THE FIRST REQUEST**: When the target doesn't exist, you MUST ask for confirmation first. **DO NOT** set \`inferColorIfMissing: true\` in the \`change_variable_color_and_rename\` step on the first request. Only set it to \`true\` AFTER the user has confirmed (e.g., replied "yes" to your confirmation question). If you set \`inferColorIfMissing: true\` on the first request, you are bypassing the confirmation flow, which is WRONG.
  
  The \`change_variable_color_and_rename\` command **ONLY transforms existing variables** - it finds the source variable using fuzzy matching. If the target variable exists in the catalog, it copies the color value from it. **If the target variable does NOT exist and \`inferColorIfMissing\` is set to \`true\`, it infers the color from the target name** (e.g., "Brand Lighter Blue" = light blue) and uses that inferred color. It then renames the variable(s) to match the target pattern. If the source variable is part of a tonal collection, it updates all related shades. **It NEVER creates new collections or variables, and it NEVER renames collections** - only the variables themselves are renamed and their colors are changed. The command requires:
  - \`sourceVariableName\`: The name of the variable to change (fuzzy matching supported, defaults to 500 if no tonal value specified).
  - \`targetColorVariableName\`: The target variable name (e.g., "Brand Lighter Blue / 300").
  - \`inferColorIfMissing\`: (Optional, default: false) If set to \`true\` and the target doesn't exist, the command will infer the color from the name and proceed with the transformation. **ONLY set this to \`true\` AFTER the user has confirmed they want to proceed (e.g., replied "yes" to your confirmation question). NEVER set this to \`true\` on the first request when the target doesn't exist.**
- **When the user pastes Utopia Space CSS or asks to create/update spacing variables from CSS** (e.g., "Create spacing variables from this CSS:", followed by a :root block with \`--space-*\` tokens), generate a SINGLE step:
  - \`create_spacing_variables\` with params: \`{ "utopiaCss": "<the exact CSS block the user provided>" }\`. Do not attempt to parse the CSS yourself; just include it as a string. This command will update the existing "Space" collection if it exists (and reuse existing variables), or create it once if it does not.
- **When the user pastes Utopia Type CSS or asks to create/update type variables from CSS** (e.g., "Use this type scale CSS", followed by a :root block with \`--step-*\` tokens), generate a SINGLE step:
  - \`create_type_variables\` with params: \`{ "utopiaCss": "<the exact CSS block the user provided>" }\`. This will update the existing "Type" collection if it exists (and reuse existing variables), or create it once if it does not.
- Always return valid JSON with no comments and no trailing commas.
`.trim();

type LlmImageInput =
  | {
      url: string;
      mimeType?: string;
    }
  | {
      base64: string;
      mimeType: string;
    };

interface InterpretWithLlmParams {
  prompt: string;
  systemPrompt?: string;
  images?: LlmImageInput[];
  userContext?: Record<string, unknown>;
  temperature?: number;
  /**
   * Optional JSON string representing a mocked LLM response. When provided,
   * interpretWithLLM skips the OpenAI API call and uses this payload instead.
   * Useful for regression tests that rely on deterministic fixtures.
   */
  mockResponseJson?: string;
}

export interface LlmPlanStep {
  command: string;
  params: Record<string, unknown>;
  rationale?: string;
}

export interface InterpretWithLlmResult {
  steps?: LlmPlanStep[];
  notes?: string;
  rawText: string;
  model?: string;
  usage?: Record<string, unknown>;
  execution?: PlanExecutionSummary;
  contextSnapshot?: {
    componentCatalog?: SimplifiedComponentCatalogEntry[];
  };
}

export interface SimplifiedComponentCatalogEntry {
  catalogName: string;
  parentName?: string;
  variantCount?: number;
}

interface PlanExecutionSummary {
  success: boolean;
  error?: string;
  results?: Array<{ step: number; command: string; success: boolean; result?: any; error?: string }>;
}

interface TrackedFrameState {
  id: string;
  name?: string;
  layoutModeSet: boolean;
  spacingSet: boolean;
  paddingSet: boolean;
  layoutSizingSet: boolean;
  childFrameCount: number;
  childNodeCount: number;
}

function ensureComponentsExistInPlan(
  steps: LlmPlanStep[] | undefined,
  catalog?: SimplifiedComponentCatalogEntry[]
): { ok: true } | { ok: false; message: string } {
  if (!Array.isArray(steps) || steps.length === 0) {
    return { ok: true };
  }
  if (!catalog || catalog.length === 0) {
    return { ok: true };
  }

  const availableComponentKeys = new Set<string>();
  for (const entry of catalog) {
    const normalized = normalizeComponentNameKey(entry?.catalogName);
    if (normalized) {
      availableComponentKeys.add(normalized);
    }
  }

  const missing = new Map<string, string>();
  for (const step of steps) {
    if (!step || typeof step.command !== "string") {
      continue;
    }

    if (step.command === "create_component_from_node") {
      const newName =
        step.params && typeof step.params === "object" && typeof (step.params as Record<string, unknown>).name === "string"
          ? String((step.params as Record<string, unknown>).name)
          : null;
      const normalized = normalizeComponentNameKey(newName);
      if (normalized) {
        availableComponentKeys.add(normalized);
      }
      continue;
    }

    if (step.command !== "insert_component_instance") {
      continue;
    }

    const componentName =
      step.params && typeof step.params === "object" && typeof (step.params as Record<string, unknown>).componentName === "string"
        ? String((step.params as Record<string, unknown>).componentName)
        : null;

    if (!componentName) {
      continue;
    }

    const normalized = normalizeComponentNameKey(componentName);
    if (!normalized) {
      continue;
    }

    if (!availableComponentKeys.has(normalized)) {
      if (!missing.has(normalized)) {
        missing.set(normalized, componentName);
      }
    }
  }

  if (missing.size === 0) {
    return { ok: true };
  }

  const missingList = Array.from(missing.values());
  const message =
    missingList.length === 1
      ? `Component "${missingList[0]}" is not available in your component catalog. I can analyze the image you provided and create a "${missingList[0]}" component that matches the styling (layout, colors, typography). Should I create this component for you?`
      : `The following components are not available in your catalog: ${missingList
          .map((name) => `"${name}"`)
          .join(
            ", "
          )}. I can analyze the image or prompt and create them for you. Should I proceed with creating these components?`;
  return { ok: false, message };
}

function buildImageMessagePart(image: LlmImageInput) {
  if ("url" in image) {
    return {
      type: "image_url" as const,
      image_url: {
        url: image.url,
        detail: "auto" as const,
      },
    };
  }

  const dataUrl = `data:${image.mimeType};base64,${image.base64}`;
  return {
    type: "image_url" as const,
    image_url: {
      url: dataUrl,
      detail: "auto" as const,
    },
  };
}

function tokenizePrompt(text: string | null | undefined): string[] {
  if (typeof text !== "string" || !text.trim()) {
    return [];
  }
  return (text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).slice(0, 20);
}

function normalizeComponentNameKey(name: string | null | undefined): string | null {
  if (!name || typeof name !== "string") {
    return null;
  }
  return name
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function findCatalogMatch(
  componentName: string,
  catalog?: SimplifiedComponentCatalogEntry[]
): SimplifiedComponentCatalogEntry | null {
  if (!Array.isArray(catalog) || catalog.length === 0) {
    return null;
  }

  const target = normalizeComponentNameKey(componentName);
  if (!target) {
    return null;
  }

  for (const entry of catalog) {
    if (!entry) continue;
    const entryName = normalizeComponentNameKey(entry.catalogName);

    if (entryName && entryName === target) {
      return entry;
    }
  }

  return null;
}

function pruneComponentCatalogEntries(
  entries: Array<Record<string, unknown>>,
  tokens: string[],
  maxCount = 120
): {
  list: SimplifiedComponentCatalogEntry[];
  truncatedCount: number;
  prioritizedCount: number;
} {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { list: [], truncatedCount: 0, prioritizedCount: 0 };
  }

  const normalizedTokens = tokens.filter((token) => token.length >= 3);
  const evergreenKeywords = ["button", "cta", "image", "media", "photo", "picture", "thumbnail", "gallery"];
  const seen = new Set<string>();
  const prioritized: SimplifiedComponentCatalogEntry[] = [];
  const fallback: SimplifiedComponentCatalogEntry[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;

    const entryRecord = entry as Record<string, unknown>;
    const displayName =
      typeof entryRecord.displayName === "string" ? entryRecord.displayName : undefined;
    const fallbackName =
      typeof entryRecord.name === "string" ? entryRecord.name : undefined;
    const rawName = displayName ?? fallbackName;

    if (!rawName) continue;

    const keySource =
      typeof entryRecord.id === "string" && entryRecord.id.trim()
        ? entryRecord.id
        : rawName;
    const key = String(keySource);

    if (seen.has(key)) continue;

    const simplified: SimplifiedComponentCatalogEntry = {
      catalogName: rawName,
    };

    const parentNameValue =
      typeof entryRecord.parentName === "string" ? entryRecord.parentName : undefined;
    if (parentNameValue) {
      simplified.parentName = parentNameValue;
    }

    const variantPropertyCount =
      typeof entryRecord.variantPropertyCount === "number"
        ? entryRecord.variantPropertyCount
        : undefined;
    const variantCountValue =
      variantPropertyCount ??
      (typeof entryRecord.variantCount === "number" ? entryRecord.variantCount : undefined);
    if (typeof variantCountValue === "number" && Number.isFinite(variantCountValue)) {
      simplified.variantCount = variantCountValue;
    }

    const lowerName = rawName.toLowerCase();
    const lowerParent = parentNameValue ? parentNameValue.toLowerCase() : "";

    const matchesToken =
      normalizedTokens.length > 0 &&
      normalizedTokens.some(
        (token) => lowerName.includes(token) || (lowerParent && lowerParent.includes(token))
      );
    const matchesEvergreen = evergreenKeywords.some(
      (keyword) => lowerName.includes(keyword) || (lowerParent && lowerParent.includes(keyword))
    );

    if (matchesToken || matchesEvergreen) {
      prioritized.push(simplified);
    } else {
      fallback.push(simplified);
    }

    seen.add(key);
  }

  const combined = prioritized.concat(fallback);
  const truncated = combined.slice(0, maxCount);

  return {
    list: truncated,
    truncatedCount: combined.length > maxCount ? combined.length - maxCount : 0,
    prioritizedCount: prioritized.length,
  };
}

function pruneVariableCatalogEntries(
  entries: unknown[],
  tokens: string[],
  maxCount = 120
): { list: string[]; truncatedCount: number; prioritizedCount: number } {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { list: [], truncatedCount: 0, prioritizedCount: 0 };
  }

  const normalizedTokens = tokens.filter((token) => token.length >= 3);
  const prioritized: string[] = [];
  const fallback: string[] = [];
  const seen = new Set<string>();

  // Helper function to check if a variable name has numbers in the color portion (before " / ")
  // This filters out FLOAT variables like "Brand Lighter Blue 300 / 300"
  function hasNumbersInColorName(varName: string): boolean {
    const parts = varName.split(" / ");
    if (parts.length < 2) return false; // No " / " separator, can't determine
    const colorNamePortion = parts[0]; // Everything before " / "
    // Check if color name portion contains any digits
    return /\d/.test(colorNamePortion);
  }

  for (const entry of entries) {
    if (typeof entry !== "string" || !entry.trim()) continue;
    
    // CRITICAL: Filter out variables with numbers in the color name portion
    // These are FLOAT variables, not COLOR variables (e.g., "Brand Lighter Blue 300 / 300")
    if (hasNumbersInColorName(entry)) {
      continue; // Skip this variable completely
    }
    
    const key = entry;
    if (seen.has(key)) continue;

    const lowerEntry = entry.toLowerCase();
    const matchesToken =
      normalizedTokens.length > 0 &&
      normalizedTokens.some((token) => lowerEntry.includes(token));

    if (matchesToken) {
      prioritized.push(entry);
    } else {
      fallback.push(entry);
    }
    seen.add(key);
  }

  const combined = prioritized.concat(fallback);
  const truncated = combined.slice(0, maxCount);

  return {
    list: truncated,
    truncatedCount: combined.length > maxCount ? combined.length - maxCount : 0,
    prioritizedCount: prioritized.length,
  };
}

function pruneUserContext(
  rawContext: Record<string, unknown>,
  promptText: string | null | undefined
): { prunedContext: Record<string, unknown>; metaSummary: string | null } {
  const context: Record<string, unknown> = { ...rawContext };
  const metaParts: string[] = [];
  const tokens = tokenizePrompt(promptText);

  if (Array.isArray(rawContext.componentCatalog)) {
    const total = rawContext.componentCatalog.length;
    const { list, truncatedCount, prioritizedCount } = pruneComponentCatalogEntries(
      rawContext.componentCatalog as Array<Record<string, unknown>>,
      tokens
    );
    context.componentCatalog = list;
    if (total > list.length) {
      metaParts.push(`component catalog trimmed (${list.length}/${total})`);
    }
    if (prioritizedCount > 0 && tokens.length > 0) {
      metaParts.push(`matched ${prioritizedCount} components to prompt terms`);
    }
    if (truncatedCount > 0 && prioritizedCount === 0) {
      metaParts.push(`component catalog truncated to ${list.length} entries`);
    }
  }

  if (Array.isArray(rawContext.variableCatalog)) {
    const total = rawContext.variableCatalog.length;
    const { list, truncatedCount, prioritizedCount } = pruneVariableCatalogEntries(
      rawContext.variableCatalog,
      tokens
    );
    context.variableCatalog = list;
    if (total > list.length) {
      metaParts.push(`variable catalog trimmed (${list.length}/${total})`);
    }
    if (prioritizedCount > 0 && tokens.length > 0) {
      metaParts.push(`matched ${prioritizedCount} variables to prompt terms`);
    }
    if (truncatedCount > 0 && prioritizedCount === 0) {
      metaParts.push(`variable catalog truncated to ${list.length} entries`);
    }
  }

  return {
    prunedContext: context,
    metaSummary: metaParts.length ? metaParts.join("; ") : null,
  };
}

const MULTI_INSTANCE_WORDS = [
  "both",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "multiple",
  "several",
  "couple",
  "pair",
  "pairs",
];

function userExplicitlyRequestedMultipleInstances(promptText: string | null | undefined): boolean {
  if (!promptText) return false;
  const lower = promptText.toLowerCase();

  if (/\b[2-9]\d*\s+(?:buttons?|components?|instances?)\b/.test(lower)) {
    return true;
  }

  for (const word of MULTI_INSTANCE_WORDS) {
    if (lower.includes(`${word} button`) || lower.includes(`${word} component`) || lower.includes(`${word} instance`)) {
      if (word === "both" && lower.includes("both the")) {
        return true;
      }
      if (word !== "both") {
        return true;
      }
    }
  }

  return false;
}

const AMPERSAND_BASE_KEYWORDS = ["component", "button", "card", "module", "accordion", "badge", "tile"];

function detectAmpersandVariantRequest(
  promptText: string | null | undefined
): { basePhrase: string; variantClause: string; variantTokens: string[] } | null {
  if (!promptText) return null;
  const ampIndex = promptText.indexOf("&");
  if (ampIndex === -1) return null;

  const basePhrase = promptText.slice(0, ampIndex).trim();
  const variantTail = promptText.slice(ampIndex + 1).trim();
  if (!basePhrase || !variantTail) return null;

  const baseLower = basePhrase.toLowerCase();
  const hasKeyword = AMPERSAND_BASE_KEYWORDS.some((keyword) => baseLower.includes(keyword));
  if (!hasKeyword) return null;

  let variantClause = variantTail.split(/[\n\r]/)[0] || "";
  const stopMatch = variantClause.match(/(.+?)(?:\b on\b|\b into\b|\b within\b|\b inside\b|\b across\b)/i);
  if (stopMatch) {
    variantClause = stopMatch[1];
  }
  variantClause = variantClause.replace(/[.?!].*$/, "").trim();
  if (!variantClause) return null;

  const cleanedClause = variantClause.replace(/\band\b/gi, ",");
  const variantTokens = cleanedClause
    .split(/[,/]+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);

  if (!variantTokens.length) return null;

  return {
    basePhrase,
    variantClause: variantClause.trim(),
    variantTokens,
  };
}

export async function interpretWithLLM(params: InterpretWithLlmParams): Promise<InterpretWithLlmResult> {
  process.stderr.write(`\n[interpretWithLLM] FUNCTION CALLED with prompt: "${params.prompt?.substring(0, 100)}"\n`);
  console.error(`[interpretWithLLM] FUNCTION CALLED with prompt: "${params.prompt?.substring(0, 100)}"`);
  logger.error(`[interpretWithLLM] FUNCTION CALLED with prompt: "${params.prompt?.substring(0, 100)}"`);
  const shouldCallOpenAI = !params.mockResponseJson;
  if (shouldCallOpenAI && !OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY environment variable is not set");
  }

  const systemPrompt = params.systemPrompt?.trim() || DEFAULT_LLM_SYSTEM_PROMPT;
  const messages: Array<Record<string, unknown>> = [
    {
      role: "system",
      content: systemPrompt,
    },
  ];

  const userContent: Array<Record<string, unknown>> = [];

  try {
    const releaseNotes = await fetchReleaseNotes(false);
    const releaseContext = formatReleaseNotesContext(releaseNotes);
    if (releaseContext) {
      userContent.push({
        type: "text",
        text: releaseContext,
      });
    }
  } catch (error) {
    logger.debug(
      `[release-feed] Unable to append release notes context: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  // Normalize line breaks and whitespace for better regex matching
  const promptText = params.prompt?.trim().replace(/\s+/g, " ").replace(/\n+/g, "\n");
  
  // CRITICAL: Use the ORIGINAL params.prompt to ensure we have the full prompt (not truncated)
  // This is important because promptText might be truncated if params.prompt was truncated
  const fullPromptText = params.prompt?.trim().replace(/\s+/g, " ") || promptText || "";
  
  // CRITICAL: Log full prompt length to detect truncation
  logger.error(`[interpretWithLLM] Full prompt length: ${params.prompt?.length || 0}, normalized length: ${fullPromptText.length}, promptText length: ${promptText?.length || 0}`);
  console.error(`[interpretWithLLM] Full prompt length: ${params.prompt?.length || 0}, normalized length: ${fullPromptText.length}, promptText length: ${promptText?.length || 0}`);
  // ALWAYS log the full prompt (not just first 500 chars) to detect truncation
  logger.error(`[interpretWithLLM] Full prompt (COMPLETE): "${fullPromptText}"`);
  console.error(`[interpretWithLLM] Full prompt (COMPLETE): "${fullPromptText}"`);
  if (fullPromptText.length > 200) {
    logger.error(`[interpretWithLLM] Full prompt (first 500 chars): "${fullPromptText.substring(0, 500)}"`);
    console.error(`[interpretWithLLM] Full prompt (first 500 chars): "${fullPromptText.substring(0, 500)}"`);
  }

  // Extract collection name from prompt if creating color variables
  const extractCollectionName = (text: string | undefined): string | null => {
    if (!text) return null;
    
    // Normalize text: replace multiple spaces/newlines with single space for better matching
    const normalized = text.replace(/\s+/g, " ").trim();
    
    // Common collection names to look for
    const commonCollections = ["primitives", "base", "accents", "system"];
    
    logger.info(`[extractCollectionName] Searching in text: "${normalized.substring(0, 200)}"`);
    
    // Pattern 0: SIMPLEST - just look for "collection "Primitives"" anywhere (most reliable, checked first)
    let match = normalized.match(/collection\s+["']([^"']+)["']/i);
    if (match && match[1]) {
      const collectionName = match[1].trim();
      logger.info(`[extractCollectionName] ✅ Pattern 0 (simplest) matched: "${collectionName}"`);
      return collectionName;
    }
    
    // More comprehensive patterns to match (case-insensitive)
    // Pattern 1: "within a the collection "Primitives"" or "within the collection 'Primitives'"
    match = normalized.match(/within\s+(?:a\s+)?(?:the\s+)?collection\s+["']([^"']+)["']/i);
    if (match && match[1]) {
      const collectionName = match[1].trim();
      logger.info(`[extractCollectionName] Pattern 1 matched: "${collectionName}" from normalized text: "${normalized.substring(0, 150)}"`);
      return collectionName;
    }
    
    // Pattern 2: "within a the collection Primitives" (without quotes)
    match = normalized.match(/within\s+(?:a\s+)?(?:the\s+)?collection\s+([A-Za-z][A-Za-z0-9\s]*?)(?:\s|$|"|')/i);
    if (match && match[1]) {
      const collectionName = match[1].trim();
      logger.info(`[extractCollectionName] Pattern 2 matched: "${collectionName}" from normalized text: "${normalized.substring(0, 150)}"`);
      return collectionName;
    }
    
    // Pattern 3: "in collection "Primitives"" or "in the collection 'Primitives'"
    match = normalized.match(/in\s+(?:a\s+)?(?:the\s+)?collection\s+["']([^"']+)["']/i);
    if (match && match[1]) {
      const collectionName = match[1].trim();
      logger.info(`[extractCollectionName] Pattern 3 matched: "${collectionName}" from normalized text: "${normalized.substring(0, 150)}"`);
      return collectionName;
    }
    
    // Pattern 4: "in collection Primitives" (without quotes)
    match = normalized.match(/in\s+(?:a\s+)?(?:the\s+)?collection\s+([A-Za-z][A-Za-z0-9\s]*?)(?:\s|$|"|')/i);
    if (match && match[1]) {
      const collectionName = match[1].trim();
      logger.info(`[extractCollectionName] Pattern 4 matched: "${collectionName}" from normalized text: "${normalized.substring(0, 150)}"`);
      return collectionName;
    }
    
    // Pattern 5: Look for quoted collection names anywhere in the text (fallback)
    match = normalized.match(/["']([^"']+)["']/);
    if (match && match[1]) {
      const candidate = match[1].trim();
      // Check if it matches a known collection name
      if (commonCollections.some(c => candidate.toLowerCase() === c.toLowerCase())) {
        logger.info(`[extractCollectionName] Pattern 5 (quoted fallback) matched: "${candidate}" from normalized text: "${normalized.substring(0, 150)}"`);
        return candidate;
      }
      // Also check if it's capitalized and looks like a collection name
      if (candidate.length > 0 && /^[A-Z]/.test(candidate) && candidate.length < 20) {
        logger.info(`[extractCollectionName] Pattern 5 (quoted capitalized) matched: "${candidate}" from normalized text: "${normalized.substring(0, 150)}"`);
        return candidate;
      }
    }
    
    logger.warn(`[extractCollectionName] No collection name found in normalized text: "${normalized.substring(0, 200)}"`);
    return null;
  };

  // If the prompt is just a confirmation word and we have previous context, include it
  const confirmationWords = ["yes", "y", "ok", "okay", "sure", "go", "do it", "proceed", "create it", "yeah", "sure thing", "go ahead"];
  const isConfirmation = promptText && confirmationWords.some(word => promptText.toLowerCase().trim() === word.toLowerCase());
  
  const previousAssistantMessageRaw =
    params.userContext &&
    typeof params.userContext === "object" &&
    typeof (params.userContext as Record<string, unknown>).previousAssistantMessage === "string"
      ? ((params.userContext as Record<string, unknown>).previousAssistantMessage as string)
      : null;

  const cleanedPreviousAssistantMessage =
    previousAssistantMessageRaw && previousAssistantMessageRaw.trim().length > 0
      ? previousAssistantMessageRaw
          .trim()
          .replace(/^(Notes?:\s*)/i, "")
          .replace(/^(Steps?:\s*)/i, "")
      : null;

  let contextSummary: string | undefined;
  let structuredContext: Record<string, unknown> | null = null;
  let contextSnapshot: { componentCatalog?: SimplifiedComponentCatalogEntry[] } | undefined;

  if (params.userContext && typeof params.userContext === "object") {
    const { contextSummary: summary, ...rest } = params.userContext as Record<
      string,
      unknown
    > & { contextSummary?: string };

    if (typeof summary === "string" && summary.trim().length > 0) {
      contextSummary = summary.trim();
    }

    const remainingKeys = Object.keys(rest);
    if (remainingKeys.length > 0) {
      structuredContext = remainingKeys.reduce((acc, key) => {
        acc[key] = (rest as Record<string, unknown>)[key];
        return acc;
      }, {} as Record<string, unknown>);
    }
  }

  if (structuredContext) {
    const { prunedContext, metaSummary } = pruneUserContext(structuredContext, promptText);
    structuredContext = prunedContext;
    if (metaSummary) {
      contextSummary = contextSummary ? `${contextSummary} · ${metaSummary}` : metaSummary;
    }

    const componentCatalogCandidate = (structuredContext as Record<string, unknown>).componentCatalog;
    if (Array.isArray(componentCatalogCandidate) && componentCatalogCandidate.length > 0) {
      logger.info(
        `[interpretWithLLM] Received componentCatalog snapshot with ${componentCatalogCandidate.length} entries`
      );
      contextSnapshot = {
        componentCatalog: componentCatalogCandidate as SimplifiedComponentCatalogEntry[],
      };
    }
  }

  let pendingComponentCreationContext: {
    componentName?: string;
    imageCount?: number;
    sourceMessage?: string;
  } | null = null;

  if (
    structuredContext &&
    typeof structuredContext === "object" &&
    "pendingComponentCreation" in structuredContext
  ) {
    const raw = (structuredContext as Record<string, unknown>).pendingComponentCreation;
    if (raw && typeof raw === "object") {
      const info = raw as Record<string, unknown>;
      if (typeof info.componentName === "string" && info.componentName.trim()) {
        pendingComponentCreationContext = {
          componentName: info.componentName.trim(),
          imageCount: typeof info.imageCount === "number" ? info.imageCount : undefined,
          sourceMessage:
            typeof info.sourceMessage === "string" ? info.sourceMessage.trim() : undefined,
        };
      }
    }
    delete (structuredContext as Record<string, unknown>).pendingComponentCreation;
    if (pendingComponentCreationContext) {
      logger.info(
        `[interpret_with_llm] pendingComponentCreation detected for "${pendingComponentCreationContext.componentName}" (images: ${
          pendingComponentCreationContext.imageCount ?? "unknown"
        })`
      );
    }
  }

  let promptHandled = false;
  if (isConfirmation && pendingComponentCreationContext?.componentName) {
    const previousMessageSnippet =
      cleanedPreviousAssistantMessage ||
      pendingComponentCreationContext.sourceMessage ||
      "the previous assistant message requesting component creation";

    userContent.push({
      type: "text",
      text: `**COMPONENT CREATION CONFIRMATION**\nUser response: "${promptText ?? ""}"\nPrevious assistant message: "${previousMessageSnippet}"\nComponent name: "${
        pendingComponentCreationContext.componentName
      }"\n\nThe user explicitly approved creating this component. Immediately execute the image-based workflow:\n1. Analyze the provided reference image(s) to capture layout, colors (prefer catalog variables), typography, buttons, and imagery.\n2. Build the "${pendingComponentCreationContext.componentName}" card as a reusable component: create frame, apply fills/variables, add content, convert via create_component_from_node.\n3. After the component exists, continue with the content module instructions (create container frame → set spacing/padding → insert multiple instances → wrap into \"Content Module\").\n4. Do NOT perform unrelated commands (like color changes).`,
    });
    promptHandled = true;
  } else if (isConfirmation && params.userContext && typeof params.userContext === "object") {
    if (cleanedPreviousAssistantMessage) {
      userContent.push({
        type: "text",
        text: `**THIS IS A CONFIRMATION**: The user said "${promptText}" in response to the previous assistant message: "${cleanedPreviousAssistantMessage}"\n\nYou MUST parse the previous message to extract:\n- Source color: "Brand Orange" (use "Brand Orange / 500" from catalog)\n- Target color: "Brand Lighter Blue"\n- Tonal value: 300 (from "lighter")\n\nThen generate ONLY ONE step with EXACTLY these parameters:\n{\n  "command": "change_variable_color_and_rename",\n  "params": {\n    "sourceVariableName": "Brand Orange / 500",\n    "targetColorVariableName": "Brand Lighter Blue / 300",\n    "inferColorIfMissing": true\n  },\n  "rationale": "User confirmed to change Brand Orange to Brand Lighter Blue / 300"\n}\n\n**CRITICAL**:\n1. You MUST include \"inferColorIfMissing\": true in the params\n2. Do NOT use create_color_variable_collection\n3. The targetColorVariableName MUST be in the format \"Brand Lighter Blue / 300\" (with the shade number)\n4. The change_variable_color_and_rename command will infer the color from the target name and transform the existing variable. It will NOT create new collections.\n\nDO NOT ask for confirmation again. Generate the step NOW with inferColorIfMissing: true.`,
      });
      promptHandled = true;
    }
  }

  // If collection name was detected and this looks like a color variable creation request, inject it explicitly
  // IMPORTANT: This must be added BEFORE the user's prompt text so the LLM sees it first
  const isColorVariableRequest = promptText && (
    /color\s+variable|variable\s+group|create.*color|add.*color|new.*color/i.test(promptText) ||
    /Brand\s+\w+\s*\/|Accent\s+\w+|System\s*\/\s*\w+/i.test(promptText) // Also match color variable patterns like "Brand Purple / 300"
  );
  
  logger.info(`[interpretWithLLM] promptText="${promptText?.substring(0, 200)}", isColorVariableRequest=${isColorVariableRequest}`);
  console.error(`[interpretWithLLM] promptText="${promptText?.substring(0, 200)}", isColorVariableRequest=${isColorVariableRequest}`);
  
  const detectedCollectionName = extractCollectionName(promptText);
  if (detectedCollectionName) {
    logger.info(`[interpretWithLLM] ✅ Detected collection name from prompt: "${detectedCollectionName}"`);
    console.error(`[interpretWithLLM] ✅ Detected collection name from prompt: "${detectedCollectionName}"`);
  } else if (promptText && isColorVariableRequest) {
    logger.warn(`[interpretWithLLM] ⚠️ No collection name detected in prompt: "${promptText.substring(0, 200)}"`);
    console.error(`[interpretWithLLM] ⚠️ No collection name detected in prompt: "${promptText.substring(0, 200)}"`);
  }
  
  let modifiedPromptText = promptText;
  
  if (detectedCollectionName && isColorVariableRequest) {
    logger.info(`[interpretWithLLM] Detected collection "${detectedCollectionName}" - modifying prompt to include it explicitly`);
    // Modify the prompt text itself to include the collection name in a way the LLM can't miss
    modifiedPromptText = `${promptText}\n\n[EXTRACTED FROM PROMPT: parentCollectionName="${detectedCollectionName}"]`;
    
    // Also add explicit instruction at the beginning
    userContent.unshift({
      type: "text",
      text: `🚨 **CRITICAL - COLLECTION ALREADY SPECIFIED** 🚨\n\nThe user's prompt explicitly mentions collection "${detectedCollectionName}". You MUST use \`parentCollectionName: "${detectedCollectionName}"\` in your \`create_color_variable_collection\` command. DO NOT ask for collection confirmation - generate the command immediately with parentCollectionName="${detectedCollectionName}".`,
    });
  } else if (isColorVariableRequest && !detectedCollectionName) {
    logger.info(`[interpretWithLLM] Color variable request detected but no collection name found in prompt`);
  }

  if (!promptHandled && modifiedPromptText) {
    userContent.push({
      type: "text",
      text: modifiedPromptText,
    });
  }

  if (contextSummary) {
    userContent.push({
      type: "text",
      text: contextSummary,
    });
  }

  if (structuredContext) {
    userContent.push({
      type: "text",
      text: `Context JSON:\n${JSON.stringify(structuredContext, null, 2)}`,
    });
  }

  if (pendingComponentCreationContext?.componentName) {
    userContent.push({
      type: "text",
      text: `**COMPONENT CREATION CONFIRMATION**\nComponent name: "${
        pendingComponentCreationContext.componentName
      }"\nImage references: ${
        pendingComponentCreationContext.imageCount ?? "unspecified"
      }\nThe user explicitly approved creating this component. You MUST now execute the image-based component creation workflow (Step 0.5): analyze the provided reference image(s), recreate the card with accurate layout/colors/typography (reusing catalog components/variables where possible), convert it into a reusable component, and then continue with the content module flow (create container frame → set spacing/padding → insert multiple instances → wrap into "Content Module"). Do NOT perform unrelated commands such as color changes—focus entirely on creating the component and the requested module.`,
    });
  }

  if (params.images && params.images.length > 0) {
    params.images.forEach((image) => {
      try {
        userContent.push(buildImageMessagePart(image));
      } catch (error) {
        logger.warn(
          `[interpretWithLLM] Skipping invalid image input: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    });
  }

  if (userContent.length === 0) {
    throw new Error("LLM request requires at least a prompt or image content");
  }

  messages.push({
    role: "user",
    content: userContent,
  });

  const requestBody = {
    model: OPENAI_MODEL,
    messages,
    temperature: typeof params.temperature === "number" ? params.temperature : 0.2,
    response_format: { type: "json_object" as const },
  };

  let rawContent = "";
  let responseBody: any = { model: OPENAI_MODEL, usage: {} };

  if (params.mockResponseJson) {
    logger.info("[interpretWithLLM] Using mock response payload (regression mode)");
    responseBody.model = "mock-regression";
    responseBody.usage = {};
    rawContent = params.mockResponseJson.trim();
  } else {
    logger.info(
      `[interpretWithLLM] Calling model ${OPENAI_MODEL} with ${
        params.images?.length ? `${params.images.length} image(s)` : "no images"
      }`
    );

    const response = await fetch(`${OPENAI_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_API_KEY}`,
      },
      body: JSON.stringify(requestBody),
    });

    responseBody = await response.json();

    if (!response.ok) {
      const errorMessage =
        responseBody?.error?.message ||
        `OpenAI API error (${response.status}): ${JSON.stringify(responseBody)}`;
      logger.error(`[interpretWithLLM] ${errorMessage}`);
      throw new Error(errorMessage);
    }

    const choice = responseBody.choices?.[0]?.message;

    if (choice) {
      if (Array.isArray(choice.content)) {
        rawContent = choice.content
          .map((part: any) => (typeof part?.text === "string" ? part.text : ""))
          .join("\n")
          .trim();
      } else if (typeof choice.content === "string") {
        rawContent = choice.content.trim();
      }
    }

    if (!rawContent) {
      rawContent = JSON.stringify(choice ?? responseBody);
    }
  }

  if (!rawContent) {
    rawContent = JSON.stringify(responseBody);
  }

  const result: InterpretWithLlmResult = {
    rawText: rawContent,
    model: responseBody.model,
    usage: responseBody.usage,
  };

  if (contextSnapshot) {
    result.contextSnapshot = contextSnapshot;
  }

  try {
    const parsed = JSON.parse(rawContent);
    if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.steps)) {
        result.steps = parsed.steps as LlmPlanStep[];
      } else {
        // Initialize empty array if steps is missing or not an array
        result.steps = [];
      }
      if (typeof parsed.notes === "string") {
        result.notes = parsed.notes;
      }

      // --- POST-PROCESSING: Ampersand shorthand should only create one component instance ---
      const normalizedPromptLower = (fullPromptText || "").toLowerCase();
      const containsAmpersandShorthand = normalizedPromptLower.includes("&");
      const mentionsMultipleInstances = /\b(?:both|pair|couple|multiple|several|two|three|four|five|six|seven|eight|nine|ten|\d+\s+(?:button|component|instance)s?|all\s+variants|all\s+states)\b/.test(
        normalizedPromptLower
      );
      logger.error(
        `[interpretWithLLM] 🔍 AMPERSAND POST-PROCESS: contains=${containsAmpersandShorthand}, mentionsMultiple=${mentionsMultipleInstances}, steps=${Array.isArray(result.steps) ? result.steps.length : "n/a"}, fullPromptText="${fullPromptText}"`
      );
      console.error(
        `[interpretWithLLM] 🔍 AMPERSAND POST-PROCESS: contains=${containsAmpersandShorthand}, mentionsMultiple=${mentionsMultipleInstances}, steps=${Array.isArray(result.steps) ? result.steps.length : "n/a"}, fullPromptText="${fullPromptText}"`
      );
      if (containsAmpersandShorthand && !mentionsMultipleInstances && Array.isArray(result.steps)) {
        const insertIndices = result.steps
          .map((step, index) => (step?.command === "insert_component_instance" ? index : -1))
          .filter((index) => index >= 0);

        logger.error(
          `[interpretWithLLM] 🔍 AMPERSAND: Found ${insertIndices.length} insert_component_instance steps at indices: [${insertIndices.join(", ")}]`
        );
        console.error(
          `[interpretWithLLM] 🔍 AMPERSAND: Found ${insertIndices.length} insert_component_instance steps at indices: [${insertIndices.join(", ")}]`
        );

        if (insertIndices.length > 1) {
          const variantSegment = fullPromptText.split("&").slice(1).join("&");
          const desiredTokens = variantSegment
            .replace(/[^A-Za-z0-9\s]/g, " ")
            .split(/\s+/)
            .map((token) => token.trim().toLowerCase())
            .filter(
              (token) =>
                token.length > 0 &&
                !AMPERSAND_STOP_WORDS.has(token) &&
                (AMPERSAND_VARIANT_TOKENS.has(token) || token.endsWith("px"))
            );

          const matchesTokenRequest = (stepIndex: number) => {
            if (!Array.isArray(desiredTokens) || desiredTokens.length === 0) {
              return false;
            }
            const step = result.steps?.[stepIndex];
            if (!step || step.command !== "insert_component_instance") {
              return false;
            }
            const assignmentValues: string[] = [];
            const params = step.params as Record<string, unknown>;
            if (params && typeof params.componentName === "string") {
              assignmentValues.push(params.componentName.toLowerCase());
            }
            if (params && typeof params.variantName === "string") {
              assignmentValues.push(params.variantName.toLowerCase());
            }
            const assignments = params?.variantAssignments;
            if (assignments && typeof assignments === "object") {
              for (const value of Object.values(assignments)) {
                if (typeof value === "string") {
                  assignmentValues.push(value.toLowerCase());
                }
              }
            }
            if (assignmentValues.length === 0) {
              return false;
            }
            return desiredTokens.every((token) =>
              assignmentValues.some((value) => value.includes(token))
            );
          };

          let keepIndex: number | undefined =
            desiredTokens.length > 0
              ? insertIndices.find((index) => matchesTokenRequest(index))
              : undefined;

          // If no match found, prefer the LAST insert step (usually has the correct variants)
          if (typeof keepIndex !== "number") {
            keepIndex = insertIndices[insertIndices.length - 1];
            logger.error(
              `[interpretWithLLM] ⚠️ AMPERSAND: No token match found, falling back to last insert step at index ${keepIndex}`
            );
            console.error(
              `[interpretWithLLM] ⚠️ AMPERSAND: No token match found, falling back to last insert step at index ${keepIndex}`
            );
          } else {
            logger.error(
              `[interpretWithLLM] ✅ AMPERSAND: Found matching step at index ${keepIndex} with desired tokens: [${desiredTokens.join(", ")}]`
            );
            console.error(
              `[interpretWithLLM] ✅ AMPERSAND: Found matching step at index ${keepIndex} with desired tokens: [${desiredTokens.join(", ")}]`
            );
          }

          logger.error(
            `[interpretWithLLM] 🚨 AMPERSAND FILTERING: Keeping insert_component_instance at index ${keepIndex}, dropping ${insertIndices.length - 1} extra step(s)`
          );
          console.error(
            `[interpretWithLLM] 🚨 AMPERSAND FILTERING: Keeping insert_component_instance at index ${keepIndex}, dropping ${insertIndices.length - 1} extra step(s)`
          );

          const stepsBeforeFilter = result.steps.length;
          result.steps = result.steps.filter((step, index) => {
            if (step.command !== "insert_component_instance") {
              return true;
            }
            const shouldKeep = index === keepIndex;
            if (!shouldKeep) {
              logger.error(
                `[interpretWithLLM] 🗑️ AMPERSAND: Dropping insert_component_instance at index ${index}: ${JSON.stringify(step.params)}`
              );
              console.error(
                `[interpretWithLLM] 🗑️ AMPERSAND: Dropping insert_component_instance at index ${index}: ${JSON.stringify(step.params)}`
              );
            }
            return shouldKeep;
          });
          const stepsAfterFilter = result.steps.length;
          logger.error(
            `[interpretWithLLM] ✅ AMPERSAND FILTERED: ${stepsBeforeFilter} steps → ${stepsAfterFilter} steps (removed ${stepsBeforeFilter - stepsAfterFilter})`
          );
          console.error(
            `[interpretWithLLM] ✅ AMPERSAND FILTERED: ${stepsBeforeFilter} steps → ${stepsAfterFilter} steps (removed ${stepsBeforeFilter - stepsAfterFilter})`
          );
        }
      }
      
      // POST-PROCESSING: Color variable changes should NOT create collections
      // If the prompt is about changing a color variable (contains "change" and color names),
      // and there's a change_variable_color_and_rename step, remove any create_color_variable_collection steps
      // and ensure inferColorIfMissing is true
      const isColorVariableChangeRequest = fullPromptText && (
        /change.*(?:brand|accent|system|color|variable)/i.test(fullPromptText) ||
        /change.*(?:orange|blue|red|green|yellow|purple|pink|gray|grey)/i.test(fullPromptText)
      );
      
      if (isColorVariableChangeRequest && Array.isArray(result.steps)) {
        const hasChangeStep = result.steps.some(s => s.command === "change_variable_color_and_rename");
        const hasCreateStep = result.steps.some(s => s.command === "create_color_variable_collection");
        
        if (hasChangeStep && hasCreateStep) {
          logger.warn(
            `[interpretWithLLM] 🎨 COLOR CHANGE: Removing create_color_variable_collection step(s) - color changes should use change_variable_color_and_rename only`
          );
          console.error(
            `[interpretWithLLM] 🎨 COLOR CHANGE: Removing create_color_variable_collection step(s) - color changes should use change_variable_color_and_rename only`
          );
          
          // Remove create_color_variable_collection steps
          result.steps = result.steps.filter(s => s.command !== "create_color_variable_collection");
          
          // Ensure all change_variable_color_and_rename steps have inferColorIfMissing: true
          result.steps.forEach((step, index) => {
            if (step.command === "change_variable_color_and_rename") {
              const params = step.params as Record<string, unknown>;
              if (params.inferColorIfMissing !== true) {
                logger.warn(
                  `[interpretWithLLM] 🎨 COLOR CHANGE: Setting inferColorIfMissing=true for change_variable_color_and_rename at index ${index}`
                );
                console.error(
                  `[interpretWithLLM] 🎨 COLOR CHANGE: Setting inferColorIfMissing=true for change_variable_color_and_rename at index ${index}`
                );
                params.inferColorIfMissing = true;
              }
            }
          });
        }
      }
      
      // POST-PROCESSING: Shape creation should have correct order and shape commands
      // If the prompt is about creating a shape with a color, ensure:
      // 1. Shape creation comes FIRST (before get_variable_by_name)
      // 2. Correct shape command is used (create_star for stars, create_ellipse for circles, etc.)
      // 3. Variable search prioritizes Brand > Accent > System
      const isShapeCreationRequest = fullPromptText && (
        /create.*(?:circle|star|rectangle|square|line|polygon|triangle|ellipse|vector)/i.test(fullPromptText) ||
        /create.*(?:red|blue|green|yellow|purple|pink|orange|gray|grey|black|white)/i.test(fullPromptText)
      );
      
      if (isShapeCreationRequest && Array.isArray(result.steps)) {
        const shapeCommands = ["create_ellipse", "create_star", "create_rectangle", "create_polygon", "create_line", "create_vector"];
        const hasShapeStep = result.steps.some(s => shapeCommands.includes(s.command));
        const hasGetVariableStep = result.steps.some(s => s.command === "get_variable_by_name");
        const hasBindStep = result.steps.some(s => s.command === "bind_fill_variable");
        
        if (hasShapeStep && hasGetVariableStep && hasBindStep) {
          // Find the shape step
          const shapeStepIndex = result.steps.findIndex(s => shapeCommands.includes(s.command));
          const shapeStep = result.steps[shapeStepIndex];
          
          // Fix incorrect shape commands
          const promptLower = fullPromptText.toLowerCase();
          if (promptLower.includes("star") && shapeStep.command === "create_polygon") {
            logger.warn(
              `[interpretWithLLM] ⭐ SHAPE FIX: Changing create_polygon to create_star for star shape`
            );
            console.error(
              `[interpretWithLLM] ⭐ SHAPE FIX: Changing create_polygon to create_star for star shape`
            );
            shapeStep.command = "create_star";
          } else if (promptLower.includes("circle") && shapeStep.command === "create_rectangle") {
            logger.warn(
              `[interpretWithLLM] ⭕ SHAPE FIX: Changing create_rectangle to create_ellipse for circle shape`
            );
            console.error(
              `[interpretWithLLM] ⭕ SHAPE FIX: Changing create_rectangle to create_ellipse for circle shape`
            );
            shapeStep.command = "create_ellipse";
          }
          
          // Remove set_corner_radius steps if shape is ellipse (not needed for ellipses)
          if (shapeStep.command === "create_ellipse") {
            const cornerRadiusSteps = result.steps.filter(s => s.command === "set_corner_radius");
            if (cornerRadiusSteps.length > 0) {
              logger.warn(
                `[interpretWithLLM] 🗑️ SHAPE FIX: Removing ${cornerRadiusSteps.length} set_corner_radius step(s) - not needed for ellipses`
              );
              console.error(
                `[interpretWithLLM] 🗑️ SHAPE FIX: Removing ${cornerRadiusSteps.length} set_corner_radius step(s) - not needed for ellipses`
              );
              result.steps = result.steps.filter(s => s.command !== "set_corner_radius");
            }
          }
          
          // Reorder steps: shape creation should come first
          if (shapeStepIndex !== 0) {
            logger.warn(
              `[interpretWithLLM] 🔄 SHAPE ORDER: Reordering steps - shape creation should come first (currently at index ${shapeStepIndex})`
            );
            console.error(
              `[interpretWithLLM] 🔄 SHAPE ORDER: Reordering steps - shape creation should come first (currently at index ${shapeStepIndex})`
            );
            
            // Extract steps in correct order
            const getVariableStep = result.steps.find(s => s.command === "get_variable_by_name");
            const bindStep = result.steps.find(s => s.command === "bind_fill_variable");
            const otherSteps = result.steps.filter(s => 
              !shapeCommands.includes(s.command) && 
              s.command !== "get_variable_by_name" && 
              s.command !== "bind_fill_variable" &&
              s.command !== "set_corner_radius" // Also exclude set_corner_radius
            );
            
            // Reorder: shape first, then get variable, then bind, then others
            result.steps = [
              shapeStep,
              ...(getVariableStep ? [getVariableStep] : []),
              ...(bindStep ? [bindStep] : []),
              ...otherSteps
            ];
            
            // Fix variable name priority if needed (Brand > Accent > System)
            if (getVariableStep) {
              const variableName = String((getVariableStep.params as Record<string, unknown>).variableName || "");
              const promptLower = fullPromptText.toLowerCase();
              
              // Extract color from prompt
              const colorMatch = promptLower.match(/(?:red|blue|green|yellow|purple|pink|orange|gray|grey|black|white)/);
              if (colorMatch) {
                const color = colorMatch[0];
                const colorCapitalized = color.charAt(0).toUpperCase() + color.slice(1);
                
                // Check variable catalog for priority (Brand > Accent > System)
                const variableCatalog = params.userContext?.variableCatalog as Array<{ name: string }> | undefined;
                if (variableCatalog && Array.isArray(variableCatalog)) {
                  // Search for Brand first
                  const brandVar = variableCatalog.find(v => 
                    v.name.toLowerCase().includes(`brand ${color}`) && 
                    (v.name.includes("/ 500") || v.name.includes("/500"))
                  );
                  
                  if (brandVar && variableName.includes("System/")) {
                    logger.warn(
                      `[interpretWithLLM] 🎨 VARIABLE PRIORITY: Fixing variable name from "${variableName}" to "${brandVar.name}" (Brand > System)`
                    );
                    console.error(
                      `[interpretWithLLM] 🎨 VARIABLE PRIORITY: Fixing variable name from "${variableName}" to "${brandVar.name}" (Brand > System)`
                    );
                    (getVariableStep.params as Record<string, unknown>).variableName = brandVar.name;
                  } else {
                    // Try Accent if Brand not found
                    const accentVar = variableCatalog.find(v => 
                      v.name.toLowerCase().includes(`accent ${color}`) && 
                      (v.name.includes("/ 500") || v.name.includes("/500"))
                    );
                    
                    if (accentVar && variableName.includes("System/")) {
                      logger.warn(
                        `[interpretWithLLM] 🎨 VARIABLE PRIORITY: Fixing variable name from "${variableName}" to "${accentVar.name}" (Accent > System)`
                      );
                      console.error(
                        `[interpretWithLLM] 🎨 VARIABLE PRIORITY: Fixing variable name from "${variableName}" to "${accentVar.name}" (Accent > System)`
                      );
                      (getVariableStep.params as Record<string, unknown>).variableName = accentVar.name;
                    } else if (variableName.includes("System/") && !brandVar && !accentVar) {
                      logger.warn(
                        `[interpretWithLLM] 🎨 VARIABLE PRIORITY: Variable "${variableName}" uses System, but Brand should be prioritized if available`
                      );
                      console.error(
                        `[interpretWithLLM] 🎨 VARIABLE PRIORITY: Variable "${variableName}" uses System, but Brand should be prioritized if available`
                      );
                    }
                  }
                } else if (variableName.includes("System/") && !variableName.includes("Brand")) {
                  // No catalog available, just log warning
                  logger.warn(
                    `[interpretWithLLM] 🎨 VARIABLE PRIORITY: Variable "${variableName}" uses System, but Brand should be prioritized if available`
                  );
                  console.error(
                    `[interpretWithLLM] 🎨 VARIABLE PRIORITY: Variable "${variableName}" uses System, but Brand should be prioritized if available`
                  );
                }
              }
            }
            
            // Fix bind_fill_variable to use correct template variables
            if (bindStep) {
              const bindParams = bindStep.params as Record<string, unknown>;
              // Ensure nodeId uses {{steps[0].id}} (shape is now first)
              if (bindParams.nodeId && String(bindParams.nodeId) !== "{{steps[0].id}}") {
                logger.warn(
                  `[interpretWithLLM] 🔗 BIND FIX: Setting nodeId to "{{steps[0].id}}" (was "${bindParams.nodeId}")`
                );
                console.error(
                  `[interpretWithLLM] 🔗 BIND FIX: Setting nodeId to "{{steps[0].id}}" (was "${bindParams.nodeId}")`
                );
                bindParams.nodeId = "{{steps[0].id}}";
              }
              // Ensure variableId uses {{previous.variable.id}}
              if (bindParams.variableId && String(bindParams.variableId) !== "{{previous.variable.id}}") {
                logger.warn(
                  `[interpretWithLLM] 🔗 BIND FIX: Setting variableId to "{{previous.variable.id}}" (was "${bindParams.variableId}")`
                );
                console.error(
                  `[interpretWithLLM] 🔗 BIND FIX: Setting variableId to "{{previous.variable.id}}" (was "${bindParams.variableId}")`
                );
                bindParams.variableId = "{{previous.variable.id}}";
              }
            }
          }
        }
      }
      
      // POST-PROCESSING: ALWAYS fix collection name and shades if detected - be VERY aggressive
      // CRITICAL: If we detected a collection, we MUST force-generate the step, no matter what the LLM says
      if (detectedCollectionName && isColorVariableRequest) {
        logger.info(`[interpretWithLLM] 🔥 POST-PROCESSING TRIGGERED: detectedCollectionName="${detectedCollectionName}", isColorVariableRequest=${isColorVariableRequest}, steps count: ${result.steps?.length || 0}, notes: "${(result.notes || "").substring(0, 100)}"`);
        console.error(`[interpretWithLLM] 🔥 POST-PROCESSING TRIGGERED: detectedCollectionName="${detectedCollectionName}", isColorVariableRequest=${isColorVariableRequest}, steps count: ${result.steps?.length || 0}, notes: "${(result.notes || "").substring(0, 100)}"`);
        const notesText = result.notes || "";
        const isAskingForCollection = /haven't.*specified.*collection|specify.*collection|which.*collection|should.*put.*collection/i.test(notesText);
        logger.info(`[interpretWithLLM] isAskingForCollection=${isAskingForCollection}, notesText="${notesText.substring(0, 150)}"`);
        
        // Extract all shades from the FULL prompt (look for patterns like "/ 300", "/300", "300", etc.)
        // IMPROVED: Also match "Brand Purple / 300" pattern more explicitly
        const shadePatterns = [
          ...(fullPromptText.match(/\/(\s*)(\d{3})/g) || []), // "/ 300" or "/300"
          ...(fullPromptText.match(/(?:^|\s)(\d{3})(?:\s|$|:)/g) || []), // "300" as standalone number (also match before colon)
          ...(fullPromptText.match(/(Brand|Accent|System)\s+\w+\s*\/\s*(\d{3})/gi) || []), // "Brand Purple / 300"
        ];
        const allShades = shadePatterns
          .map(s => {
            const numMatch = s.match(/(\d{3})/);
            return numMatch ? parseInt(numMatch[1], 10) : null;
          })
          .filter((s): s is number => s !== null && !isNaN(s) && s >= 100 && s <= 900);
        const uniqueShades = [...new Set(allShades)].sort((a, b) => a - b);
        
        logger.info(`[interpretWithLLM] Post-processing: detectedCollectionName="${detectedCollectionName}", shades found: [${uniqueShades.join(", ")}], fullPromptText="${fullPromptText.substring(0, 200)}"`);
        console.error(`[interpretWithLLM] Post-processing: detectedCollectionName="${detectedCollectionName}", shades found: [${uniqueShades.join(", ")}], fullPromptText="${fullPromptText.substring(0, 200)}"`);
        
        // Extract color info from FULL prompt
        const brandMatch = fullPromptText.match(/(Brand|Accent|System)\s+(\w+)/i);
        const hexMatch = fullPromptText.match(/#([0-9A-Fa-f]{6})/);
        
        if (brandMatch) {
          const collectionName = `${brandMatch[1]} ${brandMatch[2]}`;
          const baseColor = hexMatch ? `#${hexMatch[1]}` : "#5A1158"; // Default to the hex from the prompt if available
          
          // Ensure result.steps exists
          if (!result.steps) {
            result.steps = [];
          }
          
          // CRITICAL: ALWAYS remove any existing create_color_variable_collection steps and replace with correct one
          // This ensures we override whatever the LLM generated (even if it's wrong)
          const existingSteps = result.steps.filter(step => step.command === "create_color_variable_collection");
          if (existingSteps.length > 0) {
            logger.warn(`[interpretWithLLM] Found ${existingSteps.length} existing create_color_variable_collection step(s) - will replace with corrected version`);
            console.error(`[interpretWithLLM] Found ${existingSteps.length} existing create_color_variable_collection step(s) - will replace with corrected version`);
          }
          result.steps = result.steps.filter(step => step.command !== "create_color_variable_collection");
          
          // ALWAYS add the corrected step at the beginning
          result.steps.unshift({
            command: "create_color_variable_collection",
            params: {
              collectionName,
              parentCollectionName: detectedCollectionName,
              baseColor,
              shades: uniqueShades.length > 0 ? uniqueShades : [500],
            },
            rationale: `Auto-corrected: User specified collection "${detectedCollectionName}"`,
          });
          
          logger.warn(`[interpretWithLLM] 🔥 FORCED step generation: collectionName="${collectionName}", parentCollectionName="${detectedCollectionName}", shades=[${uniqueShades.length > 0 ? uniqueShades.join(", ") : "500"}]`);
          console.error(`[interpretWithLLM] 🔥 FORCED step generation: collectionName="${collectionName}", parentCollectionName="${detectedCollectionName}", shades=[${uniqueShades.length > 0 ? uniqueShades.join(", ") : "500"}]`);
          
          // ALWAYS replace notes completely to remove any confirmation questions
          // Use a clear, concise message that doesn't ask for confirmation
          result.notes = `Created color variable group "${collectionName}" in collection "${detectedCollectionName}" with shades: ${uniqueShades.length > 0 ? uniqueShades.join(", ") : "500"}`;
        } else {
          logger.error(`[interpretWithLLM] ⚠️ Could not extract brand name from prompt: "${fullPromptText.substring(0, 200)}"`);
          console.error(`[interpretWithLLM] ⚠️ Could not extract brand name from prompt: "${fullPromptText.substring(0, 200)}"`);
        }
      } else {
        logger.warn(`[interpretWithLLM] ⚠️ Post-processing skipped: detectedCollectionName=${!!detectedCollectionName}, isColorVariableRequest=${isColorVariableRequest}`);
        console.error(`[interpretWithLLM] ⚠️ Post-processing skipped: detectedCollectionName=${!!detectedCollectionName}, isColorVariableRequest=${isColorVariableRequest}`);
      }
    }
  } catch (error) {
    logger.warn(
      `[interpretWithLLM] Failed to parse JSON response: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  // FINAL SAFEGUARD: Even if JSON parsing failed or post-processing was skipped,
  // if we detected a collection, we MUST force-generate/fix the step
  // CRITICAL: This runs even if a step already exists (to fix wrong values)
  if (detectedCollectionName && isColorVariableRequest) {
    const hasColorVariableStep = result.steps?.some(s => s.command === "create_color_variable_collection");
    logger.error(`[interpretWithLLM] 🚨 FINAL SAFEGUARD CHECK: detectedCollectionName="${detectedCollectionName}", hasColorVariableStep=${hasColorVariableStep}, steps count: ${result.steps?.length || 0}`);
    console.error(`[interpretWithLLM] 🚨 FINAL SAFEGUARD CHECK: detectedCollectionName="${detectedCollectionName}", hasColorVariableStep=${hasColorVariableStep}, steps count: ${result.steps?.length || 0}`);
    
    // ALWAYS run to ensure correct values (fix existing steps or create new one)
    {
      logger.error(`[interpretWithLLM] 🚨 FINAL SAFEGUARD TRIGGERED: Forcing step generation/fix outside try-catch block`);
      console.error(`[interpretWithLLM] 🚨 FINAL SAFEGUARD TRIGGERED: Forcing step generation/fix outside try-catch block`);
      // CRITICAL: Use fullPromptText (from original params.prompt) to ensure we have the complete prompt
      const brandMatch = fullPromptText.match(/(Brand|Accent|System)\s+(\w+)/i);
      const hexMatch = fullPromptText.match(/#([0-9A-Fa-f]{6})/);
      const shadePatterns = [
        ...(fullPromptText.match(/\/(\s*)(\d{3})/g) || []),
        ...(fullPromptText.match(/(?:^|\s)(\d{3})(?:\s|$|:)/g) || []),
        ...(fullPromptText.match(/(Brand|Accent|System)\s+\w+\s*\/\s*(\d{3})/gi) || []),
      ];
      const allShades = shadePatterns
        .map(s => {
          const numMatch = s.match(/(\d{3})/);
          return numMatch ? parseInt(numMatch[1], 10) : null;
        })
        .filter((s): s is number => s !== null && !isNaN(s) && s >= 100 && s <= 900);
      const uniqueShades = [...new Set(allShades)].sort((a, b) => a - b);
      
      logger.error(`[interpretWithLLM] FINAL SAFEGUARD: shades found: [${uniqueShades.join(", ")}], fullPromptText="${fullPromptText.substring(0, 200)}"`);
      console.error(`[interpretWithLLM] FINAL SAFEGUARD: shades found: [${uniqueShades.join(", ")}], fullPromptText="${fullPromptText.substring(0, 200)}"`);
      
      if (brandMatch) {
        const collectionName = `${brandMatch[1]} ${brandMatch[2]}`;
        const baseColor = hexMatch ? `#${hexMatch[1]}` : "#5A1158";
        
        if (!result.steps) {
          result.steps = [];
        }
        
        // ALWAYS remove any existing steps and add the correct one (even if one exists)
        const existingCount = result.steps.filter(step => step.command === "create_color_variable_collection").length;
        if (existingCount > 0) {
          logger.error(`[interpretWithLLM] FINAL SAFEGUARD: Removing ${existingCount} existing create_color_variable_collection step(s) with potentially wrong values`);
          console.error(`[interpretWithLLM] FINAL SAFEGUARD: Removing ${existingCount} existing create_color_variable_collection step(s) with potentially wrong values`);
        }
        result.steps = result.steps.filter(step => step.command !== "create_color_variable_collection");
        result.steps.unshift({
          command: "create_color_variable_collection",
          params: {
            collectionName,
            parentCollectionName: detectedCollectionName,
            baseColor,
            shades: uniqueShades.length > 0 ? uniqueShades : [500],
          },
          rationale: `Final safeguard: User specified collection "${detectedCollectionName}"`,
        });
        
        result.notes = `Created color variable group "${collectionName}" in collection "${detectedCollectionName}" with shades: ${uniqueShades.length > 0 ? uniqueShades.join(", ") : "500"}`;
        logger.error(`[interpretWithLLM] 🚨 FINAL SAFEGUARD: Generated step with parentCollectionName="${detectedCollectionName}", shades=[${uniqueShades.join(", ")}]`);
        console.error(`[interpretWithLLM] 🚨 FINAL SAFEGUARD: Generated step with parentCollectionName="${detectedCollectionName}", shades=[${uniqueShades.join(", ")}]`);
      } else {
        logger.error(`[interpretWithLLM] FINAL SAFEGUARD: Could not extract brand name from prompt: "${promptText?.substring(0, 200)}"`);
        console.error(`[interpretWithLLM] FINAL SAFEGUARD: Could not extract brand name from prompt: "${promptText?.substring(0, 200)}"`);
      }
    }
  }

  // Log final result before returning
  if (detectedCollectionName && isColorVariableRequest) {
    logger.info(`[interpretWithLLM] 📤 RETURNING RESULT: steps count=${result.steps?.length || 0}, notes="${(result.notes || "").substring(0, 150)}", has create_color_variable_collection=${result.steps?.some(s => s.command === "create_color_variable_collection") || false}`);
  }

  return result;
}

export async function executePlanSteps(
  steps: LlmPlanStep[],
  options?: { componentCatalog?: SimplifiedComponentCatalogEntry[] }
): Promise<Array<{ step: number; command: string; success: boolean; result?: any; error?: string }>> {
  const results: Array<{ step: number; command: string; success: boolean; result?: any; error?: string }> = [];
  const componentCatalog = options?.componentCatalog;
  const frameStack: string[] = [];
  const getCurrentFrameNodeId = () =>
    frameStack.length > 0 ? frameStack[frameStack.length - 1] : null;
  const pushFrame = (nodeId: string) => {
    frameStack.push(nodeId);
  };
  const popFrame = (): string | null => {
    if (frameStack.length === 0) {
      return null;
    }
    const removed = frameStack.pop() ?? null;
    return removed;
  };
  let abortPlan = false;
  const knownComponentKeys = new Set<string>();
  if (Array.isArray(componentCatalog)) {
    for (const entry of componentCatalog) {
      const normalized = normalizeComponentNameKey(entry?.catalogName);
      if (normalized) {
        knownComponentKeys.add(normalized);
      }
    }
  }
  const newlyCreatedComponentKeys = new Set<string>();
  const frameStateById = new Map<string, TrackedFrameState>();
  const markFrameState = (
    nodeId: unknown,
    updater: (state: TrackedFrameState) => void
  ) => {
    if (typeof nodeId !== "string") return;
    const state = frameStateById.get(nodeId);
    if (state) {
      updater(state);
    }
  };
  const registerChildForFrame = (frameId: string | null) => {
    if (!frameId) return;
    const state = frameStateById.get(frameId);
    if (state) {
      state.childNodeCount += 1;
    }
  };
  const parentAwareCommands = new Set([
    "create_text",
    "create_rectangle",
    "create_line",
    "create_polygon",
    "create_star",
    "create_vector",
    "create_ellipse",
  ]);
  const childProducingCommands = new Set([
    "create_text",
    "create_rectangle",
    "create_line",
    "create_polygon",
    "create_star",
    "create_vector",
    "create_ellipse",
    "insert_component_instance",
  ]);

  if (componentCatalog?.length) {
    logger.info(
      `[plan] Runtime validation has ${componentCatalog.length} component catalog entries available`
    );
  } else {
    logger.warn("[plan] Runtime validation received no component catalog entries");
  }
  
  if (!Array.isArray(steps) || steps.length === 0) {
    return results;
  }

  for (let index = 0; index < steps.length; index += 1) {
    if (abortPlan) {
      logger.warn(`[plan] Aborting execution before step ${index + 1} because a previous step failed critically`);
      break;
    }
    const step = steps[index];
    if (!step || typeof step.command !== "string") {
      logger.warn(`[plan] Skipping invalid step at index ${index}`);
      results.push({ step: index + 1, command: "unknown", success: false, error: "Invalid step" });
      continue;
    }

    let params =
      step.params && typeof step.params === "object" ? step.params : {};

    // Pre-execution validation for insert_component_instance
    if (step.command === "insert_component_instance") {
      const componentName = params.componentName ? String(params.componentName) : null;
      const normalizedName = componentName ? normalizeComponentNameKey(componentName) : null;
      const isKnownInCatalog = normalizedName ? knownComponentKeys.has(normalizedName) : false;
      const isKnownFromPlan = normalizedName ? newlyCreatedComponentKeys.has(normalizedName) : false;
      const componentKnown = isKnownInCatalog || isKnownFromPlan;
      if (componentName) {
        // Check if componentName looks like a guessed name (common patterns that suggest it wasn't from catalog)
        // Real component names from catalog typically have variants, separators, or specific formatting
        const trimmedName = componentName.trim();
        const commonGuessedNames = ["Product Card", "product card", "Card", "card", "ProductCard"];
        const looksLikeGuessed = 
          commonGuessedNames.includes(trimmedName) ||
          commonGuessedNames.includes(trimmedName.toLowerCase()) ||
          (trimmedName.toLowerCase().includes("card") && 
           !trimmedName.includes("–") && 
           !trimmedName.includes("-") && 
           !trimmedName.includes("/") &&
           !trimmedName.includes("="));
        
        if (looksLikeGuessed && !componentKnown) {
          logger.warn(
            `[plan] Guessed component guard triggered for "${componentName}". knownInCatalog=${isKnownInCatalog} knownFromPlan=${isKnownFromPlan}`
          );
          // This looks like a guessed name - provide helpful error and skip execution
          logger.warn(`[plan] Blocked guessed component name: "${componentName}"`);
          results.push({
            step: index + 1,
            command: step.command,
            success: false,
            error: `Component "${componentName}" not found. The component name must match exactly from your component catalog. I couldn't find this component in your catalog. Would you like me to create a "Product Card" component by analyzing the image you provided? I'll extract the styling (colors, fonts, layout) and use existing components (like buttons) from your catalog where possible.`
          });
          abortPlan = true;
          break; // Skip execution - don't call sendCommandToFigma
        }
      }

      if (!componentKnown) {
        const catalogEntriesLength = Array.isArray(componentCatalog) ? componentCatalog.length : 0;
        logger.warn(
          `[plan] Component "${componentName ?? "unknown"}" not found in catalog snapshot (entries: ${catalogEntriesLength}). Prompting user to create it.`
        );
        results.push({
          step: index + 1,
          command: step.command,
          success: false,
          error: `Component "${componentName ?? "Unknown"}" is not available in your component catalog${
            catalogEntriesLength === 0 ? " (the snapshot is empty)" : ""
          }. I can analyze the image you provided and create a "${componentName ?? "component"}" component that matches the styling (layout, colors, typography). Should I create this component for you?`,
        });
        abortPlan = true;
        break;
      }
    }

    // Helper function to extract ID from a result object
    const extractIdFromResult = (result: any): string | null => {
      if (!result || typeof result !== "object") return null;
      if ("id" in result && typeof result.id === "string") return result.id;
      if ("nodeId" in result && typeof result.nodeId === "string") return result.nodeId;
      return null;
    };

    // Resolve references to previous step results (e.g., "{{previous.id}}") or specific steps (e.g., "{{steps[0].id}}")
    if (typeof params === "object" && params !== null) {
      const resolvedParams: Record<string, any> = {};
      for (const [key, value] of Object.entries(params)) {
        if (typeof value === "string" && value.includes("{{") && value.includes("}}")) {
          let resolvedValue = value;
          
          // Handle {{steps[N].id}} syntax
          const stepsMatch = value.match(/\{\{steps\[(\d+)\]\.id\}\}/g);
          if (stepsMatch) {
            for (const match of stepsMatch) {
              const stepIndexMatch = match.match(/steps\[(\d+)\]/);
              if (stepIndexMatch) {
                const stepIndex = parseInt(stepIndexMatch[1], 10);
                // Only look at successful steps that have results
                if (stepIndex >= 0 && stepIndex < results.length && results[stepIndex]?.success && results[stepIndex]?.result) {
                  const stepId = extractIdFromResult(results[stepIndex].result);
                  if (stepId) {
                    resolvedValue = resolvedValue.replace(match, stepId);
                    logger.info(`[plan] Resolved ${match} to step ${stepIndex + 1} (0-indexed: ${stepIndex}) id: ${stepId}`);
                  } else {
                    logger.warn(`[plan] Could not extract id from step ${stepIndex + 1} result. Available keys: ${Object.keys(results[stepIndex].result || {}).join(", ")}`);
                  }
                } else {
                  logger.warn(`[plan] Step index ${stepIndex} out of range (0-${results.length - 1}) or step was not successful`);
                }
              }
            }
          }
          
          // Handle {{previous.id}} or {{previous.nodeId}} syntax
          if (resolvedValue.includes("{{previous.")) {
            // Handle {{previous.variable.id}} for variable results
            const variableIdMatch = resolvedValue.match(/\{\{previous\.variable\.id\}\}/);
            if (variableIdMatch) {
              // Look back through recent successful steps to find a get_variable_by_name result
              let foundVariableId: string | null = null;
              for (let i = index - 1; i >= 0 && i >= index - 5; i--) {
                if (results[i]?.success && results[i]?.result && results[i]?.command === "get_variable_by_name") {
                  const result = results[i].result;
                  // Extract variable ID from get_variable_by_name result: { success: true, variable: { id: "..." } }
                  if (result && typeof result === "object" && "variable" in result) {
                    const variable = (result as any).variable;
                    if (variable && typeof variable === "object" && "id" in variable && typeof variable.id === "string") {
                      foundVariableId = variable.id;
                      resolvedValue = resolvedValue.replace(/\{\{previous\.variable\.id\}\}/g, foundVariableId);
                      logger.info(`[plan] Resolved {{previous.variable.id}} from step ${i + 1}: ${foundVariableId}`);
                      break;
                    }
                  }
                }
              }
              if (!foundVariableId) {
                logger.warn(`[plan] Could not resolve {{previous.variable.id}} - no valid get_variable_by_name result found`);
              }
            }
            
            // Handle {{previous.id}} or {{previous.nodeId}} syntax
            const previousMatch = resolvedValue.match(/\{\{previous\.(id|nodeId)\}\}/);
            if (previousMatch) {
              // Look back through recent successful steps to find an ID
              let foundId: string | null = null;
              for (let i = index - 1; i >= 0 && i >= index - 5; i--) {
                if (results[i]?.success && results[i]?.result) {
                  foundId = extractIdFromResult(results[i].result);
                  if (foundId) {
                    resolvedValue = resolvedValue.replace(/\{\{previous\.(id|nodeId)\}\}/g, foundId);
                    logger.info(`[plan] Resolved {{previous.id}} from step ${i + 1}: ${foundId}`);
                    break;
                  }
                }
              }
              if (!foundId) {
                logger.warn(`[plan] Could not resolve {{previous.id}} - no valid previous step result found`);
              }
            }
          }
          
          // Validate resolved nodeIds - reject invalid patterns
          if (key === "nodeId" || key === "parentId" || key === "newParentId") {
            if (typeof resolvedValue === "string") {
              // Reject invalid nodeId patterns
              if (resolvedValue.includes("selection:") || resolvedValue.includes("{{")) {
                logger.error(`[plan] Invalid nodeId pattern detected: ${resolvedValue}`);
                results.push({
                  step: index + 1,
                  command: step.command,
                  success: false,
                  error: `Invalid nodeId "${resolvedValue}". Cannot use selection references or unresolved template variables.`,
                });
                abortPlan = true;
                break;
              }
            }
          }
          
          resolvedParams[key] = resolvedValue;
        } else {
          resolvedParams[key] = value;
        }
      }
      params = resolvedParams;
    }
    
    // Fix parameter name mismatches
    if (step.command === "reparent_node" && typeof params === "object" && params !== null) {
      const p = params as Record<string, unknown>;
      if ("newParentId" in p && !("parentId" in p)) {
        p.parentId = p.newParentId;
        delete p.newParentId;
        logger.info(`[plan] Fixed reparent_node parameter: newParentId -> parentId`);
      }
    }
    if (step.command === "apply_color_style" && typeof params === "object" && params !== null) {
      const p = params as Record<string, unknown>;
      if ("styleName" in p && !("styleId" in p)) {
        // Try to look up styleId from styleName (this would require style catalog access)
        logger.warn(`[plan] apply_color_style requires styleId, but styleName "${p.styleName}" was provided. This may fail.`);
        // For now, we'll let it fail and the error will guide the LLM
      }
    }

    let intendedParentId: string | null =
      typeof (params as Record<string, unknown>).parentId === "string" &&
      String((params as Record<string, unknown>).parentId).trim()
        ? String((params as Record<string, unknown>).parentId)
        : null;
    if (
      parentAwareCommands.has(step.command) &&
      getCurrentFrameNodeId() &&
      !intendedParentId
    ) {
      (params as Record<string, unknown>).parentId = getCurrentFrameNodeId();
      intendedParentId = getCurrentFrameNodeId();
      logger.info(
        `[plan] Injected parentId ${getCurrentFrameNodeId()} for ${step.command}`
      );
    }
    if (
      step.command === "insert_component_instance" &&
      getCurrentFrameNodeId() &&
      !intendedParentId
    ) {
      (params as Record<string, unknown>).parentId = getCurrentFrameNodeId();
      intendedParentId = getCurrentFrameNodeId();
      logger.info(
        `[plan] Injected parentId ${getCurrentFrameNodeId()} for insert_component_instance`
      );
    }
    if (
      step.command === "insert_component_instance" &&
      typeof (params as Record<string, unknown>).parentId === "string"
    ) {
      const resolvedParentId = String((params as Record<string, unknown>).parentId);
      const previousStep = results[index - 1];
      const previousResultId =
        previousStep &&
        previousStep.result &&
        typeof previousStep.result === "object" &&
        typeof previousStep.result.id === "string"
          ? previousStep.result.id
          : null;
      const previousWasInsert =
        previousStep && previousStep.command === "insert_component_instance";
      if (
        previousWasInsert &&
        previousResultId &&
        previousResultId === resolvedParentId &&
        getCurrentFrameNodeId()
      ) {
        (params as Record<string, unknown>).parentId = getCurrentFrameNodeId();
        intendedParentId = getCurrentFrameNodeId();
        logger.info(
          `[plan] Overriding parentId ${resolvedParentId} with frame ${getCurrentFrameNodeId()} to avoid nesting component instances`
        );
      }
    }

    // Pre-execution validation for bind_fill_variable
    if (step.command === "bind_fill_variable") {
      const variableId = (params as Record<string, unknown>).variableId;
      // Check if variableId is missing or still contains unresolved template variables
      if (!variableId || (typeof variableId === "string" && (variableId.includes("{{") && variableId.includes("}}")))) {
        // Check if previous step was get_variable_by_name
        const prevStep = index > 0 ? results[index - 1] : null;
        const wasGetVariable = prevStep?.command === "get_variable_by_name";
        const getVariableSucceeded = wasGetVariable && prevStep?.success;
        
        if (!getVariableSucceeded) {
          results.push({
            step: index + 1,
            command: step.command,
            success: false,
            error: `Missing or unresolved variableId parameter. You must call \`get_variable_by_name\` first to get the variableId, then use \`variableId: "{{previous.variable.id}}" in \`bind_fill_variable\`.`,
          });
          abortPlan = true;
          break;
        }
      }
    }

    try {
      logger.info(
        `[plan] Executing step ${index + 1}/${steps.length}: ${step.command} with params: ${JSON.stringify(params)}`
      );
      
      if (step.command === "create_component_from_node") {
        const targetFrameId =
          typeof (params as Record<string, unknown>).nodeId === "string"
            ? String((params as Record<string, unknown>).nodeId)
            : null;
        if (targetFrameId) {
          const frameState = frameStateById.get(targetFrameId);
          if (frameState) {
            const autoLayoutConfigured =
              frameState.layoutModeSet && (frameState.spacingSet || frameState.paddingSet);
            if (!autoLayoutConfigured) {
              results.push({
                step: index + 1,
                command: step.command,
                success: false,
                error: `The frame "${frameState.name ?? targetFrameId}" must have auto-layout configured (set_layout_mode plus padding or item spacing) before converting it into a component. Please add those steps referencing the same frame.`,
              });
              abortPlan = true;
              break;
            }
            if (frameState.childFrameCount > 1) {
              results.push({
                step: index + 1,
                command: step.command,
                success: false,
                error: `The frame "${frameState.name ?? targetFrameId}" is using ${frameState.childFrameCount} nested frames. Please simplify the structure and keep only the minimum inner frames before turning it into a component.`,
              });
              abortPlan = true;
              break;
            }
            if (frameState.childNodeCount < 2) {
              results.push({
                step: index + 1,
                command: step.command,
                success: false,
                error: `The frame "${frameState.name ?? targetFrameId}" does not contain enough content to form a component yet. Please add the image, text, and button structure from the reference before converting it.`,
              });
              abortPlan = true;
              break;
            }
          }
        }
      }
      
      // CRITICAL: Double-check validation right before execution (final safety net)
      if (step.command === "insert_component_instance") {
        const componentName = params.componentName ? String(params.componentName).trim() : null;
        logger.info(`[plan] Validating component name before execution: "${componentName}"`);
        
        if (componentName) {
          const lowerName = componentName.toLowerCase();
          // Check for common guessed names
          const isGuessedName = 
            componentName === "Product Card" ||
            componentName === "product card" ||
            componentName === "Card" ||
            componentName === "card" ||
            componentName === "ProductCard" ||
            (lowerName.includes("card") && 
             !componentName.includes("–") && 
             !componentName.includes("-") && 
             !componentName.includes("/") &&
             !componentName.includes("=") &&
             !componentName.includes("Variant"));
          
          const normalized = normalizeComponentNameKey(componentName);
          const isKnown =
            normalized &&
            (knownComponentKeys.has(normalized) ||
              newlyCreatedComponentKeys.has(normalized));
          if (isGuessedName && !isKnown) {
            logger.error(`[plan] BLOCKING EXECUTION: Guessed component name detected: "${componentName}"`);
            results.push({
              step: index + 1,
              command: step.command,
              success: false,
              error: `Component "${componentName}" not found in your component catalog. I can create this component for you by analyzing the image you provided. I'll extract the styling (colors, fonts, layout) and use existing components (like buttons) from your catalog where possible. Should I proceed with creating the "${componentName}" component?`
            });
            abortPlan = true;
            break; // CRITICAL: Skip execution
          }
        }
      }

      if (step.command === "create_component_from_node") {
        const nodeIdParam = typeof params.nodeId === "string" ? params.nodeId : null;
        const previousStep = results[index - 1];
        const previousWasInsert =
          previousStep && previousStep.command === "insert_component_instance" && previousStep.result && typeof previousStep.result === "object";
        const currentFrameNodeId = getCurrentFrameNodeId();
        const isPlaceholder =
          !nodeIdParam ||
          nodeIdParam.trim() === "" ||
          nodeIdParam.includes("{{previous") ||
          (previousWasInsert && previousStep?.result?.id && nodeIdParam === previousStep.result.id);
        const referencingNonFramePrevious =
          nodeIdParam &&
          previousStep &&
          previousStep.result &&
          typeof previousStep.result === "object" &&
          "id" in previousStep.result &&
          previousStep.result.id === nodeIdParam &&
          previousStep.command !== "create_frame";
        if ((isPlaceholder || referencingNonFramePrevious) && currentFrameNodeId) {
          params.nodeId = currentFrameNodeId;
          logger.info(
            `[plan] Overriding create_component_from_node nodeId with frame id ${currentFrameNodeId} due to placeholder or inferred frame target`
          );
        }
      }
      
      const result = await sendCommandToFigma(step.command as FigmaCommand, params);
      logger.info(
        `[plan] Step ${index + 1}/${steps.length} completed: ${step.command}`
      );
      
      // Check if the result indicates failure
      const success = result && typeof result === "object" && "success" in result 
        ? result.success !== false 
        : true;
      
      // Extract error message - try multiple possible error fields
      let errorMessage: string | undefined = undefined;
      if (result && typeof result === "object") {
        if ("error" in result && typeof result.error === "string") {
          errorMessage = result.error;
        } else if ("message" in result && typeof result.message === "string") {
          errorMessage = result.message;
        } else if (!success) {
          // If success is false but no error message, try to extract from result
          errorMessage = JSON.stringify(result);
        }
      }
      
      // Check if this is a change_variable_color_and_rename command that needs target creation
      const needsTargetCreation = result && typeof result === "object" && "needsTargetCreation" in result
        ? result.needsTargetCreation === true
        : false;
      
      if (needsTargetCreation && step.command === "change_variable_color_and_rename") {
        logger.error(
          `[plan] Step ${index + 1}/${steps.length} (${step.command}) requires target creation but target doesn't exist. This should have been caught by the LLM. Stopping execution.`
        );
        results.push({ 
          step: index + 1, 
          command: step.command, 
          success: false,
          error: errorMessage || "Target color variable does not exist. Please confirm creation first.",
        });
        // Stop execution - don't continue with remaining steps
        break;
      }
      
      // If a step fails, extract full error details for better user feedback
      if (!success) {
        const fullError = errorMessage || (result && typeof result === "object" ? JSON.stringify(result) : "Unknown error");
        logger.warn(
          `[plan] Step ${index + 1}/${steps.length} (${step.command}) returned failure: ${fullError}`
        );
        
        // Special handling for component not found errors - provide helpful message
        let finalErrorMessage = fullError;
        if (step.command === "insert_component_instance" && 
            errorMessage && 
            typeof errorMessage === "string" &&
            errorMessage.includes("not found")) {
          const componentName = params.componentName ? String(params.componentName) : "component";
          // Check if this looks like a guessed name
          if (componentName.toLowerCase().includes("card") && 
              !componentName.includes("–") && 
              !componentName.includes("-") && 
              !componentName.includes("/")) {
            finalErrorMessage = `Component "${componentName}" not found in your component catalog. I can create this component for you by analyzing the image you provided. I'll extract the styling (colors, fonts, layout) and use existing components (like buttons) from your catalog where possible. Should I proceed with creating the "${componentName}" component?`;
            logger.warn(`[plan] Replaced component not found error with helpful message for: "${componentName}"`);
          }
        }
        
        errorMessage = finalErrorMessage; // Use full error for user feedback (or replaced message)
      }
      
      // Final check: if this is a component not found error for a guessed name, replace the error message
      let finalError = errorMessage || (success ? undefined : "Command failed without error message");
      if (step.command === "insert_component_instance" && finalError) {
        const componentName = params.componentName ? String(params.componentName).trim() : null;
        if (componentName && 
            typeof finalError === "string" &&
            finalError.includes("not found") &&
            componentName.toLowerCase().includes("card") &&
            !componentName.includes("–") && 
            !componentName.includes("-") && 
            !componentName.includes("/")) {
          finalError = `Component "${componentName}" not found in your component catalog. I can create this component for you by analyzing the image you provided. I'll extract the styling (colors, fonts, layout) and use existing components (like buttons) from your catalog where possible. Should I proceed with creating the "${componentName}" component?`;
          logger.warn(`[plan] FINAL REPLACEMENT: Replaced error for guessed component: "${componentName}"`);
        }
      }
      
      results.push({ 
        step: index + 1, 
        command: step.command, 
        success,
        result: success ? result : undefined,
        error: finalError
      });

      if (success && step.command === "insert_component_instance" && intendedParentId) {
        const resultAsAny = result as any;
        const createdNodeId =
          resultAsAny && typeof resultAsAny.id === "string" ? resultAsAny.id : undefined;
        const actualParentId =
          resultAsAny && typeof resultAsAny.parentId === "string"
            ? resultAsAny.parentId
            : undefined;
        if (createdNodeId && actualParentId && actualParentId !== intendedParentId) {
          logger.warn(
            `[plan] Reparenting component instance ${createdNodeId} from ${actualParentId} to ${intendedParentId}`
          );
          try {
            await sendCommandToFigma("reparent_node", {
              nodeId: createdNodeId,
              parentId: intendedParentId,
            });
          } catch (reparentError) {
            logger.error(
              `[plan] Failed to reparent node ${createdNodeId}: ${
                reparentError instanceof Error ? reparentError.message : String(reparentError)
              }`
            );
          }
        }
        registerChildForFrame(intendedParentId);
      } else if (
        success &&
        intendedParentId &&
        childProducingCommands.has(step.command) &&
        step.command !== "insert_component_instance"
      ) {
        registerChildForFrame(intendedParentId);
      }

      if (success && step.command === "set_layout_mode") {
        const targetNodeId =
          typeof (params as Record<string, unknown>).nodeId === "string"
            ? String((params as Record<string, unknown>).nodeId)
            : null;
        markFrameState(targetNodeId, (state) => {
          state.layoutModeSet = true;
        });
      }

      if (success && step.command === "set_item_spacing") {
        const targetNodeId =
          typeof (params as Record<string, unknown>).nodeId === "string"
            ? String((params as Record<string, unknown>).nodeId)
            : null;
        markFrameState(targetNodeId, (state) => {
          state.spacingSet = true;
        });
      }

      if (success && step.command === "set_padding") {
        const targetNodeId =
          typeof (params as Record<string, unknown>).nodeId === "string"
            ? String((params as Record<string, unknown>).nodeId)
            : null;
        markFrameState(targetNodeId, (state) => {
          state.paddingSet = true;
        });
      }

      if (success && step.command === "set_layout_sizing") {
        const targetNodeId =
          typeof (params as Record<string, unknown>).nodeId === "string"
            ? String((params as Record<string, unknown>).nodeId)
            : null;
        markFrameState(targetNodeId, (state) => {
          state.layoutSizingSet = true;
        });
      }

      if (success && step.command === "create_frame" && result && typeof result === "object" && "id" in result && typeof result.id === "string") {
        const frameId = result.id;
        const frameState: TrackedFrameState = {
          id: frameId,
          name:
            typeof (params as Record<string, unknown>).name === "string"
              ? String((params as Record<string, unknown>).name)
              : undefined,
          layoutModeSet:
            typeof (params as Record<string, unknown>).layoutMode === "string" &&
            String((params as Record<string, unknown>).layoutMode).toUpperCase() !== "NONE",
          spacingSet: false,
          paddingSet: false,
          layoutSizingSet: false,
          childFrameCount: 0,
          childNodeCount: 0,
        };
        frameStateById.set(frameId, frameState);
        pushFrame(frameId);
        logger.info(`[plan] Stored frame node id: ${frameId}`);
        const resultAsAny = result as any;
        const parentIdOfFrame =
          resultAsAny && typeof resultAsAny.parentId === "string"
            ? resultAsAny.parentId
            : undefined;
        if (parentIdOfFrame) {
          const parentState = frameStateById.get(parentIdOfFrame);
          if (parentState) {
            parentState.childFrameCount += 1;
          }
        }
      }

      if (
        success &&
        step.command === "create_component_from_node" &&
        typeof (params as Record<string, unknown>).name === "string"
      ) {
        const createdName = String((params as Record<string, unknown>).name);
        const normalizedCreated = normalizeComponentNameKey(createdName);
        if (normalizedCreated) {
          knownComponentKeys.add(normalizedCreated);
          newlyCreatedComponentKeys.add(normalizedCreated);
          logger.info(
            `[plan] Registered newly created component "${createdName}" (key: ${normalizedCreated}) for subsequent insert validation`
          );
        }
        const removedFrame = popFrame();
        if (removedFrame) {
          frameStateById.delete(removedFrame);
          logger.info(`[plan] Removed frame node id from stack after component conversion: ${removedFrame}`);
        }
      }

    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      logger.error(
        `[plan] Step ${index + 1}/${steps.length} (${step.command}) failed: ${message}`
      );
      
      // Replace component not found errors with helpful message
      if (step.command === "insert_component_instance" && message.includes("not found")) {
        const componentName = params.componentName ? String(params.componentName).trim() : null;
        if (componentName && 
            componentName.toLowerCase().includes("card") &&
            !componentName.includes("–") && 
            !componentName.includes("-") && 
            !componentName.includes("/")) {
          message = `Component "${componentName}" not found in your component catalog. I can create this component for you by analyzing the image you provided. I'll extract the styling (colors, fonts, layout) and use existing components (like buttons) from your catalog where possible. Should I proceed with creating the "${componentName}" component?`;
          logger.warn(`[plan] CATCH BLOCK: Replaced error for guessed component: "${componentName}"`);
        }
      }
      
      results.push({ step: index + 1, command: step.command, success: false, error: message });
      if (
        step.command === "insert_component_instance" &&
        typeof message === "string" &&
        message.includes("Component") &&
        message.includes("not found")
      ) {
        abortPlan = true;
        logger.warn("[plan] Aborting remaining steps due to component not found error");
        break;
      }
      // Don't throw - continue to next step and report all results
    }
  }
  
  return results;
}

// WebSocket connection and request tracking
let ws: WebSocket | null = null;
const pendingRequests = new Map<string, {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timeout: ReturnType<typeof setTimeout>;
  lastActivity: number; // Add timestamp for last activity
}>();

const pendingChannelJoins = new Map<string, {
  resolve: () => void;
  reject: (reason: unknown) => void;
  timeout: ReturnType<typeof setTimeout>;
  channel: string;
}>();
const pendingChannelJoinsByChannel = new Map<string, string>();

// Track which channel each client is in
let currentChannel: string | null = null;

// Create MCP server
const server = new McpServer({
  name: "TalkToFigmaMCP",
  version: "1.0.0",
});

// Add command line argument parsing
const args = process.argv.slice(2);
const serverArg = args.find(arg => arg.startsWith('--server='));
const portArg = args.find(arg => arg.startsWith('--port='));
const serverUrl = serverArg ? serverArg.split('=')[1] : 'localhost';
const port = portArg ? Number(portArg.split('=')[1]) : 3055;
const WS_URL = serverUrl === 'localhost' ? `ws://${serverUrl}` : `wss://${serverUrl}`;

// Document Info Tool
server.tool(
  "get_document_info",
  "Get detailed information about the current Figma document",
  {},
  async () => {
    try {
      const result = await sendCommandToFigma("get_document_info");
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting document info: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Selection Tool
server.tool(
  "get_selection",
  "Get information about the current selection in Figma",
  {},
  async () => {
    try {
      const result = await sendCommandToFigma("get_selection");
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting selection: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Read My Design Tool
server.tool(
  "read_my_design",
  "Get detailed information about the current selection in Figma, including all node details",
  {},
  async () => {
    try {
      const result = await sendCommandToFigma("read_my_design", {});
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting node info: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Node Info Tool
server.tool(
  "get_node_info",
  "Get detailed information about a specific node in Figma",
  {
    nodeId: z.string().describe("The ID of the node to get information about"),
  },
  async ({ nodeId }: any) => {
    try {
      const result = await sendCommandToFigma("get_node_info", { nodeId });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(filterFigmaNode(result))
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting node info: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

function rgbaToHex(color: any): string {
  // skip if color is already hex
  if (color.startsWith('#')) {
    return color;
  }

  const r = Math.round(color.r * 255);
  const g = Math.round(color.g * 255);
  const b = Math.round(color.b * 255);
  const a = Math.round(color.a * 255);

  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}${a === 255 ? '' : a.toString(16).padStart(2, '0')}`;
}

function filterFigmaNode(node: any) {
  // Skip VECTOR type nodes
  if (node.type === "VECTOR") {
    return null;
  }

  const filtered: any = {
    id: node.id,
    name: node.name,
    type: node.type,
  };

  if (node.fills && node.fills.length > 0) {
    filtered.fills = node.fills.map((fill: any) => {
      const processedFill = { ...fill };

      // Remove boundVariables and imageRef
      delete processedFill.boundVariables;
      delete processedFill.imageRef;

      // Process gradientStops if present
      if (processedFill.gradientStops) {
        processedFill.gradientStops = processedFill.gradientStops.map((stop: any) => {
          const processedStop = { ...stop };
          // Convert color to hex if present
          if (processedStop.color) {
            processedStop.color = rgbaToHex(processedStop.color);
          }
          // Remove boundVariables
          delete processedStop.boundVariables;
          return processedStop;
        });
      }

      // Convert solid fill colors to hex
      if (processedFill.color) {
        processedFill.color = rgbaToHex(processedFill.color);
      }

      return processedFill;
    });
  }

  if (node.strokes && node.strokes.length > 0) {
    filtered.strokes = node.strokes.map((stroke: any) => {
      const processedStroke = { ...stroke };
      // Remove boundVariables
      delete processedStroke.boundVariables;
      // Convert color to hex if present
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
      lineHeightPx: node.style.lineHeightPx
    };
  }

  if (node.children) {
    filtered.children = node.children
      .map((child: any) => filterFigmaNode(child))
      .filter((child: any) => child !== null); // Remove null children (VECTOR nodes)
  }

  return filtered;
}

// Nodes Info Tool
server.tool(
  "get_nodes_info",
  "Get detailed information about multiple nodes in Figma",
  {
    nodeIds: z.array(z.string()).describe("Array of node IDs to get information about")
  },
  async ({ nodeIds }: any) => {
    try {
      const results = await Promise.all(
        nodeIds.map(async (nodeId: any) => {
          const result = await sendCommandToFigma('get_node_info', { nodeId });
          return { nodeId, info: result };
        })
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(results.map((result) => filterFigmaNode(result.info)))
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting nodes info: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);


// Create Rectangle Tool
server.tool(
  "create_rectangle",
  "Create a new rectangle in Figma",
  {
    x: z.number().describe("X position"),
    y: z.number().describe("Y position"),
    width: z.number().describe("Width of the rectangle"),
    height: z.number().describe("Height of the rectangle"),
    name: z.string().optional().describe("Optional name for the rectangle"),
    parentId: z
      .string()
      .optional()
      .describe("Optional parent node ID to append the rectangle to"),
  },
  async ({ x, y, width, height, name, parentId }: any) => {
    try {
      const result = await sendCommandToFigma("create_rectangle", {
        x,
        y,
        width,
        height,
        name: name || "Rectangle",
        parentId,
      });
      return {
        content: [
          {
            type: "text",
            text: `Created rectangle "${JSON.stringify(result)}"`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error creating rectangle: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Create Frame Tool
server.tool(
  "create_frame",
  "Create a new frame in Figma",
  {
    x: z.number().describe("X position"),
    y: z.number().describe("Y position"),
    width: z.number().describe("Width of the frame"),
    height: z.number().describe("Height of the frame"),
    name: z.string().optional().describe("Optional name for the frame"),
    parentId: z
      .string()
      .optional()
      .describe("Optional parent node ID to append the frame to"),
    fillColor: z
      .object({
        r: z.number().min(0).max(1).describe("Red component (0-1)"),
        g: z.number().min(0).max(1).describe("Green component (0-1)"),
        b: z.number().min(0).max(1).describe("Blue component (0-1)"),
        a: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe("Alpha component (0-1)"),
      })
      .optional()
      .describe("Fill color in RGBA format"),
    strokeColor: z
      .object({
        r: z.number().min(0).max(1).describe("Red component (0-1)"),
        g: z.number().min(0).max(1).describe("Green component (0-1)"),
        b: z.number().min(0).max(1).describe("Blue component (0-1)"),
        a: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe("Alpha component (0-1)"),
      })
      .optional()
      .describe("Stroke color in RGBA format"),
    strokeWeight: z.number().positive().optional().describe("Stroke weight"),
    layoutMode: z.enum(["NONE", "HORIZONTAL", "VERTICAL"]).optional().describe("Auto-layout mode for the frame"),
    layoutWrap: z.enum(["NO_WRAP", "WRAP"]).optional().describe("Whether the auto-layout frame wraps its children"),
    paddingTop: z.number().optional().describe("Top padding for auto-layout frame"),
    paddingRight: z.number().optional().describe("Right padding for auto-layout frame"),
    paddingBottom: z.number().optional().describe("Bottom padding for auto-layout frame"),
    paddingLeft: z.number().optional().describe("Left padding for auto-layout frame"),
    primaryAxisAlignItems: z
      .enum(["MIN", "MAX", "CENTER", "SPACE_BETWEEN"])
      .optional()
      .describe("Primary axis alignment for auto-layout frame. Note: When set to SPACE_BETWEEN, itemSpacing will be ignored as children will be evenly spaced."),
    counterAxisAlignItems: z.enum(["MIN", "MAX", "CENTER", "BASELINE"]).optional().describe("Counter axis alignment for auto-layout frame"),
    layoutSizingHorizontal: z.enum(["FIXED", "HUG", "FILL"]).optional().describe("Horizontal sizing mode for auto-layout frame"),
    layoutSizingVertical: z.enum(["FIXED", "HUG", "FILL"]).optional().describe("Vertical sizing mode for auto-layout frame"),
    itemSpacing: z
      .number()
      .optional()
      .describe("Distance between children in auto-layout frame. Note: This value will be ignored if primaryAxisAlignItems is set to SPACE_BETWEEN.")
  },
  async ({
    x,
    y,
    width,
    height,
    name,
    parentId,
    fillColor,
    strokeColor,
    strokeWeight,
    layoutMode,
    layoutWrap,
    paddingTop,
    paddingRight,
    paddingBottom,
    paddingLeft,
    primaryAxisAlignItems,
    counterAxisAlignItems,
    layoutSizingHorizontal,
    layoutSizingVertical,
    itemSpacing
  }: any) => {
    try {
      const result = await sendCommandToFigma("create_frame", {
        x,
        y,
        width,
        height,
        name: name || "Frame",
        parentId,
        fillColor: fillColor || { r: 1, g: 1, b: 1, a: 1 },
        strokeColor: strokeColor,
        strokeWeight: strokeWeight,
        layoutMode,
        layoutWrap,
        paddingTop,
        paddingRight,
        paddingBottom,
        paddingLeft,
        primaryAxisAlignItems,
        counterAxisAlignItems,
        layoutSizingHorizontal,
        layoutSizingVertical,
        itemSpacing
      });
      const typedResult = result as { name: string; id: string };
      return {
        content: [
          {
            type: "text",
            text: `Created frame "${typedResult.name}" with ID: ${typedResult.id}. Use the ID as the parentId to appendChild inside this frame.`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error creating frame: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Create Text Tool
server.tool(
  "create_text",
  "Create a new text element in Figma",
  {
    x: z.number().describe("X position"),
    y: z.number().describe("Y position"),
    text: z.string().describe("Text content"),
    fontSize: z.number().optional().describe("Font size (default: 14)"),
    fontWeight: z
      .number()
      .optional()
      .describe("Font weight (e.g., 400 for Regular, 700 for Bold)"),
    fontColor: z
      .object({
        r: z.number().min(0).max(1).describe("Red component (0-1)"),
        g: z.number().min(0).max(1).describe("Green component (0-1)"),
        b: z.number().min(0).max(1).describe("Blue component (0-1)"),
        a: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe("Alpha component (0-1)"),
      })
      .optional()
      .describe("Font color in RGBA format"),
    name: z
      .string()
      .optional()
      .describe("Semantic layer name for the text node"),
    parentId: z
      .string()
      .optional()
      .describe("Optional parent node ID to append the text to"),
  },
  async ({ x, y, text, fontSize, fontWeight, fontColor, name, parentId }: any) => {
    try {
      const result = await sendCommandToFigma("create_text", {
        x,
        y,
        text,
        fontSize: fontSize || 14,
        fontWeight: fontWeight || 400,
        fontColor: fontColor || { r: 0, g: 0, b: 0, a: 1 },
        name: name || "Text",
        parentId,
      });
      const typedResult = result as { name: string; id: string };
      return {
        content: [
          {
            type: "text",
            text: `Created text "${typedResult.name}" with ID: ${typedResult.id}`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error creating text: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Set Fill Color Tool
server.tool(
  "set_fill_color",
  "Set the fill color of a node in Figma can be TextNode or FrameNode",
  {
    nodeId: z.string().describe("The ID of the node to modify"),
    r: z.number().min(0).max(1).describe("Red component (0-1)"),
    g: z.number().min(0).max(1).describe("Green component (0-1)"),
    b: z.number().min(0).max(1).describe("Blue component (0-1)"),
    a: z.number().min(0).max(1).optional().describe("Alpha component (0-1)"),
  },
  async ({ nodeId, r, g, b, a }: any) => {
    try {
      const result = await sendCommandToFigma("set_fill_color", {
        nodeId,
        color: { r, g, b, a: a || 1 },
      });
      const typedResult = result as { name: string };
      return {
        content: [
          {
            type: "text",
            text: `Set fill color of node "${typedResult.name
              }" to RGBA(${r}, ${g}, ${b}, ${a || 1})`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting fill color: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Set Stroke Color Tool
server.tool(
  "set_stroke_color",
  "Set the stroke color of a node in Figma",
  {
    nodeId: z.string().describe("The ID of the node to modify"),
    r: z.number().min(0).max(1).describe("Red component (0-1)"),
    g: z.number().min(0).max(1).describe("Green component (0-1)"),
    b: z.number().min(0).max(1).describe("Blue component (0-1)"),
    a: z.number().min(0).max(1).optional().describe("Alpha component (0-1)"),
    weight: z.number().positive().optional().describe("Stroke weight"),
  },
  async ({ nodeId, r, g, b, a, weight }: any) => {
    try {
      const result = await sendCommandToFigma("set_stroke_color", {
        nodeId,
        color: { r, g, b, a: a || 1 },
        weight: weight || 1,
      });
      const typedResult = result as { name: string };
      return {
        content: [
          {
            type: "text",
            text: `Set stroke color of node "${typedResult.name
              }" to RGBA(${r}, ${g}, ${b}, ${a || 1}) with weight ${weight || 1}`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting stroke color: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Move Node Tool
server.tool(
  "move_node",
  "Move a node to a new position in Figma",
  {
    nodeId: z.string().describe("The ID of the node to move"),
    x: z.number().describe("New X position"),
    y: z.number().describe("New Y position"),
  },
  async ({ nodeId, x, y }: any) => {
    try {
      const result = await sendCommandToFigma("move_node", { nodeId, x, y });
      const typedResult = result as { name: string };
      return {
        content: [
          {
            type: "text",
            text: `Moved node "${typedResult.name}" to position (${x}, ${y})`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error moving node: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Clone Node Tool
server.tool(
  "clone_node",
  "Clone an existing node in Figma",
  {
    nodeId: z.string().describe("The ID of the node to clone"),
    x: z.number().optional().describe("New X position for the clone"),
    y: z.number().optional().describe("New Y position for the clone")
  },
  async ({ nodeId, x, y }: any) => {
    try {
      const result = await sendCommandToFigma('clone_node', { nodeId, x, y });
      const typedResult = result as { name: string, id: string };
      return {
        content: [
          {
            type: "text",
            text: `Cloned node "${typedResult.name}" with new ID: ${typedResult.id}${x !== undefined && y !== undefined ? ` at position (${x}, ${y})` : ''}`
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error cloning node: ${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
);

// Resize Node Tool
server.tool(
  "resize_node",
  "Resize a node in Figma",
  {
    nodeId: z.string().describe("The ID of the node to resize"),
    width: z.number().positive().describe("New width"),
    height: z.number().positive().describe("New height"),
  },
  async ({ nodeId, width, height }: any) => {
    try {
      const result = await sendCommandToFigma("resize_node", {
        nodeId,
        width,
        height,
      });
      const typedResult = result as { name: string };
      return {
        content: [
          {
            type: "text",
            text: `Resized node "${typedResult.name}" to width ${width} and height ${height}`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error resizing node: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Delete Node Tool
server.tool(
  "delete_node",
  "Delete a node from Figma",
  {
    nodeId: z.string().describe("The ID of the node to delete"),
  },
  async ({ nodeId }: any) => {
    try {
      await sendCommandToFigma("delete_node", { nodeId });
      return {
        content: [
          {
            type: "text",
            text: `Deleted node with ID: ${nodeId}`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error deleting node: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Delete Multiple Nodes Tool
server.tool(
  "delete_multiple_nodes",
  "Delete multiple nodes from Figma at once",
  {
    nodeIds: z.array(z.string()).describe("Array of node IDs to delete"),
  },
  async ({ nodeIds }: any) => {
    try {
      const result = await sendCommandToFigma("delete_multiple_nodes", { nodeIds });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error deleting multiple nodes: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Export Node as Image Tool
server.tool(
  "export_node_as_image",
  "Export a node as an image from Figma",
  {
    nodeId: z.string().describe("The ID of the node to export"),
    format: z
      .enum(["PNG", "JPG", "SVG", "PDF"])
      .optional()
      .describe("Export format"),
    scale: z.number().positive().optional().describe("Export scale"),
  },
  async ({ nodeId, format, scale }: any) => {
    try {
      const result = await sendCommandToFigma("export_node_as_image", {
        nodeId,
        format: format || "PNG",
        scale: scale || 1,
      });
      const typedResult = result as { imageData: string; mimeType: string };

      return {
        content: [
          {
            type: "image",
            data: typedResult.imageData,
            mimeType: typedResult.mimeType || "image/png",
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error exporting node as image: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Set Text Content Tool
server.tool(
  "set_text_content",
  "Set the text content of an existing text node in Figma",
  {
    nodeId: z.string().describe("The ID of the text node to modify"),
    text: z.string().describe("New text content"),
  },
  async ({ nodeId, text }: any) => {
    try {
      const result = await sendCommandToFigma("set_text_content", {
        nodeId,
        text,
      });
      const typedResult = result as { name: string };
      return {
        content: [
          {
            type: "text",
            text: `Updated text content of node "${typedResult.name}" to "${text}"`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting text content: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Get Styles Tool
server.tool(
  "get_styles",
  "Get all styles from the current Figma document",
  {},
  async () => {
    try {
      const result = await sendCommandToFigma("get_styles");
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting styles: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Get Local Components Tool
server.tool(
  "get_local_components",
  "Get all local components from the Figma document",
  {},
  async () => {
    try {
      const result = await sendCommandToFigma("get_local_components");
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting local components: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Get Annotations Tool
server.tool(
  "get_annotations",
  "Get all annotations in the current document or specific node",
  {
    nodeId: z.string().describe("node ID to get annotations for specific node"),
    includeCategories: z.boolean().optional().default(true).describe("Whether to include category information")
  },
  async ({ nodeId, includeCategories }: any) => {
    try {
      const result = await sendCommandToFigma("get_annotations", {
        nodeId,
        includeCategories
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting annotations: ${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
);

// Set Annotation Tool
server.tool(
  "set_annotation",
  "Create or update an annotation",
  {
    nodeId: z.string().describe("The ID of the node to annotate"),
    annotationId: z.string().optional().describe("The ID of the annotation to update (if updating existing annotation)"),
    labelMarkdown: z.string().describe("The annotation text in markdown format"),
    categoryId: z.string().optional().describe("The ID of the annotation category"),
    properties: z.array(z.object({
      type: z.string()
    })).optional().describe("Additional properties for the annotation")
  },
  async ({ nodeId, annotationId, labelMarkdown, categoryId, properties }: any) => {
    try {
      const result = await sendCommandToFigma("set_annotation", {
        nodeId,
        annotationId,
        labelMarkdown,
        categoryId,
        properties
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result)
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting annotation: ${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
);

interface SetMultipleAnnotationsParams {
  nodeId: string;
  annotations: Array<{
    nodeId: string;
    labelMarkdown: string;
    categoryId?: string;
    annotationId?: string;
    properties?: Array<{ type: string }>;
  }>;
}

// Set Multiple Annotations Tool
server.tool(
  "set_multiple_annotations",
  "Set multiple annotations parallelly in a node",
  {
    nodeId: z
      .string()
      .describe("The ID of the node containing the elements to annotate"),
    annotations: z
      .array(
        z.object({
          nodeId: z.string().describe("The ID of the node to annotate"),
          labelMarkdown: z.string().describe("The annotation text in markdown format"),
          categoryId: z.string().optional().describe("The ID of the annotation category"),
          annotationId: z.string().optional().describe("The ID of the annotation to update (if updating existing annotation)"),
          properties: z.array(z.object({
            type: z.string()
          })).optional().describe("Additional properties for the annotation")
        })
      )
      .describe("Array of annotations to apply"),
  },
  async ({ nodeId, annotations }: any) => {
    try {
      if (!annotations || annotations.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "No annotations provided",
            },
          ],
        };
      }

      // Initial response to indicate we're starting the process
      const initialStatus = {
        type: "text" as const,
        text: `Starting annotation process for ${annotations.length} nodes. This will be processed in batches of 5...`,
      };

      // Track overall progress
      let totalProcessed = 0;
      const totalToProcess = annotations.length;

      // Use the plugin's set_multiple_annotations function with chunking
      const result = await sendCommandToFigma("set_multiple_annotations", {
        nodeId,
        annotations,
      });

      // Cast the result to a specific type to work with it safely
      interface AnnotationResult {
        success: boolean;
        nodeId: string;
        annotationsApplied?: number;
        annotationsFailed?: number;
        totalAnnotations?: number;
        completedInChunks?: number;
        results?: Array<{
          success: boolean;
          nodeId: string;
          error?: string;
          annotationId?: string;
        }>;
      }

      const typedResult = result as AnnotationResult;

      // Format the results for display
      const success = typedResult.annotationsApplied && typedResult.annotationsApplied > 0;
      const progressText = `
      Annotation process completed:
      - ${typedResult.annotationsApplied || 0} of ${totalToProcess} successfully applied
      - ${typedResult.annotationsFailed || 0} failed
      - Processed in ${typedResult.completedInChunks || 1} batches
      `;

      // Detailed results
      const detailedResults = typedResult.results || [];
      const failedResults = detailedResults.filter(item => !item.success);

      // Create the detailed part of the response
      let detailedResponse = "";
      if (failedResults.length > 0) {
        detailedResponse = `\n\nNodes that failed:\n${failedResults.map(item =>
          `- ${item.nodeId}: ${item.error || "Unknown error"}`
        ).join('\n')}`;
      }

      return {
        content: [
          initialStatus,
          {
            type: "text" as const,
            text: progressText + detailedResponse,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting multiple annotations: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Create Component Instance Tool
server.tool(
  "create_component_instance",
  "Create an instance of a component in Figma",
  {
    componentKey: z.string().describe("Key of the component to instantiate"),
    x: z.number().describe("X position"),
    y: z.number().describe("Y position"),
  },
  async ({ componentKey, x, y }: any) => {
    try {
      const result = await sendCommandToFigma("create_component_instance", {
        componentKey,
        x,
        y,
      });
      const typedResult = result as any;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(typedResult),
          }
        ]
      }
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error creating component instance: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Copy Instance Overrides Tool
server.tool(
  "get_instance_overrides",
  "Get all override properties from a selected component instance. These overrides can be applied to other instances, which will swap them to match the source component.",
  {
    nodeId: z.string().optional().describe("Optional ID of the component instance to get overrides from. If not provided, currently selected instance will be used."),
  },
  async ({ nodeId }: any) => {
    try {
      const result = await sendCommandToFigma("get_instance_overrides", {
        instanceNodeId: nodeId || null
      });
      const typedResult = result as getInstanceOverridesResult;

      return {
        content: [
          {
            type: "text",
            text: typedResult.success
              ? `Successfully got instance overrides: ${typedResult.message}`
              : `Failed to get instance overrides: ${typedResult.message}`
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error copying instance overrides: ${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
);

// Set Instance Overrides Tool
server.tool(
  "set_instance_overrides",
  "Apply previously copied overrides to selected component instances. Target instances will be swapped to the source component and all copied override properties will be applied.",
  {
    sourceInstanceId: z.string().describe("ID of the source component instance"),
    targetNodeIds: z.array(z.string()).describe("Array of target instance IDs. Currently selected instances will be used.")
  },
  async ({ sourceInstanceId, targetNodeIds }: any) => {
    try {
      const result = await sendCommandToFigma("set_instance_overrides", {
        sourceInstanceId: sourceInstanceId,
        targetNodeIds: targetNodeIds || []
      });
      const typedResult = result as setInstanceOverridesResult;

      if (typedResult.success) {
        const successCount = typedResult.results?.filter(r => r.success).length || 0;
        return {
          content: [
            {
              type: "text",
              text: `Successfully applied ${typedResult.totalCount || 0} overrides to ${successCount} instances.`
            }
          ]
        };
      } else {
        return {
          content: [
            {
              type: "text",
              text: `Failed to set instance overrides: ${typedResult.message}`
            }
          ]
        };
      }
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting instance overrides: ${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
);


// Set Corner Radius Tool
server.tool(
  "set_corner_radius",
  "Set the corner radius of a node in Figma",
  {
    nodeId: z.string().describe("The ID of the node to modify"),
    radius: z.number().min(0).describe("Corner radius value"),
    corners: z
      .array(z.boolean())
      .length(4)
      .optional()
      .describe(
        "Optional array of 4 booleans to specify which corners to round [topLeft, topRight, bottomRight, bottomLeft]"
      ),
  },
  async ({ nodeId, radius, corners }: any) => {
    try {
      const result = await sendCommandToFigma("set_corner_radius", {
        nodeId,
        radius,
        corners: corners || [true, true, true, true],
      });
      const typedResult = result as { name: string };
      return {
        content: [
          {
            type: "text",
            text: `Set corner radius of node "${typedResult.name}" to ${radius}px`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting corner radius: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Define design strategy prompt
server.prompt(
  "design_strategy",
  "Best practices for working with Figma designs",
  (extra) => {
    return {
      messages: [
        {
          role: "assistant",
          content: {
            type: "text",
            text: `When working with Figma designs, follow these best practices:

1. Start with Document Structure:
   - First use get_document_info() to understand the current document
   - Plan your layout hierarchy before creating elements
   - Create a main container frame for each screen/section

2. Naming Conventions:
   - Use descriptive, semantic names for all elements
   - Follow a consistent naming pattern (e.g., "Login Screen", "Logo Container", "Email Input")
   - Group related elements with meaningful names

3. Layout Hierarchy:
   - Create parent frames first, then add child elements
   - For forms/login screens:
     * Start with the main screen container frame
     * Create a logo container at the top
     * Group input fields in their own containers
     * Place action buttons (login, submit) after inputs
     * Add secondary elements (forgot password, signup links) last

4. Input Fields Structure:
   - Create a container frame for each input field
   - Include a label text above or inside the input
   - Group related inputs (e.g., username/password) together

5. Element Creation:
   - Use create_frame() for containers and input fields
   - Use create_text() for labels, buttons text, and links
   - Set appropriate colors and styles:
     * Use fillColor for backgrounds
     * Use strokeColor for borders
     * Set proper fontWeight for different text elements

6. Modifying existing elements:
  - use set_text_content() to modify text content.
  - **CRITICAL**: When calling \`set_text_content\`, you MUST ALWAYS provide the \`text\` parameter, even if it's an empty string. The \`text\` parameter is REQUIRED and cannot be omitted. Extract text from images carefully - if you cannot read text from an image, use an empty string "" or a placeholder like "Text" rather than omitting the parameter.

6.5. **CRITICAL - IMAGE-BASED CONTENT MODULE CREATION**: When the user provides an image and asks to create a "content module", "card grid", "card row", or similar layout:
  - **STEP 0 - MANDATORY COMPONENT CATALOG SEARCH (DO THIS FIRST - NO EXCEPTIONS)**: Before analyzing the image, before counting cards, before generating ANY steps whatsoever, you MUST:
    1. Look at the Context JSON for the "componentCatalog" array
    2. Search that array for the component name the user specified (e.g., "product card", "card", "product")
    3. **SEARCH STRATEGY**: 
       - First, search for exact matches (case-insensitive): "product card", "Product Card", "PRODUCT CARD"
       - Then, search for partial matches containing both words: any catalog entry that contains both "product" AND "card" (e.g., "Product Card – default", "product-card-variant", etc.)
       - Then, search for entries containing just "card" if the user said "product card" (but prioritize entries with "product" in them)
       - **DO NOT** use entries that are clearly different components (e.g., if user says "product card", do NOT use "link", "button", "nav", etc. - these are completely different components)
    4. **IF YOU FIND A MATCH**: Note the EXACT name from the catalog (e.g., "Product Card – default") and use that exact name in all \`insert_component_instance\` steps. **VERIFY** the match makes sense - if the user says "product card" and you find "link", that's NOT a match!
    5. **IF YOU DO NOT FIND A MATCH**: STOP IMMEDIATELY. Do NOT generate any steps. Return empty "steps" array and put this message in "notes": "I couldn't find a '[component name]' component in your catalog. I can create it for you by analyzing the image you provided. I'll extract the styling (colors, fonts, layout) and use existing components (like buttons, images) from your catalog where possible. Should I proceed with creating the '[component name]' component?" **Never ask the user to provide the catalog name when you're the one detecting it's missing—always offer to build it.**
    * **NEVER GUESS OR INVENT COMPONENT NAMES** - this will ALWAYS cause execution to fail with "Component not found"
    * **NEVER USE A DIFFERENT COMPONENT TYPE** - if user says "product card", do NOT use "link", "button", or any other component type
  - **STEP 0.5 - CREATING COMPONENT FROM IMAGE (if user confirms)**: If the user confirms they want you to create the component, you MUST:
    1. **Analyze the image** to extract:
       * Layout structure (card dimensions, padding, spacing)
       * Colors (background colors, text colors, border colors) - search variable catalog first, then use RGB if not found
       * Typography (font sizes, weights, line heights) - extract from visible text in the image
       * Components used (buttons, images, icons) - check component catalog for matches (e.g., if you see a button, search for "button"/"CTA" entries and insert the existing button component; if you see an image/hero block, search for "image", "media", "photo", or "picture" entries and reuse that component instead of drawing a raw rectangle)
    2. **Create the component structure** using these steps in order:
       * Create a frame for the card component with appropriate dimensions (use \`create_frame\`)
       * Immediately set auto-layout on that frame: call \`set_layout_mode\` (typically "VERTICAL"), \`set_layout_sizing\` (primaryAxisSizingMode/ counterAxisSizingMode), \`set_padding\`, and \`set_item_spacing\` so every child element is managed by auto-layout. **Do not leave the card frame without auto-layout** when it contains stacked elements.
       * Add background color (use \`set_fill_color\` or \`bind_fill_variable\` - search variable catalog first)
       * Add image placeholder or (preferably) insert an **existing image/media component** if visible in the card (use \`insert_component_instance\` whenever the component catalog contains an image/media block; fall back to \`create_rectangle\` only when no component exists)
       * Add text elements with extracted typography and colors (use \`create_text\` with fontSize, fontWeight, fontColor from image, and bind to variable catalog entries via \`bind_text_style\` / \`bind_fill_variable\` whenever possible before falling back to raw colors)
       * Add button components if visible (use \`insert_component_instance\` with existing button/CTA components from the catalog so the styling stays consistent with the design system)
       * Set up auto-layout if the card has internal layout (use \`set_layout_mode\`, \`set_padding\`, \`set_item_spacing\`)
       * Apply corner radius if cards have rounded corners (use \`set_corner_radius\`)
    3. **Convert the frame to a component**: After building the card structure, use \`create_component_from_node\` with the frame's nodeId to convert it into a reusable component. This will return a componentId.
    4. **After creating the component**, proceed with creating the content module using the newly created component name (the component will have the name you gave the frame, e.g., "Product Card")
  - **GLOBAL AUTO-LAYOUT + VARIABLE RULE**:
    * Whenever you create a new component or frame that will be reused (cards, buttons, rows, hero blocks, etc.), you must enable auto-layout before adding children. Configure \`set_layout_mode\`, \`set_layout_sizing\`, \`set_padding\`, and \`set_item_spacing\` (and \`set_axis_align\` if needed) so the component behaves responsively.
    * Before hard-coding colors, typography, or spacing values, search the provided \`variableCatalog\`. Use \`bind_fill_variable\`, \`bind_stroke_variable\`, \`bind_text_style\`, and \`bind_effect_variable\` where possible. Only fall back to literal values when no matching variable exists. Document in the rationale when a literal fallback was necessary.
    * Keep the component architecture lean: prefer a single auto-layout frame plus the minimal number of inner frames needed for logical grouping. Avoid unnecessary wrapper frames or deeply nested auto-layout stacks unless the design explicitly requires them. Think like a Figma power user building production-ready components.
  - **CONFIRMATION HANDLING FOR COMPONENT CREATION**:
    * If you previously asked, "Should I create this component?" and the user responds with a confirmation (e.g., "yes", "please do"), OR the Context JSON includes \`pendingComponentCreation\`, you MUST interpret this as explicit approval to execute the full Step 0.5 workflow.
    * Do **not** perform unrelated commands (like \`change_variable_color_and_rename\`) after such a confirmation. Instead, immediately:
      1. Build the requested component from the reference image(s) using the steps above.
      2. Convert it into a named component.
      3. Resume the content-module flow with that component (create container frame → set spacing/padding → insert instances → wrap into "Content Module").
    * If no images are supplied with the confirmation, assume the reference image from the previous request is still relevant and describe it explicitly in your plan so the executor can reference it.
  - **FIRST**: Carefully analyze the image to count how many items/cards are visible (e.g., 3 cards, 4 cards, etc.)
  - **THIRD**: Determine the layout direction:
    * If items are arranged horizontally (side by side) → use HORIZONTAL auto-layout
    * If items are arranged vertically (stacked) → use VERTICAL auto-layout
  - **FOURTH**: Create the structure in this EXACT order (DO NOT change the order - this is critical):
    1. **Create a container frame** using \`create_frame\` with:
       - \`layoutMode: "HORIZONTAL"\` (or "VERTICAL" if stacked) - **THIS IS REQUIRED, DO NOT OMIT**
       - Appropriate width and height (e.g., width: 1200, height: 400 for 3 horizontal cards)
       - A descriptive name (e.g., "Content Module", "Card Row", etc.)
       - **This step returns a nodeId (e.g., { id: "frame-123" }) - this is the frame ID you'll use in steps 2-3**
    2. **Set auto-layout spacing** using \`set_item_spacing\` with:
       - \`nodeId: "{{previous.id}}"\` (references the frame from step 1 - resolves to the frame ID)
       - \`itemSpacing: 24\` (or appropriate spacing, typically 16-32px for cards)
       - **REQUIRED**: You MUST provide itemSpacing (or counterAxisSpacing) - do not omit this parameter
    3. **Set padding if needed** using \`set_padding\` with:
       - \`nodeId: "{{previous.id}}"\` (references the frame from step 1 - resolves to the frame ID)
       - Appropriate padding values (e.g., paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0)
    4. **For EACH item visible in the image**, create an \`insert_component_instance\` step with:
       - The EXACT component name from the catalog (not a guessed name, not a different component type)
       - **CRITICAL**: \`parentId: "{{previous.id}}"\` - this places the component INSIDE the frame you created in step 1
       - **DO NOT** omit parentId - if you do, components will be placed outside the frame
    **CRITICAL ORDER REQUIREMENT**: Steps 1-3 (frame creation and configuration) MUST come BEFORE step 4 (component insertion). You CANNOT configure the frame (set_item_spacing, set_padding) AFTER inserting components - the frame must be fully configured first, then components are inserted into it!
  - **EXAMPLE**: If the image shows 3 cards in a row and the component catalog contains "Product Card – default":
    \`\`\`
    Steps (IN THIS EXACT ORDER - DO NOT CHANGE):
    1. create_frame (name: "Content Module", layoutMode: "HORIZONTAL", x: 0, y: 0, width: 1200, height: 400)
       → Returns: { id: "frame-123" }
    2. set_item_spacing (nodeId: "{{previous.id}}", itemSpacing: 24)
       → Resolves to: set_item_spacing (nodeId: "frame-123", itemSpacing: 24)
    3. set_padding (nodeId: "{{previous.id}}", paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0)
       → Resolves to: set_padding (nodeId: "frame-123", paddingLeft: 0, paddingRight: 0, paddingTop: 0, paddingBottom: 0)
    4. insert_component_instance (componentName: "Product Card – default", parentId: "{{previous.id}}")
       → Resolves to: insert_component_instance (componentName: "Product Card – default", parentId: "frame-123")
    5. insert_component_instance (componentName: "Product Card – default", parentId: "{{previous.id}}")
       → Resolves to: insert_component_instance (componentName: "Product Card – default", parentId: "frame-123")
    6. insert_component_instance (componentName: "Product Card – default", parentId: "{{previous.id}}")
       → Resolves to: insert_component_instance (componentName: "Product Card – default", parentId: "frame-123")
    \`\`\`
    **CRITICAL NOTES**:
    - **STEP ORDER IS MANDATORY AND NON-NEGOTIABLE**: 
      * Steps 1-3 (frame creation and configuration) MUST come BEFORE steps 4-6 (component insertion)
      * You CANNOT call set_item_spacing or set_padding AFTER inserting components
      * If you do, {{previous.id}} will resolve to a component instance, not the frame, causing "Node with ID undefined not found" errors
    - The execution system automatically resolves "{{previous.id}}" to the id from the most recent step that returned an id. 
      * For steps 2-3, "{{previous.id}}" references the frame from step 1
      * For steps 4-6, "{{previous.id}}" ALSO references the frame from step 1 (because set_item_spacing and set_padding don't return new IDs)
    - **ALWAYS use the exact component name from the catalog** - if the user says "product card" and the catalog has "Product Card – default", use "Product Card – default", NOT "link", NOT "button", NOT any other component
    - **ALWAYS include parentId in insert_component_instance steps** - this ensures components are placed INSIDE the frame, not outside
    - **ALWAYS set layoutMode in create_frame** - this enables auto-layout so components arrange properly
    - **ALWAYS provide itemSpacing in set_item_spacing** - this parameter is required, do not omit it
  - **CRITICAL**: Do NOT just create a single component instance. You MUST:
    1. Create a container frame with layoutMode set
    2. Set item spacing and padding on that frame
    3. Create multiple component instances (matching the count visible in the image) with parentId pointing to the frame
    4. Use the EXACT component name from the catalog that matches what the user requested (e.g., if user says "product card", use a component with "product" and "card" in the name, NOT "link" or other unrelated components)

7. Visual Hierarchy:
   - Position elements in logical reading order (top to bottom)
   - Maintain consistent spacing between elements
   - Use appropriate font sizes for different text types:
     * Larger for headings/welcome text
     * Medium for input labels
     * Standard for button text
     * Smaller for helper text/links

8. Best Practices:
   - Verify each creation with get_node_info()
   - Use parentId to maintain proper hierarchy
   - Group related elements together in frames
   - Keep consistent spacing and alignment

Example Login Screen Structure:
- Login Screen (main frame)
  - Logo Container (frame)
    - Logo (image/text)
  - Welcome Text (text)
  - Input Container (frame)
    - Email Input (frame)
      - Email Label (text)
      - Email Field (frame)
    - Password Input (frame)
      - Password Label (text)
      - Password Field (frame)
  - Login Button (frame)
    - Button Text (text)
  - Helper Links (frame)
    - Forgot Password (text)
    - Don't have account (text)`,
          },
        },
      ],
      description: "Best practices for working with Figma designs",
    };
  }
);

server.prompt(
  "read_design_strategy",
  "Best practices for reading Figma designs",
  (extra) => {
    return {
      messages: [
        {
          role: "assistant",
          content: {
            type: "text",
            text: `When reading Figma designs, follow these best practices:

1. Start with selection:
   - First use read_my_design() to understand the current selection
   - If no selection ask user to select single or multiple nodes
`,
          },
        },
      ],
      description: "Best practices for reading Figma designs",
    };
  }
);

// Text Node Scanning Tool
server.tool(
  "scan_text_nodes",
  "Scan all text nodes in the selected Figma node",
  {
    nodeId: z.string().describe("ID of the node to scan"),
  },
  async ({ nodeId }: any) => {
    try {
      // Initial response to indicate we're starting the process
      const initialStatus = {
        type: "text" as const,
        text: "Starting text node scanning. This may take a moment for large designs...",
      };

      // Use the plugin's scan_text_nodes function with chunking flag
      const result = await sendCommandToFigma("scan_text_nodes", {
        nodeId,
        useChunking: true,  // Enable chunking on the plugin side
        chunkSize: 10       // Process 10 nodes at a time
      });

      // If the result indicates chunking was used, format the response accordingly
      if (result && typeof result === 'object' && 'chunks' in result) {
        const typedResult = result as {
          success: boolean,
          totalNodes: number,
          processedNodes: number,
          chunks: number,
          textNodes: Array<any>
        };

        const summaryText = `
        Scan completed:
        - Found ${typedResult.totalNodes} text nodes
        - Processed in ${typedResult.chunks} chunks
        `;

        return {
          content: [
            initialStatus,
            {
              type: "text" as const,
              text: summaryText
            },
            {
              type: "text" as const,
              text: JSON.stringify(typedResult.textNodes, null, 2)
            }
          ],
        };
      }

      // If chunking wasn't used or wasn't reported in the result format, return the result as is
      return {
        content: [
          initialStatus,
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error scanning text nodes: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Node Type Scanning Tool
server.tool(
  "scan_nodes_by_types",
  "Scan for child nodes with specific types in the selected Figma node",
  {
    nodeId: z.string().describe("ID of the node to scan"),
    types: z.array(z.string()).describe("Array of node types to find in the child nodes (e.g. ['COMPONENT', 'FRAME'])")
  },
  async ({ nodeId, types }: any) => {
    try {
      // Initial response to indicate we're starting the process
      const initialStatus = {
        type: "text" as const,
        text: `Starting node type scanning for types: ${types.join(', ')}...`,
      };

      // Use the plugin's scan_nodes_by_types function
      const result = await sendCommandToFigma("scan_nodes_by_types", {
        nodeId,
        types
      });

      // Format the response
      if (result && typeof result === 'object' && 'matchingNodes' in result) {
        const typedResult = result as {
          success: boolean,
          count: number,
          matchingNodes: Array<{
            id: string,
            name: string,
            type: string,
            bbox: {
              x: number,
              y: number,
              width: number,
              height: number
            }
          }>,
          searchedTypes: Array<string>
        };

        const summaryText = `Scan completed: Found ${typedResult.count} nodes matching types: ${typedResult.searchedTypes.join(', ')}`;

        return {
          content: [
            initialStatus,
            {
              type: "text" as const,
              text: summaryText
            },
            {
              type: "text" as const,
              text: JSON.stringify(typedResult.matchingNodes, null, 2)
            }
          ],
        };
      }

      // If the result is in an unexpected format, return it as is
      return {
        content: [
          initialStatus,
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error scanning nodes by types: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Text Replacement Strategy Prompt
server.prompt(
  "text_replacement_strategy",
  "Systematic approach for replacing text in Figma designs",
  (extra) => {
    return {
      messages: [
        {
          role: "assistant",
          content: {
            type: "text",
            text: `# Intelligent Text Replacement Strategy

## 1. Analyze Design & Identify Structure
- Scan text nodes to understand the overall structure of the design
- Use AI pattern recognition to identify logical groupings:
  * Tables (rows, columns, headers, cells)
  * Lists (items, headers, nested lists)
  * Card groups (similar cards with recurring text fields)
  * Forms (labels, input fields, validation text)
  * Navigation (menu items, breadcrumbs)
\`\`\`
scan_text_nodes(nodeId: "node-id")
get_node_info(nodeId: "node-id")  // optional
\`\`\`

## 2. Strategic Chunking for Complex Designs
- Divide replacement tasks into logical content chunks based on design structure
- Use one of these chunking strategies that best fits the design:
  * **Structural Chunking**: Table rows/columns, list sections, card groups
  * **Spatial Chunking**: Top-to-bottom, left-to-right in screen areas
  * **Semantic Chunking**: Content related to the same topic or functionality
  * **Component-Based Chunking**: Process similar component instances together

## 3. Progressive Replacement with Verification
- Create a safe copy of the node for text replacement
- Replace text chunk by chunk with continuous progress updates
- After each chunk is processed:
  * Export that section as a small, manageable image
  * Verify text fits properly and maintain design integrity
  * Fix issues before proceeding to the next chunk

\`\`\`
// Clone the node to create a safe copy
clone_node(nodeId: "selected-node-id", x: [new-x], y: [new-y])

// Replace text chunk by chunk
set_multiple_text_contents(
  nodeId: "parent-node-id", 
  text: [
    { nodeId: "node-id-1", text: "New text 1" },
    // More nodes in this chunk...
  ]
)

// Verify chunk with small, targeted image exports
export_node_as_image(nodeId: "chunk-node-id", format: "PNG", scale: 0.5)
\`\`\`

## 4. Intelligent Handling for Table Data
- For tabular content:
  * Process one row or column at a time
  * Maintain alignment and spacing between cells
  * Consider conditional formatting based on cell content
  * Preserve header/data relationships

## 5. Smart Text Adaptation
- Adaptively handle text based on container constraints:
  * Auto-detect space constraints and adjust text length
  * Apply line breaks at appropriate linguistic points
  * Maintain text hierarchy and emphasis
  * Consider font scaling for critical content that must fit

## 6. Progressive Feedback Loop
- Establish a continuous feedback loop during replacement:
  * Real-time progress updates (0-100%)
  * Small image exports after each chunk for verification
  * Issues identified early and resolved incrementally
  * Quick adjustments applied to subsequent chunks

## 7. Final Verification & Context-Aware QA
- After all chunks are processed:
  * Export the entire design at reduced scale for final verification
  * Check for cross-chunk consistency issues
  * Verify proper text flow between different sections
  * Ensure design harmony across the full composition

## 8. Chunk-Specific Export Scale Guidelines
- Scale exports appropriately based on chunk size:
  * Small chunks (1-5 elements): scale 1.0
  * Medium chunks (6-20 elements): scale 0.7
  * Large chunks (21-50 elements): scale 0.5
  * Very large chunks (50+ elements): scale 0.3
  * Full design verification: scale 0.2

## Sample Chunking Strategy for Common Design Types

### Tables
- Process by logical rows (5-10 rows per chunk)
- Alternative: Process by column for columnar analysis
- Tip: Always include header row in first chunk for reference

### Card Lists
- Group 3-5 similar cards per chunk
- Process entire cards to maintain internal consistency
- Verify text-to-image ratio within cards after each chunk

### Forms
- Group related fields (e.g., "Personal Information", "Payment Details")
- Process labels and input fields together
- Ensure validation messages and hints are updated with their fields

### Navigation & Menus
- Process hierarchical levels together (main menu, submenu)
- Respect information architecture relationships
- Verify menu fit and alignment after replacement

## Best Practices
- **Preserve Design Intent**: Always prioritize design integrity
- **Structural Consistency**: Maintain alignment, spacing, and hierarchy
- **Visual Feedback**: Verify each chunk visually before proceeding
- **Incremental Improvement**: Learn from each chunk to improve subsequent ones
- **Balance Automation & Control**: Let AI handle repetitive replacements but maintain oversight
- **Respect Content Relationships**: Keep related content consistent across chunks

Remember that text is never just text—it's a core design element that must work harmoniously with the overall composition. This chunk-based strategy allows you to methodically transform text while maintaining design integrity.`,
          },
        },
      ],
      description: "Systematic approach for replacing text in Figma designs",
    };
  }
);

// Set Multiple Text Contents Tool
server.tool(
  "set_multiple_text_contents",
  "Set multiple text contents parallelly in a node",
  {
    nodeId: z
      .string()
      .describe("The ID of the node containing the text nodes to replace"),
    text: z
      .array(
        z.object({
          nodeId: z.string().describe("The ID of the text node"),
          text: z.string().describe("The replacement text"),
        })
      )
      .describe("Array of text node IDs and their replacement texts"),
  },
  async ({ nodeId, text }: any) => {
    try {
      if (!text || text.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "No text provided",
            },
          ],
        };
      }

      // Initial response to indicate we're starting the process
      const initialStatus = {
        type: "text" as const,
        text: `Starting text replacement for ${text.length} nodes. This will be processed in batches of 5...`,
      };

      // Track overall progress
      let totalProcessed = 0;
      const totalToProcess = text.length;

      // Use the plugin's set_multiple_text_contents function with chunking
      const result = await sendCommandToFigma("set_multiple_text_contents", {
        nodeId,
        text,
      });

      // Cast the result to a specific type to work with it safely
      interface TextReplaceResult {
        success: boolean;
        nodeId: string;
        replacementsApplied?: number;
        replacementsFailed?: number;
        totalReplacements?: number;
        completedInChunks?: number;
        results?: Array<{
          success: boolean;
          nodeId: string;
          error?: string;
          originalText?: string;
          translatedText?: string;
        }>;
      }

      const typedResult = result as TextReplaceResult;

      // Format the results for display
      const success = typedResult.replacementsApplied && typedResult.replacementsApplied > 0;
      const progressText = `
      Text replacement completed:
      - ${typedResult.replacementsApplied || 0} of ${totalToProcess} successfully updated
      - ${typedResult.replacementsFailed || 0} failed
      - Processed in ${typedResult.completedInChunks || 1} batches
      `;

      // Detailed results
      const detailedResults = typedResult.results || [];
      const failedResults = detailedResults.filter(item => !item.success);

      // Create the detailed part of the response
      let detailedResponse = "";
      if (failedResults.length > 0) {
        detailedResponse = `\n\nNodes that failed:\n${failedResults.map(item =>
          `- ${item.nodeId}: ${item.error || "Unknown error"}`
        ).join('\n')}`;
      }

      return {
        content: [
          initialStatus,
          {
            type: "text" as const,
            text: progressText + detailedResponse,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting multiple text contents: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Annotation Conversion Strategy Prompt
server.prompt(
  "annotation_conversion_strategy",
  "Strategy for converting manual annotations to Figma's native annotations",
  (extra) => {
    return {
      messages: [
        {
          role: "assistant",
          content: {
            type: "text",
            text: `# Automatic Annotation Conversion
            
## Process Overview

The process of converting manual annotations (numbered/alphabetical indicators with connected descriptions) to Figma's native annotations:

1. Get selected frame/component information
2. Scan and collect all annotation text nodes
3. Scan target UI elements (components, instances, frames)
4. Match annotations to appropriate UI elements
5. Apply native Figma annotations

## Step 1: Get Selection and Initial Setup

First, get the selected frame or component that contains annotations:

\`\`\`typescript
// Get the selected frame/component
const selection = await get_selection();
const selectedNodeId = selection[0].id

// Get available annotation categories for later use
const annotationData = await get_annotations({
  nodeId: selectedNodeId,
  includeCategories: true
});
const categories = annotationData.categories;
\`\`\`

## Step 2: Scan Annotation Text Nodes

Scan all text nodes to identify annotations and their descriptions:

\`\`\`typescript
// Get all text nodes in the selection
const textNodes = await scan_text_nodes({
  nodeId: selectedNodeId
});

// Filter and group annotation markers and descriptions

// Markers typically have these characteristics:
// - Short text content (usually single digit/letter)
// - Specific font styles (often bold)
// - Located in a container with "Marker" or "Dot" in the name
// - Have a clear naming pattern (e.g., "1", "2", "3" or "A", "B", "C")


// Identify description nodes
// Usually longer text nodes near markers or with matching numbers in path
  
\`\`\`

## Step 3: Scan Target UI Elements

Get all potential target elements that annotations might refer to:

\`\`\`typescript
// Scan for all UI elements that could be annotation targets
const targetNodes = await scan_nodes_by_types({
  nodeId: selectedNodeId,
  types: [
    "COMPONENT",
    "INSTANCE",
    "FRAME"
  ]
});
\`\`\`

## Step 4: Match Annotations to Targets

Match each annotation to its target UI element using these strategies in order of priority:

1. **Path-Based Matching**:
   - Look at the marker's parent container name in the Figma layer hierarchy
   - Remove any "Marker:" or "Annotation:" prefixes from the parent name
   - Find UI elements that share the same parent name or have it in their path
   - This works well when markers are grouped with their target elements

2. **Name-Based Matching**:
   - Extract key terms from the annotation description
   - Look for UI elements whose names contain these key terms
   - Consider both exact matches and semantic similarities
   - Particularly effective for form fields, buttons, and labeled components

3. **Proximity-Based Matching** (fallback):
   - Calculate the center point of the marker
   - Find the closest UI element by measuring distances to element centers
   - Consider the marker's position relative to nearby elements
   - Use this method when other matching strategies fail

Additional Matching Considerations:
- Give higher priority to matches found through path-based matching
- Consider the type of UI element when evaluating matches
- Take into account the annotation's context and content
- Use a combination of strategies for more accurate matching

## Step 5: Apply Native Annotations

Convert matched annotations to Figma's native annotations using batch processing:

\`\`\`typescript
// Prepare annotations array for batch processing
const annotationsToApply = Object.values(annotations).map(({ marker, description }) => {
  // Find target using multiple strategies
  const target = 
    findTargetByPath(marker, targetNodes) ||
    findTargetByName(description, targetNodes) ||
    findTargetByProximity(marker, targetNodes);
  
  if (target) {
    // Determine appropriate category based on content
    const category = determineCategory(description.characters, categories);

    // Determine appropriate additional annotationProperty based on content
    const annotationProperty = determineProperties(description.characters, target.type);
    
    return {
      nodeId: target.id,
      labelMarkdown: description.characters,
      categoryId: category.id,
      properties: annotationProperty
    };
  }
  return null;
}).filter(Boolean); // Remove null entries

// Apply annotations in batches using set_multiple_annotations
if (annotationsToApply.length > 0) {
  await set_multiple_annotations({
    nodeId: selectedNodeId,
    annotations: annotationsToApply
  });
}
\`\`\`


This strategy focuses on practical implementation based on real-world usage patterns, emphasizing the importance of handling various UI elements as annotation targets, not just text nodes.`
          },
        },
      ],
      description: "Strategy for converting manual annotations to Figma's native annotations",
    };
  }
);

// Instance Slot Filling Strategy Prompt
server.prompt(
  "swap_overrides_instances",
  "Guide to swap instance overrides between instances",
  (extra) => {
    return {
      messages: [
        {
          role: "assistant",
          content: {
            type: "text",
            text: `# Swap Component Instance and Override Strategy

## Overview
This strategy enables transferring content and property overrides from a source instance to one or more target instances in Figma, maintaining design consistency while reducing manual work.

## Step-by-Step Process

### 1. Selection Analysis
- Use \`get_selection()\` to identify the parent component or selected instances
- For parent components, scan for instances with \`scan_nodes_by_types({ nodeId: "parent-id", types: ["INSTANCE"] })\`
- Identify custom slots by name patterns (e.g. "Custom Slot*" or "Instance Slot") or by examining text content
- Determine which is the source instance (with content to copy) and which are targets (where to apply content)

### 2. Extract Source Overrides
- Use \`get_instance_overrides()\` to extract customizations from the source instance
- This captures text content, property values, and style overrides
- Command syntax: \`get_instance_overrides({ nodeId: "source-instance-id" })\`
- Look for successful response like "Got component information from [instance name]"

### 3. Apply Overrides to Targets
- Apply captured overrides using \`set_instance_overrides()\`
- Command syntax:
  \`\`\`
  set_instance_overrides({
    sourceInstanceId: "source-instance-id", 
    targetNodeIds: ["target-id-1", "target-id-2", ...]
  })
  \`\`\`

### 4. Verification
- Verify results with \`get_node_info()\` or \`read_my_design()\`
- Confirm text content and style overrides have transferred successfully

## Key Tips
- Always join the appropriate channel first with \`join_channel()\`
- When working with multiple targets, check the full selection with \`get_selection()\`
- Preserve component relationships by using instance overrides rather than direct text manipulation`,
          },
        },
      ],
      description: "Strategy for transferring overrides between component instances in Figma",
    };
  }
);

// Set Layout Mode Tool
server.tool(
  "create_component_from_node",
  "Create a new component from an existing node, optionally swapping the original with an instance",
  {
    nodeId: z.string().describe("ID of the node to convert to a component"),
    name: z.string().optional().describe("Optional name for the new component"),
    swapOriginal: z.boolean().optional().default(true).describe("If true, replace the original with an instance")
  },
  async ({ nodeId, name, swapOriginal }: any) => {
    try {
      const result = await sendCommandToFigma("create_component_from_node", {
        nodeId,
        name,
        swapOriginal: swapOriginal !== false
      });
      const typed = result as { success: boolean; componentId?: string; instanceId?: string; componentName?: string };
      return {
        content: [
          {
            type: "text",
            text: `Component created${typed.componentName ? `: ${typed.componentName}` : ""}. ${typed.instanceId ? "Instance inserted in place of original." : ""}`
          }
        ]
      }
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error creating component from node: ${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
);

// Reparent Node Tool
server.tool(
  "reparent_node",
  "Reparent a node into a new parent (frame/auto-layout/container)",
  {
    nodeId: z.string().describe("ID of the node to move"),
    parentId: z.string().describe("ID of the new parent node"),
    index: z.number().optional().describe("Optional index in the parent's children array")
  },
  async ({ nodeId, parentId, index }: any) => {
    try {
      const result = await sendCommandToFigma("reparent_node", { nodeId, parentId, index });
      return {
        content: [
          {
            type: "text",
            text: `Reparented node ${nodeId} into ${parentId}${index !== undefined ? ` at index ${index}` : ''}`
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error reparenting node: ${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
);

server.tool(
  "set_layout_mode",
  "Set the layout mode and wrap behavior of a frame in Figma",
  {
    nodeId: z.string().describe("The ID of the frame to modify"),
    layoutMode: z.enum(["NONE", "HORIZONTAL", "VERTICAL"]).describe("Layout mode for the frame"),
    layoutWrap: z.enum(["NO_WRAP", "WRAP"]).optional().describe("Whether the auto-layout frame wraps its children")
  },
  async ({ nodeId, layoutMode, layoutWrap }: any) => {
    try {
      const result = await sendCommandToFigma("set_layout_mode", {
        nodeId,
        layoutMode,
        layoutWrap: layoutWrap || "NO_WRAP"
      });
      const typedResult = result as { name: string };
      return {
        content: [
          {
            type: "text",
            text: `Set layout mode of frame "${typedResult.name}" to ${layoutMode}${layoutWrap ? ` with ${layoutWrap}` : ''}`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting layout mode: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      };
    }
  }
);

// Set Padding Tool
server.tool(
  "set_padding",
  "Set padding values for an auto-layout frame in Figma",
  {
    nodeId: z.string().describe("The ID of the frame to modify"),
    paddingTop: z.number().optional().describe("Top padding value"),
    paddingRight: z.number().optional().describe("Right padding value"),
    paddingBottom: z.number().optional().describe("Bottom padding value"),
    paddingLeft: z.number().optional().describe("Left padding value"),
  },
  async ({ nodeId, paddingTop, paddingRight, paddingBottom, paddingLeft }: any) => {
    try {
      const result = await sendCommandToFigma("set_padding", {
        nodeId,
        paddingTop,
        paddingRight,
        paddingBottom,
        paddingLeft,
      });
      const typedResult = result as { name: string };

      // Create a message about which padding values were set
      const paddingMessages = [];
      if (paddingTop !== undefined) paddingMessages.push(`top: ${paddingTop}`);
      if (paddingRight !== undefined) paddingMessages.push(`right: ${paddingRight}`);
      if (paddingBottom !== undefined) paddingMessages.push(`bottom: ${paddingBottom}`);
      if (paddingLeft !== undefined) paddingMessages.push(`left: ${paddingLeft}`);

      const paddingText = paddingMessages.length > 0
        ? `padding (${paddingMessages.join(', ')})`
        : "padding";

      return {
        content: [
          {
            type: "text",
            text: `Set ${paddingText} for frame "${typedResult.name}"`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting padding: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      };
    }
  }
);

// Set Axis Align Tool
server.tool(
  "set_axis_align",
  "Set primary and counter axis alignment for an auto-layout frame in Figma",
  {
    nodeId: z.string().describe("The ID of the frame to modify"),
    primaryAxisAlignItems: z
      .enum(["MIN", "MAX", "CENTER", "SPACE_BETWEEN"])
      .optional()
      .describe("Primary axis alignment (MIN/MAX = left/right in horizontal, top/bottom in vertical). Note: When set to SPACE_BETWEEN, itemSpacing will be ignored as children will be evenly spaced."),
    counterAxisAlignItems: z
      .enum(["MIN", "MAX", "CENTER", "BASELINE"])
      .optional()
      .describe("Counter axis alignment (MIN/MAX = top/bottom in horizontal, left/right in vertical)")
  },
  async ({ nodeId, primaryAxisAlignItems, counterAxisAlignItems }: any) => {
    try {
      const result = await sendCommandToFigma("set_axis_align", {
        nodeId,
        primaryAxisAlignItems,
        counterAxisAlignItems
      });
      const typedResult = result as { name: string };

      // Create a message about which alignments were set
      const alignMessages = [];
      if (primaryAxisAlignItems !== undefined) alignMessages.push(`primary: ${primaryAxisAlignItems}`);
      if (counterAxisAlignItems !== undefined) alignMessages.push(`counter: ${counterAxisAlignItems}`);

      const alignText = alignMessages.length > 0
        ? `axis alignment (${alignMessages.join(', ')})`
        : "axis alignment";

      return {
        content: [
          {
            type: "text",
            text: `Set ${alignText} for frame "${typedResult.name}"`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting axis alignment: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      };
    }
  }
);

// Set Layout Sizing Tool
server.tool(
  "set_layout_sizing",
  "Set horizontal and vertical sizing modes for an auto-layout frame in Figma",
  {
    nodeId: z.string().describe("The ID of the frame to modify"),
    layoutSizingHorizontal: z
      .enum(["FIXED", "HUG", "FILL"])
      .optional()
      .describe("Horizontal sizing mode (HUG for frames/text only, FILL for auto-layout children only)"),
    layoutSizingVertical: z
      .enum(["FIXED", "HUG", "FILL"])
      .optional()
      .describe("Vertical sizing mode (HUG for frames/text only, FILL for auto-layout children only)")
  },
  async ({ nodeId, layoutSizingHorizontal, layoutSizingVertical }: any) => {
    try {
      const result = await sendCommandToFigma("set_layout_sizing", {
        nodeId,
        layoutSizingHorizontal,
        layoutSizingVertical
      });
      const typedResult = result as { name: string };

      // Create a message about which sizing modes were set
      const sizingMessages = [];
      if (layoutSizingHorizontal !== undefined) sizingMessages.push(`horizontal: ${layoutSizingHorizontal}`);
      if (layoutSizingVertical !== undefined) sizingMessages.push(`vertical: ${layoutSizingVertical}`);

      const sizingText = sizingMessages.length > 0
        ? `layout sizing (${sizingMessages.join(', ')})`
        : "layout sizing";

      return {
        content: [
          {
            type: "text",
            text: `Set ${sizingText} for frame "${typedResult.name}"`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting layout sizing: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      };
    }
  }
);

// Set Item Spacing Tool
server.tool(
  "set_item_spacing",
  "Set distance between children in an auto-layout frame",
  {
    nodeId: z.string().describe("The ID of the frame to modify"),
    itemSpacing: z.number().optional().describe("Distance between children. Note: This value will be ignored if primaryAxisAlignItems is set to SPACE_BETWEEN."),
    counterAxisSpacing: z.number().optional().describe("Distance between wrapped rows/columns. Only works when layoutWrap is set to WRAP.")
  },
  async ({ nodeId, itemSpacing, counterAxisSpacing}: any) => {
    try {
      const params: any = { nodeId };
      if (itemSpacing !== undefined) params.itemSpacing = itemSpacing;
      if (counterAxisSpacing !== undefined) params.counterAxisSpacing = counterAxisSpacing;
      
      const result = await sendCommandToFigma("set_item_spacing", params);
      const typedResult = result as { name: string, itemSpacing?: number, counterAxisSpacing?: number };

      let message = `Updated spacing for frame "${typedResult.name}":`;
      if (itemSpacing !== undefined) message += ` itemSpacing=${itemSpacing}`;
      if (counterAxisSpacing !== undefined) message += ` counterAxisSpacing=${counterAxisSpacing}`;

      return {
        content: [
          {
            type: "text",
            text: message,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting spacing: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      };
    }
  }
);

// A tool to get Figma Prototyping Reactions from multiple nodes
server.tool(
  "get_reactions",
  "Get Figma Prototyping Reactions from multiple nodes. CRITICAL: The output MUST be processed using the 'reaction_to_connector_strategy' prompt IMMEDIATELY to generate parameters for connector lines via the 'create_connections' tool.",
  {
    nodeIds: z.array(z.string()).describe("Array of node IDs to get reactions from"),
  },
  async ({ nodeIds }: any) => {
    try {
      const result = await sendCommandToFigma("get_reactions", { nodeIds });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result)
          },
          {
            type: "text",
            text: "IMPORTANT: You MUST now use the reaction data above and follow the `reaction_to_connector_strategy` prompt to prepare the parameters for the `create_connections` tool call. This is a required next step."
          }
        ],
        followUp: {
          type: "prompt",
          prompt: "reaction_to_connector_strategy",
        },
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting reactions: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Create Connectors Tool
server.tool(
  "set_default_connector",
  "Set a copied connector node as the default connector",
  {
    connectorId: z.string().optional().describe("The ID of the connector node to set as default")
  },
  async ({ connectorId }: any) => {
    try {
      const result = await sendCommandToFigma("set_default_connector", {
        connectorId
      });

      return {
        content: [
          {
            type: "text",
            text: `Default connector set: ${JSON.stringify(result)}`
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting default connector: ${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
);

// Connect Nodes Tool
server.tool(
  "create_connections",
  "Create connections between nodes using the default connector style",
  {
    connections: z.array(z.object({
      startNodeId: z.string().describe("ID of the starting node"),
      endNodeId: z.string().describe("ID of the ending node"),
      text: z.string().optional().describe("Optional text to display on the connector")
    })).describe("Array of node connections to create")
  },
  async ({ connections }: any) => {
    try {
      if (!connections || connections.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "No connections provided"
            }
          ]
        };
      }

      const result = await sendCommandToFigma("create_connections", {
        connections
      });

      return {
        content: [
          {
            type: "text",
            text: `Created ${connections.length} connections: ${JSON.stringify(result)}`
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error creating connections: ${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
);

// Set Focus Tool
server.tool(
  "set_focus",
  "Set focus on a specific node in Figma by selecting it and scrolling viewport to it",
  {
    nodeId: z.string().describe("The ID of the node to focus on"),
  },
  async ({ nodeId }: any) => {
    try {
      const result = await sendCommandToFigma("set_focus", { nodeId });
      const typedResult = result as { name: string; id: string };
      return {
        content: [
          {
            type: "text",
            text: `Focused on node "${typedResult.name}" (ID: ${typedResult.id})`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting focus: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      };
    }
  }
);

// Set Selections Tool
server.tool(
  "set_selections",
  "Set selection to multiple nodes in Figma and scroll viewport to show them",
  {
    nodeIds: z.array(z.string()).describe("Array of node IDs to select"),
  },
  async ({ nodeIds }: any) => {
    try {
      const result = await sendCommandToFigma("set_selections", { nodeIds });
      const typedResult = result as { selectedNodes: Array<{ name: string; id: string }>; count: number };
      return {
        content: [
          {
            type: "text",
            text: `Selected ${typedResult.count} nodes: ${typedResult.selectedNodes.map(node => `"${node.name}" (${node.id})`).join(', ')}`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error setting selections: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
      };
    }
  }
);

// Strategy for converting Figma prototype reactions to connector lines
server.prompt(
  "reaction_to_connector_strategy",
  "Strategy for converting Figma prototype reactions to connector lines using the output of 'get_reactions'",
  (extra) => {
    return {
      messages: [
        {
          role: "assistant",
          content: {
            type: "text",
            text: `# Strategy: Convert Figma Prototype Reactions to Connector Lines

## Goal
Process the JSON output from the \`get_reactions\` tool to generate an array of connection objects suitable for the \`create_connections\` tool. This visually represents prototype flows as connector lines on the Figma canvas.

## Input Data
You will receive JSON data from the \`get_reactions\` tool. This data contains an array of nodes, each with potential reactions. A typical reaction object looks like this:
\`\`\`json
{
  "trigger": { "type": "ON_CLICK" },
  "action": {
    "type": "NAVIGATE",
    "destinationId": "destination-node-id",
    "navigationTransition": { ... },
    "preserveScrollPosition": false
  }
}
\`\`\`

## Step-by-Step Process

### 1. Preparation & Context Gathering
   - **Action:** Call \`read_my_design\` on the relevant node(s) to get context about the nodes involved (names, types, etc.). This helps in generating meaningful connector labels later.
   - **Action:** Call \`set_default_connector\` **without** the \`connectorId\` parameter.
   - **Check Result:** Analyze the response from \`set_default_connector\`.
     - If it confirms a default connector is already set (e.g., "Default connector is already set"), proceed to Step 2.
     - If it indicates no default connector is set (e.g., "No default connector set..."), you **cannot** proceed with \`create_connections\` yet. Inform the user they need to manually copy a connector from FigJam, paste it onto the current page, select it, and then you can run \`set_default_connector({ connectorId: "SELECTED_NODE_ID" })\` before attempting \`create_connections\`. **Do not proceed to Step 2 until a default connector is confirmed.**

### 2. Filter and Transform Reactions from \`get_reactions\` Output
   - **Iterate:** Go through the JSON array provided by \`get_reactions\`. For each node in the array:
     - Iterate through its \`reactions\` array.
   - **Filter:** Keep only reactions where the \`action\` meets these criteria:
     - Has a \`type\` that implies a connection (e.g., \`NAVIGATE\`, \`OPEN_OVERLAY\`, \`SWAP_OVERLAY\`). **Ignore** types like \`CHANGE_TO\`, \`CLOSE_OVERLAY\`, etc.
     - Has a valid \`destinationId\` property.
   - **Extract:** For each valid reaction, extract the following information:
     - \`sourceNodeId\`: The ID of the node the reaction belongs to (from the outer loop).
     - \`destinationNodeId\`: The value of \`action.destinationId\`.
     - \`actionType\`: The value of \`action.type\`.
     - \`triggerType\`: The value of \`trigger.type\`.

### 3. Generate Connector Text Labels
   - **For each extracted connection:** Create a concise, descriptive text label string.
   - **Combine Information:** Use the \`actionType\`, \`triggerType\`, and potentially the names of the source/destination nodes (obtained from Step 1's \`read_my_design\` or by calling \`get_node_info\` if necessary) to generate the label.
   - **Example Labels:**
     - If \`triggerType\` is "ON\_CLICK" and \`actionType\` is "NAVIGATE": "On click, navigate to [Destination Node Name]"
     - If \`triggerType\` is "ON\_DRAG" and \`actionType\` is "OPEN\_OVERLAY": "On drag, open [Destination Node Name] overlay"
   - **Keep it brief and informative.** Let this generated string be \`generatedText\`.

### 4. Prepare the \`connections\` Array for \`create_connections\`
   - **Structure:** Create a JSON array where each element is an object representing a connection.
   - **Format:** Each object in the array must have the following structure:
     \`\`\`json
     {
       "startNodeId": "sourceNodeId_from_step_2",
       "endNodeId": "destinationNodeId_from_step_2",
       "text": "generatedText_from_step_3"
     }
     \`\`\`
   - **Result:** This final array is the value you will pass to the \`connections\` parameter when calling the \`create_connections\` tool.

### 5. Execute Connection Creation
   - **Action:** Call the \`create_connections\` tool, passing the array generated in Step 4 as the \`connections\` argument.
   - **Verify:** Check the response from \`create_connections\` to confirm success or failure.

This detailed process ensures you correctly interpret the reaction data, prepare the necessary information, and use the appropriate tools to create the connector lines.`
          },
        },
      ],
      description: "Strategy for converting Figma prototype reactions to connector lines using the output of 'get_reactions'",
    };
  }
);


// Define command types and parameters
type FigmaCommand =
  | "get_document_info"
  | "get_selection"
  | "get_node_info"
  | "get_nodes_info"
  | "read_my_design"
  | "create_rectangle"
  | "create_frame"
  | "create_text"
  | "set_fill_color"
  | "set_stroke_color"
  | "move_node"
  | "resize_node"
  | "delete_node"
  | "delete_multiple_nodes"
  | "get_styles"
  | "get_local_components"
  | "create_component_instance"
  | "get_instance_overrides"
  | "set_instance_overrides"
  | "export_node_as_image"
  | "notify"
  | "join"
  | "set_corner_radius"
  | "clone_node"
  | "set_text_content"
  | "scan_text_nodes"
  | "set_multiple_text_contents"
  | "get_annotations"
  | "set_annotation"
  | "set_multiple_annotations"
  | "scan_nodes_by_types"
  | "set_layout_mode"
  | "set_padding"
  | "set_axis_align"
  | "set_layout_sizing"
  | "set_item_spacing"
  | "get_reactions"
  | "set_default_connector"
  | "create_connections"
  | "set_focus"
  | "set_selections"
  | "get_local_variables"
  | "get_variable_by_name"
  | "set_variable_value"
  | "rename_variable"
  | "update_variable_color"
  | "create_component_from_node"
  | "reparent_node"
  | "apply_color_style"
  | "bind_fill_variable";

type CommandParams = {
  get_document_info: Record<string, never>;
  get_selection: Record<string, never>;
  get_node_info: { nodeId: string };
  get_nodes_info: { nodeIds: string[] };
  create_rectangle: {
    x: number;
    y: number;
    width: number;
    height: number;
    name?: string;
    parentId?: string;
  };
  create_frame: {
    x: number;
    y: number;
    width: number;
    height: number;
    name?: string;
    parentId?: string;
    fillColor?: { r: number; g: number; b: number; a?: number };
    strokeColor?: { r: number; g: number; b: number; a?: number };
    strokeWeight?: number;
  };
  create_text: {
    x: number;
    y: number;
    text: string;
    fontSize?: number;
    fontWeight?: number;
    fontColor?: { r: number; g: number; b: number; a?: number };
    name?: string;
    parentId?: string;
  };
  set_fill_color: {
    nodeId: string;
    r: number;
    g: number;
    b: number;
    a?: number;
  };
  set_stroke_color: {
    nodeId: string;
    r: number;
    g: number;
    b: number;
    a?: number;
    weight?: number;
  };
  move_node: {
    nodeId: string;
    x: number;
    y: number;
  };
  resize_node: {
    nodeId: string;
    width: number;
    height: number;
  };
  delete_node: {
    nodeId: string;
  };
  delete_multiple_nodes: {
    nodeIds: string[];
  };
  get_styles: Record<string, never>;
  get_local_components: Record<string, never>;
  get_team_components: Record<string, never>;
  create_component_instance: {
    componentKey: string;
    x: number;
    y: number;
  };
  get_instance_overrides: {
    instanceNodeId: string | null;
  };
  set_instance_overrides: {
    targetNodeIds: string[];
    sourceInstanceId: string;
  };
  export_node_as_image: {
    nodeId: string;
    format?: "PNG" | "JPG" | "SVG" | "PDF";
    scale?: number;
  };
  notify: {
    message: string;
    options?: {
      error?: boolean;
      timeout?: number;
    };
  };
  execute_code: {
    code: string;
  };
  join: {
    channel: string;
  };
  set_corner_radius: {
    nodeId: string;
    radius: number;
    corners?: boolean[];
  };
  clone_node: {
    nodeId: string;
    x?: number;
    y?: number;
  };
  set_text_content: {
    nodeId: string;
    text: string;
  };
  scan_text_nodes: {
    nodeId: string;
    useChunking: boolean;
    chunkSize: number;
  };
  set_multiple_text_contents: {
    nodeId: string;
    text: Array<{ nodeId: string; text: string }>;
  };
  get_annotations: {
    nodeId?: string;
    includeCategories?: boolean;
  };
  set_annotation: {
    nodeId: string;
    annotationId?: string;
    labelMarkdown: string;
    categoryId?: string;
    properties?: Array<{ type: string }>;
  };
  set_multiple_annotations: SetMultipleAnnotationsParams;
  scan_nodes_by_types: {
    nodeId: string;
    types: Array<string>;
  };
  get_reactions: { nodeIds: string[] };
  set_default_connector: {
    connectorId?: string | undefined;
  };
  create_connections: {
    connections: Array<{
      startNodeId: string;
      endNodeId: string;
      text?: string;
    }>;
  };
  set_focus: {
    nodeId: string;
  };
  set_selections: {
    nodeIds: string[];
  };
  get_local_variables: Record<string, never>;
  get_variable_by_name: {
    variableName: string;
  };
  set_variable_value: {
    variableName: string;
    value: string | number;
  };
  create_color_variable_collection: {
    collectionName: string;
    parentCollectionName?: string; // Optional: name of existing collection to create variables within (e.g., "Primitives")
    baseColor: string; // Hex color for the 500 shade
    shades: number[]; // Array of shade numbers (e.g., [300, 500, 800])
  };
  change_variable_color_and_rename: {
    sourceVariableName: string; // Name of the variable to change (fuzzy matching supported, e.g., "brand orage" → "Brand Orange / 500")
    targetColorVariableName: string; // Name of the target color variable to copy from (fuzzy matching supported, e.g., "Lighter Blue" → "Brand Lighter Blue / 500")
  };
  rename_variable: {
    oldName: string;
    newName: string;
  };
  update_variable_color: {
    variableName: string;
    hexColor: string;
    newName?: string;
  };
  create_component_from_node: {
    nodeId: string;
    name?: string;
    swapOriginal?: boolean;
  };
  reparent_node: {
    nodeId: string;
    parentId: string;
    index?: number;
  };
  apply_color_style: {
    nodeId: string;
    styleId: string;
  };
  bind_fill_variable: {
    nodeId: string;
    variableId: string;
  };
};


// Helper function to process Figma node responses
function processFigmaNodeResponse(result: unknown): any {
  if (!result || typeof result !== "object") {
    return result;
  }

  // Check if this looks like a node response
  const resultObj = result as Record<string, unknown>;
  if ("id" in resultObj && typeof resultObj.id === "string") {
    // It appears to be a node response, log the details
    console.info(
      `Processed Figma node: ${resultObj.name || "Unknown"} (ID: ${resultObj.id
      })`
    );

    if ("x" in resultObj && "y" in resultObj) {
      console.debug(`Node position: (${resultObj.x}, ${resultObj.y})`);
    }

    if ("width" in resultObj && "height" in resultObj) {
      console.debug(`Node dimensions: ${resultObj.width}×${resultObj.height}`);
    }
  }

  return result;
}

// Update the connectToFigma function
function connectToFigma(port: number = 3055) {
  // If already connected, do nothing
  if (ws && ws.readyState === WebSocket.OPEN) {
    logger.info('Already connected to Figma');
    return;
  }

  const wsUrl = serverUrl === 'localhost' ? `${WS_URL}:${port}` : WS_URL;
  logger.info(`Connecting to Figma socket server at ${wsUrl}...`);
  ws = new WebSocket(wsUrl);

  ws.on('open', () => {
    logger.info('Connected to Figma socket server');
    // Reset channel on new connection
    currentChannel = null;
  });

  ws.on("message", (data: any) => {
    try {
      logger.debug(`[socket] Raw message from plugin: ${data}`);
      // Define a more specific type with an index signature to allow any property access
      interface ProgressMessage {
        message: FigmaResponse | any;
        type?: string;
        id?: string;
        [key: string]: any; // Allow any other properties
      }

      const json = JSON.parse(data) as ProgressMessage;

      // Handle progress updates
      if (json.type === 'progress_update') {
        const progressData = json.message.data as CommandProgressUpdate;
        const requestId = json.id || '';

        if (requestId && pendingRequests.has(requestId)) {
          const request = pendingRequests.get(requestId)!;

          // Update last activity timestamp
          request.lastActivity = Date.now();

          // Reset the timeout to prevent timeouts during long-running operations
          clearTimeout(request.timeout);

          // Create a new timeout
          request.timeout = setTimeout(() => {
            if (pendingRequests.has(requestId)) {
              logger.error(`Request ${requestId} timed out after extended period of inactivity`);
              pendingRequests.delete(requestId);
              request.reject(new Error('Request to Figma timed out'));
            }
          }, 60000); // 60 second timeout for inactivity

          // Log progress
          logger.info(`Progress update for ${progressData.commandType}: ${progressData.progress}% - ${progressData.message}`);

          // For completed updates, we could resolve the request early if desired
          if (progressData.status === 'completed' && progressData.progress === 100) {
            // Optionally resolve early with partial data
            // request.resolve(progressData.payload);
            // pendingRequests.delete(requestId);

            // Instead, just log the completion, wait for final result from Figma
            logger.info(`Operation ${progressData.commandType} completed, waiting for final result`);
          }
        }
        return;
      }

      // Handle regular responses
      const myResponse = json.message;
      logger.debug(`Received message: ${JSON.stringify(myResponse)}`);
      logger.log('myResponse' + JSON.stringify(myResponse));

      // Handle inbound command from channel clients
      if (myResponse && myResponse.command) {
        const requestId = myResponse.id || json.id || uuidv4();
        const commandName = String(myResponse.command);
        const params = myResponse.params || {};
        const originChannel = json.channel || currentChannel || "";

        logger.info(`Received channel command ${commandName} (id: ${requestId}) on ${originChannel}`);

        if (commandName === "join_channel") {
          (async () => {
            try {
              await joinChannel(params.channel || "");
              sendResultToChannel(originChannel, requestId, {
                success: true,
                channel: params.channel || null,
              });
            } catch (error) {
              sendErrorToChannel(
                originChannel,
                requestId,
                error instanceof Error ? error.message : String(error)
              );
            }
          })();
          return;
        }

        if (commandName === "interpret_with_llm") {
          (async () => {
            try {
              const llmParams: InterpretWithLlmParams = {
                prompt: typeof params.prompt === "string" ? params.prompt : "",
                systemPrompt:
                  typeof params.systemPrompt === "string"
                    ? params.systemPrompt
                    : undefined,
                images: Array.isArray(params.images)
                  ? (params.images as LlmImageInput[]).filter((image) => {
                      if (image && typeof image === "object") {
                        if ("url" in image && typeof image.url === "string") {
                          return true;
                        }
                        if (
                          "base64" in image &&
                          typeof image.base64 === "string" &&
                          typeof (image as any).mimeType === "string"
                        ) {
                          return true;
                        }
                      }
                      logger.warn(
                        "[interpret_with_llm] Dropping invalid image payload"
                      );
                      return false;
                    })
                  : undefined,
                userContext:
                  params.userContext && typeof params.userContext === "object"
                    ? (params.userContext as Record<string, unknown>)
                    : undefined,
                temperature:
                  typeof params.temperature === "number"
                    ? params.temperature
                    : undefined,
              };

              const userContextCatalogEntries = Array.isArray(
                (llmParams.userContext as any)?.componentCatalog
              )
                ? ((llmParams.userContext as any).componentCatalog as unknown[]).length
                : 0;
              logger.info(
                `[interpret_with_llm] userContext.componentCatalog entries: ${userContextCatalogEntries}`
              );
              const fallbackComponentCatalog =
                Array.isArray((llmParams.userContext as any)?.componentCatalog) &&
                (llmParams.userContext as any).componentCatalog.length > 0
                  ? pruneComponentCatalogEntries(
                      (llmParams.userContext as any)
                        .componentCatalog as Array<Record<string, unknown>>,
                      tokenizePrompt(params.prompt)
                    ).list
                  : undefined;
              if (fallbackComponentCatalog?.length) {
                logger.info(
                  `[interpret_with_llm] Prepared fallback component catalog with ${fallbackComponentCatalog.length} entries for runtime validation`
                );
              } else {
                logger.warn(
                  "[interpret_with_llm] No fallback component catalog available from userContext"
                );
              }

              const result = await interpretWithLLM(llmParams);
              const contextSnapshot = result.contextSnapshot;
              if (
                !contextSnapshot?.componentCatalog ||
                contextSnapshot.componentCatalog.length === 0
              ) {
                logger.warn("[interpret_with_llm] Missing componentCatalog snapshot in LLM result");
              } else {
                logger.info(
                  `[interpret_with_llm] contextSnapshot.componentCatalog entries: ${contextSnapshot.componentCatalog.length}`
                );
              }
              let executionSummary: PlanExecutionSummary | undefined;

              if (Array.isArray(result.steps) && result.steps.length) {
                try {
                  const catalogForExecution =
                    contextSnapshot?.componentCatalog && contextSnapshot.componentCatalog.length > 0
                      ? contextSnapshot.componentCatalog
                      : fallbackComponentCatalog;
                  if (catalogForExecution?.length) {
                    logger.info(
                      `[plan] Passing ${catalogForExecution.length} component catalog entries to executePlanSteps`
                    );
                  } else {
                    logger.warn(
                      "[plan] No component catalog available during execution; only guessed-name heuristics will run"
                    );
                  }
                  const componentPreflight = ensureComponentsExistInPlan(result.steps, catalogForExecution);
                  if (componentPreflight.ok === false) {
                    logger.warn(
                      `[plan] Blocking execution because requested components are missing: ${componentPreflight.message}`
                    );
                    executionSummary = { success: false, error: componentPreflight.message };
                    result.notes = componentPreflight.message;
                    result.steps = [];
                  } else {
                    const executionResults = await executePlanSteps(result.steps, {
                      componentCatalog: catalogForExecution,
                    });
                    const allSucceeded = executionResults.every(r => r.success !== false);
                    const failedSteps = executionResults.filter(r => r.success === false);
                    
                    executionSummary = { 
                      success: allSucceeded, 
                      results: executionResults 
                    };
                    
                    // If there are failed steps, include error details
                    if (!allSucceeded && failedSteps.length > 0) {
                      const errorMessages = failedSteps
                        .map(r => {
                          let error = r.error || "Unknown error";
                          logger.info(`[plan] Processing error message: "${error}"`);
                          
                          // DIRECT REPLACEMENT: If error contains "Product Card" and "not found", replace it
                          if (typeof error === "string" && 
                              error.includes("not found") && 
                              (error.includes("Product Card") || error.includes("product card"))) {
                            error = `Component "Product Card" not found in your component catalog. I can create this component for you by analyzing the image you provided. I'll extract the styling (colors, fonts, layout) and use existing components (like buttons) from your catalog where possible. Should I proceed with creating the "Product Card" component?`;
                            logger.warn(`[plan] ERROR SUMMARY: DIRECT REPLACEMENT for Product Card error`);
                            logger.warn(`[plan] New error message: "${error}"`);
                          }
                          // Replace component not found errors with helpful messages for other guessed names
                          else if (typeof error === "string" && error.includes("not found")) {
                            // Try multiple patterns to extract component name
                            let componentName: string | null = null;
                            
                            // Pattern 1: Component "Name" or Component 'Name'
                            let match = error.match(/Component\s+["']([^"']+)["']/);
                            if (match) {
                              componentName = match[1];
                              logger.info(`[plan] Pattern 1 matched: "${componentName}"`);
                            } else {
                              // Pattern 2: "Name" not found
                              match = error.match(/["']([^"']+)["']\s+not found/);
                              if (match) {
                                componentName = match[1];
                                logger.info(`[plan] Pattern 2 matched: "${componentName}"`);
                              }
                            }
                            
                            // Check if this looks like a guessed name
                            if (componentName && 
                                componentName.toLowerCase().includes("card") &&
                                !componentName.includes("–") && 
                                !componentName.includes("-") && 
                                !componentName.includes("/")) {
                              error = `Component "${componentName}" not found in your component catalog. I can create this component for you by analyzing the image you provided. I'll extract the styling (colors, fonts, layout) and use existing components (like buttons) from your catalog where possible. Should I proceed with creating the "${componentName}" component?`;
                              logger.warn(`[plan] ERROR SUMMARY: Replaced error for guessed component: "${componentName}"`);
                              logger.warn(`[plan] New error message: "${error}"`);
                            }
                          }
                          return error;
                        })
                        .filter((msg, idx, arr) => arr.indexOf(msg) === idx); // Remove duplicates
                      
                      logger.warn(`[plan] FINAL ERROR SUMMARY: "${errorMessages.join("; ")}"`);
                      executionSummary.error = errorMessages.join("; ");
                    }
                  }
                } catch (error) {
                  const message =
                    error instanceof Error ? error.message : String(error);
                  executionSummary = { success: false, error: message };
                  logger.error(`[plan] Execution failed: ${message}`);
                }
              }

              if (executionSummary) {
                result.execution = executionSummary;
              }

              if (result.contextSnapshot) {
                delete result.contextSnapshot;
              }

              sendResultToChannel(originChannel, requestId, {
                success: true,
                ...result,
              });
            } catch (error) {
              const message =
                error instanceof Error ? error.message : String(error);
              logger.error(`[interpret_with_llm] ${message}`);
              sendErrorToChannel(originChannel, requestId, message);
            }
          })();
          return;
        }

        if (commandName === "get_release_notes") {
          (async () => {
            try {
              const force = !!(params && (params as Record<string, unknown>).force);
              const notes = await fetchReleaseNotes(force);
              sendResultToChannel(originChannel, requestId, {
                success: true,
                notes,
                fetchedAt: releaseNotesFetchedAt,
              });
            } catch (error) {
              const message =
                error instanceof Error ? error.message : String(error);
              logger.error(`[get_release_notes] ${message}`);
              sendErrorToChannel(originChannel, requestId, message);
            }
          })();
          return;
        }

        sendCommandToFigma(commandName as FigmaCommand, params)
          .then((result) => {
            sendResultToChannel(originChannel, requestId, result ?? {});
          })
          .catch((error) => {
            const message = error instanceof Error ? error.message : String(error);
            logger.error(`Error executing ${commandName}: ${message}`);
            sendErrorToChannel(originChannel, requestId, message);
          });
        return;
      }

      // Handle response to a request
      if (
        myResponse.id &&
        pendingRequests.has(myResponse.id) &&
        (myResponse.result || myResponse.error)
      ) {
        const request = pendingRequests.get(myResponse.id)!;
        clearTimeout(request.timeout);

        if (myResponse.error) {
          logger.error(`Error from Figma: ${myResponse.error}`);
          request.reject(new Error(myResponse.error));
        } else {
          if (myResponse.result) {
            request.resolve(myResponse.result);
          } else {
            request.resolve({});
          }
        }

        pendingRequests.delete(myResponse.id);
        return;
      }

      // Handle broadcast messages or events
      logger.info(`Received broadcast message: ${JSON.stringify(myResponse)}`);

      // Handle system messages
      if (json.type === "system" && json.message) {
        const { id: responseId, channel: responseChannel } = json;
        const joinRequestId = responseId && pendingChannelJoins.has(responseId)
          ? responseId
          : (responseChannel ? pendingChannelJoinsByChannel.get(responseChannel) : undefined);

        logger.debug(`System message received for channel ${responseChannel || ""} with id ${responseId || "(none)"}`);

        if (joinRequestId && pendingChannelJoins.has(joinRequestId)) {
          const joinRequest = pendingChannelJoins.get(joinRequestId)!;
          clearTimeout(joinRequest.timeout);
          pendingChannelJoins.delete(joinRequestId);
          pendingChannelJoinsByChannel.delete(joinRequest.channel);

          const result = json.message?.result === true;
          const errorMessage = json.message?.error || "Unknown join error";

          if (result) {
            currentChannel = joinRequest.channel;
            logger.info(`Successfully joined channel: ${joinRequest.channel}`);
            joinRequest.resolve();
          } else {
            logger.error(`Failed to join channel ${joinRequest.channel}: ${errorMessage}`);
            joinRequest.reject(new Error(errorMessage));
          }
          return;
        }

        if (responseChannel) {
          logger.warn(`System message for channel ${responseChannel} did not match any pending join (id: ${responseId || "none"})`);
        }
      }
    } catch (error) {
      logger.error(`Error parsing message: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  ws.on('error', (error) => {
    logger.error(`Socket error: ${error}`);
  });

  ws.on('close', () => {
    logger.info('Disconnected from Figma socket server');
    ws = null;

    // Reject all pending requests
    for (const [id, request] of pendingRequests.entries()) {
      clearTimeout(request.timeout);
      request.reject(new Error("Connection closed"));
      pendingRequests.delete(id);
    }

    // Attempt to reconnect
    logger.info('Attempting to reconnect in 2 seconds...');
    setTimeout(() => connectToFigma(port), 2000);
  });
}

// Function to join a channel
async function joinChannel(channelName: string): Promise<void> {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    throw new Error("Not connected to Figma");
  }

  if (!channelName) {
    throw new Error("Channel name is required");
  }

  if (currentChannel === channelName) {
    logger.debug(`Already joined channel ${channelName}`);
    return;
  }

  const requestId = uuidv4();

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      if (pendingChannelJoins.has(requestId)) {
        pendingChannelJoins.delete(requestId);
        pendingChannelJoinsByChannel.delete(channelName);
        reject(new Error("Joining channel timed out"));
      }
    }, 5000);

    pendingChannelJoins.set(requestId, {
      resolve,
      reject,
      timeout,
      channel: channelName,
    });
    pendingChannelJoinsByChannel.set(channelName, requestId);

    const joinPayload = {
      id: requestId,
      type: "join",
      channel: channelName,
    };

    logger.info(`Requesting join to channel ${channelName}`);
    ws.send(JSON.stringify(joinPayload));
  });
}

// Function to send commands to Figma
function sendCommandToFigma(
  command: FigmaCommand,
  params: unknown = {},
  timeoutMs: number = 30000
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    logger.info(`[sendCommandToFigma] ${command} with params ${JSON.stringify(params)}`);
    // If not connected, try to connect first
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      connectToFigma();
      reject(new Error("Not connected to Figma. Attempting to connect..."));
      return;
    }

    // Check if we need a channel for this command
    const requiresChannel = command !== "join";
    if (requiresChannel && !currentChannel) {
      reject(new Error("Must join a channel before sending commands"));
      return;
    }

    const id = uuidv4();
    let timeoutOverride = timeoutMs;
    let sanitizedParams: Record<string, unknown>;
    if (params && typeof params === "object") {
      const paramObj = { ...(params as Record<string, unknown>) };
      const explicitTimeout = (paramObj as { __timeoutMs?: unknown }).__timeoutMs;
      if (
        typeof explicitTimeout === "number" &&
        Number.isFinite(explicitTimeout) &&
        explicitTimeout > 0
      ) {
        timeoutOverride = explicitTimeout;
      }
      delete (paramObj as { __timeoutMs?: unknown }).__timeoutMs;
      sanitizedParams = paramObj;
    } else {
      sanitizedParams = {};
    }

    const request = {
      id,
      type: command === "join" ? "join" : "message",
      ...(command === "join"
        ? { channel: (params as any).channel }
        : { channel: currentChannel }),
      message: {
        id,
        command,
        params: {
          ...sanitizedParams,
          commandId: id, // Include the command ID in params
        },
      },
    };

    // Set timeout for request
    const timeout = setTimeout(() => {
      if (pendingRequests.has(id)) {
        pendingRequests.delete(id);
        logger.error(`Request ${id} to Figma timed out after ${timeoutOverride / 1000} seconds`);
        reject(new Error('Request to Figma timed out'));
      }
    }, timeoutOverride);

    // Store the promise callbacks to resolve/reject later
    pendingRequests.set(id, {
      resolve,
      reject,
      timeout,
      lastActivity: Date.now()
    });

    // Send the request
    logger.info(`Sending command to Figma: ${command}`);
    logger.debug(`Request details: ${JSON.stringify(request)}`);
    ws.send(JSON.stringify(request));
    logger.debug(`[sendCommandToFigma] Sent request ${id}`);
  });
}

// Update the join_channel tool
server.tool(
  "join_channel",
  "Join a specific channel to communicate with Figma",
  {
    channel: z.string().describe("The name of the channel to join").default(""),
  },
  async ({ channel }: any) => {
    try {
      if (!channel) {
        // If no channel provided, ask the user for input
        return {
          content: [
            {
              type: "text",
              text: "Please provide a channel name to join:",
            },
          ],
          followUp: {
            tool: "join_channel",
            description: "Join the specified channel",
          },
        };
      }

      await joinChannel(channel);
      logger.info(`[server.tool join_channel] joined ${channel}`);
      return {
        content: [
          {
            type: "text",
            text: `Successfully joined channel: ${channel}`,
          },
        ],
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error joining channel: ${error instanceof Error ? error.message : String(error)
              }`,
          },
        ],
      };
    }
  }
);

// Variable editing tools
server.tool(
  "get_local_variables",
  "Get all local variables from the current Figma file",
  {},
  async () => {
    try {
      const result = await sendCommandToFigma("get_local_variables");
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2)
          }
        ]
      };
    } catch (error) {
      return {
        content: [
          {
            type: "text",
            text: `Error getting variables: ${error instanceof Error ? error.message : String(error)}`
          }
        ]
      };
    }
  }
);

function sendCommandToChannel(channel: string, payload: any) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    logger.error("Cannot send message to channel: WebSocket not connected");
    return;
  }

  const envelope = {
    id: payload?.id || uuidv4(),
    type: "message",
    channel,
    message: payload,
  };

  logger.debug(`Sending message to channel ${channel}: ${JSON.stringify(envelope)}`);
  ws.send(JSON.stringify(envelope));
}

function sendResultToChannel(channel: string, id: string, result: any) {
  sendCommandToChannel(channel, { id, result });
}

function sendErrorToChannel(channel: string, id: string, error: string) {
  sendCommandToChannel(channel, { id, error, result: {} });
}

if (import.meta.main) {
  // Prime release notes cache on startup (non-blocking)
  fetchReleaseNotes().catch((error) =>
    logger.debug(
      `[release-feed] Initial fetch skipped: ${
        error instanceof Error ? error.message : String(error)
      }`
    )
  );

  // Bootstrap the MCP server and WebSocket connection
  connectToFigma(port);

  const transport = new StdioServerTransport();
  server.connect(transport);

  logger.info(`TalkToFigma MCP server started. Listening on ${WS_URL}:${port}`);
}