import { createGoogleGenerativeAI } from "@ai-sdk/google"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ConsumeCreditsQuery } from "@/convex/query.config"
import { EVAL_FIXTURES } from "../../scripts/eval-fixtures"
import { chargedGeneration } from "./credits"
import { buildDesignContract } from "./design-contract"
import { generateDesign, ProviderCallError, type AttemptReport } from "./design-generation"
import { DESIGN_ATTEMPT_MAX_MS, DESIGN_ATTEMPT_TIMEOUT_MS, type DesignRequest } from "./design-request"
import { DESIGN_STREAM_HEADERS, RESTART_MARK } from "./design-stream"
import { buildImageManifest } from "./image-manifest"

// The real AI SDK and Google provider, with a fake fetch in place of the network: each response is
// Gemini's server-sent events, and some bodies break off the way undici reports a dropped connection
// (TypeError "terminated") or stall until the call is aborted, honouring its signal as undici does.
// Nothing here reaches the network or Convex.

vi.mock("@/convex/query.config", () => ({ ConsumeCreditsQuery: vi.fn(), CreditsBalanceQuery: vi.fn() }))

const contract = buildDesignContract(EVAL_FIXTURES[1].guide)
const manifest = buildImageManifest([])
const design: DesignRequest = { mode: "initial", contract, manifest, outline: null, hasWireframe: true }
const PAGE = `<div data-generated-ui><style>.c-bg { background-color: ${contract.colors.background} } .c-fg { color: ${contract.colors.foreground} }</style><main class="c-bg c-fg p-8"><h1>Orders</h1><p>Every order this week, by status.</p></main></div>`
const HALF = PAGE.slice(0, 80)

const event = (text: string, finished: boolean) =>
    `data: ${JSON.stringify({
        candidates: [{ content: { parts: [{ text }], role: "model" }, index: 0, ...(finished ? { finishReason: "STOP" } : {}) }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 },
    })}\r\n\r\n`

// What each call does: answers with the whole page; sends `sent` and then the connection drops; never
// answers at all; sends `sent` and then nothing more (the last two end only when the call is aborted);
// or sends the page in `pieces` parts `gapMs` apart, as a long page streams, finishing on the last
type Answer = { page: true } | { drop: true; sent: string } | { hang: true } | { stall: true; sent: string } | { steady: true; pieces: number; gapMs: number }
const fakeGemini = (answers: Answer[]) => {
    let calls = 0
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const answer = answers[calls++] ?? { page: true }
        const signal = init?.signal
        // Rejects with the abort's reason once the call is aborted, as undici does
        const aborted = () => new Promise<never>((_, reject) => {
            if (signal?.aborted) return reject(signal.reason)
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
        })
        if ("hang" in answer) return aborted()
        const encoder = new TextEncoder()
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                if ("page" in answer) {
                    controller.enqueue(encoder.encode(event(PAGE, true)))
                    controller.close()
                    return
                }
                if ("steady" in answer) {
                    const size = Math.ceil(PAGE.length / answer.pieces)
                    const send = (index: number) => {
                        if (signal?.aborted) return
                        const last = index === answer.pieces - 1
                        controller.enqueue(encoder.encode(event(PAGE.slice(index * size, (index + 1) * size), last)))
                        if (last) controller.close()
                        else setTimeout(() => send(index + 1), answer.gapMs)
                    }
                    void aborted().catch((reason: unknown) => controller.error(reason))
                    send(0)
                    return
                }
                if (answer.sent) controller.enqueue(encoder.encode(event(answer.sent, false)))
                // A body that stops: it errors with the abort's reason when the call is aborted
                if ("stall" in answer) return void aborted().catch((reason: unknown) => controller.error(reason))
                // A body that breaks off after what was sent: undici's error for a dropped connection
                setTimeout(() => controller.error(new TypeError("terminated")), 5)
            },
        })
        return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
    })
    return { fetch, model: createGoogleGenerativeAI({ apiKey: "test-key", fetch: fetch as unknown as typeof globalThis.fetch })("gemini-2.5-flash") }
}

