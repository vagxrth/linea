import { streamText } from "ai"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ConsumeCreditsQuery, InspirationImagesQuery, StyleGuideQuery } from "@/convex/query.config"
import { designSystemPrompt } from "@/prompts"
import type { StyleGuide } from "@/redux/api/style-guide"
import { EVAL_FIXTURES } from "../../scripts/eval-fixtures"
import { buildDesignContract } from "./design-contract"
import { DESIGN_MAX_OUTPUT_TOKENS, designPrompt, type DesignRequest } from "./design-request"
import { DESIGN_STREAM_HEADERS, finalDesign, readDesignStream, REPLACEMENT_MARK, RESTART_MARK } from "./design-stream"
import { classifyProviderError, generateDesign, MAX_RETRY_AFTER, ProviderCallError, validationContextFor } from "./design-generation"
import { DASHBOARD_INITIAL, DASHBOARD_REPAIRED, evalRequestFor, RUN5_WORKFLOW_PROFILE } from "./design-validator.fixtures"
import { validate } from "./design-validator"
import {
    designContractFor,
    generationFailed,
    getInspirationImageUrls,
    getStyleGuide,
    imageParts,
    IncompleteDesignError,
    prepareDesign,
    streamDesign,
    styleGuideMissing,
} from "./generation"
import { buildImageManifest, designHtmlForPrompt, resolveDesignHtml } from "./image-manifest"

// The real queries call Convex with the signed-in user's token. Nothing here reaches the model,
// Convex or the network.
vi.mock("@/convex/query.config", () => ({
    ConsumeCreditsQuery: vi.fn(),
    InspirationImagesQuery: vi.fn(),
    StyleGuideQuery: vi.fn(),
}))
vi.mock("@ai-sdk/google", () => ({ google: (modelId: string) => ({ modelId }) }))
vi.mock("ai", () => ({ streamText: vi.fn() }))
// The real check, which a test can make throw
vi.mock("./design-validator", async (importOriginal) => {
    const actual = await importOriginal<typeof import("./design-validator")>()
    return { ...actual, validate: vi.fn(actual.validate) }
})
const { validate: validateFor } = await vi.importActual<typeof import("./design-validator")>("./design-validator")

const guide = {
    theme: "Calm",
    description: "Soft and clear",
    colorSections: [
        { title: "Primary Colors", swatches: [{ name: "Background", hexColor: "#ffffff", description: "page" }, { name: "Foreground", hexColor: "#1F2933" }, { name: "Primary", hexColor: "#F2C14E", description: "buttons" }, { name: "Primary Foreground", hexColor: "#FFFFFF" }] },
        { title: "Status & Feedback Colors", swatches: [{ name: "Destructive", hexColor: "#b01f2a", description: "errors" }] },
    ],
    typographySections: [
        { title: "Headings", styles: [{ name: "H1", description: "page title", fontFamily: "Inter", fontWeight: "700", fontSize: "32px", lineHeight: "40px" }] },
    ],
} as unknown as StyleGuide

const imageUrl = "https://img.test/1.png"
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 120, 0, 0, 0, 80])

const styleGuideIs = (value: unknown) =>
    vi.mocked(StyleGuideQuery).mockResolvedValue({ styleGuide: value } as Awaited<ReturnType<typeof StyleGuideQuery>>)

// What the AI SDK's streamText returns, as far as streamDesign reads it
const modelResult = (chunks: string[], finishReason: string) => ({
    textStream: (async function* () { yield* chunks })(),
    finishReason: Promise.resolve(finishReason),
    totalUsage: Promise.resolve({ inputTokens: 1200, outputTokens: 900, totalTokens: 2100, reasoningTokens: 300 }),
}) as unknown as ReturnType<typeof streamText>

const modelReturns = (chunks: string[], finishReason: string) => vi.mocked(streamText).mockReturnValue(modelResult(chunks, finishReason))

// The model's answers to successive calls: the design, then the repair
const modelAnswers = (...answers: [chunks: string[], finishReason: string][]) => {
    for (const [chunks, finishReason] of answers) vi.mocked(streamText).mockReturnValueOnce(modelResult(chunks, finishReason))
}

// A design split into chunks as a model streams it, cut mid-tag
const inChunks = (html: string, size = 700) => html.match(new RegExp(`[\\s\\S]{1,${size}}`, "g"))!

// The real setTimeout, before any test spies on it
const realSetTimeout = globalThis.setTimeout
// The waits between retries (about 1s, then about 5s) pass at once here, or a test that retries would
// sit through them; the tests that check them read them with waitsDuring. A call's own deadlines run on
// node:timers, which this doesn't reach.
const skipWaits = () => vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number) => realSetTimeout(callback, (ms ?? 0) >= 500 ? 0 : ms)) as typeof setTimeout)

beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "info").mockImplementation(() => {})
    skipWaits()
})

afterEach(() => {
    vi.unstubAllGlobals()
    if (vi.isMockFunction(globalThis.setTimeout)) vi.mocked(globalThis.setTimeout).mockRestore()
})

describe("getStyleGuide", () => {
    it("returns the project's style guide", async () => {
        styleGuideIs(guide)
        expect(await getStyleGuide("p1")).toBe(guide)
        expect(StyleGuideQuery).toHaveBeenCalledWith("p1")
    })

    it("returns null when the project has no style guide, or one without sections", async () => {
        styleGuideIs(null)
        expect(await getStyleGuide("p1")).toBeNull()
        styleGuideIs({ theme: "Calm" })
        expect(await getStyleGuide("p1")).toBeNull()
    })

    it("explains what to do when the style guide is missing", async () => {
        const response = styleGuideMissing("redesigning")
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({
            error: "Style guide not found",
            details: "Please generate a style guide first before redesigning. Go to the Style Guide tab and create one from your moodboard images.",
        })
    })
})

