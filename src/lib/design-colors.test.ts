import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { describe, expect, it } from "vitest"
import { FRAME_BACKDROP, FRAME_TEXT, LINEA_THEME_COLORS, TAILWIND_PALETTE, TAILWIND_SHADES, colorsIn, oklchToRgb, over, parseColor, rgbToOklch, tailwindColor, toHex } from "./design-colors"

const hex = (value: string) => {
    const color = parseColor(value)
    return color && toHex(color)
}

describe("the palettes a design's frame uses", () => {
    it("are Tailwind's own, as the installed theme.css writes them", () => {
        const theme = readFileSync(createRequire(import.meta.url).resolve("tailwindcss/theme.css"), "utf8")
        const written = new Map([...theme.matchAll(/--color-([a-z]+-\d+):\s*oklch\(([^)]*)\);/g)].map((match) => [match[1], match[2]]))
        const ours = Object.entries(TAILWIND_PALETTE).flatMap(([name, shades]) => shades.map((value, index) => [`${name}-${TAILWIND_SHADES[index]}`, value] as const))
        expect(ours).toHaveLength(written.size)
        for (const [name, value] of ours) expect(value, name).toBe(written.get(name))
    })

    it("are Linea's dark theme colors, as globals.css writes them", () => {
        const globals = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8")
        const dark = /\.dark\s*\{([^}]*)\}/.exec(globals)![1]
        const written = Object.fromEntries([...dark.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()]))
        expect(LINEA_THEME_COLORS).toEqual(written)
    })

    it("show a design with no colors of its own in the app's text on the canvas", () => {
        expect(toHex(FRAME_TEXT)).toBe("#FAFAFA")
        // The canvas (#0A0A0A) under the design shape's 5% white
        expect(toHex(FRAME_BACKDROP)).toBe("#161616")
    })
})

describe("parseColor", () => {
    it("reads hex, rgb(), hsl(), oklch() and names", () => {
        expect(hex("#fff")).toBe("#FFFFFF")
        expect(hex("#0f766e")).toBe("#0F766E")
        expect(parseColor("#0f766e80")!.a).toBeCloseTo(0.5, 2)
        expect(hex("rgb(15, 118, 110)")).toBe("#0F766E")
        expect(parseColor("rgb(15 118 110 / 50%)")).toEqual({ r: 15, g: 118, b: 110, a: 0.5 })
        expect(parseColor("rgba(0,0,0,.1)")).toEqual({ r: 0, g: 0, b: 0, a: 0.1 })
        expect(hex("hsl(210 40% 98%)")).toBe("#F8FAFC")
        expect(hex("hsl(0, 100%, 50%)")).toBe("#FF0000")
        expect(hex("oklch(0.985 0 0)")).toBe("#FAFAFA")
        expect(hex("White")).toBe("#FFFFFF")
        expect(hex("rebeccapurple")).toBe("#663399")
        expect(parseColor("transparent")!.a).toBe(0)
    })

    it("returns null for what it can't know", () => {
        for (const value of ["currentColor", "var(--brand)", "color-mix(in oklab, red, blue)", "inherit", "#12345", "nonsense"]) expect(parseColor(value), value).toBeNull()
    })

    it("mixes two colors in srgb as a browser does, for an off switch track's tint", () => {
        expect(hex("color-mix(in srgb, #6B6A6B 30%, #FBFAF7)")).toBe("#D0CFCD")
        expect(hex("color-mix(in srgb,#6b6a6b 30%,#fbfaf7)")).toBe("#D0CFCD")
        // A share left out is what the other leaves; both left out, half each
        expect(hex("color-mix(in srgb, #000000, #FFFFFF 25%)")).toBe("#404040")
        expect(hex("color-mix(in srgb, black, white)")).toBe("#808080")
        expect(hex("color-mix(in srgb, rgb(0 0 0) 40%, #FFFFFF)")).toBe("#999999")
        // Shares under 100% in all are taken off the alpha
        expect(parseColor("color-mix(in srgb, #FF0000 40%, #0000FF 40%)")).toEqual({ r: 128, g: 0, b: 128, a: 0.8 })
        // A see-through color counts for less of the mix
        expect(parseColor("color-mix(in srgb, transparent, #FFFFFF)")).toEqual({ r: 255, g: 255, b: 255, a: 0.5 })
        // A percentage inside a color is the color's own, not its share: the same #6B6A6B, written three ways
        for (const muted of ["#6B6A6B", "hsl(300 0.5% 41.8%)", "rgb(42% 41.6% 42%)"]) {
            expect(hex(`color-mix(in srgb, ${muted} 30%, #FBFAF7)`), muted).toBe("#D0CFCD")
            expect(hex(`color-mix(in srgb, 30% ${muted}, #FBFAF7)`), muted).toBe("#D0CFCD")
        }
        expect(hex("color-mix(in srgb, #6B6A6B, rgb(98.43% 98.04% 96.86%) 70%)")).toBe("#D0CFCD")
        // Not srgb, not two colors, or a color it can't read
        for (const value of ["color-mix(in oklab, #000, #fff)", "color-mix(in srgb, #000)", "color-mix(in srgb, var(--x) 30%, #fff)", "color-mix(in srgb, #000 120%, #fff)"]) expect(parseColor(value), value).toBeNull()
    })

    it("converts OKLCH as Tailwind's own sRGB fallbacks have it", () => {
        expect(toHex(oklchToRgb(1, 0, 0))).toBe("#FFFFFF")
        expect(toHex(oklchToRgb(0, 0, 0))).toBe("#000000")
        expect(toHex(oklchToRgb(0.637, 0.237, 25.331))).toBe("#FB2C36")
    })

    it("draws a see-through color over another", () => {
        expect(toHex(over({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 }))).toBe("#808080")
    })
})

