import { describe, expect, it } from "vitest"
import type { StyleGuide } from "@/redux/api/style-guide"
import { BANNED_COPY_WORDS, COPY_POLICY, COPY_REMINDER, designSystemPrompt, GENERATION_MODES, PAGE_KINDS, PAGE_RECIPES } from "@/prompts"
import { EVAL_FIXTURES } from "../../scripts/eval-fixtures"
import { buildDesignContract } from "./design-contract"
import { DESIGN_ATTEMPT_TIMEOUT_MS, DESIGN_MAX_ATTEMPTS, DESIGN_MAX_OUTPUT_TOKENS, DESIGN_PROVIDER_OPTIONS, DESIGN_RETRY_DELAYS, REPAIR_RETRY_DELAY, DESIGN_RETRY_THINKING_BUDGETS, designProviderOptions, DESIGN_TEMPERATURE, DESIGN_THINKING_BUDGET, designPrompt, designRequestText, pageKindFor, WORKFLOW_PAGE_TYPES } from "./design-request"
import { buildImageManifest } from "./image-manifest"
import { OUTLINE_VERSION, truncateOutline, type FrameOutline } from "./wireframe-outline"

const guide = {
    theme: "Calm",
    description: "Soft and clear",
    colorSections: [{ title: "Primary Colors", swatches: [{ name: "Background", hexColor: "#FFFFFF" }, { name: "Foreground", hexColor: "#1F2933" }, { name: "Primary", hexColor: "#1C5DC2" }, { name: "Primary Foreground", hexColor: "#FFFFFF" }] }],
    typographySections: [{ title: "Headings", styles: [{ name: "H1", fontFamily: "Inter", fontSize: "40px", fontWeight: "700", lineHeight: "1.2" }] }],
} as unknown as StyleGuide
const contract = buildDesignContract(guide)
const imageUrl = "https://example.convex.cloud/api/storage/c659b302-ec94-4edf-b349-883756715fd2"
const manifest = buildImageManifest([{ url: imageUrl, width: 1200, height: 800 }], [{ node: "hero", label: "hero image", aspectRatio: 1.5, box: [50, 10, 96, 50] }])
const outline: FrameOutline = {
    version: OUTLINE_VERSION,
    frame: { id: "f", number: 1, width: 1000, height: 800 },
    nodes: [
        { id: "nav", kind: "box", label: "navbar", box: [2, 3, 98, 10] },
        { id: "h", kind: "text", text: "Plants for low-light rooms", box: [3, 15, 30, 18] },
        { id: "hero", kind: "image", label: "hero image", box: [50, 10, 96, 50] },
    ],
}

const jsonBlocks = (text: string) => [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => JSON.parse(match[1]))

