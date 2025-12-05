#!/usr/bin/env bun

import {
  interpretWithLLM,
  InterpretWithLlmResult,
} from "../src/talk_to_figma_mcp/server.ts";

type RegressionCase = {
  id: string;
  description: string;
  prompt: string;
  mockResponse: string;
  userContext?: Record<string, unknown>;
  assert: (result: InterpretWithLlmResult) => void;
};

const regressionCases: RegressionCase[] = [
  {
    id: "button-ampersand-secondary-hover",
    description: "Ampersand shorthand should yield a single Secondary Hover button",
    prompt: "Add a button default component & Secondary, Hover",
    mockResponse: JSON.stringify({
      steps: [
        {
          command: "insert_component_instance",
          params: {
            componentName: "Button – default/Variant=Primary, State=Default",
            variantAssignments: {
              Variant: "Primary",
              State: "Default",
            },
            pageName: "Test",
          },
        },
        {
          command: "insert_component_instance",
          params: {
            componentName: "Button – default/Variant=Secondary, State=Hover",
            variantAssignments: {
              Variant: "Secondary",
              State: "Hover",
            },
            pageName: "Test",
          },
        },
      ],
      notes:
        "Mock response with duplicate insert_component_instance calls (primary default + secondary hover).",
    }),
    userContext: {
      currentPageName: "Test",
      componentCatalog: [
        { catalogName: "Button – default/Variant=Primary, State=Default" },
        { catalogName: "Button – default/Variant=Secondary, State=Hover" },
      ],
    },
    assert: (result) => {
      const insertSteps =
        result.steps?.filter(
          (step) => step.command === "insert_component_instance",
        ) ?? [];
      if (insertSteps.length !== 1) {
        throw new Error(
          `Expected 1 insert_component_instance step, received ${insertSteps.length}`,
        );
      }
      const assignments = insertSteps[0].params
        ?.variantAssignments as Record<string, unknown> | undefined;
      const variant =
        typeof assignments?.Variant === "string"
          ? assignments?.Variant.toLowerCase()
          : "";
      const state =
        typeof assignments?.State === "string"
          ? assignments?.State.toLowerCase()
          : "";
      if (variant !== "secondary" || state !== "hover") {
        throw new Error(
          `Expected Secondary/Hover variant. Received Variant="${assignments?.Variant}" State="${assignments?.State}"`,
        );
      }
    },
  },
  {
    id: "color-collection-primitives",
    description:
      "Color variable creation should honor the specified collection and all shades",
    prompt:
      'Add a new color variable group within a the collection "Primitives" Brand Purple / 300 Brand Purple / 500: Hex: #5A1158 Brand Purple / 800',
    mockResponse: JSON.stringify({
      steps: [
        {
          command: "create_color_variable_collection",
          params: {
            collectionName: "Brand Purple",
            baseColor: "#5A1158",
            shades: [300],
            parentCollectionName: "yes",
          },
          rationale: "Mock response missing the correct parent collection",
        },
      ],
      notes:
        "I can create the new color variable \"Brand Purple / 300\" with hex #5A1158. You haven't specified a collection.",
    }),
    assert: (result) => {
      const colorSteps =
        result.steps?.filter(
          (step) => step.command === "create_color_variable_collection",
        ) ?? [];
      if (colorSteps.length !== 1) {
        throw new Error(
          `Expected 1 create_color_variable_collection step, received ${colorSteps.length}`,
        );
      }
      const params = colorSteps[0].params as Record<string, unknown>;
      if (params.parentCollectionName !== "Primitives") {
        throw new Error(
          `Expected parentCollectionName "Primitives", received "${params.parentCollectionName}"`,
        );
      }
      const shades = Array.isArray(params.shades) ? params.shades : [];
      const expectedShades = [300, 500, 800];
      const matches =
        expectedShades.length === shades.length &&
        expectedShades.every((shade) => shades.includes(shade));
      if (!matches) {
        throw new Error(
          `Expected shades [300, 500, 800], received ${JSON.stringify(shades)}`,
        );
      }
    },
  },
  {
    id: "change-color-variable-orange-to-lighter-blue",
    description:
      "Changing an existing color variable should use change_variable_color_and_rename with inferColorIfMissing",
    prompt: "Change brand orage to a lighter Blue",
    mockResponse: JSON.stringify({
      steps: [
        {
          command: "create_color_variable_collection",
          params: {
            collectionName: "Brand Lighter Blue",
            baseColor: "#7CC6FF",
            shades: [300],
          },
          rationale: "Mock response incorrectly creating a collection",
        },
        {
          command: "change_variable_color_and_rename",
          params: {
            sourceVariableName: "Brand Orange / 500",
            targetColorVariableName: "Brand Lighter Blue / 300",
            inferColorIfMissing: false,
          },
          rationale: "Mock response with incorrect inferColorIfMissing",
        },
      ],
      notes:
        "I can create a new color variable collection and then change the variable.",
    }),
    userContext: {
      currentPageName: "Test",
      variableCatalog: [
        { name: "Brand Orange / 500" },
        { name: "Brand Orange / 300" },
        { name: "Brand Orange / 700" },
      ],
    },
    assert: (result) => {
      // Should NOT create a collection - only change the variable
      const collectionSteps =
        result.steps?.filter(
          (step) => step.command === "create_color_variable_collection",
        ) ?? [];
      if (collectionSteps.length > 0) {
        throw new Error(
          `Expected no create_color_variable_collection steps, received ${collectionSteps.length}`,
        );
      }

      // Should have exactly one change_variable_color_and_rename step
      const changeSteps =
        result.steps?.filter(
          (step) => step.command === "change_variable_color_and_rename",
        ) ?? [];
      if (changeSteps.length !== 1) {
        throw new Error(
          `Expected 1 change_variable_color_and_rename step, received ${changeSteps.length}`,
        );
      }

      const params = changeSteps[0].params as Record<string, unknown>;
      
      // Source should reference Brand Orange
      const sourceName = String(params.sourceVariableName || "").toLowerCase();
      if (!sourceName.includes("orange")) {
        throw new Error(
          `Expected sourceVariableName to contain "orange", received "${params.sourceVariableName}"`,
        );
      }

      // Target should be Brand Lighter Blue / 300
      const targetName = String(params.targetColorVariableName || "").toLowerCase();
      if (!targetName.includes("lighter") || !targetName.includes("blue") || !targetName.includes("300")) {
        throw new Error(
          `Expected targetColorVariableName to contain "lighter", "blue", and "300", received "${params.targetColorVariableName}"`,
        );
      }

      // inferColorIfMissing should be true
      if (params.inferColorIfMissing !== true) {
        throw new Error(
          `Expected inferColorIfMissing to be true, received ${params.inferColorIfMissing}`,
        );
      }
    },
  },
  {
    id: "create-shape-with-color-blue-star",
    description:
      "Creating a shape with a color should use the correct shape command, search variables with priority, and bind the fill",
    prompt: "create a blue star",
    mockResponse: JSON.stringify({
      steps: [
        {
          command: "get_variable_by_name",
          params: {
            variableName: "System/Blue/500",
          },
          rationale: "Mock response incorrectly getting variable before creating shape",
        },
        {
          command: "create_polygon",
          params: {
            x: 100,
            y: 100,
            width: 200,
            height: 200,
            pointCount: 5,
          },
          rationale: "Mock response incorrectly using create_polygon instead of create_star",
        },
        {
          command: "bind_fill_variable",
          params: {
            nodeId: "{{steps[1].id}}",
            variableId: "{{previous.variable.id}}",
          },
          rationale: "Mock response with incorrect step order",
        },
      ],
      notes: "I created a blue star using System/Blue/500.",
    }),
    userContext: {
      currentPageName: "Test",
      variableCatalog: [
        { name: "Brand Blue / 500" },
        { name: "Brand Blue / 300" },
        { name: "System/Blue/500" },
        { name: "System/Blue/300" },
      ],
    },
    assert: (result) => {
      // Should have exactly 3 steps: create_star, get_variable_by_name, bind_fill_variable
      if (!result.steps || result.steps.length !== 3) {
        throw new Error(
          `Expected 3 steps, received ${result.steps?.length || 0}`,
        );
      }

      // Step 1: Should create the star FIRST using create_star (not create_polygon)
      const createStep = result.steps[0];
      if (createStep.command !== "create_star") {
        throw new Error(
          `Expected first step to be create_star, received ${createStep.command}`,
        );
      }
      if (createStep.command === "create_polygon") {
        throw new Error(
          `Should use create_star for stars, not create_polygon`,
        );
      }

      // Step 2: Should get variable by name (should prioritize Brand Blue / 500)
      const getVariableStep = result.steps[1];
      if (getVariableStep.command !== "get_variable_by_name") {
        throw new Error(
          `Expected second step to be get_variable_by_name, received ${getVariableStep.command}`,
        );
      }
      const variableName = String(
        (getVariableStep.params as Record<string, unknown>)
          .variableName || "",
      );
      // Should prioritize Brand Blue / 500 over System/Blue/500
      if (!variableName.toLowerCase().includes("brand blue")) {
        throw new Error(
          `Expected variable name to prioritize "Brand Blue", received "${variableName}"`,
        );
      }

      // Step 3: Should bind fill variable
      const bindStep = result.steps[2];
      if (bindStep.command !== "bind_fill_variable") {
        throw new Error(
          `Expected third step to be bind_fill_variable, received ${bindStep.command}`,
        );
      }
      const bindParams = bindStep.params as Record<string, unknown>;
      // Should use {{steps[0].id}} for the shape ID
      const nodeId = String(bindParams.nodeId || "");
      if (nodeId !== "{{steps[0].id}}") {
        throw new Error(
          `Expected nodeId to be "{{steps[0].id}}", received "${nodeId}"`,
        );
      }
      // Should use {{previous.variable.id}} for the variable ID
      const variableId = String(bindParams.variableId || "");
      if (variableId !== "{{previous.variable.id}}") {
        throw new Error(
          `Expected variableId to be "{{previous.variable.id}}", received "${variableId}"`,
        );
      }
    },
  },
  {
    id: "create-shape-with-color-red-circle",
    description:
      "Creating a circle with a color should use create_ellipse (not create_rectangle), search variables with priority, and bind the fill",
    prompt: "create a red circle",
    mockResponse: JSON.stringify({
      steps: [
        {
          command: "get_variable_by_name",
          params: {
            variableName: "System/Red/500",
          },
          rationale: "Mock response incorrectly getting variable before creating shape",
        },
        {
          command: "create_rectangle",
          params: {
            x: 100,
            y: 100,
            width: 200,
            height: 200,
          },
          rationale: "Mock response incorrectly using create_rectangle instead of create_ellipse",
        },
        {
          command: "set_corner_radius",
          params: {
            nodeId: "{{steps[1].id}}",
            radius: 100,
          },
          rationale: "Mock response incorrectly using set_corner_radius for circle",
        },
        {
          command: "bind_fill_variable",
          params: {
            nodeId: "{{steps[1].id}}",
            variableId: "{{previous.variable.id}}",
          },
          rationale: "Mock response with incorrect step order and wrong shape command",
        },
      ],
      notes: "I created a red circle using System/Red/500.",
    }),
    userContext: {
      currentPageName: "Test",
      variableCatalog: [
        { name: "Brand Red / 500" },
        { name: "Brand Red / 300" },
        { name: "System/Red/500" },
        { name: "System/Red/300" },
      ],
    },
    assert: (result) => {
      // Should have exactly 3 steps: create_ellipse, get_variable_by_name, bind_fill_variable
      // Should NOT have set_corner_radius
      if (!result.steps || result.steps.length !== 3) {
        throw new Error(
          `Expected 3 steps, received ${result.steps?.length || 0}. Steps: ${JSON.stringify(result.steps?.map(s => s.command))}`,
        );
      }

      // Should NOT have set_corner_radius step
      const hasCornerRadius = result.steps.some(s => s.command === "set_corner_radius");
      if (hasCornerRadius) {
        throw new Error(
          `Should use create_ellipse for circles, not create_rectangle + set_corner_radius`,
        );
      }

      // Step 1: Should create the circle FIRST using create_ellipse (not create_rectangle)
      const createStep = result.steps[0];
      if (createStep.command !== "create_ellipse") {
        throw new Error(
          `Expected first step to be create_ellipse, received ${createStep.command}`,
        );
      }
      if (createStep.command === "create_rectangle") {
        throw new Error(
          `Should use create_ellipse for circles, not create_rectangle`,
        );
      }

      // Step 2: Should get variable by name (should prioritize Brand Red / 500)
      const getVariableStep = result.steps[1];
      if (getVariableStep.command !== "get_variable_by_name") {
        throw new Error(
          `Expected second step to be get_variable_by_name, received ${getVariableStep.command}`,
        );
      }
      const variableName = String(
        (getVariableStep.params as Record<string, unknown>)
          .variableName || "",
      );
      // Should prioritize Brand Red / 500 over System/Red/500
      if (!variableName.toLowerCase().includes("brand red")) {
        throw new Error(
          `Expected variable name to prioritize "Brand Red", received "${variableName}"`,
        );
      }

      // Step 3: Should bind fill variable
      const bindStep = result.steps[2];
      if (bindStep.command !== "bind_fill_variable") {
        throw new Error(
          `Expected third step to be bind_fill_variable, received ${bindStep.command}`,
        );
      }
      const bindParams = bindStep.params as Record<string, unknown>;
      // Should use {{steps[0].id}} for the shape ID
      const nodeId = String(bindParams.nodeId || "");
      if (nodeId !== "{{steps[0].id}}") {
        throw new Error(
          `Expected nodeId to be "{{steps[0].id}}", received "${nodeId}"`,
        );
      }
      // Should use {{previous.variable.id}} for the variable ID
      const variableId = String(bindParams.variableId || "");
      if (variableId !== "{{previous.variable.id}}") {
        throw new Error(
          `Expected variableId to be "{{previous.variable.id}}", received "${variableId}"`,
        );
      }
    },
  },
];

