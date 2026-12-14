import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { compile } from "tailwindcss"
import { afterAll, describe, expect, it } from "vitest"
import { DESIGN_TAILWIND_INPUT } from "./design-css"
import { DESIGN_SANITIZE_CONFIG } from "./design-sanitize"
import { RUN4_SETTINGS_INITIAL } from "./design-validator.fixtures"

// Renders a design the way its frame does, in a real browser: Tailwind 4 compiles the design's classes
// with the frame's own input and stylesheets (src/lib/design-css.ts, src/app/design-tailwind.json),
// DOMPurify cleans the design with the frame's settings (src/lib/design-sanitize.ts), and headless
// Chrome reports what each switch's track is painted. A validator-clean page isn't proof that it
// paints: run 4's switches, and the first fix for them, passed the checks and still showed pale.

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..")

const chrome = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
].find((candidate): candidate is string => Boolean(candidate && existsSync(candidate)))

const stylesheets: Record<string, string> = {
    "tailwindcss/theme.css": readFileSync(require.resolve("tailwindcss/theme.css"), "utf8"),
    "tailwindcss/utilities.css": readFileSync(require.resolve("tailwindcss/utilities.css"), "utf8"),
    "tw-animate-css": readFileSync(path.join(root, "node_modules/tw-animate-css/dist/tw-animate.css"), "utf8"),
    "./tailwind-theme.css": readFileSync(path.join(root, "src/app/tailwind-theme.css"), "utf8"),
}

// The CSS the frame compiles for a design's classes
const designCss = async (html: string) => {
    const compiler = await compile(DESIGN_TAILWIND_INPUT, {
        loadStylesheet: async (id, base) => {
            if (!(id in stylesheets)) throw new Error(`Unknown design stylesheet: ${id}`)
            return { path: id, base, content: stylesheets[id] }
        },
    })
    const classes = [...new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/)).filter(Boolean))]
    return compiler.build(classes)
}

const work = mkdtempSync(path.join(tmpdir(), "linea-frame-"))
afterAll(() => rmSync(work, { recursive: true, force: true }))

type Track = { checked: boolean; track: string; border?: string; width?: string; knob?: string }

