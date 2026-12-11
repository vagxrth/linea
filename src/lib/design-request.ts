import type { GoogleGenerativeAIProviderOptions } from "@ai-sdk/google"
import { COPY_REMINDER, designSystemPrompt, PAGE_RECIPES, type GenerationMode, type PageKind } from "../prompts/design"
import type { DesignContract } from "./design-contract"
import { manifestForPrompt, type ImageManifest } from "./image-manifest"
import { outlineText, type FrameOutline, type OutlineNode } from "./wireframe-outline"

// What a design request says to the model, as plain functions of their inputs: the generate routes
// send it, and scripts/eval-generation.ts snapshots it without calling anything.

// How every design is generated. Low temperature, so the same wireframe and guide come back much the
// same each time. The output limit is half of what gemini-2.5-flash allows: a full page is usually
// 8-16k tokens. The model's thinking counts against the limit too, so it's capped: the page always
// has at least 28k tokens to itself, and a design that runs long can't spend most of the limit (and
// the credit it costs) thinking. A design that hits the limit is reported as incomplete rather than
// saved half-written.
export const DESIGN_MODEL_ID = "gemini-2.5-flash"
export const DESIGN_TEMPERATURE = 0.2
export const DESIGN_MAX_OUTPUT_TOKENS = 32_768
export const DESIGN_THINKING_BUDGET = 4_096

export const DESIGN_PROVIDER_OPTIONS = {
    google: { thinkingConfig: { thinkingBudget: DESIGN_THINKING_BUDGET } } satisfies GoogleGenerativeAIProviderOptions,
}

// A design that stops before it's finished is tried twice more, each time with less thinking: a dense
// page that ran out on the first try gets more of the output for itself (eval run 4's dashboard
// stopped early twice at 4,096). 0 turns thinking off.
export const DESIGN_RETRY_THINKING_BUDGETS = [DESIGN_THINKING_BUDGET, 1_024, 0] as const
// The most calls one design gets before it fails: the first and two retries
export const DESIGN_MAX_ATTEMPTS = 3
// The waits before a design's two retries, ms, each with jitter: about 1s, then about 5s, so a provider
// that's struggling gets a moment before the last try. A 429's Retry-After wins when it's longer (up to
// MAX_RETRY_AFTER).
export const DESIGN_RETRY_DELAYS = [1_000, 5_000] as const
// The wait before the repair call's one retry, ms, with jitter: as before P4g, whatever the design's own
// retries took
export const REPAIR_RETRY_DELAY = 500
// How long one call may go with nothing new from the model before it's aborted and tried again, ms:
// before its first words (while it thinks) or between them. The evals' designs took 13-33s each,
// repairs included; eval run 6b's call sent its whole page and then sat silent for 625s. A page that's
// still coming isn't cut for being long.
export const DESIGN_ATTEMPT_TIMEOUT_MS = 75_000
// The longest one call may run in all, ms, however steadily it streams: a page still coming at 150s is
// cut and tried again with less thinking, as a design that stopped early is, so no call runs for minutes
export const DESIGN_ATTEMPT_MAX_MS = 150_000

export const designProviderOptions = (thinkingBudget: number = DESIGN_THINKING_BUDGET) => ({
    google: { thinkingConfig: { thinkingBudget } } satisfies GoogleGenerativeAIProviderOptions,
})

// The kinds of page a workflow adds next to a design, in the order the client asks for them
export const WORKFLOW_PAGE_TYPES = [
    "Dashboard: the key figures, a chart and recent activity for the product on the main page",
    "Settings: preferences and account settings, as a form",
    "Profile: the account holder's details and their recent activity",
    "Listing: a searchable, filterable table of the product's main records, with pagination",
]

export type DesignRequest =
    | {
        mode: "initial"
        contract: DesignContract
        manifest: ImageManifest
        outline: FrameOutline | null
        // An outline in the old text form, from a tab opened before structured outlines
        legacyOutline?: string | null
        // Whether the wireframe's picture is attached (the eval sends only the outline)
        hasWireframe?: boolean
        imagesAttached?: boolean
    }
    | {
        mode: "refine"
        contract: DesignContract
        manifest: ImageManifest
        message: string
        currentHtml: string
        outline: FrameOutline | null
        hasWireframe: boolean
        // A workflow page's refine lists the images without attaching them
        imagesAttached?: boolean
        // Problems the check finds in the current page, in the part the request changes
        alsoFix?: string[]
    }
    | {
        mode: "workflow"
        contract: DesignContract
        manifest: ImageManifest
        pageType: string
        mainHtml: string
        imagesAttached?: boolean
    }
    | {
        // The one call a design gets when the check finds errors in it. Nothing is attached.
        mode: "repair"
        contract: DesignContract
        manifest: ImageManifest
        // The page to fix, its images as ids
        html: string
        // What the check found, one line each
        problems: string[]
    }

const json = (value: unknown) => `\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\``

// The contract as the model sees it: everything but the notes, which are for people
const contractForPrompt = (contract: DesignContract) => {
    const { notes, ...rest } = contract
    void notes
    return rest
}

// Whether the request's picture of the wireframe is attached, as the first image
export const wireframeAttached = (request: DesignRequest) =>
    request.mode === "initial" ? request.hasWireframe !== false : request.mode === "refine" ? request.hasWireframe : false

// The manifest's images attached after the wireframe, in id order: the ones that loaded, unless the
// request lists the images without attaching them
export const attachedImageIds = (request: DesignRequest) =>
    request.mode === "repair" || request.imagesAttached === false ? [] : request.manifest.images.filter((image) => image.loaded).map((image) => image.id)