async function runRegressionSuite() {
  const failures: { id: string; error: string }[] = [];

  for (const testCase of regressionCases) {
    process.stderr.write(`\n[regression] Running ${testCase.id} – ${testCase.description}\n`);
    try {
      const result = await interpretWithLLM({
        prompt: testCase.prompt,
        userContext: testCase.userContext,
        mockResponseJson: testCase.mockResponse,
      });
      testCase.assert(result);
      process.stderr.write(`[regression] ✅ ${testCase.id} passed\n`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push({ id: testCase.id, error: message });
      process.stderr.write(`[regression] ❌ ${testCase.id} failed: ${message}\n`);
    }
  }

  if (failures.length > 0) {
    process.stderr.write(
      `\n[regression] ${failures.length} case(s) failed:\n${failures
        .map((failure) => ` - ${failure.id}: ${failure.error}`)
        .join("\n")}\n`,
    );
    process.exit(1);
  }

  process.stderr.write(
    `\n[regression] All ${regressionCases.length} regression case(s) passed 🎉\n`,
  );
}

runRegressionSuite().catch((error) => {
  process.stderr.write(
    `[regression] Unexpected runner error: ${
      error instanceof Error ? error.stack ?? error.message : String(error)
    }\n`,
  );
  process.exit(1);
});