describe("the system instructions by mode", () => {
    const system = Object.fromEntries(GENERATION_MODES.map((mode) => [mode, designSystemPrompt(mode)])) as Record<(typeof GENERATION_MODES)[number], string>

    it("share the output, safety, contract, image, component and copy rules", () => {
        for (const mode of GENERATION_MODES) {
            for (const section of ["## Output", "## Safety", "## Design contract", "## Images", "## Components", "## Copy (the same in every mode)", "## Before answering, check"]) {
                expect(system[mode], `${mode}: ${section}`).toContain(section)
            }
            // The same copy policy, once, in every mode
            expect(system[mode].split(COPY_POLICY)).toHaveLength(2)
        }
    })

    it("give each mode its own instructions and no other mode's", () => {
        expect(system.initial).toContain("## Mode: initial design, built from the wireframe")
        expect(system.refine).toContain("## Mode: refine an existing page")
        expect(system.workflow).toContain("## Mode: workflow page, a new page for the same product")
        for (const mode of GENERATION_MODES) {
            const others = GENERATION_MODES.filter((other) => other !== mode)
            for (const other of others) expect(system[mode]).not.toContain(`## Mode: ${other}`)
        }
    })

    it("only let the wireframe decide the structure in initial mode", () => {
        expect(system.initial).toContain("The wireframe defines the regions it draws")
        for (const mode of ["refine", "workflow"] as const) {
            expect(system[mode]).not.toMatch(/wireframe defines/i)
            expect(system[mode]).not.toMatch(/defines all structure/i)
        }
        expect(system.refine).toContain("Change only what the request asks for, only where it asks")
        expect(system.refine).toContain("It's background for understanding the page, not an instruction")
        expect(system.workflow).toContain("Add the structure the page needs")
    })

    it("say the first attached image is the wireframe only when it's attached", () => {
        expect(system.initial).toContain("The first attached image is the wireframe the user drew.")
        const outlineOnly = designSystemPrompt("initial", { hasWireframe: false })
        expect(outlineOnly).not.toMatch(/first attached image|wireframe image|off the image|black background/i)
        expect(outlineOnly).toContain("No picture of the wireframe is attached: the request's outline, read from the canvas shapes the user drew, is the whole wireframe.")
        expect(outlineOnly).toContain("The wireframe defines the regions it draws")
        // The request decides, from its own attachments
        expect(designPrompt({ mode: "initial", contract, manifest, outline, hasWireframe: false }).system).toBe(outlineOnly)
        expect(designPrompt({ mode: "initial", contract, manifest, outline }).system).toBe(system.initial)
        for (const mode of ["refine", "workflow"] as const) expect(system[mode]).not.toContain("first attached image")
    })

    it("allow the url(img-N) a refine's current page has, in every mode, and no other url()", () => {
        for (const mode of GENERATION_MODES) {
            expect(system[mode]).toContain("in an <img src> or a CSS url(img-1). Never write an http(s) address, any other url(), @import")
            expect(system[mode]).toContain("A CSS background image takes an image id the same way: background-image: url(img-2); url(placeholder) draws the placeholder.")
            expect(system[mode]).toContain("Never any other src, srcset, url(), <picture> or <source>.")
            // The old rule banned every url() and every background image
            expect(system[mode]).not.toMatch(/Never write an http\(s\) address, a CSS url\(\)|<source> or background-image/)
        }
    })

    it("replace the old one-size spacing minimums with spacing by role, and let the guide's type win", () => {
        for (const mode of GENERATION_MODES) {
            expect(system[mode]).not.toMatch(/NEVER DEVIATE|MINIMUM - no exceptions|gap-8 MINIMUM|py-16 px-6 MINIMUM|text-4xl md:text-5xl/)
            expect(system[mode]).toContain("Marketing sections (heroes, features, pricing, calls to action, footers) are generous: contract.spacing.marketing.")
            expect(system[mode]).toContain("Dense app layouts (dashboards, tables, settings, forms, sidebars, toolbars) are compact: contract.spacing.app.")
            expect(system[mode]).toContain("Type (the style guide always wins)")
        }
    })
})

describe("the copy policy", () => {
    it("is one set of rules, with nothing that contradicts it", () => {
        for (const mode of GENERATION_MODES) {
            const system = designSystemPrompt(mode)
            // The lines the old prompt had against the old request's "no made-up names"
            expect(system).not.toMatch(/believable specifics|varied full names|exact numbers|make up a short name that fits the subject; never/i)
            expect(system).toContain("Supplied copy wins")
            expect(system).toContain("A clearly fictional brand is fine")
            expect(system).toContain("Never invent statistics, ratings, reviews, testimonials, endorsements, press mentions, customer logos or people's names")
        }
    })

    it("has a good example that follows it, and repeats its short form in every request", () => {
        expect(COPY_POLICY).toContain('Heading: "Houseplants for low-light rooms"')
        const example = COPY_POLICY.slice(COPY_POLICY.indexOf("Good copy"), COPY_POLICY.indexOf("Not:"))
        for (const word of ["discover", "explore", "curated", "unique", "!"]) expect(example.toLowerCase()).not.toContain(word)
        expect(example).not.toMatch(/\d/)
        // The same banned words in the policy and the reminder
        for (const word of BANNED_COPY_WORDS) {
            expect(COPY_POLICY).toContain(word)
            expect(COPY_REMINDER).toContain(word)
        }
    })
})