describe("rgbToOklch", () => {
    const oklch = (hex: string) => rgbToOklch(parseColor(hex)!)

    it("gives OKLCH as its reference does: pure red, white and black", () => {
        expect(oklch("#FF0000").lightness).toBeCloseTo(0.628, 3)
        expect(oklch("#FF0000").chroma).toBeCloseTo(0.2577, 4)
        expect(oklch("#FF0000").hue).toBeCloseTo(29.23, 2)
        expect(oklch("#FFFFFF")).toMatchObject({ hue: 0 })
        expect(oklch("#FFFFFF").lightness).toBeCloseTo(1, 4)
        expect(oklch("#FFFFFF").chroma).toBeLessThan(1e-4)
        expect(oklch("#000000")).toEqual({ lightness: 0, chroma: 0, hue: 0 })
    })

    it("undoes oklchToRgb on Tailwind's grays, to within what 8-bit channels keep", () => {
        for (const family of ["slate", "gray", "zinc", "neutral", "stone"]) {
            for (const shade of TAILWIND_PALETTE[family]) {
                const [lightness, chroma, hue] = shade.split(" ").map(parseFloat)
                const back = rgbToOklch(oklchToRgb(lightness / 100, chroma, hue))
                expect(back.lightness, `${family} ${shade}`).toBeCloseTo(lightness / 100, 2)
                expect(Math.abs(back.chroma - chroma), `${family} ${shade}`).toBeLessThan(0.004)
            }
        }
    })

    it("puts the grays under 0.05 chroma, warm and cool, and the colors at or over it", () => {
        // slate-200, slate-100, slate-400, slate-500, gray-300, run 4's muted fill and muted text, run 5's beige border
        for (const hex of ["#E2E8F0", "#F1F5F9", "#94A3B8", "#64748B", "#D1D5DB", "#EEEDEA", "#6B6A6B", "#CDBFB2"]) expect(oklch(hex).chroma, hex).toBeLessThan(0.05)
        // run 4's green primary, run 5's green secondary and terracotta primary, teal-300, teal-700, a tan accent
        for (const hex of ["#4F6F52", "#5F9873", "#C58066", "#5EEAD4", "#0F766E", "#C9A27E"]) expect(oklch(hex).chroma, hex).toBeGreaterThanOrEqual(0.05)
    })
})

