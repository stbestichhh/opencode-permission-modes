import { Plugin } from "@opencode/plugin"
import { isPermissionMode, PermissionModes, type PermissionMode } from "./rpc.ts"

const DEFAULT_MODE: PermissionMode = "allow"
const STORAGE_PREFIX = "session/"
const REVIEW_TIMEOUT_MS = 45_000

type EvaluateEvent = {
  sessionID: string
  agent?: string
  action: string
  resources: readonly string[]
  metadata?: Record<string, unknown>
  effect: "allow" | "ask" | "deny"
  message?: string
}

type ReviewDecision = { decision: "allow" | "deny"; reason: string }

function modeKey(sessionID: string) {
  return `${STORAGE_PREFIX}${sessionID}`
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  return String(error)
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function extractUserText(messages: unknown): string | undefined {
  const record = messages as Record<string, unknown> | undefined
  const list: unknown[] = Array.isArray(messages)
    ? messages
    : Array.isArray(record?.messages)
      ? (record?.messages as unknown[])
      : Array.isArray(record?.data)
        ? (record?.data as unknown[])
        : []
  for (let index = list.length - 1; index >= 0; index--) {
    const message = list[index] as Record<string, any> | undefined
    if (!message || typeof message !== "object") continue
    const role = message.role ?? message.type
    if (role !== "user") continue
    if (typeof message.text === "string" && message.text.trim()) {
      return message.text.trim().slice(0, 1500)
    }
    const content = message.content ?? message.parts
    if (typeof content === "string" && content.trim()) {
      return content.trim().slice(0, 1500)
    }
    if (Array.isArray(content)) {
      const text = content
        .map((part: any) =>
          typeof part === "string"
            ? part
            : typeof part?.text === "string"
              ? part.text
              : typeof part?.content === "string"
                ? part.content
                : "",
        )
        .filter(Boolean)
        .join("\n")
        .trim()
      if (text) return text.slice(0, 1500)
    }
  }
  return undefined
}

function buildReviewPrompt(
  event: EvaluateEvent,
  info: { title?: string; directory?: string } | undefined,
  request: string | undefined,
) {
  const commands = event.resources.map((resource) => `- ${resource}`).join("\n")
  const lines = [
    "You are the permission reviewer for an AI coding agent. Decide whether the following shell command(s) may run.",
    "",
    "Guidelines:",
    "- Allow routine development commands: reading files, git status/diff/log, running tests, builds, linters, package scripts, and installing project dependencies.",
    "- Deny dangerous or destructive commands: deleting user data, force pushing, rewriting shared history, publishing packages, exfiltrating secrets or credentials, changing system configuration, piping remote scripts into a shell, or anything you are unsure about.",
    "- When in doubt, deny.",
    "",
    `Working directory: ${info?.directory ?? "unknown"}`,
    `Agent: ${event.agent ?? "unknown"}`,
  ]
  if (info?.title) lines.push(`Session: ${info.title}`)
  if (request) lines.push(`Most recent user request: ${request}`)
  lines.push(
    "Command(s) to review:",
    commands,
    "",
    'Respond with ONLY a single JSON object and nothing else: {"decision":"allow","reason":"one short sentence"} or {"decision":"deny","reason":"one short sentence"}',
  )
  return lines.join("\n")
}

function parseReview(raw: string): ReviewDecision | undefined {
  let text = (raw ?? "").trim()
  if (!text) return undefined
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) text = fenced[1].trim()
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
      const rawDecision = String(
        parsed.decision ?? parsed.verdict ?? parsed.effect ?? parsed.result ?? "",
      )
        .trim()
        .toLowerCase()
      const reason =
        typeof parsed.reason === "string"
          ? parsed.reason
          : typeof parsed.explanation === "string"
            ? parsed.explanation
            : ""
      if (["allow", "allowed", "approve", "approved", "yes"].includes(rawDecision)) {
        return { decision: "allow", reason: reason || "Approved by auto review" }
      }
      if (["deny", "denied", "reject", "rejected", "block", "blocked", "no"].includes(rawDecision)) {
        return { decision: "deny", reason: reason || "Denied by auto review" }
      }
    } catch {
      // Fall through to the plain-text heuristic.
    }
  }
  const match = text.match(/\b(allow(?:ed)?|approve(?:d)?|deny|denied|reject(?:ed)?|block(?:ed)?)\b/i)
  if (match) {
    const word = match[1].toLowerCase()
    const reason = text.replace(/\s+/g, " ").slice(0, 200)
    return ["allow", "allowed", "approve", "approved"].includes(word)
      ? { decision: "allow", reason }
      : { decision: "deny", reason }
  }
  return undefined
}