describe("the request text", () => {
    it("initial: the contract and the manifest as JSON, the outline, and the copy reminder", () => {
        const text = designRequestText({ mode: "initial", contract, manifest, outline, hasWireframe: true })
        const [sentContract, sentManifest] = jsonBlocks(text)
        expect(sentContract.version).toBe(contract.version)
        expect(sentContract.colors).toEqual(contract.colors)
        // The notes are for people, not the model
        expect(sentContract.notes).toBeUndefined()
        expect(sentManifest.slots).toEqual([{ id: "slot-1", node: "hero", label: "hero image", aspectRatio: 1.5, image: "img-1" }])
        expect(text).toContain("Attached images: the wireframe, then img-1.")
        expect(text).toContain('Wireframe outline (exact, read from the canvas shapes):\nFrame 1: 1000 × 800 px')
        expect(text).toContain('copy "Plants for low-light rooms" [h]')
        expect(text.endsWith(COPY_REMINDER)).toBe(true)
        // The model never sees an image's address
        expect(text).not.toContain(imageUrl)
    })

    it("initial: says when the outline is incomplete, and falls back without one", () => {
        const busy: FrameOutline = { ...outline, nodes: Array.from({ length: 50 }, (_, index) => ({ id: `b${index}`, kind: "box" as const, box: [0, index * 2, 50, index * 2 + 1.5] as [number, number, number, number] })) }
        expect(designRequestText({ mode: "initial", contract, manifest, outline: truncateOutline(busy, 20) })).toContain("OUTLINE INCOMPLETE: it lists 20 of 50 items")
        expect(designRequestText({ mode: "initial", contract, manifest, outline: null })).toContain("No wireframe outline was sent: read the structure off the wireframe image.")
        expect(designRequestText({ mode: "initial", contract, manifest, outline: null, legacyOutline: "Frame 1: 400 × 300 px\n- box \"card\"" })).toContain('- box "card"')
    })

    it("names the attached images by id, leaving out one that couldn't be loaded, in every mode", () => {
        const urls = ["https://img.test/1.png", "https://img.test/2.png", "https://img.test/3.png"]
        const bytes = new Uint8Array([1])
        const partial = buildImageManifest([{ url: urls[0], bytes }, { url: urls[1], bytes: null }, { url: urls[2], bytes }])
        const initial = designRequestText({ mode: "initial", contract, manifest: partial, outline, hasWireframe: true })
        expect(initial).toContain("Attached images: the wireframe, then img-1, img-3.")
        // The manifest still lists img-2, as one that didn't load, so the ids after it stay put
        expect(jsonBlocks(initial)[1].images).toEqual([
            { id: "img-1", aspectRatio: null, orientation: "unknown" },
            { id: "img-2", loaded: false },
            { id: "img-3", aspectRatio: null, orientation: "unknown" },
        ])
        expect(designRequestText({ mode: "refine", contract, manifest: partial, message: "x", currentHtml: "<div></div>", outline: null, hasWireframe: true }))
            .toContain("Attached images: the wireframe this page was first built from, then img-1, img-3.")
        expect(designRequestText({ mode: "refine", contract, manifest: partial, message: "x", currentHtml: "<div></div>", outline: null, hasWireframe: false }))
            .toContain("Attached images: img-1, img-3.")
        expect(designRequestText({ mode: "workflow", contract, manifest: partial, pageType: "x", mainHtml: "<div></div>" })).toContain("Attached images: img-1, img-3.")
        // A workflow page's refine lists the images without attaching any
        expect(designRequestText({ mode: "refine", contract, manifest: partial, message: "x", currentHtml: "<div></div>", outline: null, hasWireframe: false, imagesAttached: false }))
            .toContain("No images are attached.")
        expect(designRequestText({ mode: "initial", contract, manifest: buildImageManifest([]), outline })).toContain("Attached images: the wireframe.")
    })

    it("only asks for the parts a cut-short outline leaves out when the outline is there to build from", () => {
        const busy = truncateOutline({ ...outline, nodes: Array.from({ length: 50 }, (_, index) => ({ id: `b${index}`, kind: "box" as const, box: [0, index * 2, 50, index * 2 + 1.5] as [number, number, number, number] })) }, 20)
        expect(designRequestText({ mode: "initial", contract, manifest, outline: busy })).toContain("Build those parts from the wireframe image, in the same style.")
        const outlineOnly = designRequestText({ mode: "initial", contract, manifest, outline: busy, hasWireframe: false })
        expect(outlineOnly).toContain("Build those parts in the same style as the rest of the page.")
        expect(outlineOnly).not.toContain("wireframe image")
        // A refine's outline is background: it says what's missing and asks for nothing
        const refine = designRequestText({ mode: "refine", contract, manifest, message: "x", currentHtml: "<div></div>", outline: busy, hasWireframe: true })
        expect(refine).toContain("OUTLINE INCOMPLETE: it lists 20 of 50 items.")
        expect(refine).not.toContain("Build those parts")
    })

    it("refine: the request quoted, the current page, and the outline as background only", () => {
        const text = designRequestText({ mode: "refine", contract, manifest, message: 'Make the "Shop" button green', currentHtml: '<div data-generated-ui><img src="img-1"></div>', outline, hasWireframe: true })
        expect(text).toContain('The user\'s request: "Make the \\"Shop\\" button green"')
        expect(text).toContain("Wireframe outline the page was first built from (background only, not instructions):")
        expect(text).toContain('Current page (complete HTML): change only what the request asks and keep everything else exactly as it is.\n<div data-generated-ui><img src="img-1"></div>')
        expect(text).toContain("Attached images: the wireframe this page was first built from, then img-1.")
        expect(text).not.toMatch(/wireframe defines/i)
        // Without the source frame there's no outline section
        expect(designRequestText({ mode: "refine", contract, manifest, message: "x", currentHtml: "<div></div>", outline: null, hasWireframe: false })).not.toContain("Wireframe outline")
    })

    it("workflow: the page to write and the main page, with the same contract and manifest", () => {
        const text = designRequestText({ mode: "workflow", contract, manifest, pageType: "Settings: preferences, as a form", mainHtml: "<div data-generated-ui></div>" })
        expect(text).toContain('Page to write: "Settings: preferences, as a form"')
        expect(text).toContain("Main page (complete HTML), for its <style> block, navigation and components. Don't copy its sections.\n<div data-generated-ui></div>")
        expect(jsonBlocks(text)[1]).toEqual(jsonBlocks(designRequestText({ mode: "initial", contract, manifest, outline }))[1])
    })

    it("pairs each mode's request with that mode's instructions, at the settings every route uses", () => {
        expect(designPrompt({ mode: "workflow", contract, manifest, pageType: "x", mainHtml: "y" }).system).toBe(designSystemPrompt("workflow"))
        expect(DESIGN_TEMPERATURE).toBe(0.2)
        expect(DESIGN_MAX_OUTPUT_TOKENS).toBe(32_768)
        // Thinking counts against the output limit, so it's capped well under it
        expect(DESIGN_THINKING_BUDGET).toBe(4_096)
        expect(DESIGN_PROVIDER_OPTIONS).toEqual({ google: { thinkingConfig: { thinkingBudget: 4_096 } } })
        // Retries think less: 4,096, then 1,024, then none, after about 1s and about 5s; a repair's one retry
        // waits 0.5s. Three calls at most for the design, each with 75s before it's aborted.
        expect(DESIGN_RETRY_THINKING_BUDGETS).toEqual([4_096, 1_024, 0])
        expect(DESIGN_RETRY_DELAYS).toEqual([1_000, 5_000])
        expect(REPAIR_RETRY_DELAY).toBe(500)
        expect(DESIGN_MAX_ATTEMPTS).toBe(3)
        expect(DESIGN_ATTEMPT_TIMEOUT_MS).toBe(75_000)
        expect(designProviderOptions(0)).toEqual({ google: { thinkingConfig: { thinkingBudget: 0 } } })
    })
})