describe("the design's inputs", () => {
    it("logs each color the contract had to correct for contrast", () => {
        const contract = designContractFor(guide, "p1")
        expect(contract.colors.primaryForeground).not.toBe("#FFFFFF")
        expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/^\[design-contract\] project p1: primaryForeground #FFFFFF on primary #F2C14E is 1\.\d+:1; using #[0-9A-F]{6} \(4\.\d+:1\)$/))
    })

    it("keeps the inspiration images in order and drops images without a URL", async () => {
        vi.mocked(InspirationImagesQuery).mockResolvedValue({
            images: [{ url: "https://img.test/1.png" }, { url: "" }, { url: "https://img.test/2.png" }],
        } as unknown as Awaited<ReturnType<typeof InspirationImagesQuery>>)
        expect(await getInspirationImageUrls("p1")).toEqual(["https://img.test/1.png", "https://img.test/2.png"])
    })

    it("loads the project's images into a manifest, with the outline's slots, and attaches the same bytes", async () => {
        vi.mocked(InspirationImagesQuery).mockResolvedValue({ images: [{ url: imageUrl }] } as unknown as Awaited<ReturnType<typeof InspirationImagesQuery>>)
        const fetcher = vi.fn(async () => new Response(png, { headers: { "content-type": "image/png" } }))
        vi.stubGlobal("fetch", fetcher)
        const { contract, images, manifest } = await prepareDesign("p1", guide, [{ node: "hero", aspectRatio: 1.5, box: [0, 0, 50, 50] }])
        expect(fetcher).toHaveBeenCalledWith(imageUrl, expect.anything())
        expect(contract.version).toBe(1)
        expect(manifest.images).toEqual([{ id: "img-1", url: imageUrl, width: 120, height: 80, loaded: true }])
        expect(manifest.slots).toEqual([{ id: "slot-1", node: "hero", aspectRatio: 1.5, image: "img-1" }])
        expect(imageParts(images)).toEqual([{ type: "image", image: png, mediaType: "image/png" }])
    })

    it("keeps img-3 as img-3 when image 2 fails to load, in an initial design and in a refine", async () => {
        const urls = ["https://img.test/1.png", "https://img.test/2.png", "https://img.test/3.png"]
        vi.mocked(InspirationImagesQuery).mockResolvedValue({ images: urls.map((url) => ({ url })) } as unknown as Awaited<ReturnType<typeof InspirationImagesQuery>>)
        vi.stubGlobal("fetch", vi.fn(async (url: string) =>
            url === urls[1] ? new Response("gone", { status: 404 }) : new Response(png, { headers: { "content-type": "image/png" } })))
        const colors = { fill: "#EEEEEE", ink: "#333333" }
        const { contract, images, manifest } = await prepareDesign("p1", guide, [{ node: "hero", aspectRatio: 1.5, box: [0, 0, 50, 50] }, { node: "card", aspectRatio: 1, box: [60, 60, 70, 70] }])

        expect(manifest.images.map((image) => [image.id, image.url, image.loaded])).toEqual([["img-1", urls[0], true], ["img-2", urls[1], false], ["img-3", urls[2], true]])
        // The slots skip the image that's missing
        expect(manifest.slots.map((slot) => slot.image)).toEqual(["img-1", "img-3"])
        // Only the two that loaded are attached, and the request names them
        expect(imageParts(images)).toEqual([{ type: "image", image: png, mediaType: "image/png" }, { type: "image", image: png, mediaType: "image/png" }])
        const initial = designPrompt({ mode: "initial", contract, manifest, outline: null, hasWireframe: true }).text
        expect(initial).toContain("Attached images: the wireframe, then img-1, img-3.")
        expect(resolveDesignHtml('<img src="img-3" alt="c"><img src="img-2" alt="b">', manifest, colors)).toMatch(new RegExp(`^<img src="${urls[2]}" alt="c"><img src="data:image/svg\\+xml,[^"]+" data-placeholder="true" alt="b">$`))

        // A refine of a design saved when all three loaded: the same ids, the same attachments
        const saved = `<img src="${urls[0]}" alt="a"><img src="${urls[1]}" alt="b"><img src="${urls[2]}" alt="c">`
        const refine = designPrompt({ mode: "refine", contract, manifest, message: "Make it green", currentHtml: designHtmlForPrompt(saved, manifest), outline: null, hasWireframe: true }).text
        expect(refine).toContain('<img src="img-1" alt="a"><img src="img-2" alt="b"><img src="img-3" alt="c">')
        expect(refine).toContain("Attached images: the wireframe this page was first built from, then img-1, img-3.")
        expect(resolveDesignHtml('<img src="img-3" alt="c">', manifest, colors)).toBe(`<img src="${urls[2]}" alt="c">`)
    })
})

describe("streamDesign", () => {
    const contract = buildDesignContract(guide)
    const manifest = buildImageManifest([{ url: imageUrl, width: 120, height: 80 }])
    const design: DesignRequest = { mode: "refine", contract, manifest, message: "Make the button green", currentHtml: '<div data-generated-ui><img src="img-1"></div>', outline: null, hasWireframe: false }
    const request = () => new Request("http://localhost/api/generate/redesign", { method: "POST" })

    it("asks the model with the mode's instructions at temperature 0.2 and an output limit, and streams the design with its images resolved", async () => {
        modelReturns(['<div data-generated-ui><img src="im', 'g-1" alt="Pots"></div>'], "stop")
        vi.mocked(ConsumeCreditsQuery).mockResolvedValue({ ok: true, balance: 3 } as Awaited<ReturnType<typeof ConsumeCreditsQuery>>)

        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [{ type: "image", image: png, mediaType: "image/png" }] })

        const call = vi.mocked(streamText).mock.calls[0][0]
        expect(call).toMatchObject({
            model: { modelId: "gemini-2.5-flash" },
            system: designSystemPrompt("refine"),
            temperature: 0.2,
            maxOutputTokens: DESIGN_MAX_OUTPUT_TOKENS,
            // Thinking counts against the limit, so it's capped
            providerOptions: { google: { thinkingConfig: { thinkingBudget: 4096 } } },
        })
        const [message] = call.messages!
        expect(message.role).toBe("user")
        expect(message.content).toEqual([{ type: "text", text: expect.stringContaining('The user\'s request: "Make the button green"') }, { type: "image", image: png, mediaType: "image/png" }])
        expect(await response.text()).toBe(`<div data-generated-ui><img src="${imageUrl}" alt="Pots"></div>`)
        expect(ConsumeCreditsQuery).toHaveBeenCalledWith({ amount: 1 })
        // How it finished, and the tokens it took, thinking included
        expect(console.info).toHaveBeenCalledWith(expect.stringMatching(/^\[design\] \{"mode":"refine","attempt":1,"finishReason":"stop","usage":\{"inputTokens":1200,"outputTokens":900,"totalTokens":2100,"reasoningTokens":300\},"ms":\d+\}$/))
    })

    it("breaks the stream off when the model stopped before finishing, so the client doesn't keep it", async () => {
        modelReturns(['<div data-generated-ui><section id="hero">', "<h1>Plants"], "length")
        vi.mocked(ConsumeCreditsQuery).mockResolvedValue({ ok: true, balance: 3 } as Awaited<ReturnType<typeof ConsumeCreditsQuery>>)

        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [] })

        await expect(response.text()).rejects.toThrow()
        expect(console.info).toHaveBeenCalledWith(expect.stringContaining('"finishReason":"length"'))
        expect(console.error).toHaveBeenCalledWith("Generation ended incomplete:", expect.any(IncompleteDesignError))
    })

    it("charges nothing when the model returns no output at all", async () => {
        modelReturns([], "length")
        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [] })
        expect(response.status).toBe(502)
        expect(ConsumeCreditsQuery).not.toHaveBeenCalled()
    })
})

