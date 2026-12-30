import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { isPermissionMode, PermissionModes, type PermissionMode } from "./rpc.ts"

const MODE_LABELS: Record<PermissionMode, string> = {
  off: "Off (deny shell)",
  ask: "Ask every time",
  allow: "Allow all",
  auto: "Auto review (LLM)",
}

const MODE_OPTIONS: { title: string; value: PermissionMode; description: string }[] = [
  { title: "Off", value: "off", description: "Deny every shell command in this session" },
  { title: "Ask every time", value: "ask", description: "Prompt before every shell command" },
  {
    title: "Allow all",
    value: "allow",
    description: "Run shell commands without prompting (explicit deny rules still apply)",
  },
  {
    title: "Auto review",
    value: "auto",
    description: "An LLM reviewer decides each command using the session's current model",
  },
]

const MODE_FEEDBACK: Record<PermissionMode, "error" | "warning" | "success" | "info"> = {
  off: "error",
  ask: "warning",
  allow: "success",
  auto: "info",
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message)
  }
  return String(error)
}

function sessionIDFor(context: ReturnType<typeof usePlugin>) {
  const route = context.ui.router.current() as { type?: string; sessionID?: string } | undefined
  return route?.type === "session" && typeof route.sessionID === "string" ? route.sessionID : undefined
}

function ModeIndicator(props: { revision: () => number; fallbackSessionID?: string }) {
  const context = usePlugin()
  const rpc = context.client.rpc(PermissionModes)
  const [display, setDisplay] = createSignal<{
    sessionID: string
    mode?: PermissionMode
  }>()

  createEffect(() => {
    const sessionID = sessionIDFor(context) ?? props.fallbackSessionID
    props.revision()
    if (!sessionID) {
      setDisplay(undefined)
      return
    }

    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })

    const session = context.data.session.get(sessionID)
    const location = session?.location ?? context.location
    const options = location ? { location } : undefined
    rpc.get({ sessionID }, options).then(
      (result) => {
        if (cancelled) return
        const mode = result?.mode
        setDisplay({
          sessionID,
          mode: isPermissionMode(mode) ? mode : undefined,
        })
      },
      () => {
        if (cancelled) return
        setDisplay({ sessionID })
      },
    )
  })

  const activeMode = () => {
    const sessionID = sessionIDFor(context) ?? props.fallbackSessionID
    const current = display()
    return current && current.sessionID === sessionID ? current.mode : undefined
  }

  const label = () => {
    const sessionID = sessionIDFor(context) ?? props.fallbackSessionID
    if (!sessionID) return ""
    const mode = activeMode()
    return mode ? `Shell: ${mode}` : "Shell: …"
  }

  const color = () => {
    const mode = activeMode()
    if (!mode) return context.theme.text.muted
    return context.theme.text.feedback[MODE_FEEDBACK[mode]].base
  }

  return (
    <Show when={sessionIDFor(context) ?? props.fallbackSessionID}>
      <text fg={color()}>{label()}</text>
    </Show>
  )
}

export default Plugin.define({
  id: "permission-modes.tui",
  setup(context) {
    const rpc = context.client.rpc(PermissionModes)
    const [revision, setRevision] = createSignal(0)
    const refresh = () => setRevision((value) => value + 1)

    const optionsFor = (sessionID: string) => {
      const session = context.data.session.get(sessionID)
      const location = session?.location ?? context.location
      return location ? { location } : undefined
    }

    const pick = async () => {
      const route = context.ui.router.current() as { type?: string; sessionID?: string } | undefined
      if (route?.type !== "session" || typeof route.sessionID !== "string") {
        context.ui.toast.show({
          title: "Shell permissions",
          message: "Open a session to change its shell permission mode.",
          variant: "info",
          duration: 3000,
        })
        return
      }
      const sessionID = route.sessionID
      const options = optionsFor(sessionID)

      let current: PermissionMode = "ask"
      try {
        const result = await rpc.get({ sessionID }, options)
        if (result?.mode) current = result.mode as PermissionMode
      } catch (error) {
        context.ui.toast.show({
          title: "Shell permissions",
          message: `Could not load permission mode: ${errorMessage(error)}`,
          variant: "error",
          duration: 5000,
        })
        return
      }

      const selected = await context.ui.dialog.select({
        title: "Shell permission mode",
        current,
        options: MODE_OPTIONS,
      })
      if (!selected) {
        refresh()
        return
      }
      if (selected === current) return

      try {
        const result = await rpc.set({ sessionID, mode: selected }, options)
        const mode = (result?.mode ?? selected) as PermissionMode
        refresh()
        context.ui.toast.show({
          title: "Shell permissions",
          message: `Mode set to ${MODE_LABELS[mode] ?? mode} for this session.`,
          variant: "success",
          duration: 3000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "Shell permissions",
          message: `Could not change permission mode: ${errorMessage(error)}`,
          variant: "error",
          duration: 5000,
        })
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "permission-modes.pick",
          title: "Shell permission mode",
          group: "Permissions",
          bind: "ctrl+alt+r",
          palette: true,
          slash: { name: "permissions", aliases: ["shell-mode"] },
          run: () => pick(),
        },
      ],
    }))

    context.ui.slot({
      append: "prompt.footer.status",
      render: (input) => <ModeIndicator revision={revision} fallbackSessionID={input?.sessionID} />,
    })

    const unsubscribe = rpc.events?.on?.("changed", () => refresh())
    return () => unsubscribe?.()
  },
})
