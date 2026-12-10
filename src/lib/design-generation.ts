import { clearTimeout as stopTimer, setTimeout as startTimer } from "node:timers"
import { streamText, type LanguageModel, type UserContent } from "ai"
import { DESIGN_ATTEMPT_MAX_MS, DESIGN_ATTEMPT_TIMEOUT_MS, DESIGN_MAX_ATTEMPTS, DESIGN_MAX_OUTPUT_TOKENS, pageKindFor, DESIGN_RETRY_DELAYS, DESIGN_RETRY_THINKING_BUDGETS, DESIGN_TEMPERATURE, designPrompt, designProviderOptions, type DesignRequest } from "./design-request"
import { REPLACEMENT_MARK, RESTART_MARK } from "./design-stream"
import { issueSummary, needsRepair, repairIsBetter, repairProblems, touchedBy, validate, type Issue, type ValidationContext } from "./design-validator"
import { elementsOf, parseHtml } from "./html-tree"
import { designHtmlForPrompt, resolveDesignImages } from "./image-manifest"
import type { OutlineNode } from "./wireframe-outline"

// How a design is generated, for every generate route and for scripts/eval-generation.ts: one model
// call streamed out as it's written, then the check (src/lib/design-validator.ts) on the finished
// design. When the check finds errors, or warnings it marks repairable, and the client can take a
// replacement, one repair call asks the model to fix just those, and the repaired design replaces the
// first only if it's better (repairIsBetter in src/lib/design-validator.ts). Never more than one
// repair. Nothing here touches Convex: the routes charge for the design around it
// (src/lib/generation.ts), once, however many calls it took.

// Thrown when the model stopped before the design was finished, or was still writing it at the call's
// time limit (DESIGN_ATTEMPT_MAX_MS: "time-limit")
export class IncompleteDesignError extends Error {
    constructor(readonly finishReason: string) {
        super(`The model stopped before the design was finished (${finishReason})`)
        this.name = 'IncompleteDesignError'
    }
}

// Thrown when the model's provider failed the call: an HTTP error, a dropped connection, a call that went
// silent for DESIGN_ATTEMPT_TIMEOUT_MS ("timeout") or one that produced nothing at all. `retryable` says whether
// trying again could help: a 503, 429 or other 5xx, a network error, a timeout or no output can; a 400
// (an invalid argument) or a safety block can't.
export class ProviderCallError extends Error {
    constructor(readonly reason: string, readonly retryable: boolean, readonly retryAfterMs?: number, options?: { cause?: unknown }) {
        super(`The model's provider failed the call (${reason})`, options)
        this.name = 'ProviderCallError'
    }
}

// The longest Retry-After a 429 is waited for, ms: past it the design fails rather than hang
export const MAX_RETRY_AFTER = 10_000

// A Retry-After or retry-after-ms header as a wait in ms: seconds, or an HTTP date
const retryAfter = (headers: unknown): number | undefined => {
    if (!headers || typeof headers !== "object") return undefined
    const get = (name: string) => Object.entries(headers as Record<string, unknown>).find(([key]) => key.toLowerCase() === name)?.[1]
    const ms = Number(get("retry-after-ms"))
    if (get("retry-after-ms") !== undefined && Number.isFinite(ms) && ms >= 0) return Math.min(ms, MAX_RETRY_AFTER)
    const value = get("retry-after")
    if (typeof value !== "string" || !value.trim()) return undefined
    const seconds = Number(value)
    const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now()
    return Number.isFinite(wait) ? Math.min(Math.max(0, wait), MAX_RETRY_AFTER) : undefined
}

const NETWORK_CODES = /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_\w+)$/
const SAFETY = /\b(safety|blocked|prohibited[_ ]content|blocklist|spii|recitation)\b/i

