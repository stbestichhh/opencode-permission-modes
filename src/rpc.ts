import { Rpc } from "@opencode/plugin/rpc"

export const MODES = ["off", "ask", "allow", "auto"] as const
export type PermissionMode = (typeof MODES)[number]

export function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value)
}

const sessionInput = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
  },
  required: ["sessionID"],
  additionalProperties: false,
}

const modeOutput = {
  type: "object",
  properties: {
    mode: { type: "string", enum: ["off", "ask", "allow", "auto"] },
  },
  required: ["mode"],
  additionalProperties: false,
}

export const PermissionModes = Rpc.define({
  id: "permission-modes",
  methods: {
    get: {
      input: sessionInput,
      output: modeOutput,
    },
    set: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          mode: { type: "string", enum: ["off", "ask", "allow", "auto"] },
        },
        required: ["sessionID", "mode"],
        additionalProperties: false,
      },
      output: modeOutput,
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          mode: { type: "string", enum: ["off", "ask", "allow", "auto"] },
        },
        required: ["sessionID", "mode"],
        additionalProperties: false,
      },
    },
  },
})