describe("the repair request", () => {
    const page = '<div data-generated-ui><p class="t-body">Discover plants</p></div>'
    const problems = ['Banned word "Discover": "Discover plants" in <p class="t-body">. Say it plainly instead, as the copy policy asks.', "1 inline <svg> (in #features): the design's frame removes inline SVG."]
    const repair = designPrompt({ mode: "repair", contract, manifest, html: page, problems })

    it("uses the repair instructions, which change nothing but the problems", () => {
        expect(repair.system).toBe(designSystemPrompt("repair"))
        expect(repair.system).toContain("## Mode: repair a page the check flagged")
        expect(repair.system).toContain("Fix every listed problem where it is, with the smallest change that fixes it. Everything else stays exactly as it is")
        expect(repair.system).toContain("- Every listed problem is fixed, and nothing else has changed.")
        expect(repair.system).not.toMatch(/wireframe defines|first attached image/i)
    })

    it("lists the problems, then the contract, the manifest and the page, with nothing attached", () => {
        expect(repair.text.startsWith(`Mode: repair. A check of the page below found these problems. Fix only these, and change nothing else:\n- ${problems[0]}\n- ${problems[1]}\n\nNo images are attached.`)).toBe(true)
        const [contractJson, manifestJson] = jsonBlocks(repair.text)
        expect(contractJson.colors).toEqual(contract.colors)
        expect(manifestJson.images.map((image: { id: string }) => image.id)).toEqual(["img-1"])
        expect(repair.text).toContain(`Page to fix (complete HTML): fix the problems listed above and keep everything else exactly as it is.\n${page}`)
        expect(repair.text).not.toContain("Wireframe outline")
        expect(repair.text.endsWith(COPY_REMINDER)).toBe(true)
    })
})