// What failed a call, and whether it's worth trying again. `failure` is the error the SDK reported (to
// onError); with none, the call simply produced nothing. Errors are read by their fields, not their
// classes, so a wrapped one (a RetryError's lastError, an error's cause) reads the same.
export const classifyProviderError = (failure: unknown): ProviderCallError => {
    const chain: Record<string, unknown>[] = []
    for (let at: unknown = failure; at && typeof at === "object" && chain.length < 5; ) {
        const error = at as Record<string, unknown>
        chain.push(error)
        at = error.lastError ?? error.cause
    }
    const text = chain.map((error) => `${String(error.message ?? "")} ${String(error.responseBody ?? "")}`).join(" ")
    if (chain.length === 0 || chain.every((error) => /NoOutputGenerated/.test(String(error.name)))) return new ProviderCallError("no output", true, undefined, { cause: failure })
    // The status decides first: a 429 or 503 whose body mentions "blocked" is still an overload
    const status = chain.map((error) => error.statusCode).find((code): code is number => typeof code === "number" && code >= 400)
    if (status !== undefined) {
        const headers = chain.map((error) => error.responseHeaders).find(Boolean)
        const retryable = status === 408 || status === 409 || status === 429 || (status >= 500 && status !== 501)
        return new ProviderCallError(`http ${status}`, retryable, status === 429 ? retryAfter(headers) : undefined, { cause: failure })
    }
    if (SAFETY.test(text)) return new ProviderCallError("safety block", false, undefined, { cause: failure })
    const network = chain.some((error) =>
        /^(AbortError|TimeoutError)$/.test(String(error.name)) ||
        NETWORK_CODES.test(String(error.code ?? "")) ||
        (error.name === "TypeError" && /fetch failed|network|terminated|socket/i.test(String(error.message))))
    if (network) return new ProviderCallError("network", true, undefined, { cause: failure })
    return new ProviderCallError(chain[0].message ? `error: ${String(chain[0].message).slice(0, 80)}` : "error", false, undefined, { cause: failure })
}

// An attachment that follows the request's text
export type DesignAttachment = Exclude<UserContent, string>[number]

// One model call, as it finished
// attempt counts every call for the design: the design, a retry of it, a repair
// finishReason is the model's own, or for a call that didn't finish "no-output" (it sent nothing),
// "partial" (it sent some of the page first) or "error" (its stream broke while being read)
// error names what failed a call that didn't finish ("http 503", "network", "timeout", "time-limit")
// streamed counts the characters a call that didn't finish had sent, so a silent hang and a stall
// partway through read apart
export type AttemptReport = { mode: DesignRequest["mode"]; attempt: number; retry?: boolean; finishReason: string; error?: string; streamed?: number; usage?: unknown; ms: number }

// What the check found, and what came of the repair: not checked (the check threw on the first
// design), not needed (no errors and no repairable warnings), not sent (the client can't take a
// replacement), kept, discarded (it wasn't better, or it dropped part of the page) or failed (it
// stopped, the user left, or checking it threw)
export type CheckReport = {
    mode: DesignRequest["mode"]
    before: Issue[]
    after: Issue[] | null
    repair: "not-checked" | "not-needed" | "not-sent" | "kept" | "discarded" | "failed"
    // Why a repair was discarded
    discarded?: "not better" | "dropped content"
}