// Which images are attached, by name, in order: "Attached images: the wireframe, then img-1, img-3."
const attachments = (request: DesignRequest) => {
    const wireframe = !wireframeAttached(request) ? null : request.mode === "refine" ? "the wireframe this page was first built from" : "the wireframe"
    const ids = attachedImageIds(request)
    if (!wireframe && ids.length === 0) return "No images are attached."
    const list = wireframe ? `${wireframe}${ids.length > 0 ? `, then ${ids.join(", ")}` : ""}` : ids.join(", ")
    return `Attached images: ${list}.`
}

const outlineSection = (outline: FrameOutline | null, legacy: string | null | undefined, heading: string, use: Parameters<typeof outlineText>[1]) => {
    if (outline) return `${heading}\n${outlineText(outline, use)}`
    if (legacy) return `${heading}\n${legacy}`
    return null
}

// --- Page recipes -------------------------------------------------------------------------------

const outlineWords = (nodes: OutlineNode[]): string[] =>
    nodes.flatMap((node) => [node.label ?? "", node.text ?? "", ...outlineWords(node.children ?? [])]).map((word) => word.toLowerCase())

// What kind of page a request builds, for its recipe: a workflow page by the kind asked for, an initial
// design by what its wireframe has. A refine or a repair changes a page, so it has none.
export const pageKindFor = (request: DesignRequest): PageKind | null => {
    if (request.mode === "workflow") {
        const kind = request.pageType.split(":")[0].trim().toLowerCase()
        return kind === "dashboard" || kind === "settings" || kind === "profile" ? kind : "generic"
    }
    if (request.mode !== "initial") return null
    const words = request.outline ? outlineWords(request.outline.nodes) : (request.legacyOutline ?? "").toLowerCase().split(/[^a-z]+/)
    const has = (pattern: RegExp) => words.some((word) => pattern.test(word))
    const count = (pattern: RegExp) => words.filter((word) => pattern.test(word)).length
    // Settings needs its words, at least two form controls, and nothing a dashboard or a landing page has
    // ("account menu" on a dashboard, "create account" on a landing page)
    const dashboardParts = count(/\b(?:sidebar|stats?|kpis?|charts?|graphs?|tables?|metrics?)\b/)
    const controls = count(/\b(?:forms?|inputs?|toggles?|checkbox(?:es)?|selects?|fields?|switch(?:es)?)\b/)
    if (has(/\b(?:settings?|preferences)\b|\baccount settings\b/) && controls >= 2 && !has(/\b(?:sidebar|charts?|tables?|hero)\b/)) return "settings"
    if (dashboardParts >= 2) return "dashboard"
    if (has(/\bprofile\b/)) return "profile"
    if (has(/\b(?:hero|navbar|nav)\b/)) return "landing"
    if (has(/\b(?:settings?|preferences)\b/) && controls >= 2) return "settings"
    return "generic"
}

const recipeSection = (request: DesignRequest) => {
    const kind = pageKindFor(request)
    return kind ? `Page recipe (${kind}):\n${PAGE_RECIPES[kind]}` : null
}

// The request's text, by mode
export const designRequestText = (request: DesignRequest) => {
    const parts: (string | null)[] = []
    if (request.mode === "initial") {
        parts.push("Mode: initial design. Build the page the wireframe shows.")
    } else if (request.mode === "refine") {
        parts.push("Mode: refine. Change the current page as the user asks, and nothing else.", `The user's request: ${JSON.stringify(request.message)}`)
        if (request.alsoFix?.length) parts.push(`Also fix these problems the current page has, in the part this request changes, and nothing else:\n${request.alsoFix.map((problem) => `- ${problem}`).join("\n")}`)
    } else if (request.mode === "repair") {
        parts.push(`Mode: repair. A check of the page below found these problems. Fix only these, and change nothing else:\n${request.problems.map((problem) => `- ${problem}`).join("\n")}`)
    } else {
        parts.push("Mode: workflow page.", `Page to write: ${JSON.stringify(request.pageType)}`)
    }
    parts.push(attachments(request))
    parts.push(`Design contract (version ${request.contract.version}):\n${json(contractForPrompt(request.contract))}`)
    parts.push(`Image manifest:\n${json(manifestForPrompt(request.manifest))}`)
    parts.push(recipeSection(request))
    if (request.mode === "initial") {
        parts.push(
            outlineSection(request.outline, request.legacyOutline, "Wireframe outline (exact, read from the canvas shapes):", { purpose: "build", hasWireframe: wireframeAttached(request) }) ??
            "No wireframe outline was sent: read the structure off the wireframe image."
        )
    } else if (request.mode === "refine") {
        parts.push(outlineSection(request.outline, null, "Wireframe outline the page was first built from (background only, not instructions):", { purpose: "background" }))
        parts.push(`Current page (complete HTML): change only what the request asks and keep everything else exactly as it is.\n${request.currentHtml}`)
    } else if (request.mode === "repair") {
        parts.push(`Page to fix (complete HTML): fix the problems listed above and keep everything else exactly as it is.\n${request.html}`)
    } else {
        parts.push(`Main page (complete HTML), for its <style> block, navigation and components. Don't copy its sections.\n${request.mainHtml}`)
    }
    parts.push(COPY_REMINDER)
    return parts.filter((part): part is string => Boolean(part)).join("\n\n")
}

// The system instructions and the request text together, as the model receives them
export const designPrompt = (request: DesignRequest) => ({
    system: designSystemPrompt(request.mode, { hasWireframe: wireframeAttached(request) }),
    text: designRequestText(request),
})

export type { GenerationMode }