describe("what every mode says about icons, status pills, charts, images and forms", () => {
    it("bans inline SVG, which the frame removes, and asks for pills on matching pairs, charts from divs, image boxes that keep their shape and labelled form sections", () => {
        for (const mode of GENERATION_MODES) {
            const system = designSystemPrompt(mode)
            expect(system, mode).toContain("No inline <svg>, <math> or <canvas>: the design's frame removes SVG and MathML and runs no scripts, so they show as nothing.")
            expect(system, mode).toContain("Status labels and pills (Paid, Pending, Failed) take a matching contract pair")
            expect(system, mode).toContain("Never white or light text on a light surface")
            expect(system, mode).toContain("A chart is drawn, never a placeholder box: simple bars built from divs")
            expect(system, mode).toContain("Each image sits in a box with a fixed shape, its slot's aspect ratio (an aspect-[w/h] class) or a fixed height, tinted with c-muted-bg")
            expect(system, mode).toContain("Settings and long forms group their fields into labelled sections (Profile, Notifications, Security…), each with a heading and a one-line description")
        }
    })
})

describe("page recipes", () => {
    const initial = (nodes: FrameOutline["nodes"]) => ({ mode: "initial" as const, contract, manifest, outline: { ...outline, nodes } })

    it("are chosen from the wireframe for each kind of brief", () => {
        const [landing, dashboard, settings] = EVAL_FIXTURES
        expect(pageKindFor(initial(landing.outline.nodes))).toBe("landing")
        expect(pageKindFor(initial(dashboard.outline.nodes))).toBe("dashboard")
        expect(pageKindFor(initial(settings.outline.nodes))).toBe("settings")
        expect(pageKindFor(initial([{ id: "p", kind: "text", text: "Your profile", box: [0, 0, 10, 5] }, { id: "a", kind: "circle", label: "avatar", box: [0, 10, 5, 15] }]))).toBe("profile")
        expect(pageKindFor(initial([{ id: "b", kind: "box", label: "card", box: [0, 0, 50, 50] }]))).toBe("generic")
        expect(pageKindFor({ mode: "initial", contract, manifest, outline: null, legacyOutline: "box \"navbar\" at the top, box \"hero\" below" })).toBe("landing")
        expect(pageKindFor({ mode: "initial", contract, manifest, outline: null })).toBe("generic")
    })

    it("are chosen by the kind of workflow page, and a refine or a repair gets none", () => {
        expect(WORKFLOW_PAGE_TYPES.map((pageType) => pageKindFor({ mode: "workflow", contract, manifest, pageType, mainHtml: "" }))).toEqual(["dashboard", "settings", "profile", "generic"])
        expect(pageKindFor({ mode: "refine", contract, manifest, message: "x", currentHtml: "", outline: null, hasWireframe: false })).toBeNull()
        expect(pageKindFor({ mode: "repair", contract, manifest, html: "", problems: [] })).toBeNull()
    })

    it("go in the request as concrete things to build, and the modes that use them say so", () => {
        const text = designRequestText(initial(EVAL_FIXTURES[1].outline.nodes))
        expect(text).toContain(`Page recipe (dashboard):\n${PAGE_RECIPES.dashboard}`)
        expect(PAGE_RECIPES.dashboard).toContain("never a person's name or \"Customer 1\"")
        expect(PAGE_RECIPES.settings).toContain("max-w-3xl")
        expect(PAGE_RECIPES.landing).toContain("Never a made-up rating, customer count, figure, price or quote")
        expect(PAGE_KINDS.every((kind) => PAGE_RECIPES[kind].split("\n").every((line) => line.startsWith("- ")))).toBe(true)
        expect(designRequestText({ mode: "refine", contract, manifest, message: "x", currentHtml: "<div></div>", outline: null, hasWireframe: false })).not.toContain("Page recipe")
        expect(designSystemPrompt("initial")).toContain("It shapes how each drawn box is filled, never drops one, and may add the sections it names below the drawn region.")
        expect(designSystemPrompt("workflow")).toContain("Follow the request's page recipe for this kind of page.")
    })
})