export type GenerateDesignOptions = {
    model: LanguageModel
    design: Exclude<DesignRequest, { mode: "repair" }>
    // Images after the request's text: the wireframe first, when there is one, then the manifest's
    attachments: DesignAttachment[]
    abortSignal?: AbortSignal
    onError?: (event: { error: unknown }) => void
    // Whether a repaired design may follow the first: the client reads replacements
    repair: boolean
    // Whether a design that stopped before it was finished, or whose provider failed after part of it
    // was sent, is tried again in the same response (up to twice): the client reads a restart. A call
    // the provider failed before anything was sent is tried again either way.
    retry?: boolean
    // The waits before retries, ms (tests pass zeros): the design's retries take them in order, then the
    // repair's retry the next one left; past the end, the last repeats
    retryDelays?: readonly number[]
    // How long one call may go with nothing new before it's aborted and counted as a failed call, and
    // how long it may run in all before it's cut and tried with less thinking, ms (tests pass a few)
    attemptTimeoutMs?: number
    attemptMaxMs?: number
    // Added to a wait before retrying a provider error, ms, so failed calls don't all come back at once
    retryJitter?: () => number
    // Asked before each extra call (a retry or a repair): the eval says no once its cap is reached
    canCall?: () => boolean
    // The SDK's own retries of a failed call. 0 unless set: generateDesign retries provider errors
    // itself, so every attempt is counted, logged and shares the limit of three
    maxRetries?: number
    onAttempt?: (report: AttemptReport) => void
    onCheck?: (report: CheckReport) => void
}

// --- What the check needs to know about the request ----------------------------------------------

// Every outline item's id, nested ones included
const nodeIds = (nodes: OutlineNode[]): string[] => nodes.flatMap((node) => [node.id, ...nodeIds(node.children ?? [])])

// The words written on the wireframe, as the user wrote them
const copyText = (nodes: OutlineNode[]): string[] => nodes.flatMap((node) => [...(node.text ? [node.text] : []), ...copyText(node.children ?? [])])

// The wireframe's component names with a figure in them ("Price $28" on a card): the numbers the user
// gave, though the names themselves never appear on the page
const figureLabels = (nodes: OutlineNode[]): string[] => nodes.flatMap((node) => [...(node.label && /\d/.test(node.label) ? [node.label] : []), ...figureLabels(node.children ?? [])])