describe("the check, and its one repair", () => {
    const contract = buildDesignContract(EVAL_FIXTURES[1].guide)
    const manifest = buildImageManifest([])
    const colors = { fill: contract.colors.muted, ink: contract.colors.mutedForeground }
    const design: DesignRequest = { mode: "initial", contract, manifest, outline: null, hasWireframe: true }
    // A tab that reads replacements, as the app's own does
    const request = (headers: Record<string, string> = DESIGN_STREAM_HEADERS) => new Request("http://localhost/api/generate", { method: "POST", headers })
    const failing = resolveDesignHtml(DASHBOARD_INITIAL, manifest, colors)
    const passing = resolveDesignHtml(DASHBOARD_REPAIRED, manifest, colors)
    const charged = () => vi.mocked(ConsumeCreditsQuery).mockResolvedValue({ ok: true, balance: 3 } as Awaited<ReturnType<typeof ConsumeCreditsQuery>>)
    const checkLine = () => vi.mocked(console.info).mock.calls.map(([line]) => String(line)).find((line) => line.startsWith("[design-check]"))

    it("repairs a design the check finds errors in with one more call, sends the repair after the first, and charges one credit", async () => {
        charged()
        modelAnswers([inChunks(DASHBOARD_INITIAL), "stop"], [inChunks(DASHBOARD_REPAIRED), "stop"])

        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [{ type: "image", image: png, mediaType: "image/png" }] })
        const text = await response.text()

        // The first design streamed as it came, then the mark, then the repaired one
        expect(text).toBe(`${failing}${REPLACEMENT_MARK}${passing}`)
        expect(finalDesign(text)).toBe(passing)
        expect(streamText).toHaveBeenCalledTimes(2)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
        expect(ConsumeCreditsQuery).toHaveBeenCalledWith({ amount: 1 })

        // The repair: the repair instructions, the errors listed, the page with its images as ids, nothing attached
        const repair = vi.mocked(streamText).mock.calls[1][0]
        expect(repair.system).toBe(designSystemPrompt("repair"))
        const [message] = repair.messages!
        expect(message.content).toEqual([{ type: "text", text: expect.any(String) }])
        const repairText = (message.content as { text: string }[])[0].text
        expect(repairText).toContain("Mode: repair. A check of the page below found these problems. Fix only these, and change nothing else:\n- Contrast 1.00:1, under 4.5:1")
        expect(repairText).toContain("- Placeholder text \"Placeholder for a detailed sales chart.\"")
        expect(repairText).toContain("- 1 inline <svg> (in [data-node=\"srch01\"])")
        expect(repairText).toContain("- Made-up people's names: \"Alice Smith\"")
        expect(repairText).toContain("No images are attached.")
        expect(repairText).toContain(`Page to fix (complete HTML): fix the problems listed above and keep everything else exactly as it is.\n${failing}`)
        expect(checkLine()).toBe('[design-check] {"mode":"initial","errors":6,"warnings":0,"kinds":{"contrast":1,"contract-variant":2,"inline-svg":1,"placeholder":1,"name":1},"after":{"errors":0,"warnings":0,"kinds":{}},"repair":"kept"}')
        expect(console.info).toHaveBeenCalledWith(expect.stringMatching(/^\[design\] \{"mode":"repair","attempt":2,"finishReason":"stop"/))
    })

    it("keeps the first design when the repair is no better, and never tries a second repair", async () => {
        charged()
        vi.mocked(streamText).mockImplementation(() => modelResult(inChunks(DASHBOARD_INITIAL), "stop"))

        const text = await (await streamDesign({ request: request(), cost: 1, design, attachments: [] })).text()

        expect(text).toBe(`${failing}${REPLACEMENT_MARK}`)
        expect(finalDesign(text)).toBe(failing)
        // The repair still had errors, and that's the end of it: one design, one repair
        expect(streamText).toHaveBeenCalledTimes(2)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
        expect(checkLine()).toContain('"repair":"discarded","discarded":"not better"')
    })

    // The repaired dashboard with one leftover gray hairline: no error, one warning the repair is sent for
    const grayLine = DASHBOARD_REPAIRED.replace('<tr data-node="row-1" class="border-b c-border">', '<tr data-node="row-1" class="border-b border-zinc-200">')
    const grayLineSent = resolveDesignHtml(grayLine, manifest, colors)

    it("repairs a design whose only problem is a warning the repair is sent for, a gray hairline, and keeps the repair that fixes it", async () => {
        expect(grayLine).not.toBe(DASHBOARD_REPAIRED)
        charged()
        modelAnswers([inChunks(grayLine), "stop"], [inChunks(DASHBOARD_REPAIRED), "stop"])

        const text = await (await streamDesign({ request: request(), cost: 1, design, attachments: [] })).text()

        expect(text).toBe(`${grayLineSent}${REPLACEMENT_MARK}${passing}`)
        expect(streamText).toHaveBeenCalledTimes(2)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
        const repairText = ((vi.mocked(streamText).mock.calls[1][0].messages![0].content) as { text: string }[])[0].text
        expect(repairText).toContain("- Color #E4E4E7 isn't in the design contract: border-zinc-200. Use the contract's colors instead: here --c-border (c-border in place of border-zinc-200).")
        expect(checkLine()).toBe('[design-check] {"mode":"initial","errors":0,"warnings":1,"repairable":1,"kinds":{},"after":{"errors":0,"warnings":0,"kinds":{}},"repair":"kept"}')
    })

    it("keeps the first design over a repair that leaves the hairline, or fixes it and brings in an error", async () => {
        charged()
        modelAnswers([inChunks(grayLine), "stop"], [inChunks(grayLine), "stop"])
        const same = await (await streamDesign({ request: request(), cost: 1, design, attachments: [] })).text()
        expect(finalDesign(same)).toBe(grayLineSent)
        expect(checkLine()).toContain('"repair":"discarded","discarded":"not better"')

        vi.mocked(console.info).mockClear()
        // Its hairline fixed, but a made-up name brought in
        modelAnswers([inChunks(grayLine), "stop"], [inChunks(DASHBOARD_REPAIRED.replace("Wholesale account", "Bob Johnson")), "stop"])
        const traded = await (await streamDesign({ request: request(), cost: 1, design, attachments: [] })).text()
        expect(finalDesign(traded)).toBe(grayLineSent)
        expect(checkLine()).toContain('"after":{"errors":1,"warnings":0,"kinds":{"name":1}},"repair":"discarded","discarded":"not better"')
    })

    it("keeps the first design when the repair stops before it's finished", async () => {
        charged()
        modelAnswers([inChunks(DASHBOARD_INITIAL), "stop"], [['<div data-generated-ui><section id="hero">'], "length"])

        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [] })

        expect(await readDesignStream(response)).toBe(failing)
        expect(streamText).toHaveBeenCalledTimes(2)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
        expect(checkLine()).toContain('"repair":"failed"')
    })

    it("doesn't repair for a tab that can't take a replacement", async () => {
        charged()
        modelAnswers([inChunks(DASHBOARD_INITIAL), "stop"])

        const text = await (await streamDesign({ request: request({}), cost: 1, design, attachments: [] })).text()

        expect(text).toBe(failing)
        expect(streamText).toHaveBeenCalledTimes(1)
        expect(checkLine()).toBe('[design-check] {"mode":"initial","errors":6,"warnings":0,"kinds":{"contrast":1,"contract-variant":2,"inline-svg":1,"placeholder":1,"name":1},"repair":"not-sent"}')
    })

    it("sends a design without errors as it is, after one call", async () => {
        charged()
        modelAnswers([inChunks(DASHBOARD_REPAIRED), "stop"])

        const text = await (await streamDesign({ request: request(), cost: 1, design, attachments: [] })).text()

        expect(text).toBe(passing)
        expect(streamText).toHaveBeenCalledTimes(1)
        expect(checkLine()).toContain('"repair":"not-needed"')
    })

    it("sends the first design, charged once, when the check throws on it", async () => {
        charged()
        modelAnswers([inChunks(DASHBOARD_INITIAL), "stop"])
        vi.mocked(validate).mockImplementationOnce(() => {
            throw new Error("The check broke")
        })

        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [] })
        const text = await response.text()

        expect(text).toBe(failing)
        expect(await readDesignStream(new Response(text))).toBe(failing)
        expect(streamText).toHaveBeenCalledTimes(1)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
        expect(console.warn).toHaveBeenCalledWith("[design-check] The check failed, so the design goes out as it is:", expect.objectContaining({ message: "The check broke" }))
        expect(checkLine()).toBe('[design-check] {"mode":"initial","repair":"not-checked"}')
    })

    it("keeps the first design when the check throws on the repair", async () => {
        charged()
        modelAnswers([inChunks(DASHBOARD_INITIAL), "stop"], [inChunks(DASHBOARD_REPAIRED), "stop"])
        // The first design's check runs as it is; the repair's throws
        vi.mocked(validate).mockImplementationOnce(validateFor).mockImplementationOnce(() => {
            throw new Error("The check broke")
        })

        const text = await (await streamDesign({ request: request(), cost: 1, design, attachments: [] })).text()

        expect(finalDesign(text)).toBe(failing)
        expect(streamText).toHaveBeenCalledTimes(2)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
        expect(checkLine()).toContain('"repair":"failed"')
    })

    it("keeps the first design over a repair at 62% of its length, with sections gone, even with no errors", async () => {
        charged()
        const cut = (html: string, from: string, to: string) => html.slice(0, html.indexOf(from)) + html.slice(html.indexOf(to, html.indexOf(from)) + to.length)
        const dropped = ["Sidebar -->|</aside>", "Header -->|</header>", "Stats Row -->|</section>", "Chart -->|</section>"].reduce((page, cutting) => {
            const [from, to] = cutting.split("|")
            return cut(page, `<!-- ${from}`, to)
        }, DASHBOARD_REPAIRED)
        const share = (html: string) => html.replace(/\s+/g, " ").trim().length / DASHBOARD_INITIAL.replace(/\s+/g, " ").trim().length
        expect(share(dropped)).toBeCloseTo(0.62, 1)
        expect(validateFor(dropped, contract, { mode: "initial" }).filter((issue) => issue.severity === "error")).toEqual([])
        modelAnswers([inChunks(DASHBOARD_INITIAL), "stop"], [inChunks(dropped), "stop"])

        const text = await (await streamDesign({ request: request(), cost: 1, design, attachments: [] })).text()

        expect(text).toBe(`${failing}${REPLACEMENT_MARK}`)
        expect(finalDesign(text)).toBe(failing)
        expect(checkLine()).toContain('"repair":"discarded","discarded":"dropped content"')
    })

    it("breaks off a first design that didn't finish for a tab that can't restart, without checking or repairing it", async () => {
        charged()
        modelAnswers([inChunks(DASHBOARD_INITIAL).slice(0, 2), "length"])

        const response = await streamDesign({ request: request({ "X-Linea-Design-Stream": "replace" }), cost: 1, design, attachments: [] })

        await expect(response.text()).rejects.toThrow()
        expect(streamText).toHaveBeenCalledTimes(1)
        expect(checkLine()).toBeUndefined()
    })
})