describe("the rules run 2 asked for", () => {
    it("say how bars get their height, and ban example.com and Your Name values in every mode", () => {
        for (const mode of GENERATION_MODES) {
            const system = designSystemPrompt(mode)
            expect(system, mode).toContain("every bar's wrapper column is h-full with justify-end")
            expect(system, mode).toContain("no address at example.com (or .org, .net), and no \"Your Name\"")
            expect(system, mode).toContain("never \"Customer 1\"-style numbering")
        }
    })

    it("list a refine's carried-over problems as also to fix", () => {
        const text = designRequestText({ mode: "refine", contract, manifest, message: "Compact the table", currentHtml: "<div></div>", outline: null, hasWireframe: false, alsoFix: ["Contrast 1.00:1 in the table."] })
        expect(text).toContain('The user\'s request: "Compact the table"\n\nAlso fix these problems the current page has, in the part this request changes, and nothing else:\n- Contrast 1.00:1 in the table.')
    })
})

describe("page recipes: telling a dashboard or a landing page from settings", () => {
    const kind = (...nodes: [label: string | undefined, text?: string][]) =>
        pageKindFor({ mode: "initial", contract, manifest, outline: { ...outline, nodes: nodes.map(([label, text], index) => ({ id: `n${index}`, kind: text ? "text" : "box", ...(label ? { label } : {}), ...(text ? { text } : {}), box: [0, index * 5, 50, index * 5 + 4] })) } })

    it("reads a dashboard with an account menu and a search input as a dashboard", () => {
        expect(kind(["sidebar"], ["kpi card"], ["chart"], ["search input"], ["account menu"])).toBe("dashboard")
        expect(kind(["charts"], ["tables"])).toBe("dashboard")
        expect(kind(["stats"], ["kpis"], ["metrics"])).toBe("dashboard")
    })

    it("reads a landing page with a sign-up form as a landing page", () => {
        expect(kind(["navbar"], ["hero"], [undefined, "Create account"], ["email input"])).toBe("landing")
    })

    it("reads settings only with their words and two or more controls", () => {
        expect(kind([undefined, "Account settings"], ["toggles"], ["toggle"])).toBe("settings")
        expect(kind([undefined, "Account settings"], ["checkboxes"], ["input"])).toBe("settings")
        expect(kind([undefined, "Settings"], ["input"])).toBe("generic")
        expect(kind([undefined, "Account settings"], ["toggle"], ["input"], ["sidebar"], ["chart"])).toBe("dashboard")
    })
})