// A request that asks for a color, which may be one the contract doesn't have
const ASKS_FOR_COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(|\b(?:colou?rs?|tints?|shades?|hues?|palette|darker|lighter|brighter|pastel|red|orange|amber|yellow|lime|green|emerald|teal|cyan|blue|indigo|violet|purple|fuchsia|pink|rose|brown|beige|cream|ivory|gold|golden|silver|gr[ae]y|black|white|navy|maroon|olive|sage|mint|coral|salmon|peach|lavender|lilac|mauve|tan|khaki|charcoal|slate|sand|terracotta|burgundy|turquoise|aqua|magenta|crimson|scarlet|ochre|mustard|plum|jade)\b/i

// The design's frame is as wide as the wireframe's, and at least 400px (src/hooks/use-canvas.ts)
const frameWidth = (outline: { frame: { width: number } } | null | undefined) => (outline ? Math.max(400, outline.frame.width) : undefined)

export const validationContextFor = (design: DesignRequest): ValidationContext => {
    switch (design.mode) {
        case "initial":
            return {
                mode: "initial",
                suppliedText: [...(design.outline ? copyText(design.outline.nodes) : []), ...(design.legacyOutline ? [design.legacyOutline] : [])].join("\n"),
                ...(design.outline && figureLabels(design.outline.nodes).length ? { suppliedFigures: figureLabels(design.outline.nodes).join("\n") } : {}),
                width: frameWidth(design.outline),
                ...(design.outline ? { outlineNodes: nodeIds(design.outline.nodes) } : {}),
                pageKind: pageKindFor(design) ?? undefined,
            }
        case "refine":
            return {
                mode: "refine",
                suppliedText: [design.message, ...(design.outline ? copyText(design.outline.nodes) : [])].join("\n"),
                previousHtml: design.currentHtml,
                colorRequested: ASKS_FOR_COLOR.test(design.message),
                request: design.message,
                width: frameWidth(design.outline),
            }
        case "workflow":
            return { mode: "workflow", previousHtml: design.mainHtml, pageKind: pageKindFor(design) ?? undefined }
        case "repair":
            return {}
    }
}

// --- Model calls -------------------------------------------------------------------------------

// One call: the design's text with its images resolved as it streams, and a promise that settles
// once the model says how it finished, rejecting when it didn't finish
const callModel = (options: GenerateDesignOptions, request: DesignRequest, attachments: DesignAttachment[], attempt: number, retry = false, thinkingBudget?: number) => {
    const startedAt = Date.now()
    const { system, text } = designPrompt(request)
    // The provider's error, when the SDK reports one
    let failure: unknown
    // The call's own deadlines, apart from the user's signal: one that goes silent is tried again as it
    // was, one still streaming at its time limit is tried again with less thinking, and one the user
    // stopped isn't tried again. Timers from node:timers, which a test's stand-in for the global
    // setTimeout (one that skips the waits between retries) doesn't reach, so it can't fire them early.
    const deadline = new AbortController()
    let ranOut: "silent" | "time-limit" | null = null
    const cut = (why: "silent" | "time-limit") => () => {
        if (deadline.signal.aborted) return
        ranOut = why
        deadline.abort(new DOMException(why === "silent" ? "The call went silent" : "The call reached its time limit", "TimeoutError"))
    }
    const silence = startTimer(cut("silent"), options.attemptTimeoutMs ?? DESIGN_ATTEMPT_TIMEOUT_MS)
    const limit = startTimer(cut("time-limit"), options.attemptMaxMs ?? DESIGN_ATTEMPT_MAX_MS)
    silence.unref()
    limit.unref()
    let ended = false
    const stopTimers = () => {
        ended = true
        stopTimer(silence)
        stopTimer(limit)
    }
    // The characters of the page the call has sent
    let streamed = 0
    const result = streamText({
        model: options.model,
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text }, ...attachments] }],
        temperature: DESIGN_TEMPERATURE,
        maxOutputTokens: DESIGN_MAX_OUTPUT_TOKENS,
        providerOptions: designProviderOptions(thinkingBudget),
        abortSignal: options.abortSignal ? AbortSignal.any([options.abortSignal, deadline.signal]) : deadline.signal,
        // Each chunk from the model, as it arrives (the SDK reads the stream at the provider's pace, not
        // the client's), puts off the silence deadline
        onChunk: ({ chunk }) => {
            if (!ended) silence.refresh()
            if (chunk.type === "text-delta") streamed += chunk.text.length
        },
        // The SDK reports a provider's error here and ends the stream; it's kept to tell whether it's
        // worth another try
        onError: (event) => {
            failure ??= event.error
            options.onError?.(event)
        },
        maxRetries: options.maxRetries ?? 0,
    })
    // Every call leaves one line, how it finished and the tokens it took; one that didn't finish, how much
    // of the page it had sent
    let reported = false
    const report = (finishReason: string, usage?: unknown, error?: string) => {
        if (reported) return
        reported = true
        const line: AttemptReport = { mode: request.mode, attempt, ...(retry ? { retry } : {}), finishReason, ...(error ? { error } : {}), ...(error && streamed ? { streamed } : {}), ...(usage ? { usage } : {}), ms: Date.now() - startedAt }
        console.info(`[design] ${JSON.stringify(line)}`)
        options.onAttempt?.(line)
    }
    // What ended a call that didn't finish. Aborted, the SDK ends the stream quietly and reports no
    // output, so the call's own deadlines are told apart here: gone silent, a failure worth another try
    // like a dropped connection; at its time limit, a design that stopped early, tried with less thinking.
    const classify = (error: unknown): ProviderCallError | IncompleteDesignError => {
        // The user went away: not the provider's failure, and not one to try again
        if (options.abortSignal?.aborted) return new ProviderCallError("aborted", false, undefined, { cause: options.abortSignal.reason ?? error })
        if (!ranOut) return classifyProviderError(error)
        return ranOut === "silent" ? new ProviderCallError("timeout", true, undefined, { cause: deadline.signal.reason }) : new IncompleteDesignError("time-limit")
    }
    const reasonOf = (error: ProviderCallError | IncompleteDesignError) => (error instanceof ProviderCallError ? error.reason : error.finishReason)
    const finished = (async () => {
        let finishReason: string
        try {
            finishReason = await result.finishReason
        } catch (error) {
            // It never finished: the provider failed the call (a 503, a refused key), or it went silent or
            // reached its time limit, before it sent anything or partway through
            const failed = classify(failure ?? error)
            report(streamed ? 'partial' : 'no-output', undefined, reasonOf(failed))
            throw failed
        } finally {
            stopTimers()
        }
        if (failure && finishReason !== 'stop') {
            // Failed partway through: an error event in the stream
            const failed = classify(failure)
            report(finishReason, await result.totalUsage.catch(() => undefined), reasonOf(failed))
            throw failed
        }
        report(finishReason, await result.totalUsage.catch(() => undefined))
        if (finishReason !== 'stop') throw new IncompleteDesignError(finishReason)
    })()
    // The caller reports a failure; this only keeps one nobody reads (an aborted request's) quiet
    finished.catch(() => {})
    const placeholderColors = { fill: request.contract.colors.muted, ink: request.contract.colors.mutedForeground }
    // An error thrown while reading the stream (a dropped body: undici's TypeError "terminated"), as a
    // provider failure that's logged and can be retried
    const fail = (error: unknown) => {
        stopTimers()
        const failed = classify(failure ?? error)
        report('error', undefined, reasonOf(failed))
        return failed
    }
    return { chunks: resolveDesignImages(result.textStream, request.manifest, placeholderColors), finished, fail }
}