describe("run 5's profile page (eval-2026-12-04/workflow-profile.html), through the repair as it is", () => {
    const design = evalRequestFor("eval-2026-12-04/workflow-profile.html")
    const colors = { fill: design.contract.colors.muted, ink: design.contract.colors.mutedForeground }
    const request = () => new Request("http://localhost/api/generate", { method: "POST", headers: DESIGN_STREAM_HEADERS })
    const checkLine = () => vi.mocked(console.info).mock.calls.map(([line]) => String(line)).find((line) => line.startsWith("[design-check]"))
    // Its two browser checkboxes, sized and colored with c-input-bg but left to the browser's own blue
    const BARE = 'class="w-4 h-4 rounded c-input-bg c-ring"'
    // What the repair prompt asks for: accent-[var(--c-primary)] added in place (the page declares
    // --c-primary already), every id and data-node kept
    const restyled = RUN5_WORKFLOW_PROFILE.replaceAll(BARE, 'class="accent-[var(--c-primary)] w-4 h-4 rounded c-input-bg c-ring"')

    it("has its bare checkboxes restyled by one repair, which is kept, for one credit", async () => {
        expect(RUN5_WORKFLOW_PROFILE.split(BARE)).toHaveLength(3)
        vi.mocked(ConsumeCreditsQuery).mockResolvedValue({ ok: true, balance: 3 } as Awaited<ReturnType<typeof ConsumeCreditsQuery>>)
        modelAnswers([inChunks(RUN5_WORKFLOW_PROFILE), "stop"], [inChunks(restyled), "stop"])

        const text = await (await streamDesign({ request: request(), cost: 1, design, attachments: [] })).text()

        // The repair was sent the control error alone, with the fix it names
        expect(streamText).toHaveBeenCalledTimes(2)
        const repairText = ((vi.mocked(streamText).mock.calls[1][0].messages![0].content) as { text: string }[])[0].text
        expect(repairText).toContain("Fix only these, and change nothing else:\n- 2 unstyled browser checkboxes (in #notif-dispatch, #notif-care): the browser's own blue, off the palette. Restyle each one, keeping its id and data-node: at least accent-[var(--c-primary)]")
        expect(repairText.match(/\n- /g)).toHaveLength(1)
        // Kept: the client ends on the restyled page, which the check finds clean
        expect(finalDesign(text)).toBe(resolveDesignHtml(restyled, design.manifest, colors))
        expect(validateFor(finalDesign(text), design.contract, validationContextFor(design))).toEqual([])
        expect(checkLine()).toBe('[design-check] {"mode":"workflow","errors":1,"warnings":0,"kinds":{"control":1},"after":{"errors":0,"warnings":0,"kinds":{}},"repair":"kept"}')
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
    })
})