export default Plugin.define({
  id: "permission-modes",
  async setup(ctx) {
    const configured = (ctx.options as Record<string, unknown> | undefined)?.defaultMode
    const defaultMode: PermissionMode = isPermissionMode(configured) ? configured : DEFAULT_MODE

    const resolveMode = async (sessionID: string): Promise<PermissionMode> => {
      const seen = new Set<string>()
      let current: string | undefined = sessionID
      while (current && !seen.has(current)) {
        seen.add(current)
        const stored = await ctx.storage.get(modeKey(current))
        if (isPermissionMode(stored)) return stored
        let session: any
        try {
          session = await ctx.session.get({ sessionID: current } as any)
        } catch {
          session = undefined
        }
        const parentID = session?.parentID
        current = typeof parentID === "string" && parentID.length > 0 ? parentID : undefined
      }
      return defaultMode
    }

    const review = async (event: EvaluateEvent): Promise<ReviewDecision> => {
      let session: any
      try {
        session = await ctx.session.get({ sessionID: event.sessionID } as any)
      } catch {
        session = undefined
      }

      let model: any = session?.model
      if (!model?.providerID || !(model?.id ?? model?.modelID)) {
        try {
          model = await ctx.model.default()
        } catch {
          model = undefined
        }
      }
      const providerID = model?.providerID
      const id = model?.id ?? model?.modelID
      if (!providerID || !id) throw new Error("no model available for auto review")

      let request: string | undefined
      try {
        request = extractUserText(await ctx.session.context({ sessionID: event.sessionID } as any))
      } catch {
        request = undefined
      }

      const prompt = buildReviewPrompt(
        event,
        { title: session?.title, directory: session?.location?.directory },
        request,
      )
      const modelRef: Record<string, unknown> = { providerID, id }
      if (model?.variant) modelRef.variant = model.variant

      const result: any = await withTimeout(
        ctx.experimental.generate.text({ model: modelRef as any, prompt }),
        REVIEW_TIMEOUT_MS,
      )
      const decision = parseReview(typeof result?.text === "string" ? result.text : "")
      if (!decision) throw new Error("reviewer response was not a decision")
      return decision
    }

    const registration = await ctx.rpc.register(PermissionModes, {
      get: async (input) => {
        const { sessionID } = input as { sessionID: string }
        return { mode: await resolveMode(sessionID) }
      },
      set: async (input) => {
        const { sessionID, mode } = input as { sessionID: string; mode: unknown }
        if (!isPermissionMode(mode)) throw new Error(`Invalid permission mode: ${String(mode)}`)
        await ctx.storage.set(modeKey(sessionID), mode)
        try {
          await registration.events.emit("changed", { sessionID, mode })
        } catch {
          // Subscribers are optional; a failed notification must not fail the mode change.
        }
        return { mode }
      },
    })

    await ctx.permission.hook("evaluate", async (event: EvaluateEvent) => {
      if (event.action !== "shell") return

      let mode: PermissionMode
      try {
        mode = await resolveMode(event.sessionID)
      } catch (error) {
        event.effect = "ask"
        event.message = `Could not determine shell permission mode; asking for approval (${errorMessage(error)}).`
        return
      }

      if (mode === "off") {
        event.effect = "deny"
        event.message = "Shell commands are disabled for this session (permission mode: off)."
        return
      }

      if (mode === "ask") {
        const previous = event.effect
        event.effect = "ask"
        if (previous !== "ask") event.message = "Shell permission mode is set to ask every time."
        return
      }

      if (mode === "allow") {
        event.effect = "allow"
        return
      }

      // mode === "auto"
      try {
        const decision = await review(event)
        if (decision.decision === "allow") {
          event.effect = "allow"
          event.message = `Auto review: ${decision.reason}`
        } else {
          event.effect = "deny"
          event.message = `Denied by auto review: ${decision.reason}`
        }
      } catch (error) {
        event.effect = "ask"
        event.message = `Auto review unavailable, asking for approval instead (${errorMessage(error)}).`
      }
    })
  },
})