// A repair keeps at least this share of the first design's length
export const MIN_REPAIR_LENGTH = 0.85

// Every id and data-node a design has: what the page is built of, which a repair has no reason to drop
const landmarks = (html: string) => {
    const found = new Set<string>()
    for (const node of elementsOf(parseHtml(html))) {
        const id = node.attributes.get("id")
        const built = node.attributes.get("data-node")
        if (id) found.add(`id=${id}`)
        if (built) found.add(`data-node=${built}`)
    }
    return found
}

// Whether a repair kept the whole page: wrapped like the first, at least 85% of its length, and with
// every id and data-node it had. A repair only fixes things, so fewer errors can't come from dropping
// a section. Lengths are compared with runs of whitespace as one space, so re-indenting isn't dropping.
export const keepsContent = (repaired: string, first: string) => {
    const [after, before] = [repaired, first].map((html) => html.replace(/\s+/g, " ").trim())
    const wrapped = (html: string) => /^<div\b[^>]*\bdata-generated-ui\b/i.test(html)
    if (!after.startsWith("<") || !after.endsWith(">") || (wrapped(before) && !wrapped(after))) return false
    if (after.length < before.length * MIN_REPAIR_LENGTH) return false
    const kept = landmarks(after)
    // An outline id the first design wrote as id= is kept when the repair moves it to data-node, as
    // the data-node check asks: the mistaken id= doesn't have to stay
    return [...landmarks(before)].every((landmark) => kept.has(landmark) || (landmark.startsWith("id=") && kept.has(`data-node=${landmark.slice(3)}`)))
}

// The check's issues, or null when it threw: then there's no repair and the first design stands
const checked = (html: string, design: GenerateDesignOptions["design"], context: ValidationContext): Issue[] | null => {
    try {
        return validate(html, design.contract, context)
    } catch (error) {
        console.warn('[design-check] The check failed, so the design goes out as it is:', error)
        return null
    }
}