describe("a design that stops before it's finished", () => {
    const contract = buildDesignContract(EVAL_FIXTURES[1].guide)
    const manifest = buildImageManifest([])
    const colors = { fill: contract.colors.muted, ink: contract.colors.mutedForeground }
    const design: DesignRequest = { mode: "initial", contract, manifest, outline: null, hasWireframe: true }
    const request = () => new Request("http://localhost/api/generate", { method: "POST", headers: DESIGN_STREAM_HEADERS })
    const repaired = resolveDesignHtml(DASHBOARD_REPAIRED, manifest, colors)
    const half = inChunks(DASHBOARD_REPAIRED).slice(0, 3)
    const charged = () => vi.mocked(ConsumeCreditsQuery).mockResolvedValue({ ok: true, balance: 3 } as Awaited<ReturnType<typeof ConsumeCreditsQuery>>)
    const designLines = () => vi.mocked(console.info).mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith("[design] "))

    it("is tried once more in the same response, for one credit, and the client keeps only the second", async () => {
        charged()
        modelAnswers([half, "unknown"], [inChunks(DASHBOARD_REPAIRED), "stop"])

        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [] })
        const text = await response.text()

        expect(text).toBe(`${resolveDesignHtml(half.join(""), manifest, colors)}${RESTART_MARK}${repaired}`)
        expect(await readDesignStream(new Response(text))).toBe(repaired)
        expect(streamText).toHaveBeenCalledTimes(2)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
        expect(designLines()).toEqual([
            expect.stringContaining('{"mode":"initial","attempt":1,"finishReason":"unknown"'),
            expect.stringContaining('{"mode":"initial","attempt":2,"retry":true,"finishReason":"stop"'),
        ])
    })

    it("is retried when it says it finished but came back cut off, missing its closing tags", async () => {
        charged()
        modelAnswers([half, "stop"], [inChunks(DASHBOARD_REPAIRED), "stop"])

        const text = await (await streamDesign({ request: request(), cost: 1, design, attachments: [] })).text()

        expect(finalDesign(text)).toBe(repaired)
        expect(streamText).toHaveBeenCalledTimes(2)
    })

    it("is tried twice more when it keeps stopping, with less thinking each time, for one credit", async () => {
        charged()
        modelAnswers([half, "unknown"], [half, "unknown"], [inChunks(DASHBOARD_REPAIRED), "stop"])

        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [] })
        const text = await response.text()

        expect(text.split(RESTART_MARK)).toHaveLength(3)
        expect(await readDesignStream(new Response(text))).toBe(repaired)
        expect(streamText).toHaveBeenCalledTimes(3)
        expect(vi.mocked(streamText).mock.calls.map(([call]) => (call.providerOptions as { google: { thinkingConfig: { thinkingBudget: number } } }).google.thinkingConfig.thinkingBudget)).toEqual([4096, 1024, 0])
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
        expect(designLines().map((line) => /"attempt":(\d)/.exec(line)![1])).toEqual(["1", "2", "3"])
    })

    it("waits about 1s, then about 5s, each with jitter, before the retries", async () => {
        const waits: number[] = []
        vi.mocked(globalThis.setTimeout).mockImplementation(((callback: () => void, ms?: number) => {
            if ((ms ?? 0) >= 500) waits.push(ms!)
            return realSetTimeout(callback, 0)
        }) as typeof setTimeout)
        modelAnswers([half, "unknown"], [half, "unknown"], [inChunks(DASHBOARD_REPAIRED), "stop"])
        for await (const chunk of generateDesign({ model: { modelId: "gemini-2.5-flash" } as never, design, attachments: [], repair: false, retry: true, retryJitter: () => 120 })) void chunk
        expect(waits).toEqual([1120, 5120])
    })

    it("breaks off when all three attempts stop early: never a fourth", async () => {
        modelAnswers([half, "length"], [half, "length"], [half, "length"])
        const generator = generateDesign({ model: { modelId: "gemini-2.5-flash" } as never, design, attachments: [], repair: true, retry: true, retryDelays: [0, 0] })
        await expect((async () => { for await (const chunk of generator) void chunk })()).rejects.toThrow(IncompleteDesignError)
        expect(streamText).toHaveBeenCalledTimes(3)
    })

    it("stops retrying once the caller has no call to spare, as the eval's cap does", async () => {
        let left = 1
        modelAnswers([half, "unknown"], [half, "unknown"])
        const generator = generateDesign({ model: { modelId: "gemini-2.5-flash" } as never, design, attachments: [], repair: true, retry: true, retryDelays: [0, 0], canCall: () => left-- > 0 })
        await expect((async () => { for await (const chunk of generator) void chunk })()).rejects.toThrow(IncompleteDesignError)
        expect(streamText).toHaveBeenCalledTimes(2)
    })

    it("isn't retried when the caller has no call to spare", async () => {
        modelAnswers([half, "length"])
        const generator = generateDesign({ model: { modelId: "gemini-2.5-flash" } as never, design, attachments: [], repair: true, retry: true, canCall: () => false })
        await expect((async () => { for await (const chunk of generator) void chunk })()).rejects.toThrow(IncompleteDesignError)
        expect(streamText).toHaveBeenCalledTimes(1)
    })
})