const drain = async (generator: AsyncGenerator<string>) => {
    let text = ""
    for await (const chunk of generator) text += chunk
    return text
}

beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
})

describe("a connection that drops while the design streams (real SDK, fake fetch)", () => {
    const run = (answers: Answer[], retry: boolean, attempts: AttemptReport[] = []) => {
        const { fetch, model } = fakeGemini(answers)
        const generator = generateDesign({ model, design, attachments: [], repair: false, retry, retryDelays: [0, 0], onAttempt: (report) => attempts.push(report) })
        return { fetch, generator, attempts }
    }

    it("before any chunk: tried again quietly, with no restart mark", async () => {
        const { fetch, generator, attempts } = run([{ drop: true, sent: "" }, { page: true }], false)
        const text = await drain(generator)
        expect(text).toBe(PAGE)
        expect(text).not.toContain(RESTART_MARK)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(attempts.map(({ attempt, error }) => [attempt, error])).toEqual([[1, "network"], [2, undefined]])
    })

    it("after a chunk, for a client that can restart: a restart mark, then the retry", async () => {
        const { fetch, generator } = run([{ drop: true, sent: HALF }, { page: true }], true)
        const text = await drain(generator)
        // What went out before the drop (the image resolver holds back a tag it hasn't seen the end of),
        // the restart mark, then the whole page
        const [before, after, ...rest] = text.split(RESTART_MARK)
        expect(rest).toEqual([])
        expect(before.length).toBeGreaterThan(0)
        expect(HALF.startsWith(before)).toBe(true)
        expect(after).toBe(PAGE)
        expect(fetch).toHaveBeenCalledTimes(2)
    })

    it("after a chunk, for a client that can't restart: a ProviderCallError, network", async () => {
        const { fetch, generator, attempts } = run([{ drop: true, sent: HALF }], false)
        const failed = await drain(generator).then(() => null, (error: unknown) => error)
        expect(failed).toBeInstanceOf(ProviderCallError)
        expect(failed).toMatchObject({ reason: "network", retryable: true })
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(attempts).toEqual([expect.objectContaining({ attempt: 1, error: "network" })])
    })

    it("never more than three attempts, and one credit for the design that came through", async () => {
        vi.mocked(ConsumeCreditsQuery).mockResolvedValue({ ok: true, balance: 3 } as Awaited<ReturnType<typeof ConsumeCreditsQuery>>)
        const { fetch, model } = fakeGemini([{ drop: true, sent: "" }, { drop: true, sent: "" }, { page: true }])
        const request = new Request("http://localhost/api/generate", { method: "POST", headers: DESIGN_STREAM_HEADERS })
        const generation = chargedGeneration(request, 1)
        const response = await generation.respond(generateDesign({ model, design, attachments: [], abortSignal: generation.abortSignal, repair: false, retry: true, retryDelays: [0, 0] }))
        expect(await response.text()).toBe(PAGE)
        expect(fetch).toHaveBeenCalledTimes(3)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)

        const dropping = fakeGemini([{ drop: true, sent: "" }, { drop: true, sent: "" }, { drop: true, sent: "" }, { page: true }])
        const failed = await drain(generateDesign({ model: dropping.model, design, attachments: [], repair: false, retry: true, retryDelays: [0, 0] })).then(() => null, (error: unknown) => error)
        expect(failed).toBeInstanceOf(ProviderCallError)
        expect(dropping.fetch).toHaveBeenCalledTimes(3)
    })
})