// Each checkbox's id, whether it's checked, and the background its <label for> track is painted; with
// `outline`, its track's border color and width and its after: knob's fill too
const renderSwitches = async (html: string, outline = false): Promise<Record<string, Track>> => {
    const css = await designCss(html)
    const purify = readFileSync(require.resolve("dompurify/dist/purify.min.js"), "utf8")
    const config = { ...DESIGN_SANITIZE_CONFIG, ALLOWED_URI_REGEXP: undefined }
    const page = `<!doctype html><html class="dark" style="color-scheme: dark"><head><meta charset="utf-8">
<style id="design-classes">${css}</style><script>${purify}</script></head>
<body style="margin: 0; background: transparent"><pre id="result"></pre><script>
const config = ${JSON.stringify(config)}
config.ALLOWED_URI_REGEXP = new RegExp(${JSON.stringify(DESIGN_SANITIZE_CONFIG.ALLOWED_URI_REGEXP.source)}, "i")
const frame = document.createElement("div")
frame.innerHTML = DOMPurify.sanitize(${JSON.stringify(html)}, config)
document.body.prepend(frame)
const result = {}
for (const input of frame.querySelectorAll('input[type="checkbox"]')) {
    const track = frame.querySelector('label[for="' + input.id + '"]')
    result[input.id] = { checked: input.checked, track: track ? getComputedStyle(track).backgroundColor : null }
    if (${outline} && track) Object.assign(result[input.id], { border: getComputedStyle(track).borderTopColor, width: getComputedStyle(track).borderTopWidth, knob: getComputedStyle(track, "::after").backgroundColor })
}
document.getElementById("result").textContent = JSON.stringify(result)
</script></body></html>`
    const file = path.join(work, `page-${Math.random().toString(36).slice(2)}.html`)
    writeFileSync(file, page)
    const dom = execFileSync(chrome!, ["--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${path.join(work, "profile")}`, "--dump-dom", pathToFileURL(file).href], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "ignore"] })
    const json = /<pre id="result">([\s\S]*?)<\/pre>/.exec(dom)?.[1]
    if (!json) throw new Error("The page reported nothing")
    return JSON.parse(json.replace(/&quot;/g, '"').replace(/&amp;/g, "&"))
}

// A computed color as rgb(): Chrome writes what a color-mix() makes as color(srgb r g b), in fractions
const asRgb = (value: string) => {
    const srgb = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value)
    return srgb ? `rgb(${srgb.slice(1, 4).map((part) => Math.round(Number(part) * 255)).join(", ")})` : value
}

// Run 4's settings, with its contract's colors as variables, the way the prompt now asks
const PRIMARY = "rgb(79, 111, 82)"
const MUTED = "rgb(238, 237, 234)"
const withVariables = (html: string) => html.replace("</style>", "[data-generated-ui] { --c-primary: #4F6F52; --c-muted: #EEEDEA }\n</style>")
const SWITCHES = ["notification-design-ready", "notification-weekly-summary"]

describe.skipIf(!chrome)("switches as the design's frame paints them (headless Chrome, Tailwind 4, DOMPurify)", () => {
    it("run 4 as it came back: peer-checked:c-primary-bg leaves the on switch as pale as the off one", async () => {
        const switches = await renderSwitches(RUN4_SETTINGS_INITIAL)
        expect(SWITCHES.map((id) => switches[id])).toEqual([{ checked: true, track: MUTED }, { checked: false, track: MUTED }])
    }, 90_000)

    it("peer-checked:bg-[var(--c-primary)] without ! still loses to the track's own c-muted-bg", async () => {
        const switches = await renderSwitches(withVariables(RUN4_SETTINGS_INITIAL.replaceAll("peer-checked:c-primary-bg", "peer-checked:bg-[var(--c-primary)]")))
        expect(switches[SWITCHES[0]]).toEqual({ checked: true, track: MUTED })
    }, 90_000)

    it("peer-checked:!bg-[var(--c-primary)], as the prompt now says, paints the on switch primary and leaves the off one muted", async () => {
        const switches = await renderSwitches(withVariables(RUN4_SETTINGS_INITIAL.replaceAll("peer-checked:c-primary-bg", "peer-checked:!bg-[var(--c-primary)]")))
        expect(SWITCHES.map((id) => switches[id])).toEqual([{ checked: true, track: PRIMARY }, { checked: false, track: MUTED }])
    }, 90_000)

    it("so does a rule the page writes itself, unlayered, for the .c-* variant", async () => {
        const html = withVariables(RUN4_SETTINGS_INITIAL).replace("</style>", ".peer:checked ~ .peer-checked\\:c-primary-bg { background-color: var(--c-primary); }\n</style>")
        const switches = await renderSwitches(html)
        expect(SWITCHES.map((id) => switches[id])).toEqual([{ checked: true, track: PRIMARY }, { checked: false, track: MUTED }])
    }, 90_000)

    it("the off track's tint, a color-mix of two contract variables, paints the color the check reads (#D0CFCD), and on stays primary", async () => {
        const tint = "bg-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]"
        const html = withVariables(RUN4_SETTINGS_INITIAL.replaceAll("peer-checked:c-primary-bg", "peer-checked:!bg-[var(--c-primary)]").replaceAll("w-11 h-6 c-muted-bg", `w-11 h-6 ${tint}`))
            .replace("</style>", "[data-generated-ui] { --c-muted-foreground: #6B6A6B; --c-card: #FBFAF7 }\n</style>")
        const switches = await renderSwitches(html)
        expect(SWITCHES.map((id) => ({ ...switches[id], track: asRgb(switches[id].track) }))).toEqual([{ checked: true, track: PRIMARY }, { checked: false, track: "rgb(208, 207, 205)" }])
    }, 90_000)

    it("the outlined off track the check names when no fill fits paints the card's color, its tinted outline over the track's c-border, and a muted knob only when off", async () => {
        const stroke = "!border-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]"
        const html = withVariables(RUN4_SETTINGS_INITIAL.replaceAll("peer-checked:c-primary-bg", "peer-checked:!bg-[var(--c-primary)]").replaceAll("w-11 h-6 c-muted-bg", `w-11 h-6 bg-[var(--c-card)] !border ${stroke}`).replaceAll("after:bg-white", "after:bg-[var(--c-muted-foreground)] peer-checked:after:!bg-white"))
            .replace("</style>", "[data-generated-ui] { --c-muted-foreground: #6B6A6B; --c-card: #FBFAF7 }\n</style>")
        expect(html).toContain("c-border after:border")
        const switches = await renderSwitches(html, true)
        const off = switches[SWITCHES[1]]
        expect(off.checked).toBe(false)
        // The card #FBFAF7, outlined in #D0CFCD (not c-border's #DAD9D7), with a #6B6A6B knob
        expect({ track: asRgb(off.track), border: asRgb(off.border!), knob: asRgb(off.knob!) }).toEqual({ track: "rgb(251, 250, 247)", border: "rgb(208, 207, 205)", knob: "rgb(107, 106, 107)" })
        // On, the track is the primary and the knob keeps its white
        expect(switches[SWITCHES[0]].track).toBe(PRIMARY)
        expect(asRgb(switches[SWITCHES[0]].knob!)).toBe("rgb(255, 255, 255)")
    }, 90_000)

    it("the outline's !border keeps its width beside a border-0 and the page's own border: 0, and the offered !border-[var(--c-border)] wins over a border color already on the track", async () => {
        const stroke = "!border-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]"
        // The first switch outlined, the second given the offered border, each beside what took a plain one away
        const page = (bang: string) => withVariables(RUN4_SETTINGS_INITIAL.replaceAll("peer-checked:c-primary-bg", "peer-checked:!bg-[var(--c-primary)]"))
            .replace("w-11 h-6 c-muted-bg", `w-11 h-6 bg-[var(--c-card)] ${bang}border ${stroke} border-0`)
            .replace("w-11 h-6 c-muted-bg", `w-11 h-6 c-muted-bg border-2 border-transparent ${bang}border ${bang}border-[var(--c-border)]`)
            .replace("</style>", "[data-generated-ui] { --c-muted-foreground: #6B6A6B; --c-card: #FBFAF7; --c-border: #9A9893 }\n[data-generated-ui] label { border: 0 }\n</style>")
        const drawn = async (bang: string) => {
            const switches = await renderSwitches(page(bang), true)
            return SWITCHES.map((id) => ({ width: switches[id].width, border: asRgb(switches[id].border!) }))
        }
        // With the !, as the check writes them: 1px each, the outline's #D0CFCD and the border's #9A9893
        expect(await drawn("!")).toEqual([{ width: "1px", border: "rgb(208, 207, 205)" }, { width: "1px", border: "rgb(154, 152, 147)" }])
        // Without it, neither is drawn at all
        expect((await drawn("")).map(({ width }) => width)).toEqual(["0px", "0px"])
    }, 90_000)

    it("past a border-none or border-hidden, the outline and the offered border draw only with !border-solid, since those set the --tw-border-style an !border draws with", async () => {
        const stroke = "!border-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]"
        const page = (solid: string) => withVariables(RUN4_SETTINGS_INITIAL.replaceAll("peer-checked:c-primary-bg", "peer-checked:!bg-[var(--c-primary)]"))
            .replace("w-11 h-6 c-muted-bg", `w-11 h-6 bg-[var(--c-card)] border-none !border${solid} ${stroke}`)
            .replace("w-11 h-6 c-muted-bg", `w-11 h-6 c-muted-bg border-hidden !border${solid} !border-[var(--c-border)]`)
            .replace("</style>", "[data-generated-ui] { --c-muted-foreground: #6B6A6B; --c-card: #FBFAF7; --c-border: #9A9893 }\n</style>")
        const drawn = async (solid: string) => {
            const switches = await renderSwitches(page(solid), true)
            return SWITCHES.map((id) => ({ width: switches[id].width, border: asRgb(switches[id].border!) }))
        }
        // With it, as the check writes them past a border-none: 1px each, the outline's #D0CFCD and the border's #9A9893
        expect(await drawn(" !border-solid")).toEqual([{ width: "1px", border: "rgb(208, 207, 205)" }, { width: "1px", border: "rgb(154, 152, 147)" }])
        // Without it, neither is drawn at all
        expect((await drawn("")).map(({ width }) => width)).toEqual(["0px", "0px"])
    }, 90_000)

    it("but the ! fix without the variable declared paints nothing either", async () => {
        const switches = await renderSwitches(RUN4_SETTINGS_INITIAL.replaceAll("peer-checked:c-primary-bg", "peer-checked:!bg-[var(--c-primary)]"))
        expect(switches[SWITCHES[0]].track).not.toBe(PRIMARY)
    }, 90_000)
})

it.runIf(!chrome)("needs Chrome to render designs (set CHROME_PATH)", () => {
    console.warn("[design-frame.render.test] Skipped: no Chrome found. Set CHROME_PATH to run the render checks.")
})