// A call the provider fails, as the AI SDK reports one with no retries of its own: the error goes to
// onError, the text stream ends with nothing, and finishReason rejects because there was no output
const providerError = (statusCode: number | null, extra: Record<string, unknown> = {}) =>
    statusCode === null
        ? Object.assign(new TypeError("fetch failed"), extra)
        : Object.assign(new Error(statusCode === 400 ? "Request contains an invalid argument." : "The model is overloaded. Please try again later."), { name: "AI_APICallError", statusCode, isRetryable: statusCode !== 400, ...extra })
const modelFails = (error: unknown) =>
    vi.mocked(streamText).mockImplementationOnce(((call: { onError?: (event: { error: unknown }) => void }) => {
        call.onError?.({ error })
        const finishReason = Promise.reject(Object.assign(new Error("No output generated. Check the stream for errors."), { name: "AI_NoOutputGeneratedError" }))
        finishReason.catch(() => {})
        return {
            textStream: (async function* () {})(),
            finishReason,
            totalUsage: Promise.resolve(undefined),
        } as unknown as ReturnType<typeof streamText>
    }) as never)

// A call the provider fails after sending part of the design: as with the SDK, it finishes "error" once
// the stream has ended
const failsPartway = (chunks: string[]) =>
    vi.mocked(streamText).mockImplementationOnce(((call: { onError?: (event: { error: unknown }) => void }) => {
        let ended!: (reason: string) => void
        const finishReason = new Promise<string>((resolve) => (ended = resolve))
        return {
            textStream: (async function* () { yield* chunks; call.onError?.({ error: providerError(503) }); ended("error") })(),
            finishReason,
            totalUsage: Promise.resolve(undefined),
        } as unknown as ReturnType<typeof streamText>
    }) as never)