describe("tailwindColor", () => {
    it("reads the variables inside an arbitrary color-mix(), and nothing when one isn't set", () => {
        const variables: Record<string, string> = { "--c-muted-foreground": "#6B6A6B", "--c-card": "#FBFAF7" }
        const tint = "[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]"
        expect(toHex(tailwindColor(tint, (name) => variables[name] ?? null)!.color)).toBe("#D0CFCD")
        expect(tailwindColor(tint, (name) => (name === "--c-card" ? "#FBFAF7" : null))).toBeNull()
        // Unread, as the check for colors off the palette reads classes: a mix of the contract's variables
        expect(tailwindColor(tint)).toBeNull()
        // A fallback stands in for a variable that isn't set, one with parentheses or a var() of its own too
        expect(toHex(tailwindColor("[color-mix(in_srgb,var(--c-x,#000000)_50%,#FFFFFF)]")!.color)).toBe("#808080")
        const onlyCard = (name: string) => (name === "--c-card" ? "#FBFAF7" : null)
        expect(toHex(tailwindColor("[color-mix(in_srgb,var(--c-muted-foreground,rgb(107_106_107))_30%,var(--c-card))]", onlyCard)!.color)).toBe("#D0CFCD")
        expect(toHex(tailwindColor("[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-background,var(--c-card)))]", (name) => variables[name] ?? null)!.color)).toBe("#D0CFCD")
        expect(toHex(tailwindColor("[var(--c-background,var(--c-card))]", onlyCard)!.color)).toBe("#FBFAF7")
        expect(tailwindColor("[var(--c-background,var(--c-x))]", onlyCard)).toBeNull()
    })

    it("stays quick on nesting no page writes: nothing past eight levels, nothing over 1,000 characters", () => {
        const deepVar = (depth: number) => `[${"var(--c-x,".repeat(depth)}#FBFAF7${")".repeat(depth)}]`
        const deepMix = (depth: number) => `[${"color-mix(in_srgb,".repeat(depth)}#FBFAF7${"_50%,#FBFAF7)".repeat(depth)}]`
        const none = () => null
        expect(toHex(tailwindColor(deepVar(3), none)!.color)).toBe("#FBFAF7")
        expect(toHex(tailwindColor(deepMix(3), none)!.color)).toBe("#FBFAF7")
        const started = performance.now()
        // Seconds, then a stack overflow, before: 11,000 fallbacks, 3,000 mixes
        for (const value of [deepVar(20), deepVar(11_000), deepMix(20), deepMix(3_000)]) expect(tailwindColor(value, none)).toBeNull()
        expect(parseColor(`${"color-mix(in srgb, ".repeat(3_000)}#FBFAF7${" 50%, #FBFAF7)".repeat(3_000)}`)).toBeNull()
        expect(performance.now() - started).toBeLessThan(500)
    })

    it("resolves palette, white and black, with an opacity", () => {
        expect(toHex(tailwindColor("red-500")!.color)).toBe("#FB2C36")
        expect(toHex(tailwindColor("green-100")!.color)).toBe("#DCFCE7")
        expect(toHex(tailwindColor("green-800")!.color)).toBe("#016630")
        expect(tailwindColor("white/80")!.color).toEqual({ r: 255, g: 255, b: 255, a: 0.8 })
        expect(tailwindColor("black/[0.35]")!.color.a).toBeCloseTo(0.35)
        expect(tailwindColor("red-550")).toBeNull()
        expect(tailwindColor("center")).toBeNull()
    })

    it("marks Linea's own theme colors, which are the app's dark ones in a frame", () => {
        expect(tailwindColor("primary")).toEqual({ color: { r: 229, g: 229, b: 229, a: 1 }, theme: true })
        expect(toHex(tailwindColor("muted-foreground")!.color)).toBe("#A1A1A1")
        expect(tailwindColor("teal-600")!.theme).toBe(false)
    })

    it("reads arbitrary values and variables, and a slash inside brackets isn't the opacity's", () => {
        expect(toHex(tailwindColor("[#0F766E]")!.color)).toBe("#0F766E")
        expect(tailwindColor("[rgb(0_0_0/0.5)]")!.color).toEqual({ r: 0, g: 0, b: 0, a: 0.5 })
        expect(tailwindColor("[#0F766E]/50")!.color.a).toBe(0.5)
        expect(toHex(tailwindColor("(--brand)", (name) => (name === "--brand" ? "#C58066" : null))!.color)).toBe("#C58066")
        expect(toHex(tailwindColor("[color:var(--brand)]", (name) => (name === "--brand" ? "#C58066" : null))!.color)).toBe("#C58066")
        expect(tailwindColor("[14px]")).toBeNull()
    })
})

describe("colorsIn", () => {
    it("finds every literal color in a value", () => {
        expect(colorsIn("1px solid #E2E8F0").map((found) => found.text)).toEqual(["#E2E8F0"])
        expect(colorsIn("linear-gradient(to right, #fff, rgb(0 0 0 / 5%)) , red").map((found) => found.text)).toEqual(["#fff", "rgb(0 0 0 / 5%)", "red"])
    })

    it("skips a variable's name and an address", () => {
        expect(colorsIn("var(--brand-red)")).toEqual([])
        expect(colorsIn("url(#fade)")).toEqual([])
        expect(colorsIn("solid transparent")).toEqual([])
    })
})