describe("a call that runs out of time (real SDK, fake fetch that honours its signal)", () => {
    // Each call gets 40ms here, not 75s
    const run = (answers: Answer[], retry: boolean, options: { abortSignal?: AbortSignal; attemptTimeoutMs?: number; attemptMaxMs?: number } = {}) => {
        const { fetch, model } = fakeGemini(answers)
        const attempts: AttemptReport[] = []
        const generator = generateDesign({ model, design, attachments: [], repair: false, retry, retryDelays: [0, 0], attemptTimeoutMs: 40, onAttempt: (report) => attempts.push(report), ...options })
        return { fetch, generator, attempts }
    }

    it("is 75 seconds of silence a call, and 150 seconds in all, unless set", () => {
        expect(DESIGN_ATTEMPT_TIMEOUT_MS).toBe(75_000)
        expect(DESIGN_ATTEMPT_MAX_MS).toBe(150_000)
    })

    it("a long page that keeps streaming past the silence limit isn't cut: only silence counts", async () => {
        // 15 chunks 8ms apart, about 120ms in all, against 40ms of silence allowed: never quiet that long
        const { fetch, generator, attempts } = run([{ steady: true, pieces: 15, gapMs: 8 }], false)
        expect(await drain(generator)).toBe(PAGE)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(attempts).toEqual([expect.objectContaining({ attempt: 1, finishReason: "stop" })])
        expect(attempts[0].ms).toBeGreaterThan(40)
    })

    it("one still streaming at its time limit: cut, and tried again with less thinking, as a design that stopped early", async () => {
        const { fetch, generator, attempts } = run([{ steady: true, pieces: 40, gapMs: 8 }, { page: true }], true, { attemptMaxMs: 60 })
        const text = await drain(generator)
        const [before, after, ...rest] = text.split(RESTART_MARK)
        expect(rest).toEqual([])
        // Some of the page went out before the cut (the image resolver closes the <style> it held open)
        expect(before.startsWith("<div data-generated-ui>")).toBe(true)
        expect(after).toBe(PAGE)
        expect(fetch).toHaveBeenCalledTimes(2)
        // The second call thinks less, as after an early stop, so more of the time goes to the page
        const budgets = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).generationConfig.thinkingConfig.thinkingBudget)
        expect(budgets).toEqual([4_096, 1_024])
        expect(attempts[0]).toMatchObject({ attempt: 1, finishReason: "partial", error: "time-limit" })
        expect(attempts[0].streamed).toBeGreaterThan(0)
    })

    it("with no answer at all: aborted at its deadline, logged as a timeout, and tried again quietly", async () => {
        const { fetch, generator, attempts } = run([{ hang: true }, { page: true }], false)
        const text = await drain(generator)
        expect(text).toBe(PAGE)
        expect(text).not.toContain(RESTART_MARK)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(attempts.map(({ attempt, finishReason, error }) => [attempt, finishReason, error])).toEqual([[1, "no-output", "timeout"], [2, "stop", undefined]])
        expect(attempts[0].ms).toBeGreaterThanOrEqual(35)
    })

    it("partway through, for a client that can restart: a restart mark, then the retry", async () => {
        const { fetch, generator, attempts } = run([{ stall: true, sent: HALF }, { page: true }], true)
        const text = await drain(generator)
        // What went out before the stall (aborted, the stream ends quietly, so the image resolver lets
        // go of the tag it held and closes the <style> it was in), the restart mark, then the whole page
        const [before, after, ...rest] = text.split(RESTART_MARK)
        expect(rest).toEqual([])
        expect(before.startsWith(HALF)).toBe(true)
        expect(after).toBe(PAGE)
        expect(fetch).toHaveBeenCalledTimes(2)
        // Logged as a call that sent part of the page and then went silent, not as one that sent nothing
        expect(attempts[0]).toMatchObject({ attempt: 1, finishReason: "partial", error: "timeout", streamed: HALF.length })
    })

    it("partway through: charged once, when the first words went out, and never again, however many calls follow", async () => {
        vi.mocked(ConsumeCreditsQuery).mockResolvedValue({ ok: true, balance: 3 } as Awaited<ReturnType<typeof ConsumeCreditsQuery>>)
        const request = () => new Request("http://localhost/api/generate", { method: "POST", headers: DESIGN_STREAM_HEADERS })
        const respond = (answers: Answer[]) => {
            const { fetch, model } = fakeGemini(answers)
            const generation = chargedGeneration(request(), 1)
            return { fetch, response: generation.respond(generateDesign({ model, design, attachments: [], abortSignal: generation.abortSignal, repair: false, retry: true, retryDelays: [0, 0], attemptTimeoutMs: 40 })) }
        }
        // A stall after the first chunk, then the page: the client restarts and keeps the second
        const once = respond([{ stall: true, sent: HALF }, { page: true }])
        const text = await (await once.response).text()
        expect(text.split(RESTART_MARK)).toHaveLength(2)
        expect(text.split(RESTART_MARK)[1]).toBe(PAGE)
        expect(once.fetch).toHaveBeenCalledTimes(2)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)

        // Every attempt stalls partway: three calls, never a fourth, the response breaks off, and still
        // the one credit taken when the first words went out
        vi.mocked(ConsumeCreditsQuery).mockClear()
        const always = respond([{ stall: true, sent: HALF }, { stall: true, sent: HALF }, { stall: true, sent: HALF }, { page: true }])
        const read = await (await always.response).text().then(() => "finished", () => "broken off")
        expect(read).toBe("broken off")
        expect(always.fetch).toHaveBeenCalledTimes(3)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
    })

    it("partway through, for a client that can't restart: a ProviderCallError, timeout", async () => {
        const { fetch, generator } = run([{ stall: true, sent: HALF }], false)
        const failed = await drain(generator).then(() => null, (error: unknown) => error)
        expect(failed).toBeInstanceOf(ProviderCallError)
        expect(failed).toMatchObject({ reason: "timeout", retryable: true })
        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it("every time: three calls, never a fourth, then a clean error and no credit", async () => {
        vi.mocked(ConsumeCreditsQuery).mockResolvedValue({ ok: true, balance: 3 } as Awaited<ReturnType<typeof ConsumeCreditsQuery>>)
        const { fetch, model } = fakeGemini([{ hang: true }, { stall: true, sent: "" }, { hang: true }, { page: true }])
        const request = new Request("http://localhost/api/generate", { method: "POST", headers: DESIGN_STREAM_HEADERS })
        const generation = chargedGeneration(request, 1)
        const response = await generation.respond(generateDesign({ model, design, attachments: [], abortSignal: generation.abortSignal, repair: false, retry: true, retryDelays: [0, 0], attemptTimeoutMs: 40 }))
        expect(response.status).toBe(502)
        expect(await response.json()).toEqual({ error: "Generation failed", details: "The model returned no output. No credits were used." })
        expect(fetch).toHaveBeenCalledTimes(3)
        expect(ConsumeCreditsQuery).not.toHaveBeenCalled()
    })

    it("stopped by the user before its deadline: not tried again, and logged as the user's doing", async () => {
        const user = new AbortController()
        const { fetch, generator, attempts } = run([{ hang: true }, { page: true }], true, { abortSignal: user.signal, attemptTimeoutMs: 10_000 })
        setTimeout(() => user.abort(), 20)
        const failed = await drain(generator).then(() => null, (error: unknown) => error)
        expect(failed).toBeInstanceOf(ProviderCallError)
        expect(failed).toMatchObject({ reason: "aborted", retryable: false })
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(attempts.map(({ error }) => error)).toEqual(["aborted"])
    })

    it("stopped by the user partway through a page: logged as aborted with what it streamed, not as a call with no output", async () => {
        const user = new AbortController()
        const { fetch, generator, attempts } = run([{ stall: true, sent: HALF }, { page: true }], true, { abortSignal: user.signal, attemptTimeoutMs: 10_000 })
        setTimeout(() => user.abort(), 20)
        const failed = await drain(generator).then(() => null, (error: unknown) => error)
        expect(failed).toMatchObject({ reason: "aborted", retryable: false })
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(attempts.map(({ finishReason, error, streamed }) => [finishReason, error, streamed])).toEqual([["partial", "aborted", HALF.length]])
    })
})
