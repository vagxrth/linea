import { createGoogleGenerativeAI } from "@ai-sdk/google"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ConsumeCreditsQuery } from "@/convex/query.config"
import { EVAL_FIXTURES } from "../../scripts/eval-fixtures"
import { chargedGeneration } from "./credits"
import { buildDesignContract } from "./design-contract"
import { generateDesign, ProviderCallError, type AttemptReport } from "./design-generation"
import type { DesignRequest } from "./design-request"
import { DESIGN_STREAM_HEADERS, RESTART_MARK } from "./design-stream"
import { buildImageManifest } from "./image-manifest"

// The real AI SDK and Google provider, with a fake fetch in place of the network: each response is
// Gemini's server-sent events, and some bodies break off the way undici reports a dropped connection
// (TypeError "terminated"). Nothing here reaches the network or Convex.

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

// What each call's body does: the whole page, or `sent` and then the connection drops
type Answer = { page: true } | { drop: true; sent: string }
const fakeGemini = (answers: Answer[]) => {
    let calls = 0
    const fetch = vi.fn(async () => {
        const answer = answers[calls++] ?? { page: true }
        const encoder = new TextEncoder()
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                if ("page" in answer) {
                    controller.enqueue(encoder.encode(event(PAGE, true)))
                    controller.close()
                    return
                }
                if (answer.sent) controller.enqueue(encoder.encode(event(answer.sent, false)))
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