// A refine with the errors the current page already has in the part the request changes, and the
// warnings the repair would be sent for there, for the model to fix too: the refined page's check would
// send it to the repair for them. A check that throws adds nothing.
export const withCarriedProblems = <T extends GenerateDesignOptions["design"]>(design: T): T => {
    if (design.mode !== "refine") return design
    try {
        // The same checks the refined page gets, near-duplicate columns included, with nothing to compare against
        const context = { ...validationContextFor(design), previousHtml: undefined }
        const carried = validate(design.currentHtml, design.contract, context).filter((issue) => (issue.severity === "error" || issue.repairable) && touchedBy(issue, design.message))
        return carried.length ? { ...design, alsoFix: repairProblems(carried) } : design
    } catch (error) {
        console.warn("[design-check] Checking the current page failed, so the refine goes without it:", error)
        return design
    }
}

// A design that finished by the model's account but came back cut off: not ending in a tag, or wrapped
// in <div data-generated-ui> without its closing </div>
export const cutOff = (html: string) => {
    const text = html.trim()
    if (!text) return false
    if (!text.endsWith(">")) return true
    if (/^<div\b[^>]*\bdata-generated-ui\b/i.test(text)) {
        const opened = (text.match(/<div\b/gi) ?? []).length
        const closed = (text.match(/<\/div\s*>/gi) ?? []).length
        return closed < opened
    }
    return false
}

// Waits `ms`, or less when the request is aborted
const wait = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
        if (ms <= 0 || signal?.aborted) return resolve()
        const timer = setTimeout(resolve, ms)
        signal?.addEventListener("abort", () => { clearTimeout(timer); resolve() }, { once: true })
    })

// --- Generating a design -----------------------------------------------------------------------