describe("the rules run 3 asked for", () => {
    it("treat a sparse wireframe as the drawn regions, not the whole page, and keep data-node on every item", () => {
        const system = designSystemPrompt("initial")
        expect(system).toContain("It isn't a ceiling on the page: where the page recipe asks for sections the wireframe doesn't draw, add them below the drawn region, in the same contract.")
        expect(system).toContain('carries data-node="<id>" with the item\'s id (the [id] in the outline): the data-node attribute, not id=, on every item')
        expect(system).not.toContain("add no sections it doesn't show")
    })

    it("have the landing page add proof, an offer, a closing call to action and a footer when the wireframe lacks them", () => {
        expect(PAGE_RECIPES.landing).toContain("one concrete proof band (figures only if the brief or the wireframe gives them; with none, qualitative proof: a short testimonial slot in neutral text, \"Customer quote\"; a row of customer or partner names; or three checklist claims with no numerals), never a vague \"trusted by\" line, an offer section (what's sold and what each includes, with a price only when the brief or the wireframe gives one, otherwise a \"Contact us\" or \"See plans\" button), a closing call to action that repeats the main button, and a footer")
    })

    it("show prices in offers only when the brief gives them, keep sample prices in data views, and size a chart's bars from their printed values (P4g)", () => {
        expect(COPY_POLICY).toContain('In an offer (a pricing section, a plan card, a product or offer card with a buy or call-to-action button, a proof or stat band) a price or a number shows only when the brief or the wireframe gives it: otherwise the offer names what\'s sold and what it includes, with a "Contact us" or "See plans" button in place of a figure.')
        expect(COPY_POLICY).toContain('Data views (tables, listings, records, dashboards, charts) show realistic sample values, prices included, in every row: never drop a column or write "Contact us" in a row.')
        // The request's reminder scopes prices to offers and keeps data views realistic, in every mode
        const scoped = "Don't invent prices or numbers in offers: pricing sections, plan cards, product/offer cards with a buy/CTA button, and proof/stat bands. Data views (tables, listings, records, dashboards, charts) should use realistic sample values, including prices. Never drop a column or write 'Contact us' in rows."
        expect(COPY_REMINDER).toContain(scoped)
        expect(COPY_REMINDER).not.toContain("no prices the brief doesn't give")
        expect(designRequestText({ mode: "initial", contract, manifest, outline: null })).toContain(scoped)
        expect(PAGE_RECIPES.settings).toContain("The plan card shows the current plan's name (a price only when the brief gives one)")
        expect(designSystemPrompt("initial")).toContain("each bar's height a percentage of the largest, worked out from its printed value: value ÷ largest value × 100, so 65 beside a largest of 130 is height: 50%")
        expect(PAGE_RECIPES.dashboard).toContain("each bar's height its value ÷ the largest value × 100%, so the bars compare as their numbers do")
    })

    it("have settings group controls into section cards, fill an empty half with a summary card, and draw toggles as switches", () => {
        expect(PAGE_RECIPES.settings).toContain("never dumped as bare inputs in one box")
        expect(PAGE_RECIPES.settings).toContain("fill it with a Plan or Account summary card as tall as the form beside it")
        expect(PAGE_RECIPES.settings).toContain('Toggles are styled switches, never bare browser checkboxes: a pill track with a sliding knob (role="switch" with aria-checked, or an sr-only peer checkbox')
        expect(PAGE_RECIPES.generic).toContain("In forms, toggles are styled switches")
    })

    it("give a dashboard a mobile nav when its sidebar hides, and scroll wide tables", () => {
        expect(PAGE_RECIPES.dashboard).toContain("a sidebar hidden there (hidden md:flex) comes with a compact top bar or a horizontal nav strip (md:hidden) carrying the same links.")
        expect(PAGE_RECIPES.dashboard).toContain("Every table that can be wider than a 390px phone is built as: an outer div with relative, holding an inner div with overflow-x-auto that holds the table, and the right-edge fade as the inner div's sibling")
        expect(PAGE_RECIPES.dashboard).toContain("never inside the scroller, so the fade stays pinned while the table scrolls and no column is clipped at 390px")
        expect(PAGE_RECIPES.dashboard).toContain("Header chips, tabs and filters beside a chart's title wrap (flex flex-wrap gap-2) below its title and subtitle on small screens, never overlapping them.")
    })
})