describe("a call the model's provider fails", () => {
    const contract = buildDesignContract(EVAL_FIXTURES[1].guide)
    const manifest = buildImageManifest([])
    const colors = { fill: contract.colors.muted, ink: contract.colors.mutedForeground }
    const design: DesignRequest = { mode: "initial", contract, manifest, outline: null, hasWireframe: true }
    const request = () => new Request("http://localhost/api/generate", { method: "POST", headers: DESIGN_STREAM_HEADERS })
    const repaired = resolveDesignHtml(DASHBOARD_REPAIRED, manifest, colors)
    const charged = () => vi.mocked(ConsumeCreditsQuery).mockResolvedValue({ ok: true, balance: 3 } as Awaited<ReturnType<typeof ConsumeCreditsQuery>>)
    const designLines = () => vi.mocked(console.info).mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith("[design] ")).map((line) => JSON.parse(line.slice(9)))
    const quick = { model: { modelId: "gemini-2.5-flash" } as never, design, attachments: [], repair: false, retry: true, retryDelays: [0, 0] as const, repairRetryDelay: 0 }
    const drain = async (generator: AsyncGenerator<string>) => { let text = ""; for await (const chunk of generator) text += chunk; return text }

    beforeEach(() => vi.spyOn(console, "info").mockImplementation(() => {}))

    it("a 503, then a design: one design, one credit, both attempts logged, and no restart since nothing was sent", async () => {
        charged()
        modelFails(providerError(503))
        modelAnswers([inChunks(DASHBOARD_REPAIRED), "stop"])

        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [] })
        const text = await response.text()

        expect(response.status).toBe(200)
        expect(text).toBe(repaired)
        expect(streamText).toHaveBeenCalledTimes(2)
        expect(ConsumeCreditsQuery).toHaveBeenCalledTimes(1)
        expect(designLines().map(({ attempt, retry, finishReason, error }) => ({ attempt, retry, finishReason, error }))).toEqual([
            { attempt: 1, retry: undefined, finishReason: "no-output", error: "http 503" },
            { attempt: 2, retry: true, finishReason: "stop", error: undefined },
        ])
        // The same thinking budget: a provider's failure isn't the design being too long
        expect(vi.mocked(streamText).mock.calls.map(([call]) => (call.providerOptions as { google: { thinkingConfig: { thinkingBudget: number } } }).google.thinkingConfig.thinkingBudget)).toEqual([4096, 4096])
        // The app counts its own retries, so the SDK makes none
        expect(vi.mocked(streamText).mock.calls.map(([call]) => call.maxRetries)).toEqual([0, 0])
    })

    it("a 400 fails at once: one attempt, no credit, the error shown", async () => {
        charged()
        modelFails(providerError(400))

        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [] })

        expect(response.status).toBe(502)
        expect(await response.json()).toEqual({ error: "Generation failed", details: "The model returned no output. No credits were used." })
        expect(streamText).toHaveBeenCalledTimes(1)
        expect(ConsumeCreditsQuery).not.toHaveBeenCalled()
        expect(designLines()).toEqual([expect.objectContaining({ attempt: 1, finishReason: "no-output", error: "http 400" })])
    })

    it("three 503s: three attempts, never a fourth, then a clean error and no credit", async () => {
        charged()
        modelFails(providerError(503))
        modelFails(providerError(503))
        modelFails(providerError(503))

        const response = await streamDesign({ request: request(), cost: 1, design, attachments: [] })

        expect(response.status).toBe(502)
        expect(await response.json()).toEqual({ error: "Generation failed", details: "The model returned no output. No credits were used." })
        expect(streamText).toHaveBeenCalledTimes(3)
        expect(ConsumeCreditsQuery).not.toHaveBeenCalled()
        expect(designLines().map(({ attempt, error }) => [attempt, error])).toEqual([[1, "http 503"], [2, "http 503"], [3, "http 503"]])
    })

    // The waits generateDesign makes, from setTimeout, while the calls themselves answer at once
    const waitsDuring = async (run: () => Promise<unknown>) => {
        const waits: number[] = []
        vi.mocked(globalThis.setTimeout).mockImplementation(((callback: () => void, ms?: number) => {
            if ((ms ?? 0) >= 500) waits.push(ms!)
            return realSetTimeout(callback, 0)
        }) as typeof setTimeout)
        await run()
        return waits
    }

    it("waits about 1s then about 5s plus jitter, or a 429's longer Retry-After", async () => {
        modelFails(providerError(503))
        modelFails(providerError(429, { responseHeaders: { "retry-after": "8" } }))
        modelAnswers([inChunks(DASHBOARD_REPAIRED), "stop"])
        expect(await waitsDuring(() => drain(generateDesign({ ...quick, retryDelays: undefined, retryJitter: () => 120 })))).toEqual([1120, 8000])
    })

    it("jitters each wait by 0 to 0.25s on its own, never below the wait", async () => {
        const random = vi.spyOn(Math, "random")
        try {
            for (const value of [0, 0.5, 0.999]) {
                random.mockReturnValue(value)
                modelFails(providerError(503))
                modelFails(providerError(503))
                modelAnswers([inChunks(DASHBOARD_REPAIRED), "stop"])
                const jitter = Math.round(value * 250)
                expect(await waitsDuring(() => drain(generateDesign({ ...quick, retryDelays: undefined })))).toEqual([1000 + jitter, 5000 + jitter])
            }
        } finally {
            random.mockRestore()
        }
    })

    it("stops waiting when the request is cancelled during a wait, and makes no further attempt", async () => {
        // One failed call, and nothing queued after it: a second attempt would find no answer
        modelFails(providerError(503))
        const user = new AbortController()
        // The waits run in full here, and the request is cancelled 50ms into the first
        vi.mocked(globalThis.setTimeout).mockImplementation(((callback: () => void, ms?: number) => {
            if ((ms ?? 0) >= 500) realSetTimeout(() => user.abort(), 50)
            return realSetTimeout(callback, ms)
        }) as typeof setTimeout)
        const started = performance.now()
        await expect(drain(generateDesign({ ...quick, retryDelays: [5_000, 5_000], abortSignal: user.signal }))).rejects.toBeInstanceOf(ProviderCallError)
        expect(performance.now() - started).toBeLessThan(1_000)
        expect(streamText).toHaveBeenCalledTimes(1)
    })

    it("waits no longer than 10s for a 429's Retry-After, however long it asks for", async () => {
        modelFails(providerError(429, { responseHeaders: { "retry-after": "30" } }))
        modelFails(providerError(503))
        modelAnswers([inChunks(DASHBOARD_REPAIRED), "stop"])
        expect(await waitsDuring(() => drain(generateDesign({ ...quick, retryDelays: undefined, retryJitter: () => 120 })))).toEqual([10_000, 5120])
        expect(streamText).toHaveBeenCalledTimes(3)
    })

    it("waits 0.5s plus jitter before the repair's retry, whatever the design's own retries took", async () => {
        modelFails(providerError(503))
        modelFails(providerError(503))
        modelAnswers([inChunks(DASHBOARD_INITIAL), "stop"])
        modelFails(providerError(503))
        modelAnswers([inChunks(DASHBOARD_REPAIRED), "stop"])
        let text = ""
        const waits = await waitsDuring(async () => { text = await drain(generateDesign({ ...quick, repair: true, retryDelays: undefined, repairRetryDelay: undefined, retryJitter: () => 120 })) })
        expect(waits).toEqual([1120, 5120, 620])
        expect(streamText).toHaveBeenCalledTimes(5)
        expect(finalDesign(text)).toBe(repaired)
    })

    it("shares the three attempts with a design that stops early: a cut-off design, then a 503, then one more, and no fourth", async () => {
        const half = inChunks(DASHBOARD_REPAIRED).slice(0, 3)
        modelAnswers([half, "unknown"])
        modelFails(providerError(503))
        modelFails(providerError(503))
        await expect(drain(generateDesign(quick))).rejects.toThrow(ProviderCallError)
        expect(streamText).toHaveBeenCalledTimes(3)
        // Less thinking after the early stop, and kept for the provider's retry
        expect(vi.mocked(streamText).mock.calls.map(([call]) => (call.providerOptions as { google: { thinkingConfig: { thinkingBudget: number } } }).google.thinkingConfig.thinkingBudget)).toEqual([4096, 1024, 1024])
    })

    it("restarts the client's copy when the provider fails partway, and only then", async () => {
        const half = inChunks(DASHBOARD_REPAIRED).slice(0, 3)
        failsPartway(half)
        modelAnswers([inChunks(DASHBOARD_REPAIRED), "stop"])
        const text = await drain(generateDesign(quick))
        expect(text.split(RESTART_MARK)).toHaveLength(2)
        expect(finalDesign(text)).toBe(repaired)
    })

    it("isn't retried for a client that can't restart, once part of the design went out", async () => {
        const half = inChunks(DASHBOARD_REPAIRED).slice(0, 3)
        failsPartway(half)
        await expect(drain(generateDesign({ ...quick, retry: false }))).rejects.toThrow(ProviderCallError)
        expect(streamText).toHaveBeenCalledTimes(1)
    })

    it("is tried again before anything is sent even for a client that can't restart", async () => {
        modelFails(providerError(500))
        modelAnswers([inChunks(DASHBOARD_REPAIRED), "stop"])
        expect(finalDesign(await drain(generateDesign({ ...quick, retry: false })))).toBe(repaired)
        expect(streamText).toHaveBeenCalledTimes(2)
    })

    it("isn't retried for a safety block, whether it's thrown or a content-filter finish", async () => {
        modelFails(Object.assign(new Error("Response was blocked due to SAFETY"), { name: "AI_APICallError", statusCode: 200 }))
        await expect(drain(generateDesign(quick))).rejects.toThrow(ProviderCallError)
        modelAnswers([inChunks(DASHBOARD_REPAIRED).slice(0, 2), "content-filter"])
        await expect(drain(generateDesign(quick))).rejects.toThrow(IncompleteDesignError)
        expect(streamText).toHaveBeenCalledTimes(2)
    })

    it("tries an early stop that sent nothing again, even for a client that can't restart", async () => {
        modelAnswers([[], "unknown"], [inChunks(DASHBOARD_REPAIRED), "stop"])
        const text = await drain(generateDesign({ ...quick, retry: false }))
        expect(text).toBe(repaired)
        expect(text).not.toContain(RESTART_MARK)
        expect(streamText).toHaveBeenCalledTimes(2)
    })

    it("tries a repair the provider failed once more, within the caller's calls", async () => {
        const first = inChunks(DASHBOARD_INITIAL)
        modelAnswers([first, "stop"])
        modelFails(providerError(503))
        modelAnswers([inChunks(DASHBOARD_REPAIRED), "stop"])
        const text = await drain(generateDesign({ ...quick, repair: true }))
        expect(finalDesign(text)).toBe(repaired)
        expect(streamText).toHaveBeenCalledTimes(3)

        vi.mocked(streamText).mockReset()
        let left = 1
        modelAnswers([first, "stop"])
        modelFails(providerError(503))
        // The cap leaves the repair its one call and no retry: the first design stands
        const capped = await drain(generateDesign({ ...quick, repair: true, canCall: () => left-- > 0 }))
        expect(finalDesign(capped)).toBe(resolveDesignHtml(DASHBOARD_INITIAL, manifest, colors))
        expect(streamText).toHaveBeenCalledTimes(2)
    })

    it("stops at the eval's cap", async () => {
        let left = 1
        modelFails(providerError(503))
        modelFails(providerError(503))
        await expect(drain(generateDesign({ ...quick, canCall: () => left-- > 0 }))).rejects.toThrow(ProviderCallError)
        expect(streamText).toHaveBeenCalledTimes(2)
    })
})