// The design as it streams, then, when a repair beat it, REPLACEMENT_MARK and the repaired design.
// Throws IncompleteDesignError when the first call didn't finish; a repair that doesn't finish only
// leaves the first design as it is.
export async function* generateDesign(options: GenerateDesignOptions): AsyncGenerator<string, void> {
    const { design } = options
    const request = withCarriedProblems(design)
    let attempt = 1
    // What this attempt has sent the client so far
    let sent = 0
    // One call for the design, streamed as it comes; throws IncompleteDesignError when it stopped early
    // or came back cut off, ProviderCallError when the provider failed it
    const stream = async function* (thinking: number, retry: boolean) {
        const call = callModel(options, request, options.attachments, attempt, retry, DESIGN_RETRY_THINKING_BUDGETS[thinking])
        let text = ''
        try {
            for await (const chunk of call.chunks) {
                text += chunk
                sent++
                yield chunk
            }
        } catch (error) {
            if (error instanceof ProviderCallError || error instanceof IncompleteDesignError || options.abortSignal?.aborted) throw error
            throw call.fail(error)
        }
        await call.finished
        if (cutOff(text)) throw new IncompleteDesignError('truncated')
        return text
    }
    let html = ''
    const delays = options.retryDelays ?? DESIGN_RETRY_DELAYS
    const jitter = options.retryJitter ?? (() => Math.round(Math.random() * 250))
    // Every retry this design makes, the repair's included, waits the next step of one schedule
    let waited = 0
    const nextDelay = () => delays[Math.min(waited++, delays.length - 1)] ?? 0
    // Before retrying a call the provider failed: jittered, so failed calls don't all come back at once,
    // and at least as long as a 429's Retry-After
    const providerDelay = (error: ProviderCallError) => {
        const delay = nextDelay()
        return Math.max(delay + (delay > 0 ? jitter() : 0), error.retryAfterMs ?? 0)
    }
    // Two kinds of retry share the three attempts: a design that stopped early, or was still streaming at
    // the call's time limit, is tried with less thinking (4,096, then 1,024, then 0); a call the provider
    // failed or that went silent is tried as it was. A safety block (content-filter) or a 400 isn't tried
    // again.
    let thinking = 0
    for (let tries = 1; ; tries++) {
        sent = 0
        try {
            html = yield* stream(thinking, tries > 1)
            break
        } catch (error) {
            const stopped = error instanceof IncompleteDesignError && error.finishReason !== 'content-filter'
            const failed = error instanceof ProviderCallError && error.retryable
            // A restart, so the client drops what it has, is needed only once some of this attempt went out
            // An early stop or a provider failure with nothing sent yet is tried again for any client
            const allowed = (stopped || failed) && (sent === 0 || options.retry)
            if (!allowed || tries >= DESIGN_MAX_ATTEMPTS || options.abortSignal?.aborted || options.canCall?.() === false) throw error
            const delay = stopped ? nextDelay() : providerDelay(error as ProviderCallError)
            if (stopped) {
                thinking = Math.min(thinking + 1, DESIGN_RETRY_THINKING_BUDGETS.length - 1)
                console.warn(`[design] The design stopped before it was finished (${(error as IncompleteDesignError).finishReason}); trying again with a thinking budget of ${DESIGN_RETRY_THINKING_BUDGETS[thinking]}`)
            } else {
                console.warn(`[design] The model's provider failed the call (${(error as ProviderCallError).reason}); trying again in ${delay}ms`)
            }
            await wait(delay, options.abortSignal)
            if (options.abortSignal?.aborted) throw error
            attempt++
            if (sent > 0) yield RESTART_MARK
        }
    }
    if (!html.trim()) return

    const context = validationContextFor(design)
    const before = checked(html, design, context)
    if (!before) {
        console.info(`[design-check] ${JSON.stringify({ mode: design.mode, repair: 'not-checked' })}`)
        options.onCheck?.({ mode: design.mode, before: [], after: null, repair: 'not-checked' })
        return
    }
    // Counts only: the log holds none of the page's words
    const report = (after: Issue[] | null, repair: CheckReport["repair"], discarded?: CheckReport["discarded"]) => {
        console.info(`[design-check] ${JSON.stringify({ mode: design.mode, ...issueSummary(before), ...(after ? { after: issueSummary(after) } : {}), repair, ...(discarded ? { discarded } : {}) })}`)
        options.onCheck?.({ mode: design.mode, before, after, repair, ...(discarded ? { discarded } : {}) })
    }
    if (!needsRepair(before)) return report(null, 'not-needed')
    if (!options.repair || options.canCall?.() === false) return report(null, 'not-sent')

    // The first design is whole: the client keeps it unless a better one follows
    yield REPLACEMENT_MARK
    try {
        const repairRequest: DesignRequest = {
            mode: 'repair',
            contract: design.contract,
            manifest: design.manifest,
            html: designHtmlForPrompt(html, design.manifest),
            problems: repairProblems(before),
        }
        // The repair isn't sent until it's checked, so a call the provider failed is tried once more,
        // within the caller's calls
        const repairOnce = async () => {
            const repair = callModel(options, repairRequest, [], ++attempt)
            let text = ''
            try {
                for await (const chunk of repair.chunks) text += chunk
            } catch (error) {
                if (error instanceof ProviderCallError || options.abortSignal?.aborted) throw error
                throw repair.fail(error)
            }
            await repair.finished
            return text
        }
        let repaired: string
        try {
            repaired = await repairOnce()
        } catch (error) {
            if (!(error instanceof ProviderCallError) || !error.retryable || options.abortSignal?.aborted || options.canCall?.() === false) throw error
            await wait(providerDelay(error), options.abortSignal)
            if (options.abortSignal?.aborted) throw error
            repaired = await repairOnce()
        }
        if (options.abortSignal?.aborted) return report(null, 'failed')
        const after = checked(repaired, design, context)
        if (!after) return report(null, 'failed')
        if (!repairIsBetter(before, after)) return report(after, 'discarded', 'not better')
        if (!keepsContent(repaired, html)) return report(after, 'discarded', 'dropped content')
        report(after, 'kept')
        yield repaired
    } catch (error) {
        if (!options.abortSignal?.aborted) console.warn('[design-check] The repair call failed:', error)
        report(null, 'failed')
    }
}