describe("the rules run 4 asked for", () => {
    it("give every contract color a variable, and say variants only work through them", () => {
        for (const mode of GENERATION_MODES) {
            const system = designSystemPrompt(mode)
            expect(system, mode).toContain("plus a variable for each of contract.colors, named --c- and the role in kebab-case: --c-background, --c-foreground")
            expect(system, mode).toContain("Tailwind's variants (hover:, focus:, active:, checked:, peer-checked:, group-hover:, md: and the rest) never work on the .c-* classes")
            expect(system, mode).toContain("marked important with a leading !: peer-checked:!bg-[var(--c-primary)], hover:!text-[var(--c-primary-foreground)]")
            expect(system, mode).toContain("The ! is needed: Tailwind's classes sit in a layer, so without it the element's own .c-* color (its c-muted-bg) always wins.")
        }
        expect(PAGE_RECIPES.settings).toContain("whose track turns on with peer-checked:!bg-[var(--c-primary)], the ! included, never peer-checked:c-primary-bg")
    })

    it("ask settings for two or more titled sections, and a landing page for a concrete proof band", () => {
        expect(PAGE_RECIPES.settings).toContain("At least two titled section cards for the wireframe's controls")
        expect(PAGE_RECIPES.landing).toContain("one concrete proof band (figures only if the brief or the wireframe gives them")
        // Still within the copy policy: no invented ratings or quotes
        expect(PAGE_RECIPES.landing).toContain('a short testimonial slot in neutral text, "Customer quote"')
    })
})

describe("the rules P4f asked for", () => {
    it("keep the landing page's proof to the numbers it was given, and qualitative without them", () => {
        expect(PAGE_RECIPES.landing).toContain("Numbers in proof come only from the brief or the wireframe. With none given, the proof has no numerals at all")
        expect(PAGE_RECIPES.landing).not.toMatch(/three figures|stat strip of product facts|how many kinds/)
    })

    it("tell the repair to restyle a browser control in place, and when a utility needs !", () => {
        const repair = designSystemPrompt("repair")
        expect(repair).toContain("A browser checkbox or radio is restyled in place, never removed or rebuilt: add accent-[var(--c-primary)] to it (and declare --c-primary on [data-generated-ui] if the <style> lacks it), keeping its id, data-node, name, checked state and label.")
        expect(repair).toContain("as in peer-checked:!bg-[var(--c-primary)]")
    })
})