describe("classifyProviderError", () => {
    it("retries 503, 429, 500, network errors and no output; not 400 or a safety block", () => {
        const read = (error: unknown) => { const { reason, retryable } = classifyProviderError(error); return [reason, retryable] }
        expect(read(providerError(503))).toEqual(["http 503", true])
        expect(read(providerError(500))).toEqual(["http 500", true])
        expect(read(providerError(429))).toEqual(["http 429", true])
        expect(read(providerError(400))).toEqual(["http 400", false])
        expect(read(providerError(null))).toEqual(["network", true])
        expect(read(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }))).toEqual(["network", true])
        expect(read(undefined)).toEqual(["no output", true])
        expect(read(Object.assign(new Error("No output generated."), { name: "AI_NoOutputGeneratedError" }))).toEqual(["no output", true])
        expect(read(Object.assign(new Error("Failed after 3 attempts."), { name: "AI_RetryError", lastError: providerError(503) }))).toEqual(["http 503", true])
        expect(read(Object.assign(new Error("Candidate was blocked due to PROHIBITED_CONTENT"), { statusCode: 200 }))).toEqual(["safety block", false])
        expect(read(new RangeError("something else"))).toEqual(["error: something else", false])
    })

    it("goes by the status before the body: a 429 or 503 that says blocked still retries, a 400 that says safety doesn't", () => {
        const read = (error: unknown) => { const { reason, retryable } = classifyProviderError(error); return [reason, retryable] }
        expect(read(providerError(429, { message: "Quota exceeded; requests blocked for this project", responseBody: '{"error":{"status":"RESOURCE_EXHAUSTED"}}' }))).toEqual(["http 429", true])
        expect(read(providerError(503, { responseBody: "safety service overloaded" }))).toEqual(["http 503", true])
        expect(read(providerError(400, { message: "Request blocked: SAFETY" }))).toEqual(["http 400", false])
        expect(read(providerError(408))).toEqual(["http 408", true])
        expect(read(providerError(409))).toEqual(["http 409", true])
        expect(read(providerError(404))).toEqual(["http 404", false])
        // Without a status, a safety block isn't retried
        expect(read(new Error("Candidate was blocked due to SAFETY"))).toEqual(["safety block", false])
    })

    it("reads a 429's Retry-After in seconds, ms or as a date, and caps it", () => {
        expect(classifyProviderError(providerError(429, { responseHeaders: { "Retry-After": "2" } })).retryAfterMs).toBe(2000)
        expect(classifyProviderError(providerError(429, { responseHeaders: { "retry-after-ms": "750" } })).retryAfterMs).toBe(750)
        expect(classifyProviderError(providerError(429, { responseHeaders: { "retry-after": "600" } })).retryAfterMs).toBe(MAX_RETRY_AFTER)
        const soon = new Date(Date.now() + 3_000).toUTCString()
        expect(classifyProviderError(providerError(429, { responseHeaders: { "retry-after": soon } })).retryAfterMs).toBeGreaterThan(1_000)
        expect(classifyProviderError(providerError(503, { responseHeaders: { "retry-after": "5" } })).retryAfterMs).toBeUndefined()
    })
})

describe("generationFailed", () => {
    it("logs the error and returns it as a 500", async () => {
        const response = generationFailed("Failed to generate design", new Error("model unavailable"))

        expect(response.status).toBe(500)
        expect(await response.json()).toEqual({ error: "Failed to generate design", details: "model unavailable" })
        expect(console.error).toHaveBeenCalledWith("Failed to generate design:", expect.any(Error))
    })
})
