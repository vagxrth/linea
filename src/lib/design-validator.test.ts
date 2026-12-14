import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { EVAL_FIXTURES } from "../../scripts/eval-fixtures"
import { BANNED_COPY_WORDS } from "../prompts/design"
import { parseColor, rgbToOklch } from "./design-colors"
import { buildDesignContract, contrastRatio, luminance } from "./design-contract"
import { BANNED_PATTERNS, errorCount, touchedBy, issueSummary, MAX_BAR_DRIFT, needsRepair, REPAIR_LIST_LIMIT, repairablePlaces, repairIsBetter, repairProblems, validate, type Issue, type ValidationContext } from "./design-validator"
import { keepsContent, validationContextFor } from "./design-generation"
import { buildImageManifest } from "./image-manifest"
import type { OutlineNode } from "./wireframe-outline"
import { DASHBOARD_INITIAL, DASHBOARD_REFINE, DASHBOARD_REPAIRED, LANDING_INITIAL, LANDING_REFINE, RUN2_DASHBOARD_INITIAL, RUN2_DASHBOARD_REFINE, RUN2_LANDING_INITIAL, RUN2_SETTINGS_INITIAL, RUN3_DASHBOARD_INITIAL, RUN3_LANDING_INITIAL, RUN3_SETTINGS_INITIAL, RUN3_WORKFLOW_SETTINGS, RUN4_LANDING_INITIAL, RUN4_SETTINGS_INITIAL, RUN4_WORKFLOW_SETTINGS, RUN5_LANDING_INITIAL, SETTINGS_INITIAL, evalRequestFor } from "./design-validator.fixtures"

const [landingFixture, dashboardFixture, settingsFixture] = EVAL_FIXTURES
const [landing, dashboard, settings] = EVAL_FIXTURES.map((fixture) => buildDesignContract(fixture.guide))

const ofKind = (issues: Issue[], kind: Issue["kind"]) => issues.filter((issue) => issue.kind === kind)
const errors = (issues: Issue[]) => issues.filter((issue) => issue.severity === "error")
// The figures a price warning quotes, in order: "$28", "$54"
const quotedFigures = (issue: Issue | undefined) => (issue ? [...(/^Prices the request never gave: (.+?) \(in /.exec(issue.message)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((match) => match[1]) : [])
// The quoted texts a message names: "Processing" in <td …>
const quoted = (issue: Issue) => [...issue.message.matchAll(/"([^"]+)" in </g)].map((match) => match[1])

// The real dashboard's own <style> block, for small pages in its contract
const DASHBOARD_STYLE = /<style>[\s\S]*?<\/style>/.exec(DASHBOARD_INITIAL)![0]

// A dashboard page with `body` inside its white card
const card = (body: string) => `<div data-generated-ui>${DASHBOARD_STYLE}<div class="c-bg c-fg"><section id="panel" class="c-card-bg c-card-fg p-4">${body}</section></div></div>`

const check = (html: string, context: ValidationContext = { mode: "initial" }) => validate(html, dashboard, context)

describe("the real designs from the live eval on 2026-11-09", () => {
    it("dashboard: the white-on-white status text, at 1.00:1 in 3 places, as one finding", () => {
        const [issue, ...others] = ofKind(check(DASHBOARD_INITIAL), "contrast")
        expect(others).toEqual([])
        expect(issue).toMatchObject({ severity: "error", count: 3, key: "contrast|#FFFFFF|#FFFFFF|4.5" })
        expect(issue.message).toBe(
            'Contrast 1.00:1, under 4.5:1: #FFFFFF text on #FFFFFF (3 places): "Processing" in <td class="px-3 py-2 t-body c-primary-fg"> in [data-node="row-2"]; ' +
            '"Cancelled" in <td class="px-3 py-2 t-body c-destructive-fg"> in [data-node="row-3"]; "Processing" in <td class="px-3 py-2 t-body c-primary-fg"> in [data-node="row-5"]. ' +
            "Use c-card-fg on this c-card-bg, or give the text its own matching pair (c-primary-bg with c-primary-fg)."
        )
    })

    it("dashboard: all five made-up customers, Charlie Brown and Eve Adams included", () => {
        const [issue] = ofKind(check(DASHBOARD_INITIAL), "name")
        expect(issue).toMatchObject({ severity: "error", count: 5 })
        expect(issue.message).toContain('"Alice Smith", "Bob Johnson", "Charlie Brown", "Diana Prince", "Eve Adams"')
    })

    it("dashboard: the chart placeholder and the search icon's SVG too, and nothing else", () => {
        const issues = check(DASHBOARD_INITIAL)
        expect(ofKind(issues, "placeholder").map((issue) => issue.message)).toEqual([
            'Placeholder text "Placeholder for a detailed sales chart." in <p class="t-body c-muted-fg"> in [data-node="chrt01"]. Draw the chart instead: bars built from divs, each a share of the largest, with labels.',
        ])
        expect(ofKind(issues, "inline-svg")).toEqual([expect.objectContaining({ severity: "error", count: 1 })])
        // And its nav links' hover:c-secondary-bg and hover:c-secondary-fg, which do nothing
        expect(issues.map((issue) => issue.kind)).toEqual(["contrast", "name", "placeholder", "inline-svg", "contract-variant", "contract-variant"])
    })

    it("dashboard refine: the Delivery Status column beside Status is the one new error", () => {
        const issues = check(DASHBOARD_REFINE, { mode: "refine", previousHtml: DASHBOARD_INITIAL, suppliedText: dashboardFixture.refine })
        expect(errors(issues).map((issue) => issue.message)).toEqual([
            'Table [data-node="tabl01"] has the columns "Status" and "Delivery Status", which say the same thing. Keep one, and drop the other from the header and every row.',
        ])
        // What the page already had stays, as warnings
        expect(issues.filter((issue) => issue.severity === "warning").map((issue) => issue.kind)).toEqual(["contrast", "name", "placeholder", "inline-svg", "contract-variant", "contract-variant"])
    })

    it("landing: the banned words in its sentences are errors, and one only in a link is a warning", () => {
        const copy = ofKind(validate(LANDING_INITIAL, landing, { mode: "initial", width: 940 }), "copy")
        expect(copy.map((issue) => [issue.key, issue.severity, issue.count])).toEqual([
            ["copy|discover", "warning", 1],
            ["copy|explore", "error", 2],
            ["copy|unique", "error", 1],
            ["copy|perfect", "error", 1],
        ])
        // The error quotes the sentence, where a repair should change it
        expect(copy[1].message).toMatch(/^Banned word "Explore" \(2 places\): "Explore our selection of thoughtfully designed items/)
    })

    it("landing refine: the sage green the request asked for, #E0EAE3, is a warning", () => {
        const issues = validate(LANDING_REFINE, landing, { mode: "refine", previousHtml: LANDING_INITIAL, suppliedText: landingFixture.refine, colorRequested: true, width: 940 })
        expect(ofKind(issues, "color")).toEqual([expect.objectContaining({ key: "color|#E0EAE3", severity: "warning" })])
        expect(errorCount(issues)).toBe(0)
    })

    it("settings: no errors", () => {
        expect(settingsFixture.name).toBe("settings form")
        expect(validate(SETTINGS_INITIAL, settings, { mode: "initial", width: 1200 })).toEqual([])
    })

    it("the dashboard as a good repair leaves it: no issues at all", () => {
        expect(check(DASHBOARD_REPAIRED)).toEqual([])
    })
})

describe("pages that would overflow a recursive walk", () => {
    it("finishes 4,000 <span>s never closed", () => {
        const page = `<div data-generated-ui>${DASHBOARD_STYLE}${'<span class="c-fg">x'.repeat(4000)}</div>`
        expect(() => check(page)).not.toThrow()
    })

    it("finishes nesting 3,000 deep, and still styles the text at the bottom", () => {
        const page = `<div data-generated-ui>${"<div>".repeat(3000)}<p class="bg-white text-white">Deep</p>${"</div>".repeat(3000)}</div>`
        expect(ofKind(check(page), "contrast")).toEqual([expect.objectContaining({ key: "contrast|#FFFFFF|#FFFFFF|4.5" })])
    })

    it("keeps a selector that walks up the page several times fast on a deep one", () => {
        const page = `<div data-generated-ui><style>.a .b .c .d { color: #FFFFFF }</style>${'<div class="a b c d">'.repeat(2000)}<p>Text</p>${"</div>".repeat(2000)}</div>`
        const started = performance.now()
        check(page)
        expect(performance.now() - started).toBeLessThan(5000)
    })
})

describe("contrast", () => {
    it("needs 4.5:1 for normal text and 3:1 for large or bold text", () => {
        // #8A8A8A on white is about 3.45:1
        const page = card('<p style="color: #8A8A8A">Small print</p><p style="color: #8A8A8A; font-size: 24px">Big heading</p><p style="color: #8A8A8A; font-size: 19px; font-weight: 700">Bold line</p>')
        const failing = ofKind(check(page), "contrast")
        expect(failing.map(quoted)).toEqual([["Small print"]])
        expect(failing[0].message).toMatch(/^Contrast 3\.\d\d:1, under 4\.5:1: #8A8A8A text on #FFFFFF: /)
    })

    it("reads Tailwind color classes, inline styles and see-through colors", () => {
        const issues = ofKind(check(card('<span class="text-white">One</span><span style="color: rgba(15, 23, 42, 0.2)">Two</span><span class="bg-slate-900 text-white">Three</span>')), "contrast")
        expect(issues.map(quoted)).toEqual([["One"], ["Two"]])
    })

    it("leaves out text it can't see behind, and text that isn't shown or is disabled", () => {
        const page = card('<div style="background-image: linear-gradient(#000, #fff)"><p class="text-white">On a gradient</p></div><p class="sr-only text-white">Hidden</p><button disabled class="text-white">Off</button>')
        expect(ofKind(check(page), "contrast")).toEqual([])
    })
})

describe("colors outside the contract", () => {
    it("finds them in the <style> block, inline styles and Tailwind classes, and names Linea's own theme colors", () => {
        const page = card('<style>.badge { border: 1px solid #22C55E }</style><span class="badge bg-green-100 text-teal-600">A</span><span style="background-color: #FEF3C7">B</span><button class="bg-primary">C</button>')
        const issues = ofKind(check(page), "color")
        expect(issues.map((issue) => issue.key).sort()).toEqual(["color|#009689", "color|#22C55E", "color|#DCFCE7", "color|#E5E5E5", "color|#FEF3C7"])
        expect(issues.find((issue) => issue.key === "color|#E5E5E5")!.message).toContain("bg-primary (Linea's own theme color)")
    })

    it("allows the contract's colors in any form and opacity, and see-through black or white", () => {
        const page = card('<style>.soft { background: rgba(15, 118, 110, 0.1); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3); border-color: #0f766e }</style><div class="soft bg-black/40 border-white/20"><p class="c-primary-fg c-primary-bg">A</p></div>')
        expect(ofKind(check(page), "color")).toEqual([])
    })

    it("are only warnings when no one can see them: hover and focus colors, in an inert frame", () => {
        const page = card('<style>.cta:hover { background-color: #0B5F58 }</style><a class="cta c-primary-bg c-primary-fg hover:bg-teal-700 focus-visible:ring-sky-500">Go</a>')
        const issues = ofKind(check(page), "color")
        expect(issues.map((issue) => issue.key).sort()).toEqual(["color|#00786F", "color|#00A6F4", "color|#0B5F58"])
        expect(issues.every((issue) => issue.severity === "warning")).toBe(true)
        // The same color shown somewhere too is an error
        expect(ofKind(check(card('<style>.cta:hover { color: #0B5F58 }</style><p style="color: #0B5F58">A</p>')), "color")[0].severity).toBe("error")
    })

    it("are only warnings for a Tailwind neutral on a border or a divider", () => {
        // (slate-100 would be the contract's own muted color, so stone-100)
        const page = card('<ul class="divide-y divide-stone-100 border border-gray-200"><li class="border-b-zinc-300 md:border-stone-200">A</li></ul>')
        const issues = ofKind(check(page), "color")
        expect(issues).toHaveLength(4)
        expect(issues.every((issue) => issue.severity === "warning")).toBe(true)
        // A neutral that fills a surface isn't a hairline
        expect(ofKind(check(card('<p class="bg-gray-200 border-gray-200">A</p>')), "color")[0].severity).toBe("error")
    })

    it("are only warnings on a refine that asks for a color, and colors the page had before aren't new", () => {
        const page = card('<section style="background-color: #D8E6DC"><p>A</p></section>')
        expect(ofKind(check(page, { mode: "refine", colorRequested: true }), "color")[0].severity).toBe("warning")
        expect(ofKind(check(page, { mode: "refine", colorRequested: false }), "color")[0].severity).toBe("error")
        expect(ofKind(check(page, { mode: "refine", previousHtml: page }), "color")[0].severity).toBe("warning")
    })
})

describe("copy", () => {
    it("bans every word the copy policy bans, read from its one list", () => {
        expect(BANNED_PATTERNS.map((entry) => entry.word)).toEqual(BANNED_COPY_WORDS.map((word) => word.replace(/\s*\(.*\)$/, "")))
    })

    it("catches the forms of a word the policy means, and not words that only start the same", () => {
        const found = (text: string) => ofKind(check(card(`<p>${text}</p>`)), "copy").map((issue) => issue.message.match(/^Banned word "([^"]+)"/)![1])
        expect(found("Explored, exploring, uniquely made, perfectly potted")).toEqual(["Explored", "uniquely", "perfectly"])
        expect(found("A transformation, transformative and cutting edge")).toEqual(["transformation", "cutting edge"])
        expect(found("Start your journey")).toEqual(["your journey"])
        expect(found("Elevation 1,200 m, a perfectionist's discovery")).toEqual([])
    })

    it("are warnings in a table's headers, a figure's label and a link, and errors in a sentence", () => {
        const severities = (body: string) => ofKind(check(card(body)), "copy").map((issue) => issue.severity)
        expect(severities("<table><thead><tr><th>Unique visitors</th><th>Visits</th></tr></thead></table>")).toEqual(["warning"])
        expect(severities('<article class="p-4"><h3 class="t-label">Unique visitors</h3><p class="t-h1">12,480</p></article>')).toEqual(["warning"])
        expect(severities('<a href="#">Explore the map</a>')).toEqual(["warning"])
        expect(severities("<p>Explore the map to find a shop near you.</p>")).toEqual(["error"])
        // A label beside nothing that's a figure is just a sentence
        expect(severities('<div><h3 class="t-label">Unique visitors</h3><p>Every day</p></div>')).toEqual(["error"])
    })

    it("leaves the words the user wrote themselves, on the wireframe or in their request", () => {
        const page = card("<h1>Explore the menu</h1>")
        expect(ofKind(check(page, { mode: "initial", suppliedText: "Explore the menu" }), "copy")).toEqual([])
        expect(ofKind(check(page, { mode: "initial" }), "copy")).toHaveLength(1)
    })

    it("checks what form fields show, too", () => {
        expect(ofKind(check(card('<input value="Discover more" aria-label="x">')), "copy")).toHaveLength(1)
    })
})

describe("made-up names", () => {
    const named = (text: string) => ofKind(check(card(`<p>${text}</p>`)), "name")[0]?.message ?? null

    it("finds people's names, initials included, and a given name that's also a word when a surname follows", () => {
        expect(named("— Sarah K., plant parent")).toContain('"Sarah K."')
        expect(named("Reviewed by María García-López")).toContain('"María García-López"')
        expect(named('Signed in as <input value="Priya Raman">')).toContain('"Priya Raman"')
        expect(named("Charlie Brown, Eve Adams and Will Smith")).toContain('"Charlie Brown", "Eve Adams", "Will Smith"')
    })

    it("leaves those words alone before an ordinary word, and colors, places and businesses", () => {
        expect(named("Grant Access, Mark Complete, Max Users, May Sale")).toBeNull()
        expect(named("Olive Green, Sage Green, Rose Gold and Ruby Red planters")).toBeNull()
        expect(named("Paris Office, Alice Springs Library, Logan Square, Sarah Lawrence College")).toBeNull()
    })

    it("are warnings in a testimonial or a quote, and errors anywhere else", () => {
        const issues = ofKind(check(card('<blockquote>Lovely pots. <cite>Emma Wilson</cite></blockquote><div class="testimonial-card"><p>Noah Clark</p></div><p>Ordered by Liam Murphy</p>')), "name")
        expect(issues.map((issue) => [issue.key, issue.severity, issue.count])).toEqual([["name", "error", 1], ["name|testimonial", "warning", 2]])
        expect(issues[1].message).toContain('in a testimonial: "Emma Wilson", "Noah Clark"')
    })

    it("leaves a name the user supplied", () => {
        expect(ofKind(check(card("<p>Dr. Maria Lopez</p>"), { mode: "initial", suppliedText: "Dr. Maria Lopez, dentist" }), "name")).toEqual([])
    })
})

describe("placeholders", () => {
    it("finds lorem ipsum, 'goes here' text, example emails, empty chart boxes and canvases", () => {
        const page = card('<p>Lorem ipsum dolor sit amet</p><p>Your logo goes here</p><p>user@example.com</p><div id="sales-chart" class="h-64 c-muted-bg"></div><canvas id="trend"></canvas>')
        expect(ofKind(check(page), "placeholder").map((issue) => issue.key)).toEqual([
            "placeholder|lorem", "placeholder|goes here", "placeholder|user@example.com", 'placeholder|empty|<div id="sales-chart" class="h-64 c-muted-bg">', "placeholder|canvas",
        ])
    })

    it("fixes each the way it fits: copy, a chart or a picture", () => {
        const fix = (body: string) => ofKind(check(card(body)), "placeholder")[0].message.split(". ").slice(1).join(". ")
        expect(fix("<p>Your text goes here</p>")).toBe("Write the real copy, as the copy policy asks.")
        expect(fix("<p>Chart placeholder</p>")).toBe("Draw the chart instead: bars built from divs, each a share of the largest, with labels.")
        expect(fix('<div id="revenue-chart"><p>Coming here: the placeholder</p></div>')).toBe("Draw the chart instead: bars built from divs, each a share of the largest, with labels.")
        expect(fix("<p>Hero image placeholder</p>")).toBe('Show the picture instead: an <img src="placeholder"> in a box with a fixed shape.')
    })

    it("doesn't take a chart's own bars, an input's hint or a slot's neutral text for placeholders", () => {
        const page = card('<div id="sales-chart"><div class="chart-bar c-primary-bg" style="height: 40%"></div></div><label for="q">Search</label><input id="q" placeholder="Search orders"><blockquote>Customer quote</blockquote><p>Name, role</p>')
        expect(ofKind(check(page), "placeholder")).toEqual([])
    })
})

describe("table columns", () => {
    const table = (...headers: string[]) => card(`<table id="orders"><thead><tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr></thead><tbody><tr>${headers.map(() => "<td>1</td>").join("")}</tr></tbody></table>`)

    it("finds a column twice in any mode, whatever its case and punctuation", () => {
        expect(ofKind(check(table("Order", "status", "Status:")), "duplicate-column")[0].message).toBe('Table #orders has the column "status" twice. Keep one, and drop the others from the header and every row.')
        expect(ofKind(check(table("", "Order", "")), "duplicate-column")).toEqual([])
    })

    it("finds near-duplicates on a refine only, and only new ones", () => {
        const page = table("Order", "Status", "Order status", "Total", "Totals")
        expect(ofKind(check(page), "duplicate-column")).toEqual([])
        const refine = ofKind(check(page, { mode: "refine" }), "duplicate-column")
        expect(refine.map((issue) => issue.message)).toEqual([
            'Table #orders has the columns "Order" and "Order status", which say the same thing. Keep one, and drop the other from the header and every row.',
            'Table #orders has the columns "Status" and "Order status", which say the same thing. Keep one, and drop the other from the header and every row.',
            'Table #orders has the columns "Total" and "Totals", which say the same thing. Keep one, and drop the other from the header and every row.',
        ])
        expect(ofKind(check(page, { mode: "refine", previousHtml: page }), "duplicate-column").every((issue) => issue.severity === "warning")).toBe(true)
    })
})

describe("images", () => {
    const image = (markup: string) => ofKind(check(card(markup)), "image-size")

    it("passes an image whose box keeps its shape: an aspect ratio, a fixed height, its width and height, or a sized box around it", () => {
        expect(image('<img src="x" alt="a" class="aspect-[4/3] w-full object-cover">')).toEqual([])
        expect(image('<img src="x" alt="a" class="h-48 w-full object-cover">')).toEqual([])
        expect(image('<img src="x" alt="a" width="1200" height="800" class="w-full h-auto">')).toEqual([])
        expect(image('<div class="aspect-video c-muted-bg"><img src="x" alt="a" class="h-full w-full object-cover"></div>')).toEqual([])
        expect(image('<div class="relative h-72"><img src="x" alt="a" class="absolute inset-0 h-full w-full object-cover"></div>')).toEqual([])
        expect(image('<style>.hero-photo { aspect-ratio: 16 / 9 }</style><img src="x" alt="a" class="hero-photo w-full">')).toEqual([])
        // The landing's real hero, in an aspect-[2.09] box
        expect(ofKind(validate(LANDING_INITIAL, landing, { mode: "initial" }), "image-size")).toEqual([])
    })

    it("flags one that collapses when its picture doesn't load", () => {
        expect(image('<img src="x" alt="a" class="w-full h-auto">')).toHaveLength(1)
        expect(image('<div class="grid grid-cols-2"><img src="x" alt="a" class="h-full w-full object-cover"></div>')).toHaveLength(1)
    })
})

describe("inline SVG", () => {
    it("counts each <svg> once, its own shapes not separately", () => {
        const [issue] = ofKind(check(card('<button><svg viewBox="0 0 10 10"><g><path d="M0 0"/></g><svg><circle r="1"/></svg></svg></button><span><svg><path/></svg></span>')), "inline-svg")
        expect(issue).toMatchObject({ severity: "error", count: 2 })
    })
})

describe("the repair request's list, and the logs", () => {
    it("lists the errors only, the most visible first, one line each", () => {
        const issues = check(DASHBOARD_INITIAL)
        const problems = repairProblems(issues)
        expect(problems).toHaveLength(errorCount(issues))
        expect(problems.map((line) => line.split(" ")[0])).toEqual(["Contrast", "hover:c-secondary-bg", "hover:c-secondary-fg", "1", "Placeholder", "Made-up"])
        // A refine's list leaves out what the page already had
        expect(repairProblems(check(DASHBOARD_REFINE, { mode: "refine", previousHtml: DASHBOARD_INITIAL })).some((line) => line.includes("Alice Smith"))).toBe(false)
    })

    it("stops at its limit and says how many more there were", () => {
        const many = Array.from({ length: REPAIR_LIST_LIMIT + 3 }, (_, index): Issue => ({ kind: "color", severity: "error", key: `color|${index}`, count: 1, message: `Color ${index}` }))
        const problems = repairProblems(many)
        expect(problems).toHaveLength(REPAIR_LIST_LIMIT + 1)
        expect(problems.at(-1)).toBe("And 3 more problems of the kinds above.")
    })

    it("summarizes by kind for a log line, with none of the page's words in it", () => {
        const summary = issueSummary(check(DASHBOARD_INITIAL))
        expect(summary).toEqual({ errors: 6, warnings: 0, kinds: { contrast: 1, "contract-variant": 2, "inline-svg": 1, placeholder: 1, name: 1 } })
        expect(JSON.stringify(summary)).not.toMatch(/Alice|Processing|Placeholder for/)
    })
})

describe("run 2 of the live eval (027f276)", () => {
    it("dashboard: the chart's bars draw 0px tall, in columns with no set height", () => {
        const [issue, ...others] = ofKind(check(RUN2_DASHBOARD_INITIAL), "collapsed-height")
        expect(others).toEqual([])
        expect(issue).toMatchObject({ severity: "error", count: 6 })
        expect(issue.message).toMatch(/^<div class="w-8 c-primary-bg rounded-t-sm"> \(6 places\) in \[data-node="chrt01"\] has a percentage height inside a box with no set height, so it draws 0px tall\. Give each bar's column h-full and justify-end/)
    })

    it("dashboard: Customer 1 to 5 is a warning, not an error", () => {
        const numbered = ofKind(check(RUN2_DASHBOARD_INITIAL), "placeholder")
        expect(numbered).toEqual([expect.objectContaining({ key: "placeholder|numbered|customer", severity: "warning", count: 5 })])
        expect(errors(check(RUN2_DASHBOARD_INITIAL)).map((issue) => issue.kind)).toEqual(["collapsed-height", "contract-variant"])
    })

    it("settings: the Your Name and example.com values left after its repair", () => {
        // And its two browser checkboxes, an error since P4f
        expect(errors(validate(RUN2_SETTINGS_INITIAL, settings, { mode: "initial" })).filter((issue) => issue.kind !== "control").map((issue) => quoted(issue)[0])).toEqual(["Your Name", "your.email@example.com"])
        expect(ofKind(validate(RUN2_SETTINGS_INITIAL, settings, { mode: "initial" }), "control")).toEqual([expect.objectContaining({ severity: "error", count: 2 })])
    })

    it("landing: the perfect its repair left in a card", () => {
        expect(errors(validate(RUN2_LANDING_INITIAL, landing, { mode: "initial" })).map((issue) => issue.key)).toEqual(["copy|perfect"])
    })
})

describe("bars and other empty boxes sized by percentage", () => {
    const bars = (column: string, row = "flex items-end h-48") => ofKind(check(card(`<div class="${row}"><div class="${column}"><div class="w-8 c-primary-bg" style="height: 60%"></div><span>Jan</span></div></div>`)), "collapsed-height")

    it("pass when every column is h-full in a row with a set height, or the bars have px heights", () => {
        expect(bars("flex flex-col h-full justify-end")).toEqual([])
        expect(bars("flex flex-col h-full justify-end", "flex items-end h-full")).toHaveLength(1)
        expect(ofKind(check(card('<div class="flex items-end"><div class="w-8 c-primary-bg" style="height: 120px"></div></div>')), "collapsed-height")).toEqual([])
        expect(ofKind(check(DASHBOARD_REPAIRED), "collapsed-height")).toEqual([])
    })

    it("flags bars in columns that only fit their content, and leaves boxes with content alone", () => {
        expect(bars("flex flex-col items-center")).toHaveLength(1)
        expect(ofKind(check(card('<aside class="h-full"><p>Has content</p></aside>')), "collapsed-height")).toEqual([])
    })
})

describe("a refine's carried-over errors", () => {
    const refine = (request: string) => check(DASHBOARD_REFINE, { mode: "refine", previousHtml: DASHBOARD_INITIAL, request })

    it("stay errors in the part the request touches, and are warnings everywhere else", () => {
        const issues = refine(dashboardFixture.refine)
        expect(issues.map((issue) => [issue.kind, issue.severity])).toEqual([
            ["contrast", "error"], ["name", "error"], ["placeholder", "warning"], ["duplicate-column", "error"], ["inline-svg", "warning"], ["contract-variant", "warning"], ["contract-variant", "warning"],
        ])
        expect(issues[0].message).toMatch(/\(It was already there, in the part this request changes\.\)$/)
    })

    it("follow the request: one about the chart keeps the chart's placeholder an error instead", () => {
        const issues = refine("Make the sales chart taller")
        expect(issues.filter((issue) => issue.severity === "error").map((issue) => issue.kind)).toEqual(["placeholder", "duplicate-column"])
    })

    it("on run 2: the 0px bars stay a warning for a table request and are an error for a chart one", () => {
        const severity = (request: string) => ofKind(check(RUN2_DASHBOARD_REFINE, { mode: "refine", previousHtml: RUN2_DASHBOARD_INITIAL, request }), "collapsed-height")[0].severity
        expect(severity(dashboardFixture.refine)).toBe("warning")
        expect(severity("Make the monthly sales chart taller")).toBe("error")
    })

    it("match by the words of the part an issue is in", () => {
        const [chart] = ofKind(check(RUN2_DASHBOARD_INITIAL), "collapsed-height")
        expect(chart.regions).toEqual(expect.arrayContaining(["chart", "monthly", "sale", "trend"]))
        expect(touchedBy(chart, "Give the chart labels")).toBe(true)
        expect(touchedBy(chart, "Change the page section colors")).toBe(false)
    })
})

describe("P4c follow-ups", () => {
    it("checks a 3,000-row table with contrast failures in one section in under 500ms", () => {
        const rows = Array.from({ length: 3000 }, (_, index) => `<tr data-node="row-${index}"><td class="text-white">Order ${index}</td><td>$12.00</td></tr>`).join("")
        const page = card(`<h2 class="t-h2">Recent orders</h2><table><tbody>${rows}</tbody></table>`)
        check(page)
        const started = performance.now()
        const [issue] = ofKind(check(page), "contrast")
        expect(performance.now() - started).toBeLessThan(500)
        expect(issue).toMatchObject({ count: 3000 })
        expect(issue.regions).toEqual(expect.arrayContaining(["table", "recent", "order"]))
    })

    it("only calls 'Your Name'-style text a stand-in when a form field holds it", () => {
        expect(ofKind(check(card('<label for="e">Your email</label><input id="e" type="email"><h3>Your address</h3>')), "placeholder")).toEqual([])
        expect(ofKind(check(card('<label for="n">Name</label><input id="n" value="Your Name">')), "placeholder")).toEqual([expect.objectContaining({ severity: "error", key: "placeholder|your name" })])
        expect(ofKind(check(card('<input aria-label="Email" placeholder="Your email">')), "placeholder")).toHaveLength(1)
    })

    describe("bars in boxes whose height comes from a flex or grid container", () => {
        const bars = (outer: string, wrapper: string) => ofKind(check(card(`<div class="${outer}"><div class="${wrapper}"><div class="w-8 c-primary-bg" style="height: 60%"></div></div></div>`)), "collapsed-height")

        it("pass inside a stretched flex item or a grid item of a container with a set height", () => {
            expect(bars("flex h-48", "flex-1")).toEqual([])
            expect(bars("grid h-48", "")).toEqual([])
            expect(bars("flex flex-col h-48", "flex-1")).toEqual([])
        })

        it("still fail where the item isn't stretched, or the container's height isn't set", () => {
            expect(bars("flex items-end h-48", "")).toHaveLength(1)
            expect(bars("flex h-48", "self-end")).toHaveLength(1)
            expect(bars("flex flex-col h-48", "")).toHaveLength(1)
            expect(bars("flex", "flex-1")).toHaveLength(1)
            // The run-2 dashboard's columns sit in an items-end row
            expect(ofKind(check(RUN2_DASHBOARD_INITIAL), "collapsed-height")).toHaveLength(1)
        })

        it("doesn't count a calc() with a percentage in it as a set height", () => {
            expect(bars("h-[calc(100%-2rem)]", "h-full")).toHaveLength(1)
            expect(bars("h-[calc(12rem+8px)]", "h-full")).toEqual([])
        })
    })
})

describe("run 3 of the live eval (32c5390): wireframe markers", () => {
    // The context the generate route gives an initial design from each fixture's wireframe
    const initialFor = (index: number) => {
        const fixture = EVAL_FIXTURES[index]
        const contract = buildDesignContract(fixture.guide)
        return { contract, context: validationContextFor({ mode: "initial", contract, manifest: buildImageManifest([]), outline: fixture.outline }) }
    }
    const markers = (html: string, index: number) => {
        const { contract, context } = initialFor(index)
        return ofKind(validate(html, contract, context), "data-node")
    }

    it("landing: its 9 wireframe ids, written as id= instead of data-node, are an error", () => {
        const [issue] = markers(RUN3_LANDING_INITIAL, 0)
        expect(issue).toMatchObject({ severity: "error", count: 9 })
        expect(issue.message).toBe("Only 0 of the wireframe's 9 items carry their data-node (missing: nav01, logo01, head01, scrib01, btn001, hero01, card01, card02…); 9 are written as id= instead. Put data-node=\"<id>\" on the element built for each outline item.")
    })

    it("dashboard and settings, which keep theirs, are clean", () => {
        expect(markers(RUN3_DASHBOARD_INITIAL, 1)).toEqual([])
        expect(markers(RUN3_SETTINGS_INITIAL, 2)).toEqual([])
    })

    it("allows up to a quarter dropped, and only checks an initial design that has an outline", () => {
        const { contract, context } = initialFor(0)
        const ids = context.outlineNodes!
        const page = (kept: number) => `<div data-generated-ui>${ids.slice(0, kept).map((id) => `<div data-node="${id}">x</div>`).join("")}</div>`
        // 9 ids: 7 kept is 22% dropped, 6 kept is 33%
        expect(ofKind(validate(page(7), contract, context), "data-node")).toEqual([])
        expect(ofKind(validate(page(6), contract, context), "data-node")).toHaveLength(1)
        expect(ofKind(validate(page(0), contract, { ...context, mode: "refine" }), "data-node")).toEqual([])
        expect(ofKind(validate(page(0), contract, { mode: "initial" }), "data-node")).toEqual([])
    })
})

describe("form controls", () => {
    const controls = (body: string) => ofKind(check(card(body)), "control")

    it("errors on browser checkboxes and radios left unstyled, sized or bordered only, as run 3's settings had", () => {
        const [issue] = controls('<input id="a" type="checkbox"><input id="b" type="checkbox" class="h-5 w-5 rounded c-border c-input-bg">')
        expect(issue).toMatchObject({ severity: "error", count: 2, key: "control|checkbox" })
        expect(issue.message).toBe('2 unstyled browser checkboxes (in #a, #b): the browser\'s own blue, off the palette. Restyle each one, keeping its id and data-node: at least accent-[var(--c-primary)] (with --c-primary declared on [data-generated-ui]), or appearance-none with a c-border box. A toggle is a switch: an sr-only peer checkbox with a track that turns on with peer-checked:!bg-[var(--c-primary)].')
        expect(controls('<input type="radio" name="plan"><input type="radio" name="plan"><input type="checkbox" class="accent-blue-600">')).toEqual([expect.objectContaining({ key: "control|checkbox+radio", count: 3, severity: "error" })])
        const { contract, context } = { contract: settings, context: { mode: "initial" as const } }
        expect(ofKind(validate(RUN3_SETTINGS_INITIAL, contract, context), "control")).toEqual([expect.objectContaining({ severity: "error", count: 2 })])
        expect(ofKind(validate(RUN3_WORKFLOW_SETTINGS, contract, context), "control")).toEqual([expect.objectContaining({ severity: "error", count: 3 })])
    })

    it("passes ones on the contract's palette: accent-[var(--c-primary)], the contract's hex, appearance-none, a switch, or its hidden peer", () => {
        expect(controls('<input type="checkbox" class="accent-[var(--c-primary)] h-4 w-4"><input type="radio" class="accent-[var(--c-primary)]">')).toEqual([])
        expect(controls('<input type="checkbox" class="accent-[#0F766E] h-4 w-4">')).toEqual([])
        expect(controls('<input type="checkbox" class="appearance-none h-4 w-4 rounded border c-border checked:!bg-[var(--c-primary)]">')).toEqual([])
        expect(controls('<button role="switch" aria-checked="true" class="c-primary-bg rounded-full w-10 h-6"><span class="block w-4 h-4 rounded-full c-card-bg"></span></button>')).toEqual([])
        expect(controls('<input type="checkbox" role="switch">')).toEqual([])
        expect(controls('<label class="relative inline-flex"><input type="checkbox" class="sr-only peer"><span class="w-10 h-6 rounded-full c-muted-bg peer-checked:!bg-[var(--c-primary)]"></span></label>')).toEqual([])
        expect(controls('<style>.box { accent-color: #0F766E }</style><input type="checkbox" class="box">')).toEqual([])
    })

    it("asks the repair to restyle the control, and a repair that adds accent-[var(--c-primary)] and keeps its id and data-node clears it", () => {
        const bare = RUN3_SETTINGS_INITIAL
        const errorsOf = (html: string) => errors(validate(html, settings, { mode: "initial" }))
        expect(repairProblems(errorsOf(bare)).some((line) => line.startsWith("2 unstyled browser checkboxes"))).toBe(true)
        const fixed = bare.replace(/(<input data-node="tgl-\d" id="[^"]+" type="checkbox"(?: checked)? class=")/g, "$1accent-[var(--c-primary)] ").replace("</style>", "[data-generated-ui] { --c-primary: #4F6F52 }\n</style>")
        expect(ofKind(errorsOf(fixed), "control")).toEqual([])
        expect(keepsContent(fixed, bare)).toBe(true)
    })
})

describe("switch tracks", () => {
    const tracks = (html: string, contract = settings) => ofKind(validate(html, contract, { mode: "initial" }), "switch-track")
    const declared = RUN4_SETTINGS_INITIAL.replace("</style>", `[data-generated-ui] { --c-primary: #4F6F52; --c-border: #DAD9D7; --c-muted-foreground: ${settings.colors.mutedForeground}; --c-card: ${settings.colors.card} }\n</style>`)
    // A small page on run 4's contract, its variables declared, with `body` inside a card
    const onCard = (body: string) => `<div data-generated-ui>${/<style>[\s\S]*?<\/style>/.exec(declared)![0]}<div class="c-bg c-fg"><section id="plan" class="c-card-bg c-card-fg p-4">${body}</section></div></div>`
    const offTrack = '<label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 c-muted-bg rounded-full peer-checked:!bg-[var(--c-primary)]"><span class="sr-only">Email me</span></div></label>'

    // What run 4's contract gets: 30% of its muted text color toward its card
    const TINT = "bg-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]"
    // The fix a message names: its class, its color, and how that shows on the card and against on
    const suggested = (issue: Issue) => {
        const [, swap, hex, card, on, onColor] = /Draw the off track in (\S+) \((#[0-9A-F]{6}), ([\d.]+):1 on the card, ([\d.]+):1 from the on color (#[0-9A-F]{6})\)/.exec(issue.message)!
        return { swap, hex, card: Number(card), on: Number(on), onColor }
    }
    // The outline a message names when no fill fits: the card's own color, the outline's class, its color,
    // and how that shows on the card
    const outlined = (issue: Issue) => {
        const [, card, stroke, hex, ratio] = /Draw the off track in bg-\[var\(--c-card\)\] \((#[0-9A-F]{6}), the card's own color, outlined: [^)]*\)(?: in place of its .+?)?, with a 1px outline: !border (?:!border-solid )?(!border-\[\S+\]) \((#[0-9A-F]{6}), ([\d.]+):1 on the card\)/.exec(issue.message)!
        return { card, stroke, hex, ratio: Number(ratio) }
    }
    // How far from gray a color looks: OKLCH chroma, under 0.05 for a gray
    const chroma = (hex: string) => rgbToOklch(parseColor(hex)!).chroma
    const KNOB = "Give its knob a neutral fill when off, bg-[var(--c-muted-foreground)] "

    it("on run 4's settings, draws the off track in a 25-30% tint of the muted text color: 1.4:1 on the card, 2:1 from the on color, never the muted color itself", () => {
        const [issue] = tracks(RUN4_SETTINGS_INITIAL)
        // A warning, but one the repair is sent for
        expect(issue).toMatchObject({ severity: "warning", repairable: true, count: 2, key: "switch-track|faint|#EEEDEA|#FBFAF7" })
        expect(issue.message).toMatch(/^2 switch tracks \(in \[data-node="tgl-1"\], \[data-node="tgl-2"\]\) 1\.12:1 against the card when off \(#EEEDEA on #FBFAF7\), under 1\.4:1, so the switch barely shows\. Draw the off track in /)
        const fix = suggested(issue)
        const share = Number(/^bg-\[color-mix\(in_srgb,var\(--c-muted-foreground\)_(\d+)%,var\(--c-card\)\)\]$/.exec(fix.swap)![1])
        expect(share).toBeGreaterThanOrEqual(25)
        expect(share).toBeLessThanOrEqual(30)
        expect(fix).toMatchObject({ hex: "#D0CFCD", onColor: "#4F6F52" })
        expect(contrastRatio(fix.hex, "#FBFAF7")).toBeGreaterThanOrEqual(1.4)
        expect(contrastRatio(fix.hex, "#4F6F52")).toBeGreaterThanOrEqual(2)
        // The muted text color at full strength shows on the card, but is the on color's tone (1.05:1)
        expect(fix.hex).not.toBe(settings.colors.mutedForeground.toUpperCase())
        expect(contrastRatio(settings.colors.mutedForeground, "#4F6F52")).toBeLessThan(2)
        // In place of its fill, with both of the tint's variables declared
        expect(issue.message).toMatch(/ in place of its c-muted-bg, which would win over it, and add \[data-generated-ui\] \{ --c-muted-foreground: #6B6A6B; --c-card: #FBFAF7 \} to the <style> block, since the page doesn't declare them\.$/)
        // The contract's border color is too faint on this card (1.35:1) to offer a border
        expect(issue.message).not.toContain("1px border")
        // A filled track keeps its knob as it is: only an outlined one, the card's own color, loses it
        expect(issue.message).not.toContain("knob")
    })

    it("on a white card, takes run 4's border color, which reaches 1.4:1 there (1.41:1): the first neutral that does both", () => {
        const [issue] = tracks(onCard(offTrack).replace('class="c-card-bg c-card-fg p-4"', 'class="bg-white c-card-fg p-4"'))
        expect(issue.key).toBe("switch-track|faint|#EEEDEA|#FFFFFF")
        const fix = suggested(issue)
        expect(fix.swap).toBe("bg-[var(--c-border)]")
        expect(fix.card).toBeCloseTo(1.41, 2)
        expect(fix.on).toBeGreaterThanOrEqual(2)
    })

    it("goes darker than on when the on color is itself pale on the card (#5EEAD4 on white, 1.48:1)", () => {
        const pale = { ...settings, colors: { ...settings.colors, primary: "#5EEAD4", card: "#FFFFFF" } }
        const style = /<style>[\s\S]*?<\/style>/.exec(RUN4_SETTINGS_INITIAL)![0].replace("</style>", "[data-generated-ui] { --c-primary: #5EEAD4; --c-muted-foreground: #6B6A6B; --c-card: #FFFFFF }\n</style>")
        const html = `<div data-generated-ui>${style}<div class="c-bg c-fg"><section id="alerts" class="bg-white p-4"><label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 c-muted-bg rounded-full peer-checked:!bg-[var(--c-primary)]"><span class="sr-only">Email me</span></div></label></section></div></div>`
        expect(contrastRatio("#5EEAD4", "#FFFFFF")).toBeLessThan(2)
        const [issue] = tracks(html, pale)
        const fix = suggested(issue)
        expect(fix.onColor).toBe("#5EEAD4")
        expect(luminance(fix.hex)).toBeLessThan(luminance("#5EEAD4"))
        expect(contrastRatio(fix.hex, "#FFFFFF")).toBeGreaterThanOrEqual(1.4)
        expect(contrastRatio(fix.hex, "#5EEAD4")).toBeGreaterThanOrEqual(2)
        // Done as it says, the track shows and looks off
        expect(tracks(html.replace("w-11 h-6 c-muted-bg", `w-11 h-6 ${fix.swap}`), pale)).toEqual([])
    })

    it.each(["eval-2026-12-04/workflow-settings.html", "eval-2026-12-04b/workflow-settings.html"])("%s: outlines a card-colored off track in a gray tint, never the green secondary, nor a dark gray past the terracotta on", (page) => {
        const html = readFileSync(new URL(`./__fixtures__/${page}`, import.meta.url), "utf8")
        const request = evalRequestFor(page)
        expect([request.contract.colors.secondary, request.contract.colors.primary].map((hex) => hex.toUpperCase())).toEqual(["#5F9873", "#C58066"])
        const [issue] = ofKind(validate(html, request.contract, validationContextFor(request)), "switch-track")
        // Its tracks are faint on the warm card, not "on": a warm near-white isn't a color
        expect(issue).toMatchObject({ repairable: true, key: "switch-track|faint|#E0D4C8|#E3D6C9" })
        // The beige card and the terracotta on are 2.21:1 apart: no fill between them shows (1.4:1) and stands 2:1 from on
        expect(issue.message).toContain("the card and the on color #C58066 are 2.21:1 apart, too close for a fill between them")
        expect(outlined(issue)).toEqual({ card: "#E3D6C9", stroke: "!border-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]", hex: "#BCB1A9", ratio: 1.47 })
        expect(chroma("#BCB1A9")).toBeLessThan(0.05)
        expect(luminance("#BCB1A9")).toBeGreaterThan(luminance("#C58066"))
        expect(issue.message).not.toContain("#5F9873")
        // Its knob, after:bg-white, would be lost on the card-colored track
        expect(html).toContain("after:bg-white")
        expect(issue.message).toContain(`${KNOB}(#615C5E), in place of its white or card-colored fill, and keep that fill when on (for a white knob drawn with after:, after:bg-[var(--c-muted-foreground)] peer-checked:after:!bg-white in place of after:bg-white), so the handle shows on the card-colored track`)
    })

    it("outlines the off track rather than fill it dark gray when the card and on are too close for a lighter fill: beige #E3D6C9, terracotta #C58066", () => {
        const beige = { ...settings, colors: { ...settings.colors, card: "#E3D6C9", muted: "#E0D4C8", mutedForeground: "#615C5E", border: "#CDBFB2", input: "#E3D6C9", primary: "#C58066", secondary: "#5F9873", accent: "#E4B77C" } }
        const style = "<style>.c-card-bg { background-color: #E3D6C9; } .c-muted-bg { background-color: #E0D4C8; } [data-generated-ui] { --c-primary: #C58066; --c-card: #E3D6C9; --c-muted-foreground: #615C5E }</style>"
        const html = `<div data-generated-ui>${style}<section id="alerts" class="c-card-bg p-4"><label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 c-muted-bg rounded-full peer-checked:!bg-[var(--c-primary)] after:absolute after:h-5 after:w-5 after:rounded-full after:bg-white"><span class="sr-only">Email me</span></div></label></section></div>`
        expect(contrastRatio("#E3D6C9", "#C58066")).toBeLessThan(1.4 * 2)
        const [issue] = tracks(html, beige)
        expect(issue).toMatchObject({ repairable: true, key: "switch-track|faint|#E0D4C8|#E3D6C9" })
        const outline = outlined(issue)
        expect(outline.card).toBe("#E3D6C9")
        // The lightest neutral that shows on the card: the border color is 1.26:1 there, a 25% tint 1.37:1, 30% 1.47:1
        expect(outline.stroke).toBe("!border-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]")
        expect(outline.ratio).toBeGreaterThanOrEqual(1.4)
        expect(chroma(outline.hex)).toBeLessThan(0.05)
        expect(luminance(outline.hex)).toBeGreaterThan(luminance("#C58066"))
        // Never the dark gray fill it took before: the muted text color, darker and heavier than a mid-tone on
        expect(issue.message).not.toContain("Draw the off track in bg-[var(--c-muted-foreground)]")
        // And the knob takes a neutral when off, which shows on the card-colored track, and keeps its white when on
        expect(issue.message).toContain(`${KNOB}(#615C5E), in place of its white or card-colored fill, and keep that fill when on (for a white knob drawn with after:, after:bg-[var(--c-muted-foreground)] peer-checked:after:!bg-white in place of after:bg-white), so the handle shows on the card-colored track.`)
        // Done as it says, the switch shows, and nothing it brings in is off the palette or undeclared
        const fixed = html.replace("w-11 h-6 c-muted-bg", `w-11 h-6 bg-[var(--c-card)] border ${outline.stroke}`).replace("after:bg-white", "after:bg-[var(--c-muted-foreground)] peer-checked:after:!bg-white")
        expect(validate(fixed, beige, { mode: "initial" }).filter((found) => ["switch-track", "contract-variable", "color"].includes(found.kind))).toEqual([])
    })

    it("flags a track painted the muted text color (#6B6A6B) beside its on color #4F6F52: off and on look alike", () => {
        const track = (classes: string) => onCard(`<label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 ${classes} rounded-full peer-checked:!bg-[var(--c-primary)]"></div></label>`)
        const [issue] = tracks(track("bg-[var(--c-muted-foreground)]"))
        expect(issue).toMatchObject({ severity: "warning", repairable: true, count: 1, key: "switch-track|alike|#6B6A6B|#4F6F52" })
        expect(issue.message).toMatch(/^1 switch track \(in .+?\) #6B6A6B when off and #4F6F52 when on, 1\.05:1 apart, under 2:1, so off and on look alike\. Draw the off track in bg-\[color-mix\(in_srgb,var\(--c-muted-foreground\)_30%,var\(--c-card\)\)\] \(#D0CFCD, 1\.49:1 on the card, 3\.62:1 from the on color #4F6F52\) in place of its bg-\[var\(--c-muted-foreground\)\], declared on \[data-generated-ui\]\.$/)
        // Done as it says, it shows and looks off
        expect(tracks(track(TINT))).toEqual([])
    })

    it("flags an off track drawn in the primary, or in a color rather than a gray: the off switch looks on", () => {
        const roleSwitch = (classes: string) => onCard(`<button type="button" role="switch" aria-checked="false" class="h-6 w-11 rounded-full ${classes}"></button>`)
        const [primary] = tracks(roleSwitch("bg-[var(--c-primary)]"))
        expect(primary).toMatchObject({ repairable: true, key: "switch-track|looks-on|#4F6F52" })
        expect(primary.message).toMatch(/ #4F6F52 when off, the primary color, so the off switch looks on\. Draw the off track in bg-\[color-mix\(in_srgb,var\(--c-muted-foreground\)_30%,var\(--c-card\)\)\] /)
        const [green] = tracks(roleSwitch("bg-[#5F9873]"))
        expect(green.message).toMatch(/ #5F9873 when off, a color, not a gray, so the off switch looks on\./)
        // A light cool gray isn't a color, though its HSL saturation is 27%: slate-300 (#CBD5E1, 0.020 chroma) shows
        // (1.42:1) and looks off
        expect(contrastRatio("#CBD5E1", "#FBFAF7")).toBeGreaterThanOrEqual(1.4)
        expect(tracks(roleSwitch("bg-[#CBD5E1]"))).toEqual([])
        // Nor are a warm beige (#CDBFB2, 0.024) or slate-500 (#64748B, 0.041), which HSL called colors (21%,
        // 16%): the beige shows and looks off, and slate-500 is only too close to on, not a color
        expect(tracks(roleSwitch("bg-[#CDBFB2]"))).toEqual([])
        expect(tracks(roleSwitch("bg-[#64748B]")).map((issue) => issue.key)).toEqual(["switch-track|alike|#64748B|#4F6F52"])
    })

    it("draws an off track in a contract color only when it's a gray by OKLCH chroma: a beige border color is one, a tan isn't", () => {
        // A beige border color (0.024) that shows on the card (1.72:1) and stands 3.06:1 from on: the first that does
        const beige = { ...settings, colors: { ...settings.colors, border: "#CDBFB2" } }
        expect(suggested(tracks(onCard(offTrack), beige)[0]).swap).toBe("bg-[var(--c-border)]")
        // A tan one does both too (1.86:1, 2.82:1), but it's a color (over 0.05): the tint instead
        expect(chroma("#D9B38C")).toBeGreaterThanOrEqual(0.05)
        expect(contrastRatio("#D9B38C", "#FBFAF7")).toBeGreaterThanOrEqual(1.4)
        expect(contrastRatio("#D9B38C", "#4F6F52")).toBeGreaterThanOrEqual(2)
        const [tan] = tracks(onCard(offTrack), { ...settings, colors: { ...settings.colors, border: "#D9B38C" } })
        expect(suggested(tan).swap).toBe(TINT)
        // Nor is it offered as a 1px border, which an outline never takes either
        expect(tan.message).not.toContain("1px border")
    })

    it("counts a track's border only when it shows on the card: 1.2:1 doesn't, 1.4:1 does", () => {
        const withBorder = (color: string) => declared.replaceAll('class="w-11 h-6 c-muted-bg', `class="w-11 h-6 c-muted-bg border !border-[${color}]`)
        expect(contrastRatio("#E6E5E2", "#FBFAF7")).toBeCloseTo(1.2, 1)
        expect(tracks(withBorder("#E6E5E2"))).toHaveLength(1)
        expect(contrastRatio("#D0CFCD", "#FBFAF7")).toBeGreaterThanOrEqual(1.4)
        expect(tracks(withBorder("#D0CFCD"))).toEqual([])
    })

    it("treats the tint, a color-mix of two contract variables, as the contract's own once both are declared", () => {
        const fixed = declared.replaceAll('class="w-11 h-6 c-muted-bg', `class="w-11 h-6 ${TINT}`)
        const issues = validate(fixed, settings, { mode: "initial" })
        expect(ofKind(issues, "color").filter((issue) => issue.message.includes("color-mix"))).toEqual([])
        expect(ofKind(issues, "contract-variable")).toEqual([])
        expect(ofKind(issues, "switch-track")).toEqual([])
        // Without --c-card declared it paints nothing, and the check says what to declare
        const [missing] = ofKind(validate(fixed.replace(/; --c-card: #[0-9A-Fa-f]{6}/, ""), settings, { mode: "initial" }), "contract-variable")
        expect(missing.message).toMatch(/--c-card: #FBFAF7/i)
    })

    it("falls back to a card-colored track with a 1px outline, the lightest tint of the muted text color that shows, when no fill does both", () => {
        // A gray on color #B0B0B0 on white leaves no room between them for 1.4:1 and 2:1 (2.17:1 apart), and
        // isn't pale, so no fill goes past it either
        const gray = { ...settings, colors: { ...settings.colors, primary: "#B0B0B0", card: "#FFFFFF", mutedForeground: "#808080", border: "#E5E5E5", input: "#E5E5E5" } }
        const style = /<style>[\s\S]*?<\/style>/.exec(RUN4_SETTINGS_INITIAL)![0].replace("</style>", "[data-generated-ui] { --c-primary: #B0B0B0; --c-muted-foreground: #808080; --c-card: #FFFFFF }\n</style>")
        const html = `<div data-generated-ui>${style}<div class="c-bg c-fg"><section id="alerts" class="bg-white p-4"><label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 c-muted-bg c-border rounded-full peer-checked:!bg-[var(--c-primary)]"></div></label></section></div></div>`
        const [issue] = tracks(html, gray)
        expect(issue.repairable).toBe(true)
        expect(issue.message).toMatch(/Draw the off track in bg-\[var\(--c-card\)\] \(#FFFFFF, the card's own color, outlined: the card and the on color #B0B0B0 are 2\.17:1 apart, too close for a fill between them that shows on the card at 1\.4:1 and stands 2:1 from on\) in place of its c-muted-bg, which would win over it, with a 1px outline: !border !border-\[color-mix\(in_srgb,var\(--c-muted-foreground\)_30%,var\(--c-card\)\)\] \(#D9D9D9, 1\.41:1 on the card\), declared on \[data-generated-ui\]\. Give its knob a neutral fill/)
        // Done as it says, the outline shows where the switch is (the ! wins over its c-border)
        expect(tracks(html.replace("w-11 h-6 c-muted-bg", "w-11 h-6 bg-[var(--c-card)] border !border-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]"), gray)).toEqual([])
    })

    it("passes what turns on like a switch but isn't one: radio cards, a filter chip, a custom checkbox or radio dot", () => {
        // A real off switch on this card, its sr-only label inside it, as the control
        expect(tracks(onCard(offTrack))).toHaveLength(1)
        // A plan picker's radio cards, with the card's own fill
        const radioCard = (name: string) => `<label><input type="radio" name="plan" class="peer sr-only"><div class="c-card-bg c-card-fg border c-border rounded-lg p-4 peer-checked:!bg-[var(--c-primary)]">${name}</div></label>`
        expect(tracks(onCard(radioCard("Office Foliage") + radioCard("Team")))).toEqual([])
        // A filter chip: its label is its own text
        expect(tracks(onCard('<label><input type="checkbox" class="peer sr-only"><span class="px-3 py-1 rounded-full border c-border peer-checked:!bg-[var(--c-primary)]">Organic</span></label>'))).toEqual([])
        // A custom checkbox's box and a radio's dot are as tall as they're wide
        expect(tracks(onCard('<label class="flex gap-2"><input type="checkbox" class="peer sr-only"><div class="w-4 h-4 rounded border c-border c-card-bg peer-checked:!bg-[var(--c-primary)]"></div><span>Email me</span></label>'))).toEqual([])
        expect(tracks(onCard('<label class="flex gap-2"><input type="radio" name="size" class="peer sr-only"><div class="size-4 rounded-full border c-border peer-checked:!bg-[var(--c-primary)]"></div><span>Small</span></label>'))).toEqual([])
    })

    it("reads a track's border as it's drawn on the card, so border-transparent or border-black/5 doesn't set it apart", () => {
        const roleSwitch = (classes: string) => onCard(`<button type="button" role="switch" aria-checked="false" class="relative inline-flex h-6 w-11 rounded-full ${classes} c-muted-bg"><span class="h-5 w-5 rounded-full c-card-bg"></span></button>`)
        expect(tracks(roleSwitch(""))).toHaveLength(1)
        expect(tracks(roleSwitch("border-2 border-transparent"))).toHaveLength(1)
        expect(tracks(roleSwitch("border border-black/5"))).toHaveLength(1)
        // Drawn in a color that shows, a border does
        expect(tracks(roleSwitch("border !border-[var(--c-muted-foreground)]"))).toEqual([])
    })

    it("changes a fill the page's own CSS or an inline style sets where it's set, and doesn't send it to the repair", () => {
        const fromRule = onCard('<style>[data-generated-ui] .switch-track { background-color: #EEEDEA }</style><button type="button" role="switch" aria-checked="false" class="switch-track h-6 w-11 rounded-full"></button>')
        const [rule] = tracks(fromRule)
        expect(rule.message).toMatch(/Draw the off track in color-mix\(in srgb, var\(--c-muted-foreground\) 30%, var\(--c-card\)\) \(#D0CFCD, 1\.49:1 on the card, 3\.62:1 from the on color #4F6F52\): its fill comes from the page's own CSS or an inline style, so change it there, since a class beside it would lose, declared on \[data-generated-ui\]\.$/)
        // No class swap fixes it in place, and this contract's border color is too faint to offer a border
        expect(rule.repairable).toBeUndefined()
        const [inline] = tracks(onCard('<button type="button" role="switch" aria-checked="false" class="h-6 w-11 rounded-full" style="background-color: #EEEDEA"></button>'))
        expect(inline.message).toContain("its fill comes from the page's own CSS or an inline style")
        // A class added beside the rule loses, and isn't then named as the track's fill
        const [after] = tracks(fromRule.replace('class="switch-track', `class="switch-track ${TINT}`))
        expect(after.message).toContain("its fill comes from the page's own CSS or an inline style")
        // A track with no fill of its own takes the class as it is
        const [bare] = tracks(onCard('<button type="button" role="switch" aria-checked="false" class="h-6 w-11 rounded-full"></button>'))
        expect(bare).toMatchObject({ repairable: true })
        expect(bare.message).toMatch(/Draw the off track in bg-\[color-mix\(in_srgb,var\(--c-muted-foreground\)_30%,var\(--c-card\)\)\] \(#D0CFCD, 1\.49:1 on the card, 3\.62:1 from the on color #4F6F52\), declared on \[data-generated-ui\]\.$/)
    })

    it("offers a 1px border too when the contract's border color shows on the card", () => {
        // #9A9893 shows on the card (2.98:1) but is too close to the on color (1.96:1) to fill the track
        const darkBorder = { ...settings, colors: { ...settings.colors, border: "#9A9893" } }
        // The page made on that contract: its .c-border class (on each track) in the same color
        const page = RUN4_SETTINGS_INITIAL.replace(".c-border { border-color: #DAD9D7; }", ".c-border { border-color: #9A9893; }")
        const [issue] = ofKind(validate(page, darkBorder, { mode: "initial" }), "switch-track")
        expect(suggested(issue).swap).toBe(TINT)
        // With the declaration the border needs, since the page doesn't declare --c-border either
        expect(issue.message).toMatch(/in place of its c-muted-bg, which would win over it, and add \[data-generated-ui\] \{ --c-muted-foreground: #6B6A6B; --c-card: #FBFAF7 \} to the <style> block, since the page doesn't declare them\. Or instead keep the track's fill and give the track a 1px border: !border !border-\[var\(--c-border\)\] \(#9A9893, \d+\.\d\d:1\), and add \[data-generated-ui\] \{ --c-border: #9A9893 \} to the <style> block, since the page doesn't declare it\.$/)
        // Done as it says, the switch shows and no variable is left undeclared
        const bordered = page.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 c-muted-bg !border !border-[var(--c-border)]').replace("</style>", "[data-generated-ui] { --c-border: #9A9893 }\n</style>")
        const after = validate(bordered, darkBorder, { mode: "initial" })
        expect(ofKind(after, "switch-track")).toEqual([])
        expect(ofKind(after, "contract-variable")).toEqual([])
    })

    it("passes a track whose fill or border shows on the card and looks off, and not one whose border is as faint as its fill", () => {
        // Its tracks already carry c-border, but that color is 1.35:1 on this card: a width alone doesn't do
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 c-muted-bg border'))).toHaveLength(1)
        // A border in a color that shows does, here an important one over the c-border it keeps
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 c-muted-bg border !border-[var(--c-muted-foreground)]'))).toEqual([])
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', `class="w-11 h-6 ${TINT}`))).toEqual([])
        // The muted text color shows on the card (5.16:1), but off and on look alike (1.05:1)
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 bg-[var(--c-muted-foreground)]')).map((issue) => issue.key)).toEqual(["switch-track|alike|#6B6A6B|#4F6F52"])
        // The contract's border color alone is too faint on this card (1.35:1)
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 bg-[var(--c-border)]'))).toHaveLength(1)
        // A border the element's own .c-* fill can't beat: c-border wins over a layered border color
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 c-muted-bg border border-[var(--c-muted-foreground)]'))).toHaveLength(1)
    })

    it("names every fill to replace, since bg-white comes after bg-[…] in Tailwind's layer, and reads the track as Tailwind draws it", () => {
        const [both] = tracks(onCard('<label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 bg-white c-secondary-bg rounded-full peer-checked:!bg-[var(--c-primary)]"></div></label>'))
        expect(both.message).toMatch(/Draw the off track in bg-\[color-mix\(in_srgb,var\(--c-muted-foreground\)_30%,var\(--c-card\)\)\] \(#D0CFCD, 1\.49:1 on the card, 3\.62:1 from the on color #4F6F52\) in place of its bg-white and c-secondary-bg, all of them, since one left beside it can win over it, declared on \[data-generated-ui\]\./)
        // Done as an old message said, only the c-* fill replaced: bg-white still wins, whatever the class order
        for (const classes of [`bg-white ${TINT}`, `${TINT} bg-white`, `bg-transparent ${TINT}`]) {
            expect(tracks(onCard(`<label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 ${classes} rounded-full peer-checked:!bg-[var(--c-primary)]"></div></label>`))).toHaveLength(1)
        }
        // Done as the new one says, it shows
        expect(tracks(onCard(`<label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 ${TINT} rounded-full peer-checked:!bg-[var(--c-primary)]"></div></label>`))).toEqual([])
    })

    it("passes a role=\"switch\" row that holds its label beside a track that shows", () => {
        const row = onCard('<button type="button" role="switch" aria-checked="false" class="flex items-center justify-between w-full py-3"><span class="t-body">Email me about orders</span><span class="relative inline-flex h-6 w-11 rounded-full bg-[var(--c-muted-foreground)]"><span class="h-5 w-5 rounded-full c-card-bg"></span></span></button>')
        expect(tracks(row)).toEqual([])
        expect(needsRepair(validate(row, settings, { mode: "initial" }))).toBe(false)
        // The track itself as the role="switch", with its label read by screen readers only: still checked
        expect(tracks(onCard('<button type="button" role="switch" aria-checked="false" class="h-6 w-11 rounded-full c-secondary-bg"><span class="sr-only">Email me</span></button>'))).toHaveLength(1)
    })

    it("names a color that shows on every faint track's card, not only the first's", () => {
        // A border and input color that shows on the card (1.46:1) but not on a muted panel (1.30:1)
        const pale = { ...settings, colors: { ...settings.colors, border: "#D2D1CF", input: "#D2D1CF" } }
        const track = '<label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 c-secondary-bg rounded-full peer-checked:!bg-[var(--c-primary)]"></div></label>'
        const html = `<div data-generated-ui>${/<style>[\s\S]*?<\/style>/.exec(declared)![0]}<div class="c-bg c-fg"><section id="prefs" class="c-card-bg p-4">${track}</section><section id="privacy" class="c-muted-bg p-4">${track}</section></div></div>`
        const [issue] = ofKind(validate(html, pale, { mode: "initial" }), "switch-track")
        expect(issue.count).toBe(2)
        // A tint of the muted text color, as strong as the muted panel needs
        const fix = suggested(issue)
        expect(fix.swap).toMatch(/^bg-\[color-mix\(in_srgb,var\(--c-muted-foreground\)_\d+%,var\(--c-card\)\)\]$/)
        expect(fix.card).toBeGreaterThanOrEqual(1.4)
        expect(contrastRatio(fix.hex, "#EEEDEA")).toBeGreaterThanOrEqual(1.4)
        // Nor is the border offered, which wouldn't show on the muted panel
        expect(issue.message).not.toContain("1px border")
        // Done as it says, neither track is flagged
        expect(ofKind(validate(html.replaceAll("w-11 h-6 c-secondary-bg", `w-11 h-6 ${fix.swap}`), pale, { mode: "initial" }), "switch-track")).toEqual([])
    })

    it("changes a track that the page's own CSS makes transparent where it's set: a class beside it can't paint", () => {
        const [issue] = tracks(onCard('<style>[data-generated-ui] button { background: none; }</style><button type="button" role="switch" aria-checked="false" class="h-6 w-11 rounded-full c-secondary-bg"></button>'))
        expect(issue.message).toContain("its fill comes from the page's own CSS or an inline style, so change it there")
        expect(issue.repairable).toBeUndefined()
    })

    it("gives a light card's switch its own lighter tint and a dark band's its own, never one fill past either on color", () => {
        const band = `<div class="w-11 h-6 bg-white/10 rounded-full peer-checked:!bg-[var(--c-primary)]"></div>`
        const style = /<style>[\s\S]*?<\/style>/.exec(declared)![0].replace("</style>", `[data-generated-ui] { --c-foreground: ${settings.colors.foreground} }\n</style>`)
        const html = `<div data-generated-ui>${style}<div class="c-bg c-fg"><section id="prefs" class="c-card-bg p-4">${offTrack}</section><aside id="team" class="bg-[var(--c-foreground)] p-4"><label class="relative inline-flex"><input type="checkbox" class="peer sr-only">${band}</label></aside></div></div>`
        const [card, dark, ...others] = tracks(html)
        expect(others).toEqual([])
        // The card's: the 30% tint, lighter than on as the card is, with the card's own figures
        expect(card).toMatchObject({ repairable: true, count: 1, key: "switch-track|faint|#EEEDEA|#FBFAF7|#FBFAF7|#4F6F52" })
        expect(suggested(card)).toEqual({ swap: TINT, hex: "#D0CFCD", card: 1.49, on: 3.62, onColor: "#4F6F52" })
        // The band's (#1D1D1F) is darker than on, so its off track has to be darker than on too, and every
        // gray in this contract (its border, input and muted text, and the tints toward the card) is lighter.
        // Nothing does, and the card's own color would be past on: a plain warning, where a fill for both
        // would have put the tint past on on the band
        for (const hex of [settings.colors.border, settings.colors.input, settings.colors.mutedForeground]) expect(luminance(hex)).toBeGreaterThan(luminance("#4F6F52"))
        expect(dark).toMatchObject({ count: 1, key: "switch-track|faint|#343435|#1D1D1F|#1D1D1F|#4F6F52" })
        expect(dark.repairable).toBeUndefined()
        expect(dark.message).toContain("the card's own color (#FBFAF7) with an outline would show by itself on #1D1D1F, past #4F6F52 and heavier than it there")
        // Done as the card's says, only the band's is left
        expect(tracks(html.replace("w-11 h-6 c-muted-bg", `w-11 h-6 ${TINT}`)).map((issue) => issue.key)).toEqual(["switch-track|faint|#343435|#1D1D1F"])
    })

    it("names a fill whose variable the page doesn't declare, which would win over the tint once declared", () => {
        // Run 6's settings, with its --c-border declaration dropped, as a model that forgets one would
        const page = "eval-2026-12-04b/settings-form-initial.html"
        const request = evalRequestFor(page)
        const html = readFileSync(new URL(`./__fixtures__/${page}`, import.meta.url), "utf8").replace(/\n\s*--c-border: #DAD9D7;/, "")
        const before = validate(html, request.contract, validationContextFor(request))
        const [issue] = ofKind(before, "switch-track")
        expect(issue.message).toContain(`Draw the off track in ${TINT} (#D0CFCD, 1.49:1 on the card, 3.62:1 from the on color #4F6F52) in place of its bg-[var(--c-border)], declared on [data-generated-ui].`)
        expect(ofKind(before, "contract-variable")[0].message).toContain("--c-border: #DAD9D7")
        // Done as both say, the switch shows: bg-[var(--c-border)] no longer sits beside the tint to win over it
        const fixed = html.replaceAll("w-11 h-6 bg-[var(--c-border)]", `w-11 h-6 ${TINT}`).replace("--c-card: #FBFAF7;", "--c-card: #FBFAF7;\n      --c-border: #DAD9D7;")
        const after = validate(fixed, request.contract, validationContextFor(request))
        expect(ofKind(after, "switch-track")).toEqual([])
        expect(ofKind(after, "contract-variable")).toEqual([])
    })

    it("reads the on color a switch turns to from checked:, aria-checked: and data-[state=checked]:, not only peer-checked:", () => {
        const style = /<style>[\s\S]*?<\/style>/.exec(declared)![0].replace("</style>", `[data-generated-ui] { --c-accent: ${settings.colors.accent} }\n</style>`)
        const page = (control: string) => `<div data-generated-ui>${style}<div class="c-bg c-fg"><section id="alerts" class="c-card-bg p-4">${control}</section></div></div>`
        // Off in the muted text color, on in the accent: 2.30:1 apart, which is enough
        expect(contrastRatio(settings.colors.mutedForeground, settings.colors.accent)).toBeGreaterThanOrEqual(2)
        for (const control of [
            '<input type="checkbox" role="switch" aria-label="Email me" class="appearance-none w-11 h-6 rounded-full bg-[var(--c-muted-foreground)] checked:!bg-[var(--c-accent)]">',
            '<button type="button" role="switch" aria-checked="false" aria-label="Email me" class="w-11 h-6 rounded-full bg-[var(--c-muted-foreground)] aria-checked:!bg-[var(--c-accent)]"></button>',
            '<button type="button" role="switch" aria-checked="false" aria-label="Email me" class="w-11 h-6 rounded-full bg-[var(--c-muted-foreground)] data-[state=checked]:!bg-[var(--c-accent)]"></button>',
        ]) expect(tracks(page(control)), control).toEqual([])
        // Read as the primary it would be alike (1.05:1), as a peer-checked: track turning on to the primary is
        const [alike] = tracks(page('<input type="checkbox" role="switch" aria-label="Email me" class="appearance-none w-11 h-6 rounded-full bg-[var(--c-muted-foreground)] checked:!bg-[var(--c-primary)]">'))
        expect(alike.key).toBe(`switch-track|alike|#6B6A6B|${settings.colors.primary.toUpperCase()}`)
    })

    it("leaves a switch that's on alone", () => {
        expect(tracks(`<div data-generated-ui><style>.c-card-bg { background-color: #FBFAF7 } .c-muted-bg { background-color: #EEEDEA }</style><div class="c-card-bg"><button role="switch" aria-checked="true" class="c-muted-bg w-10 h-6"></button></div></div>`)).toEqual([])
        expect(tracks(`<div data-generated-ui><style>.c-card-bg { background-color: #FBFAF7 } .c-muted-bg { background-color: #EEEDEA }</style><div class="c-card-bg"><button role="switch" data-state="checked" class="c-muted-bg w-10 h-6"></button></div></div>`)).toEqual([])
    })

    it("reads an off fill written under aria-[checked=false]: or data-[state=unchecked]:, names it to replace, and passes one that shows", () => {
        const button = (classes: string, state = 'aria-checked="false"') => `<button type="button" role="switch" ${state} aria-label="Email me" class="relative inline-flex w-11 h-6 rounded-full ${classes}"><span class="block h-5 w-5 rounded-full bg-white"></span></button>`
        // The prompt's role="switch", its off fill under a variant: run 4's border color, 1.35:1 on the card
        const faint = onCard(button("aria-[checked=false]:bg-[var(--c-border)] aria-[checked=true]:!bg-[var(--c-primary)]"))
        const [issue, ...others] = tracks(faint)
        expect(others).toEqual([])
        expect(issue).toMatchObject({ repairable: true, key: "switch-track|faint|#DAD9D7|#FBFAF7" })
        expect(issue.message).toContain(`Draw the off track in ${TINT} (#D0CFCD, 1.49:1 on the card, 3.62:1 from the on color #4F6F52) in place of its aria-[checked=false]:bg-[var(--c-border)],`)
        // Done as it says, the switch shows: before, a class added beside the variant passed here and lost in the browser
        expect(tracks(faint.replace("aria-[checked=false]:bg-[var(--c-border)]", TINT))).toEqual([])
        expect(tracks(faint.replace("aria-[checked=false]:bg-[var(--c-border)]", `aria-[checked=false]:bg-[var(--c-border)] ${TINT}`))).toHaveLength(1)
        // A shadcn switch whose off fill shows, and stands apart from on, isn't flagged for a fill it has
        expect(tracks(onCard(button(`data-[state=unchecked]:${TINT} data-[state=checked]:!bg-[var(--c-primary)]`, 'data-state="unchecked"')))).toEqual([])
    })

    it("chooses the off track against the on color the page paints once it declares it, an undeclared var(--c-accent) too", () => {
        expect(declared).not.toContain("--c-accent")
        const page = onCard(offTrack.replace("peer-checked:!bg-[var(--c-primary)]", "peer-checked:!bg-[var(--c-accent)]"))
        const issues = validate(page, settings, { mode: "initial" })
        expect(ofKind(issues, "contract-variable")).toHaveLength(1)
        const [issue] = ofKind(issues, "switch-track")
        // The tan accent is 2.25:1 from the card: too close for a fill between them, so an outline, not
        // the dark muted text color a fill past it would take
        const accent = settings.colors.accent.toUpperCase()
        expect(issue.message).toContain(`the card and the on color ${accent} are 2.25:1 apart`)
        const outline = outlined(issue)
        expect(outline.ratio).toBeGreaterThanOrEqual(1.4)
        // Both messages done as they say: the outlined track, and the variable declared
        const repaired = page.replace("c-muted-bg rounded-full", `bg-[var(--c-card)] border ${outline.stroke} rounded-full`).replace("</style>", `[data-generated-ui] { --c-accent: ${accent} }\n</style>`)
        expect(validate(repaired, settings, { mode: "initial" }).filter((found) => found.kind === "switch-track" || found.kind === "contract-variable")).toEqual([])
    })

    it("names every flagged track's fills, not only the first's, so none is left to win over the fix", () => {
        const page = onCard(`${offTrack.replace("c-muted-bg", "bg-[var(--c-border)]")}${offTrack}`)
        const [issue] = tracks(page)
        expect(issue.count).toBe(2)
        expect(issue.message).toContain(`Draw the off track in ${TINT} (#D0CFCD, 1.49:1 on the card, 3.62:1 from the on color #4F6F52) in place of its bg-[var(--c-border)] and c-muted-bg, all of them, since one left beside it can win over it`)
        expect(tracks(page.replace("bg-[var(--c-border)] rounded-full", `${TINT} rounded-full`).replace("c-muted-bg rounded-full", `${TINT} rounded-full`))).toEqual([])
    })

    it("gives a switch on a colored band a fix of its own, and says so when nothing in the contract shows there rather than offer an outline lost on it", () => {
        const dense = evalRequestFor("eval-2026-12-05/dense-dashboard-initial.html")
        const style = /<style>[\s\S]*?<\/style>/.exec(readFileSync(new URL("./__fixtures__/eval-2026-12-05/dense-dashboard-initial.html", import.meta.url), "utf8"))![0]
        const peer = (track: string, on: string) => `<label class="relative inline-flex"><input type="checkbox" class="sr-only peer"><div class="w-11 h-6 rounded-full ${track} ${on}"></div></label>`
        // A white card's switch, and one on the primary band (#0F766E) that turns on to the pale accent
        const page = `<div data-generated-ui>${style}<aside id="side" class="c-primary-bg p-4">${peer("bg-white/20", "peer-checked:!bg-[var(--c-accent)]")}</aside><main class="c-bg"><section id="alerts" class="c-card-bg p-6"><h2>Alerts</h2>${peer("c-muted-bg", "peer-checked:!bg-[var(--c-primary)]")}</section></main></div>`
        const [card, band, ...others] = ofKind(validate(page, dense.contract, { mode: "initial", pageKind: "dashboard" }), "switch-track")
        expect(others).toEqual([])
        // The card's switch keeps the tint it would get on its own, not the outline that no fill for both forced
        expect(card).toMatchObject({ repairable: true, key: "switch-track|faint|#F1F5F9|#FFFFFF" })
        expect(card.message).toContain("Draw the off track in bg-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))] (#D1D4D9, 1.49:1 on the card, 3.68:1 from the on color #0F766E)")
        // On the band, nothing does: no neutral darker than its pale-teal on shows there, and the card's own
        // white would show by itself and look like on (1.48:1). A plain warning that says what would
        expect(band.key).toBe("switch-track|looks-on|#3F918B")
        expect(band.repairable).toBeUndefined()
        expect(band.message).toContain("Nothing in the contract draws an off track there that shows on its card at 1.4:1 and stands 2:1 from #5EEAD4 on the card's side of it, and the card's own color (#FFFFFF) with an outline would show by itself on #0F766E, 1.48:1 from #5EEAD4, so off and on would look alike there: set the switch on a card of its own")
        expect(band.message).not.toContain("knob")
    })

    // A peer switch with a white after: knob, its track painted `fill` when off
    const knobbed = (fill: string, on = "peer-checked:!bg-[var(--c-primary)]") => `<label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 ${fill} rounded-full ${on} after:absolute after:h-5 after:w-5 after:rounded-full after:bg-white"><span class="sr-only">Email me</span></div></label>`
    // Run 4's contract with these colors, and a page on it that paints its card and accent and declares its variables
    const paletted = (colors: Partial<typeof settings.colors>) => ({ ...settings, colors: { ...settings.colors, ...colors } })
    const pageOn = (contract: typeof settings, body: string) => {
        const { primary, accent, card, mutedForeground, border, input } = contract.colors
        return `<div data-generated-ui><style>.c-card-bg { background-color: ${card}; } .c-accent-bg { background-color: ${accent}; } [data-generated-ui] { --c-primary: ${primary}; --c-accent: ${accent}; --c-card: ${card}; --c-muted-foreground: ${mutedForeground}; --c-border: ${border}; --c-input: ${input} }</style>${body}</div>`
    }
    // Run 6b's dense dashboard: white cards, a teal primary (#0F766E) and a pale-teal accent (#5EEAD4)
    const dense = evalRequestFor("eval-2026-12-05/dense-dashboard-initial.html")
    const denseOn = (body: string) => `<div data-generated-ui>${/<style>[\s\S]*?<\/style>/.exec(readFileSync(new URL("./__fixtures__/eval-2026-12-05/dense-dashboard-initial.html", import.meta.url), "utf8"))![0]}${body}</div>`
    const denseTracks = (html: string) => ofKind(validate(html, dense.contract, { mode: "initial", pageKind: "dashboard" }), "switch-track")

    it("keeps run 5's beige switches outlined beside a switch on a dark band, which gets a fill of its own, never the dark gray for all", () => {
        const page = "eval-2026-12-04/workflow-settings.html"
        const request = evalRequestFor(page)
        // Run 5's page with one more switch, in an aside painted its own text color (#343036)
        const html = readFileSync(new URL(`./__fixtures__/${page}`, import.meta.url), "utf8").replace(/<\/footer>\s*<\/div>\s*$/, `</footer><aside id="team" class="bg-[#343036] p-4">${knobbed("bg-white/10")}</aside></div>`)
        const [beige, dark, ...others] = ofKind(validate(html, request.contract, validationContextFor(request)), "switch-track")
        expect(others).toEqual([])
        // The card's three keep the outline they get on their own, not the muted text color that one fill
        // for all four would take, darker than their terracotta on
        expect(beige).toMatchObject({ repairable: true, count: 3, key: "switch-track|faint|#E0D4C8|#E3D6C9|#E3D6C9|#C58066" })
        expect(outlined(beige)).toEqual({ card: "#E3D6C9", stroke: "!border-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]", hex: "#BCB1A9", ratio: 1.47 })
        expect(beige.message).not.toContain("Draw the off track in bg-[var(--c-muted-foreground)]")
        // The aside's, on a band darker than on, takes a gray darker than on, its own side, with its own figures
        expect(dark).toMatchObject({ repairable: true, count: 1, key: "switch-track|faint|#48454A|#343036|#343036|#C58066" })
        expect(suggested(dark)).toEqual({ swap: "bg-[var(--c-muted-foreground)]", hex: "#615C5E", card: 1.97, on: 2.08, onColor: "#C58066" })
    })

    it("gives a card's switch its own fix when a switch on a colored band shares its problem and nothing does for both", () => {
        const page = denseOn(`<aside id="side" class="c-primary-bg p-4">${knobbed("bg-white/10", "peer-checked:!bg-[var(--c-accent)]")}</aside><main class="c-bg"><section id="alerts" class="c-card-bg p-6"><h2>Alerts</h2>${knobbed("c-muted-bg")}</section></main>`)
        const [band, card, ...others] = denseTracks(page)
        expect(others).toEqual([])
        // Both faint, but the card's still takes the tint it would on its own, and is sent to the repair
        expect(card).toMatchObject({ repairable: true, count: 1, key: "switch-track|faint|#F1F5F9|#FFFFFF|#FFFFFF|#0F766E" })
        expect(card.message).toMatch(/^1 switch track \(in #alerts, turning on with peer-checked:!bg-\[var\(--c-primary\)\]\) /)
        expect(suggested(card)).toEqual({ swap: "bg-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]", hex: "#D1D4D9", card: 1.49, on: 3.68, onColor: "#0F766E" })
        // Only the band's is a plain warning, and it's about the band alone
        expect(band).toMatchObject({ count: 1, key: "switch-track|faint|#27847D|#0F766E|#0F766E|#5EEAD4" })
        expect(band.repairable).toBeUndefined()
        // Each message names its switch by the class it turns on with, since the two take fixes of their own
        expect(band.message).toMatch(/^1 switch track \(in #side, turning on with peer-checked:!bg-\[var\(--c-accent\)\]\) .* Nothing in the contract draws an off track there that shows on its card at 1\.4:1 and stands 2:1 from #5EEAD4/)
    })

    it("gives switches on one card that turn on to different colors each their own fill, with their own figures, not one outline for both", () => {
        // A teal on (5.47:1 from the white card) leaves room for a lighter gray; the pale accent (1.48:1) takes a darker one
        const page = denseOn(`<main class="c-bg"><section id="alerts" class="c-card-bg p-6"><h2>Alerts</h2>${knobbed("c-muted-bg")}${knobbed("c-muted-bg", "peer-checked:!bg-[var(--c-accent)]")}</section></main>`)
        const [teal, pale, ...others] = denseTracks(page)
        expect(others).toEqual([])
        expect(teal.key).toBe("switch-track|faint|#F1F5F9|#FFFFFF|#FFFFFF|#0F766E")
        expect(suggested(teal)).toEqual({ swap: "bg-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]", hex: "#D1D4D9", card: 1.49, on: 3.68, onColor: "#0F766E" })
        expect(pale.key).toBe("switch-track|faint|#F1F5F9|#FFFFFF|#FFFFFF|#5EEAD4")
        // Both in #alerts: each message names its switch by the class it turns on with
        expect(teal.message).toMatch(/^1 switch track \(in #alerts, turning on with peer-checked:!bg-\[var\(--c-primary\)\]\) /)
        expect(pale.message).toMatch(/^1 switch track \(in #alerts, turning on with peer-checked:!bg-\[var\(--c-accent\)\]\) /)
        expect(suggested(pale)).toEqual({ swap: "bg-[var(--c-muted-foreground)]", hex: "#677180", card: 4.94, on: 3.34, onColor: "#5EEAD4" })
        expect(luminance("#677180")).toBeLessThan(luminance("#5EEAD4"))
        // Done as each says, neither is flagged
        const fixed = page.replace("c-muted-bg rounded-full peer-checked:!bg-[var(--c-primary)]", `${suggested(teal).swap} rounded-full peer-checked:!bg-[var(--c-primary)]`).replace("c-muted-bg rounded-full peer-checked:!bg-[var(--c-accent)]", `${suggested(pale).swap} rounded-full peer-checked:!bg-[var(--c-accent)]`)
        expect(denseTracks(fixed)).toEqual([])
    })

    it("outlines in the faintest gray that shows on the card, a tint before a darker border color, and names the border as the track's alternative", () => {
        // Sky-500 on a white card (2.77:1) leaves no room for a fill. Gray-400 borders show (2.54:1), but a
        // 30% tint of the muted text color is enough (1.47:1)
        const sky = paletted({ card: "#FFFFFF", primary: "#0EA5E9", border: "#9CA3AF", input: "#E5E7EB", mutedForeground: "#6B7280" })
        const [issue] = tracks(pageOn(sky, `<section id="alerts" class="c-card-bg p-4">${knobbed(`bg-[${sky.colors.muted}]`)}</section>`), sky)
        expect(outlined(issue)).toEqual({ card: "#FFFFFF", stroke: "!border-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]", hex: "#D3D5D9", ratio: 1.47 })
        expect(issue.message).toMatch(/so the handle shows on the card-colored track\. Or instead keep the track's fill and give the track a 1px border: !border !border-\[var\(--c-border\)\] \(#9CA3AF, 2\.54:1\), declared on \[data-generated-ui\], with its knob as it is\.$/)
    })

    it("draws a track on a band that the card's own color shows on in that color, with no outline to add", () => {
        // A crimson on (#B21047) over a bright green band: no gray fits there, but the card's white shows on
        // the band (1.70:1) and stands apart from on
        const green = paletted({ card: "#FEFEFE", primary: "#B21047", accent: "#06E286", mutedForeground: "#757279", border: "#D4CEDA", input: "#D4CEDA" })
        const [issue] = tracks(pageOn(green, `<aside id="band" class="c-accent-bg p-4">${knobbed("bg-[#06E286]")}</aside>`), green)
        expect(suggested(issue)).toEqual({ swap: "bg-[var(--c-card)]", hex: "#FEFEFE", card: 1.7, on: 6.81, onColor: "#B21047" })
        expect(issue.message).not.toContain("outline")
        expect(issue.message).not.toContain("knob")
    })

    it("gives an outlined track's knob a gray: a tint of the muted text color when that's itself a color", () => {
        // Muted text derived from a navy text color (#606F9D, 0.074 chroma): the knob takes 60% of it toward
        // the card, a gray (0.040) that shows on the card-colored track (2.34:1)
        const navy = paletted({ card: "#FFFFFF", primary: "#0EA5E9", accent: "#0EA5E9", mutedForeground: "#606F9D", border: "#E2E8F0", input: "#E2E8F0" })
        const [issue] = tracks(pageOn(navy, `<section id="alerts" class="c-card-bg p-4">${knobbed(`bg-[${navy.colors.muted}]`)}</section>`), navy)
        expect(chroma("#606F9D")).toBeGreaterThanOrEqual(0.05)
        expect(issue.message).toContain("Give its knob a neutral fill when off, bg-[color-mix(in_srgb,var(--c-muted-foreground)_60%,var(--c-card))] (#A0A9C4)")
        expect(chroma("#A0A9C4")).toBeLessThan(0.05)
        expect(contrastRatio("#A0A9C4", "#FFFFFF")).toBeGreaterThanOrEqual(1.4)
        expect(issue.message).not.toContain("(#606F9D)")
    })

    it("outlines a track the page's own CSS fills in CSS, its knob too, and reads that fix written as a border shorthand or in longhands", () => {
        const run5 = evalRequestFor("eval-2026-12-04/workflow-settings.html").contract
        // Run 5's beige contract with a border color that shows on its card (1.57:1)
        const beige = { ...run5, colors: { ...run5.colors, border: "#B9AB9E" } }
        const page = (css: string) => `<div data-generated-ui><style>.c-card-bg { background-color: #E3D6C9; } [data-generated-ui] { --c-primary: #C58066; --c-card: #E3D6C9; --c-muted-foreground: #615C5E; --c-border: #B9AB9E } ${css}</style><section id="alerts" class="c-card-bg p-4"><label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="switch-track w-11 h-6 rounded-full peer-checked:!bg-[var(--c-primary)] after:absolute after:h-5 after:w-5 after:rounded-full after:bg-white"><span class="sr-only">Email me</span></div></label></section></div>`
        const before = validate(page(".switch-track { background-color: #E0D4C8 }"), beige, { mode: "initial" })
        const [issue] = ofKind(before, "switch-track")
        // Sent to the repair for the border it offers; the outline and the knob are written as CSS, to change where they're set
        expect(issue.repairable).toBe(true)
        expect(issue.message).toContain("Draw the off track in var(--c-card) (#E3D6C9, the card's own color, outlined: the card and the on color #C58066 are 2.21:1 apart, too close for a fill between them that shows on the card at 1.4:1 and stands 2:1 from on), with a 1px solid color-mix(in srgb, var(--c-muted-foreground) 30%, var(--c-card)) border (#BCB1A9, 1.47:1 on the card): its fill comes from the page's own CSS")
        expect(issue.message).toContain("Give its knob a neutral fill when off too, var(--c-muted-foreground) (#615C5E), set where its white or card-colored fill is set, and keep that fill when on, so the handle shows on the card-colored track.")
        expect(issue.message).toContain("Or instead keep the track's fill and give the track a 1px border: !border !border-[var(--c-border)] (#B9AB9E, 1.57:1), declared on [data-generated-ui], with its knob as it is.")
        // Done where it's set, as a shorthand or in longhands, the switch shows, and the repair is kept
        for (const border of ["border: 1px solid color-mix(in srgb, var(--c-muted-foreground) 30%, var(--c-card))", "border-width: 1px; border-style: solid; border-color: color-mix(in srgb, var(--c-muted-foreground) 30%, var(--c-card))"]) {
            const after = validate(page(`.switch-track { background-color: var(--c-card); ${border} }`), beige, { mode: "initial" })
            expect(ofKind(after, "switch-track")).toEqual([])
            expect(repairIsBetter(before, after)).toBe(true)
        }
    })

    // Run 5's beige card and terracotta on, with a role="switch" track whose classes and page CSS are given
    const beigeSwitch = (classes: string, css = "") => `<div data-generated-ui><style>.c-card-bg { background-color: #E3D6C9; } .c-muted-bg { background-color: #E0D4C8; } [data-generated-ui] { --c-primary: #C58066; --c-card: #E3D6C9; --c-muted-foreground: #615C5E }${css}</style><section id="alerts" class="c-card-bg p-4"><button type="button" role="switch" aria-checked="false" class="relative w-11 h-6 rounded-full ${classes} aria-checked:!bg-[var(--c-primary)] after:absolute after:h-5 after:w-5 after:rounded-full after:bg-[var(--c-muted-foreground)] aria-checked:after:!bg-white"><span class="sr-only">Email me</span></button></section></div>`
    const BEIGE_STROKE = "!border-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))]"

    it("counts an outline's width only where it's drawn: border-0, border-none or the page's own border: 0 take a plain border away, not an !border", () => {
        const run5 = evalRequestFor("eval-2026-12-04/workflow-settings.html").contract
        const flagged = (classes: string, css?: string) => tracks(beigeSwitch(classes, css), run5).length
        // The outline as the check writes it, with the !, shows, and nothing takes its width away
        for (const css of ["", " button { border: 0 }", " [role=switch] { border-width: 0 }"]) {
            expect(flagged(`bg-[var(--c-card)] !border ${BEIGE_STROKE}`, css)).toBe(0)
            expect(flagged(`bg-[var(--c-card)] !border ${BEIGE_STROKE} border-0`, css)).toBe(0)
        }
        // A plain border is taken away by a border-0 or border-none, or by the page's own CSS, unlayered
        expect(flagged(`bg-[var(--c-card)] border ${BEIGE_STROKE}`)).toBe(0)
        expect(flagged(`bg-[var(--c-card)] border ${BEIGE_STROKE} border-0`)).toBe(1)
        expect(flagged(`bg-[var(--c-card)] border ${BEIGE_STROKE} border-none`)).toBe(1)
        expect(flagged(`bg-[var(--c-card)] border ${BEIGE_STROKE}`, " button { border: 0 }")).toBe(1)
        expect(flagged(`bg-[var(--c-card)] border ${BEIGE_STROKE}`, " [role=switch] { border-width: 0 }")).toBe(1)
        // So the message writes the outline's width with the ! too
        const [issue] = tracks(beigeSwitch("c-muted-bg border-0"), run5)
        expect(issue.message).toContain(`with a 1px outline: !border ${BEIGE_STROKE} (#BCB1A9, 1.47:1 on the card)`)
    })

    it("reads a border the page's own CSS mixes as the mix: a 10% mix is still faint, and the same mix written the other way round shows", () => {
        const run5 = evalRequestFor("eval-2026-12-04/workflow-settings.html").contract
        const mixed = (mix: string) => tracks(beigeSwitch("switch-track", ` .switch-track { background-color: var(--c-card); border: 1px solid ${mix} }`), run5).length
        expect(mixed("color-mix(in srgb, var(--c-muted-foreground) 10%, var(--c-card))")).toBe(1)
        expect(mixed("color-mix(in srgb, var(--c-muted-foreground) 30%, var(--c-card))")).toBe(0)
        expect(mixed("color-mix(in srgb, var(--c-card) 70%, var(--c-muted-foreground))")).toBe(0)
    })

    it("judges a track a gray line sets apart in the contract's border color, which the repair swaps that line for", () => {
        // Zinc-200 borders (#E4E4E7) are 1.26:1 on the white card: a gray-400 line shows (2.54:1), but the
        // repair swaps it for c-border, and the track would be faint again
        const zinc = paletted({ card: "#FFFFFF", muted: "#F4F4F5", border: "#E4E4E7", input: "#E4E4E7", mutedForeground: "#71717A", primary: "#0F766E" })
        const page = pageOn(zinc, `<section id="alerts" class="c-card-bg p-4">${knobbed("bg-[#F4F4F5] border border-gray-400")}</section>`).replace("</style>", " .c-border { border-color: #E4E4E7; }</style>")
        const before = validate(page, zinc, { mode: "initial" })
        expect(ofKind(before, "color").map((issue) => issue.message)).toEqual([expect.stringContaining("c-border in place of border-gray-400")])
        const [track, ...others] = ofKind(before, "switch-track")
        expect(others).toEqual([])
        expect(track).toMatchObject({ repairable: true, key: "switch-track|faint|#F4F4F5|#FFFFFF" })
        // Both done as they say, the switch shows, no gray line is left, and the repair is kept
        const after = validate(page.replace("bg-[#F4F4F5] border border-gray-400", `${suggested(track).swap} border c-border`), zinc, { mode: "initial" })
        expect(ofKind(after, "switch-track")).toEqual([])
        expect(ofKind(after, "color")).toEqual([])
        expect(repairIsBetter(before, after)).toBe(true)
        // Beside a color with the ! that wins over it, a gray line isn't what draws the border
        expect(tracks(page.replace("border border-gray-400", "border border-gray-400 !border-[var(--c-muted-foreground)]"), zinc)).toEqual([])
        // Nor beside an outline's, a color-mix() of the contract's variables with the !, as the check writes it
        expect(tracks(page.replace("bg-[#F4F4F5] border border-gray-400", "bg-[var(--c-card)] !border !border-[color-mix(in_srgb,var(--c-muted-foreground)_30%,var(--c-card))] border border-gray-400"), zinc)).toEqual([])
    })

    it("writes the fix apart for a track a class fills and one an inline style fills, on the same card", () => {
        const styled = '<label class="relative inline-flex"><input type="checkbox" class="peer sr-only"><div class="w-11 h-6 rounded-full peer-checked:!bg-[var(--c-primary)] after:absolute after:h-5 after:w-5 after:rounded-full after:bg-white" style="background-color: #F1F5F9"><span class="sr-only">Push me</span></div></label>'
        const [classFilled, inline, ...others] = denseTracks(denseOn(`<main class="c-bg"><section id="alerts" class="c-card-bg p-6"><h2>Alerts</h2>${knobbed("c-muted-bg")}${styled}</section></main>`))
        expect(others).toEqual([])
        // The class-filled one is a class swap, sent to the repair
        expect(classFilled).toMatchObject({ repairable: true, count: 1, key: "switch-track|faint|#F1F5F9|#FFFFFF|#FFFFFF|#0F766E" })
        expect(classFilled.message).toContain("in place of its c-muted-bg")
        expect(classFilled.message).not.toContain("the page's own CSS")
        // The inline one is changed where it's set
        expect(inline).toMatchObject({ count: 1, key: "switch-track|faint|#F1F5F9|#FFFFFF|#FFFFFF|#0F766E|css" })
        expect(inline.repairable).toBeUndefined()
        expect(inline.message).toContain("its fill comes from the page's own CSS or an inline style, so change it there")
    })

    it("offers a border with the !, which wins over a border color already on the track", () => {
        const sky = paletted({ card: "#FFFFFF", primary: "#0EA5E9", border: "#9CA3AF", input: "#E5E7EB", mutedForeground: "#6B7280" })
        for (const existing of ["border-2 border-transparent", "border border-black/5"]) {
            const page = pageOn(sky, `<section id="alerts" class="c-card-bg p-4">${knobbed(`bg-[${sky.colors.muted}] ${existing}`)}</section>`)
            const [issue] = tracks(page, sky)
            const [, offer] = /give the track a 1px border: (.+?) \(/.exec(issue.message)!
            expect(offer).toBe("!border !border-[var(--c-border)]")
            // Done as it says, beside the color it had, the switch shows
            expect(tracks(page.replace(existing, `${existing} ${offer}`), sky)).toEqual([])
        }
    })

    it("doesn't outline a track in the card's own color when that color is under 2:1 from on: a track on the page's background, the card's color close to it", () => {
        // On a white page, the card #DEDEDE is 1.35:1 from it, and a mid-gray on #A0A0A0 2.61:1: no fill fits
        // between white and on, and the card's color, which an outline would draw the track in, is 1.94:1 from on
        const gray = paletted({ background: "#FFFFFF", card: "#DEDEDE", primary: "#A0A0A0", mutedForeground: "#737373", border: "#E5E5E5", input: "#E5E5E5" })
        const page = pageOn(gray, `<main class="bg-white p-4">${knobbed("bg-[#F5F5F5]")}</main>`)
        const [issue] = tracks(page, gray)
        expect(issue.repairable).toBeUndefined()
        expect(issue.message).toContain("the card's own color (#DEDEDE), outlined, would be 1.94:1 from #A0A0A0, so off and on would look alike")
        // Outlined in the card's color all the same, off and on look alike
        expect(tracks(page.replace("bg-[#F5F5F5]", "bg-[var(--c-card)] !border !border-[var(--c-muted-foreground)]"), gray).map((found) => found.key)).toEqual(["switch-track|alike|#DEDEDE|#A0A0A0"])
    })

    it("doesn't offer a border that keeps a fill looking like on, and still checks that a bordered track looks off", () => {
        // A pale-teal on (#5EEAD4) on white: the track's #F4F4F5 is 1.35:1 from it, so a border alone leaves off and on alike
        const pale = paletted({ card: "#FFFFFF", muted: "#F4F4F5", primary: "#5EEAD4", border: "#9CA3AF", input: "#E5E7EB", mutedForeground: "#6B7280" })
        const page = pageOn(pale, `<section id="alerts" class="c-card-bg p-4">${knobbed("bg-[#F4F4F5]")}</section>`)
        const [issue] = tracks(page, pale)
        expect(issue.message).not.toContain("Or instead keep the track's fill")
        expect(tracks(page.replace("bg-[#F4F4F5]", "bg-[#F4F4F5] !border !border-[var(--c-border)]"), pale).map((found) => found.key)).toEqual(["switch-track|alike|#F4F4F5|#5EEAD4"])
        // Bordered, a pale-green fill looks on; a gray one 2:1 from on doesn't
        const teal = paletted({ card: "#FFFFFF", primary: "#0F766E", border: "#9CA3AF", input: "#E5E7EB", mutedForeground: "#6B7280" })
        const bordered = (fill: string) => tracks(pageOn(teal, `<section id="alerts" class="c-card-bg p-4">${knobbed(`${fill} !border !border-[var(--c-border)]`)}</section>`), teal).map((found) => found.key)
        expect(bordered("bg-[#BBF7D0]")).toEqual(["switch-track|looks-on|#BBF7D0"])
        expect(bordered("bg-[#F4F4F5]")).toEqual([])
    })

    it("names each on variant's knob when outlined tracks turn on in different ways", () => {
        const run5 = evalRequestFor("eval-2026-12-04/workflow-settings.html").contract
        const page = beigeSwitch("c-muted-bg").replace("</section>", `${knobbed("c-muted-bg")}</section>`)
        const [issue, ...others] = tracks(page, run5)
        expect(others).toEqual([])
        expect(issue.count).toBe(2)
        expect(issue.message).toContain("(for a white knob drawn with after:, in place of after:bg-white, after:bg-[var(--c-muted-foreground)] aria-checked:after:!bg-white on a track that turns on with aria-checked:, after:bg-[var(--c-muted-foreground)] peer-checked:after:!bg-white on a track that turns on with peer-checked:)")
    })

    it("reads the color a role=\"switch\" turns on to from the page's own CSS for it when on", () => {
        const page = denseOn(`<main class="c-bg"><section id="alerts" class="c-card-bg p-6"><h2>Alerts</h2><button type="button" role="switch" aria-checked="false" class="toggle relative w-11 h-6 c-muted-bg rounded-full"><span class="sr-only">Push me</span></button></section></main>`)
            .replace("</style>", '[data-generated-ui] { --c-accent: #5EEAD4 } .toggle[aria-checked="true"] { background-color: var(--c-accent) }</style>')
        const [issue] = denseTracks(page)
        // The pale accent (#5EEAD4), not the primary: a gray darker than it
        expect(suggested(issue)).toMatchObject({ swap: "bg-[var(--c-muted-foreground)]", onColor: "#5EEAD4" })
    })

    it("takes the on color from the page's CSS rule the cascade picks, and only from one that wins over the track's off fill", () => {
        // On run 4's primary (#4F6F52) a muted track takes the tint; on its tan accent (#C9A27E), 2.25:1 from the card, an outline
        const withCss = (fill: string, css: string, attributes = "") => onCard(`<button type="button" role="switch" aria-checked="false" class="toggle relative w-11 h-6 rounded-full ${fill}"${attributes}><span class="sr-only">Email me</span></button>`)
            .replace("</style>", `[data-generated-ui] { --c-accent: #C9A27E } ${css}</style>`)
        const ACCENT = '.toggle[aria-checked="true"] { background-color: var(--c-accent) }'
        const PRIMARY = '.toggle[aria-checked="true"] { background-color: var(--c-primary) }'
        // Of two rules alike, the later
        expect(suggested(tracks(withCss("c-muted-bg", `${ACCENT} ${PRIMARY}`))[0])).toMatchObject({ swap: TINT, onColor: "#4F6F52" })
        // A more specific one, though earlier
        expect(tracks(withCss("c-muted-bg", `#plan ${ACCENT} ${PRIMARY}`))[0].message).toContain("the card and the on color #C9A27E are 2.25:1 apart")
        // A rule that paints the accent over a #6B6A6B track: off and on stand 2.30:1 apart
        expect(tracks(withCss("bg-[var(--c-muted-foreground)]", ACCENT))).toEqual([])
        // One the off fill wins over never paints, so the track is read as turning on to the primary, 1.05:1 from it:
        // an inline style, an !bg- class, a stronger rule for the track, or a :checked on a <button>, which is never checked
        const alike = (html: string) => tracks(html).map((issue) => issue.key)
        expect(alike(withCss("", ACCENT, ' style="background-color: #6B6A6B"'))).toEqual(["switch-track|alike|#6B6A6B|#4F6F52"])
        expect(alike(withCss("!bg-[var(--c-muted-foreground)]", ACCENT))).toEqual(["switch-track|alike|#6B6A6B|#4F6F52"])
        expect(alike(withCss("", `[data-generated-ui] #plan .toggle { background-color: #6B6A6B } ${ACCENT}`))).toEqual(["switch-track|alike|#6B6A6B|#4F6F52"])
        expect(alike(withCss("bg-[var(--c-muted-foreground)]", ".toggle:checked { background-color: var(--c-accent) }"))).toEqual(["switch-track|alike|#6B6A6B|#4F6F52"])
    })

    it("reads a track's border width and style as Tailwind and the browser draw them", () => {
        const run5 = evalRequestFor("eval-2026-12-04/workflow-settings.html").contract
        const flagged = (classes: string, css = "", attributes = "") => tracks(beigeSwitch(classes, css).replace('aria-checked="false"', `aria-checked="false"${attributes}`), run5).length
        // Tailwind's last width class wins, whatever the attribute's order: border-2 comes after border-0
        expect(flagged(`bg-[var(--c-card)] border-0 border-2 ${BEIGE_STROKE}`)).toBe(0)
        expect(flagged(`bg-[var(--c-card)] border-2 border-0 ${BEIGE_STROKE}`)).toBe(0)
        // Any width it draws
        for (const width of ["border-1", "border-3", "border-[1px]"]) expect(flagged(`bg-[var(--c-card)] ${width} ${BEIGE_STROKE}`)).toBe(0)
        // A width with the ! takes one without away
        expect(flagged(`bg-[var(--c-card)] border !border-0 ${BEIGE_STROKE}`)).toBe(1)
        // The page's own CSS: a width as a keyword, and a border in the track's text color
        const own = (css: string) => flagged("switch-track", ` .switch-track { background-color: var(--c-card); ${css} }`)
        expect(own("border-width: thin; border-color: #615C5E")).toBe(0)
        expect(own("color: #615C5E; border: 1px solid")).toBe(0)
        // A border-top alone doesn't outline it
        expect(own("border-top: 1px solid #615C5E")).toBe(1)
        // border-none sets the --tw-border-style that every border draws with: neither the page's width nor an
        // !border draws past it, unless an !border-solid pins the style
        expect(flagged("switch-track border-none", " .switch-track { background-color: var(--c-card); border-width: 2px; border-color: #615C5E }")).toBe(1)
        expect(flagged(`bg-[var(--c-card)] border-none !border ${BEIGE_STROKE}`)).toBe(1)
        expect(flagged(`bg-[var(--c-card)] border-hidden !border ${BEIGE_STROKE}`)).toBe(1)
        expect(flagged(`bg-[var(--c-card)] border-none !border !border-solid ${BEIGE_STROKE}`)).toBe(0)
        // An inline style with the ! wins over an !border
        expect(flagged(`bg-[var(--c-card)] !border ${BEIGE_STROKE}`, "", ' style="border: 0 !important"')).toBe(1)
        // So past a border-none the outline is written with !border-solid
        const [issue] = tracks(beigeSwitch("c-muted-bg border-none"), run5)
        expect(issue.message).toContain(`with a 1px outline: !border !border-solid ${BEIGE_STROKE} (#BCB1A9, 1.47:1 on the card)`)
        expect(outlined(issue).stroke).toBe(BEIGE_STROKE)
    })

    it("judges a gray line by the border drawn once the repair swaps it: never one a later color, a dark: one or an inline style wins over, and at its own opacity", () => {
        // A border color that shows on run 4's card (#9A9893, 2.98:1), which a gray line is swapped for
        const darkBorder = paletted({ border: "#9A9893" })
        const page = (fill: string, attributes = "") => pageOn(darkBorder, `<section id="plan" class="c-card-bg p-4">${knobbed(fill).replace("<div class=", `<div${attributes} class=`)}</section>`).replace("</style>", " .c-border { border-color: var(--c-border); }</style>")
        const faint = (fill: string, attributes = "") => tracks(page(fill, attributes), darkBorder).filter((issue) => issue.key.startsWith("switch-track|faint")).length
        // Swapped, the line shows
        expect(faint("bg-[#EEEDEA] border border-gray-200")).toBe(0)
        // But not where another color wins over the swap: the frame's dark: one, a later class, an inline style
        expect(faint("bg-[#EEEDEA] border border-gray-200 dark:border-white/10")).toBe(1)
        expect(faint("bg-[#EEEDEA] border-2 border-transparent border-gray-300")).toBe(1)
        expect(faint("bg-[#EEEDEA] border border-gray-300 border-white")).toBe(1)
        expect(faint("bg-[#EEEDEA] border border-gray-300", ' style="border-color: transparent"')).toBe(1)
        // At its own opacity: the swap keeps the /20
        expect(faint("bg-[#EEEDEA] border border-gray-400/20")).toBe(1)
        // A side's line, swapped for a side's, doesn't outline it
        expect(faint("bg-[#EEEDEA] border border-transparent border-t-gray-400")).toBe(1)
        // Nor a line swapped for c-border on a page that never writes .c-border, which paints nothing
        expect(tracks(page("bg-[#EEEDEA] border border-gray-200").replace(" .c-border { border-color: var(--c-border); }", ""), darkBorder).filter((issue) => issue.key.startsWith("switch-track|faint"))).toHaveLength(1)
    })

    it("names the knob of a switch the page's CSS turns on by its markup: aria-checked: on a role=\"switch\", whatever the other tracks turn on with", () => {
        const run5 = evalRequestFor("eval-2026-12-04/workflow-settings.html").contract
        const cssOn = '<button type="button" role="switch" aria-checked="false" class="toggle relative w-11 h-6 rounded-full c-muted-bg after:absolute after:h-5 after:w-5 after:rounded-full after:bg-white"><span class="sr-only">Push me</span></button>'
        const page = (body: string) => `<div data-generated-ui><style>.c-card-bg { background-color: #E3D6C9; } .c-muted-bg { background-color: #E0D4C8; } [data-generated-ui] { --c-primary: #C58066; --c-card: #E3D6C9; --c-muted-foreground: #615C5E } .toggle[aria-checked="true"] { background-color: var(--c-primary) }</style><section id="alerts" class="c-card-bg p-4">${body}</section></div>`
        const [alone] = tracks(page(cssOn), run5)
        expect(alone.message).toContain("(for a white knob drawn with after:, after:bg-[var(--c-muted-foreground)] aria-checked:after:!bg-white in place of after:bg-white)")
        const [both, ...others] = tracks(page(`${knobbed("c-muted-bg")}${cssOn}`), run5)
        expect(others).toEqual([])
        expect(both.count).toBe(2)
        expect(both.message).toContain("(for a white knob drawn with after:, in place of after:bg-white, after:bg-[var(--c-muted-foreground)] peer-checked:after:!bg-white on a track that turns on with peer-checked:, after:bg-[var(--c-muted-foreground)] aria-checked:after:!bg-white on a track that turns on with aria-checked:)")
    })
})

describe("colors off the palette", () => {
    it("name the contract variable to use: --c-border for a leftover gray line", () => {
        // A workflow page, on the landing page's contract
        const [issue] = ofKind(validate(RUN4_WORKFLOW_SETTINGS, landing, { mode: "workflow" }), "color")
        // The knob's border: no .c-* class reaches a pseudo-element, so the swap keeps the after:
        expect(issue).toMatchObject({ severity: "warning", repairable: true, count: 2 })
        // Run 4's page never declares the contract's variables, so the swap's message adds the declaration
        expect(issue.message).toBe("Color #D1D5DC isn't in the design contract: after:border-gray-300 ×2. Use the contract's colors instead: here --c-border (after:border-[var(--c-border)] in place of after:border-gray-300), and add [data-generated-ui] { --c-border: #CDBFB2 } to the <style> block, since the page doesn't declare it.")
        const [fill] = ofKind(check(card('<div class="bg-gray-300 h-4"></div>')), "color")
        expect(fill.message).toMatch(/Use the contract's colors instead: here --c-[a-z-]+ \(bg-\[var\(--c-[a-z-]+\)\]\)/)
    })
})

describe("warnings the repair is sent for", () => {
    const issue = (kind: Issue["kind"], severity: Issue["severity"], key: string, count = 1, repairable?: boolean): Issue => ({ kind, severity, key, count, message: key, ...(repairable === undefined ? {} : { repairable }) })

    it("are gray hairlines that show, each with its swap, and not a hover-only line or a color a refine asked for", () => {
        const lines = ofKind(check(card('<ul class="md:divide-stone-200/60 !border-b-zinc-300"><li>A</li></ul>')), "color")
        expect(lines.map((line) => [line.severity, line.repairable])).toEqual([["warning", true], ["warning", true]])
        // Each swap keeps the class's variant, side, opacity and !, since no variant reaches a .c-* class
        expect(lines.map((line) => /here --c-border \((.+?)\)(?:, declared|, and add|\.$)/.exec(line.message)?.[1]).sort()).toEqual([
            "!border-b-[var(--c-border)] in place of !border-b-zinc-300",
            "md:divide-[var(--c-border)]/60 in place of md:divide-stone-200/60",
        ])
        const [hover] = ofKind(check(card('<a class="border hover:border-zinc-300">A</a>')), "color")
        expect(hover.severity).toBe("warning")
        expect(hover.repairable).toBeUndefined()
        const [asked] = ofKind(check(card('<ul class="border border-zinc-300"><li>A</li></ul>'), { mode: "refine", colorRequested: true }), "color")
        expect(asked.severity).toBe("warning")
        expect(asked.repairable).toBeUndefined()
        expect(needsRepair(check(card('<a class="border hover:border-zinc-300">A</a>')))).toBe(false)
        expect(needsRepair(check(card('<ul class="border border-zinc-300"><li>A</li></ul>')))).toBe(true)
    })

    it("keep a border's swap in the layer beside another border color: a side's accent, or one for a state or a screen size", () => {
        const swaps = (html: string) => ofKind(check(html), "color").map((issue) => /here --c-border \((.+?)\)(?:, declared|, and add|\.$)/.exec(issue.message)?.[1])
        // Beside focus:border-[var(--c-primary)], c-border would win over the focus color: the swap stays in the layer
        expect(swaps(card('<input id="email" class="h-10 border border-gray-300 focus:border-[var(--c-primary)] c-input-bg">'))).toEqual(["border-[var(--c-border)] in place of border-gray-300"])
        // A screen-size border color on the same element: both stay in the layer, with no ! needed
        expect(swaps(card('<div class="border-b border-gray-200 md:border-b-0 md:border-r md:border-gray-200">A</div>'))).toEqual(["border-[var(--c-border)] in place of border-gray-200, md:border-[var(--c-border)] in place of md:border-gray-200"])
        // A side's accent: c-border would paint over it, border-[var(--c-border)] comes before it in Tailwind's layer
        expect(swaps(card('<div class="border border-gray-200 border-l-4 border-l-[var(--c-primary)] rounded-lg p-4">A</div>'))).toEqual(["border-[var(--c-border)] in place of border-gray-200"])
        expect(swaps(card('<div class="border border-gray-200 border-t-4 border-t-indigo-500 p-4">A</div>'))[0]).toContain("border-[var(--c-border)] in place of border-gray-200")
        // A knob's border isn't the element's: c-border doesn't reach it, so the swap keeps its after:
        expect(swaps(card('<div class="border c-border after:border after:border-gray-300">A</div>'))).toEqual(["after:border-[var(--c-border)] in place of after:border-gray-300"])
        // With none of them, a plain border is c-border
        expect(swaps(card('<div class="border border-gray-200">A</div>'))).toEqual(["c-border in place of border-gray-200"])
    })

    it("leave out a border color beside c-border, which never paints, unless it's important", () => {
        // c-border is unlayered CSS and wins over the layer: the gray never shows, so there's nothing to repair
        for (const classes of ["border c-border border-gray-200", "border c-border md:border-gray-200", "border-b c-border border-b-zinc-300"]) {
            const issues = check(card(`<div class="${classes} p-4">A</div>`))
            expect(ofKind(issues, "color")).toEqual([])
            expect(needsRepair(issues)).toBe(false)
        }
        // An important one paints over it, and is still sent to the repair
        const [important] = ofKind(check(card('<div class="border c-border !border-gray-200 p-4">A</div>')), "color")
        expect(important).toMatchObject({ severity: "warning", repairable: true })
        // A page that never writes the .c-border rule: the class does nothing, and the gray shows
        const unwritten = `<div data-generated-ui><div class="c-bg c-fg"><section class="p-4"><div class="border c-border border-gray-200 p-4">A</div></section></div></div>`
        expect(ofKind(check(unwritten), "color").map((issue) => issue.repairable)).toEqual([true])
    })

    it("are repaired by their swaps without a new error: c-border would beat the focus color, the layered swap doesn't", () => {
        const vars = `<style>[data-generated-ui] { --c-border: ${dashboard.colors.border}; --c-primary: ${dashboard.colors.primary} }</style>`
        const input = (classes: string) => check(card(`${vars}<input id="email" class="h-10 border ${classes} focus:border-[var(--c-primary)] c-input-bg">`))
        const before = input("border-gray-300")
        expect(needsRepair(before)).toBe(true)
        const swapped = input("border-[var(--c-border)]")
        expect(errors(swapped)).toEqual([])
        expect(repairIsBetter(before, swapped)).toBe(true)
        // What the swap used to be: c-border, which leaves the focus color never showing
        expect(ofKind(input("c-border"), "contract-variant")).toHaveLength(1)
        // The same for a screen-size border beside a plain one
        const strip = (classes: string) => check(card(`${vars}<div class="border-b md:border-b-0 md:border-r ${classes}">A</div>`))
        expect(repairIsBetter(strip("border-gray-200 md:border-gray-200"), strip("border-[var(--c-border)] md:border-[var(--c-border)]"))).toBe(true)
        expect(ofKind(strip("c-border md:border-[var(--c-border)]"), "contract-variant")).toHaveLength(1)
    })

    it("say the variable a swap uses is declared when the page declares it, and give the declaration when it doesn't", () => {
        const knob = '<div class="relative after:absolute after:border after:border-gray-300">A</div>'
        const [missing] = ofKind(check(card(knob)), "color")
        expect(missing.message).toMatch(new RegExp(`\\(after:border-\\[var\\(--c-border\\)\\] in place of after:border-gray-300\\), and add \\[data-generated-ui\\] \\{ --c-border: ${dashboard.colors.border.toUpperCase()} \\} to the <style> block, since the page doesn't declare it\\.$`))
        const [present] = ofKind(check(card(`<style>[data-generated-ui] { --c-border: ${dashboard.colors.border} }</style>${knob}`)), "color")
        expect(present.message).toMatch(/\(after:border-\[var\(--c-border\)\] in place of after:border-gray-300\), declared on \[data-generated-ui\]\.$/)
        // c-border needs no variable, so nothing is said about one
        const [plain] = ofKind(check(card('<div class="border border-gray-200">A</div>')), "color")
        expect(plain.message).toMatch(/\(c-border in place of border-gray-200\)\.$/)
    })

    it("are only reported when the page already had them, unless the refine's request works on that part", () => {
        const fresh = ofKind(validate(RUN4_SETTINGS_INITIAL, settings, { mode: "initial" }), "switch-track")[0]
        const refine = (request: string) => ofKind(validate(RUN4_SETTINGS_INITIAL, settings, { mode: "refine", previousHtml: RUN4_SETTINGS_INITIAL, request }), "switch-track")[0]
        const untouched = refine("Make the page title larger")
        expect(untouched).toMatchObject({ severity: "warning", repairable: false })
        expect(untouched.message).toMatch(/\(It was already there\.\)$/)
        expect(needsRepair([untouched])).toBe(false)
        const touched = refine(`Rework the ${fresh.regions![0]} part`)
        expect(touched).toMatchObject({ severity: "warning", repairable: true })
        expect(touched.message).toMatch(/\(It was already there, in the part this request changes\.\)$/)
    })

    it("follow the errors in the repair's list, and count in the log line", () => {
        const issues = validate(RUN4_SETTINGS_INITIAL, settings, { mode: "initial", pageKind: "settings" })
        // Run 4's settings: the variant that does nothing, then the faint tracks; not the sections warning
        expect(issues.map((found) => [found.kind, found.severity, found.repairable ?? false])).toEqual(expect.arrayContaining([["contract-variant", "error", false], ["switch-track", "warning", true], ["sections", "warning", false]]))
        const problems = repairProblems(issues)
        expect(problems).toHaveLength(2)
        expect(problems[1]).toMatch(/^2 switch tracks/)
        expect(problems.some((line) => /section/i.test(line.split(".")[0]))).toBe(false)
        expect(issueSummary(issues)).toEqual({ errors: 1, warnings: 2, repairable: 1, kinds: { "contract-variant": 1 } })
        expect(issueSummary(check(DASHBOARD_INITIAL))).not.toHaveProperty("repairable")
    })

    it("make a repair better when it fixes them and brings in no error, or has fewer errors", () => {
        const before = [issue("name", "error", "name|a", 2), issue("switch-track", "warning", "switch-track|t", 2, true), issue("sections", "warning", "sections|s")]
        expect(repairablePlaces(before)).toBe(2)
        // Fewer errors
        expect(repairIsBetter(before, [])).toBe(true)
        // The same error, the tracks fixed
        expect(repairIsBetter(before, [issue("name", "error", "name|a", 2)])).toBe(true)
        // The same error in fewer places, one track fixed
        expect(repairIsBetter(before, [issue("name", "error", "name|a", 1), issue("switch-track", "warning", "switch-track|t", 1, true)])).toBe(true)
        // Nothing fixed, or only a warning that isn't the repair's
        expect(repairIsBetter(before, before)).toBe(false)
        expect(repairIsBetter(before, before.slice(0, 2))).toBe(false)
        // The tracks fixed, but the error in more places, or traded for another
        expect(repairIsBetter(before, [issue("name", "error", "name|a", 3)])).toBe(false)
        expect(repairIsBetter(before, [issue("copy", "error", "copy|b", 1)])).toBe(false)
        // More errors, whatever it fixed
        expect(repairIsBetter([issue("switch-track", "warning", "switch-track|t", 2, true)], [issue("contract-variable", "error", "contract-variable|x")])).toBe(false)
    })

    it("don't count a variant on a pseudo-element against the element's own .c-* class", () => {
        const page = (classes: string) => card(`<style>[data-generated-ui] { --c-border: #E2E8F0 }</style><span class="${classes}">A</span>`)
        // The knob's border is the ::after's, which c-border on the track never reaches
        expect(ofKind(check(page("relative c-border after:border after:border-[var(--c-border)]")), "contract-variant")).toEqual([])
        expect(ofKind(check(page("c-border hover:border-[var(--c-border)]")), "contract-variant")).toHaveLength(1)
    })
})

describe("prices the request never gave", () => {
    const run5 = validationContextFor(evalRequestFor("eval-2026-12-04/landing-initial.html"))
    const prices = (html: string, context: ValidationContext, contract = landing) => ofKind(validate(html, contract, context), "price")
    const page = (body: string) => `<div data-generated-ui><section id="offer" class="c-card-bg p-6"><h2>Plans</h2>${body}</section></div>`

    it("flags run 5's offer cards, $28 and $54, which no brief gave", () => {
        const [issue, ...others] = prices(RUN5_LANDING_INITIAL, run5)
        expect(others).toEqual([])
        expect(issue).toMatchObject({ severity: "warning", count: 2, key: "price|figures" })
        expect(issue.repairable).toBeUndefined()
        expect(issue.message).toMatch(/^Prices the request never gave: "\$28", "\$54" \(in /)
        expect(issue.message).toContain('with a "Contact us" or "See plans" button in place of the figure')
    })

    it("passes prices the brief or the wireframe gave, in any form", () => {
        for (const given of ["Compact $28, floor-standing $54", "28 and 54", "$28.00 / $54.00"]) expect(prices(RUN5_LANDING_INITIAL, { ...run5, suppliedText: given })).toEqual([])
        expect(prices(RUN5_LANDING_INITIAL, { ...run5, suppliedText: "$28 only" })).toEqual([expect.objectContaining({ count: 1, message: expect.stringContaining('"$54"') })])
        // $2k is 2,000, and a "free" plan is $0
        expect(prices(page("<p>$2k a year</p><p>$0 a month</p>"), { mode: "initial", pageKind: "landing", suppliedText: "2,000 yearly, or free" })).toEqual([])
    })

    it("counts a landing page's offer figures, never a table's, and leaves a proof band's to the proof check", () => {
        const [offer, ...others] = prices(page('<table><tr><td>Delivery</td><td>€9.50</td></tr></table><p>45 USD per crate</p>'), { mode: "initial", pageKind: "landing" })
        expect(others).toEqual([])
        expect(quotedFigures(offer)).toEqual(["45 USD"])
        expect(offer.message).toContain("Tables, lists and charts keep their sample values.")
        const band = '<div data-generated-ui><section><h2>Results</h2><div><div><b>$2M</b><span>saved</span></div><div><b>40%</b><span>faster</span></div></div></section></div>'
        expect(prices(band, { mode: "initial", pageKind: "landing" })).toEqual([])
        expect(ofKind(validate(band, landing, { mode: "initial", pageKind: "landing" }), "proof")).toHaveLength(1)
    })

    it("counts a figure on a settings or profile page only as a price: a period, a lead or a plan card around it", () => {
        const settingsPage = (body: string) => `<div data-generated-ui><main><div class="c-card-bg p-4">${body}</div></main></div>`
        const context = { mode: "workflow", pageKind: "settings" } as const
        expect(prices(settingsPage('<h3>Office Foliage Tier</h3><div class="t-h2">$48 <span>/ month</span></div>'), context)).toEqual([expect.objectContaining({ count: 1, message: expect.stringContaining('"$48"') })])
        expect(prices(settingsPage("<p>Starting at $12</p>"), context)).toHaveLength(1)
        expect(prices(settingsPage("<h3>Your subscription</h3><p>$32</p>"), context)).toHaveLength(1)
        // A refund in an order table, a balance with no period and no plan around it: data, not prices
        expect(prices(settingsPage("<table><tr><td>Refund</td><td>$12.40 per month</td></tr></table><p>Balance: $30</p>"), context)).toEqual([])
        expect(prices(settingsPage("<h3>Current plan</h3><p>$0 a month</p>"), { ...context, suppliedText: "Plan: Free" })).toEqual([])
    })

    it("counts a product card's figure as a price on any page: its card sells it", () => {
        const product = '<div class="c-card-bg rounded-xl p-6"><h3>Monstera Deliciosa</h3><p class="t-body">A large-leaf plant for bright rooms.</p><p class="t-h2">$48</p><button class="c-primary-bg">Add to cart</button></div>'
        const generic = (body: string) => `<div data-generated-ui><main>${body}</main></div>`
        expect(quotedFigures(prices(generic(product), { mode: "initial", pageKind: "generic" })[0])).toEqual(["$48"])
        // An order's total beside "View order" is data, as before
        expect(prices(generic('<div class="c-card-bg rounded-xl p-6"><h3>Order #1042</h3><p>$48</p><a href="#">View order</a></div>'), { mode: "initial", pageKind: "generic" })).toEqual([])
    })

    it("reads a plan's heading from the card around a price's own rounded box", () => {
        const plan = '<div data-generated-ui><main><div class="c-card-bg rounded-xl p-6"><h3>Your plan</h3><p>Office Foliage</p><div class="rounded-lg c-muted-bg p-3 flex justify-between"><div><p class="t-label">Office Foliage</p><p class="t-small">Renews Jan 1</p></div><p class="t-h2">$48</p></div></div></main></div>'
        expect(quotedFigures(prices(plan, { mode: "initial", pageKind: "settings" })[0])).toEqual(["$48"])
    })

    it("lets a workflow page show the prices its main page shows, and flags one it makes up", () => {
        const main = '<div data-generated-ui><section><h2>Plans</h2><p>$28 a month</p></section></div>'
        const billing = (price: string) => `<div data-generated-ui><main><div class="c-card-bg rounded-xl p-6"><h3>Your plan</h3><p>Monthly box</p><p class="t-h2">${price} a month</p><button>Change plan</button></div></main></div>`
        const context = { mode: "workflow", pageKind: "settings", previousHtml: main } as const
        expect(prices(billing("$28"), context)).toEqual([])
        expect(quotedFigures(prices(billing("$32"), context)[0])).toEqual(["$32"])
    })

    it("leaves a salary, a budget or a spending alert alone, whatever period follows it, but not a plan led in for every budget", () => {
        const settingsPage = (body: string) => `<div data-generated-ui><main><div class="c-card-bg p-4">${body}</div></main></div>`
        for (const [kind, body] of [
            ["profile", "<h3>Job preferences</h3><p>Desired salary</p><p>$90,000 – $110,000 a year</p>"],
            ["profile", "<p>Salary range: $90k–$110k per year</p>"],
            ["settings", "<h3>Budget</h3><p>Monthly budget</p><p>$2,000 per month</p>"],
            ["settings", "<p>Alert me when spending passes $500 a month</p>"],
        ] as const) expect(prices(settingsPage(body), { mode: "initial", pageKind: kind })).toEqual([])
        expect(quotedFigures(prices(page("<p>Plans for every budget, from $9 a month</p>"), { mode: "initial", pageKind: "landing" })[0])).toEqual(["$9"])
    })

    it("takes price tiles labelled a month for pricing, not a proof band", () => {
        const html = '<div data-generated-ui><section><h2>Choose your box</h2><div class="grid grid-cols-2 gap-4"><div><p class="t-h2">$28</p><p>a month</p></div><div><p class="t-h2">$54</p><p>a month</p></div></div><a class="c-primary-bg">Start</a></section></div>'
        const issues = validate(html, landing, { mode: "initial", pageKind: "landing" })
        expect(quotedFigures(ofKind(issues, "price")[0])).toEqual(["$28", "$54"])
        expect(ofKind(issues, "proof")).toEqual([])
    })

    it("reads a price whose currency sits in a box of its own beside the figure", () => {
        const html = page('<div class="flex items-start"><div class="t-small">$</div><div class="t-h1">28</div></div><p>a month</p>')
        expect(quotedFigures(prices(html, { mode: "initial", pageKind: "landing" })[0])).toEqual(["$ 28"])
    })

    it("reads lakhs, thousands set apart by spaces and cents set as a superscript as the amounts they are", () => {
        const landingAt = (body: string, given: string) => prices(page(body), { mode: "initial", pageKind: "landing", suppliedText: given })
        expect(landingAt("<p>₹1,20,000 a year</p>", "Annual plan 120000")).toEqual([])
        expect(landingAt("<p>€1 200 a year</p>", "1200 a year")).toEqual([])
        expect(landingAt("<p>1 200 € a year</p>", "1200 a year")).toEqual([])
        expect(landingAt("<p>€1 200 a year</p>", "1 200 a year")).toEqual([])
        expect(landingAt("<p>$48<sup>99</sup>/mo</p>", "48.99 a month")).toEqual([])
        // Each still flagged when the brief gave another amount
        expect(quotedFigures(landingAt("<p>₹1,20,000 a year</p>", "Annual plan 90000")[0])).toEqual(["₹1,20,000"])
        expect(quotedFigures(landingAt("<p>€1 200 a year</p>", "900 a year")[0])).toEqual(["€1 200"])
    })

    it('counts a price the wireframe names a component by as given: "Price $28" on a card', () => {
        const request = evalRequestFor("eval-2026-12-04/landing-initial.html")
        if (request.mode !== "initial" || !request.outline) throw new Error("run 5's landing page is an initial design from an outline")
        const outline = request.outline
        const [first, ...rest] = outline.nodes
        const cards: OutlineNode[] = [{ id: "card-a", kind: "box", label: "Price $28", box: [0, 0, 10, 10] }, { id: "card-b", kind: "box", label: "Floor model, price 54", box: [10, 0, 20, 10] }]
        const labelled: typeof request = { ...request, outline: { ...outline, nodes: [{ ...first, children: [...(first.children ?? []), ...cards] }, ...rest] } }
        const context = validationContextFor(labelled)
        expect(context.suppliedFigures).toBe("Price $28\nFloor model, price 54")
        // Given, so not invented; and the label isn't copy, so the copy checks don't read it
        expect(prices(RUN5_LANDING_INITIAL, context)).toEqual([])
        expect(context.suppliedText).not.toContain("Price $28")
        // A label with no figure adds nothing
        expect(validationContextFor(evalRequestFor("eval-2026-12-04/landing-initial.html")).suppliedFigures).toBeUndefined()
    })

    it("reads a price split across inline elements as the line it makes, and a box of its own apart", () => {
        const settingsPage = (body: string) => `<div data-generated-ui><main><div class="c-card-bg p-4">${body}</div></main></div>`
        const context = { mode: "workflow", pageKind: "settings" } as const
        const figures = (body: string) => prices(settingsPage(body), context).flatMap((issue) => quotedFigures(issue))
        expect(figures('<p><span class="t-h2">$</span><span class="t-h2">48</span>/mo</p>')).toEqual(["$48"])
        expect(figures('<p class="t-h2">$48<sup>.99</sup> <span>per month</span></p>')).toEqual(["$48.99"])
        // A flex row's items are separate boxes: "Qty 2" beside "28 €" isn't "228 €"
        expect(figures('<p class="flex gap-2"><span>Qty 2</span><span>28 € a month</span></p>')).toEqual(["28 €"])
        // And so is a block inside a line, which keeps its words apart from the figure's
        expect(figures('<p><span class="block">Plan</span><span>$12 per seat</span></p>')).toEqual(["$12"])
    })

    it("reads money written any way: the symbol after it, a code or Rs. before it, a decimal comma, thousands either way", () => {
        const landingPage = (body: string, suppliedText?: string) => prices(page(body), { mode: "initial", pageKind: "landing", ...(suppliedText ? { suppliedText } : {}) })
        expect(quotedFigures(landingPage("<p>Crates from 28 €</p><p>USD 45 each</p><p>Rs. 499 a box</p>")[0])).toEqual(["28 €", "USD 45", "Rs. 499"])
        // The same amounts, as the brief writes them
        expect(landingPage("<p>Crates from 28 €</p><p>USD 45 each</p><p>Rs. 499 a box</p>", "28, 45 and 499")).toEqual([])
        expect(landingPage("<p>€28,00 a month</p>", "28 a month")).toEqual([])
        expect(landingPage("<p>1.234,50 € a year</p><p>$1,234.50 a year</p>", "1234.5")).toEqual([])
        expect(landingPage("<p>$1.234 a year</p>", "1,234")).toEqual([])
        // One amount written two ways is one invented price
        expect(landingPage("<p>$28 a month</p><p>Billed as $28.00</p>")[0].count).toBe(1)
    })

    it("counts a free plan as $0 given, but not a gluten-free loaf", () => {
        const landingPage = (suppliedText: string) => prices(page("<p>$0 a month</p>"), { mode: "initial", pageKind: "landing", suppliedText })
        expect(landingPage("Free delivery on every box")).toEqual([])
        expect(landingPage("Gluten-free sourdough, baked daily")).toHaveLength(1)
    })

    it("takes plan words from the card's title or the figure's own line, and a period only right after the figure", () => {
        const settingsPage = (body: string) => `<div data-generated-ui><main><div class="c-card-bg p-4">${body}</div></main></div>`
        const context = { mode: "workflow", pageKind: "settings" } as const
        // An activity list that mentions a plan says nothing about the order total beside it
        expect(prices(settingsPage("<h3>Recent activity</h3><ul><li>Switched to the Pro plan</li><li>Order total $84.20</li></ul>"), context)).toEqual([])
        // A payment record that mentions a monthly box later on isn't a price per month
        expect(prices(settingsPage("<h3>Payments</h3><ul><li>Paid $84.20 on Nov 3 for the monthly box</li></ul>"), context)).toEqual([])
        // The same, as lines of their own
        expect(prices(settingsPage("<h3>Recent activity</h3><p>Switched to the Pro plan</p><p>Order total $84.20</p>"), context)).toEqual([])
        expect(prices(settingsPage("<h3>Payments</h3><p>Paid $84.20 on Nov 3 for the monthly box</p>"), context)).toEqual([])
        // Still a price: plan words in the card's title or the figure's own line, a period right after it, a lead
        expect(prices(settingsPage("<h3>Your plan</h3><p>Renews at $84.20</p>"), context)).toHaveLength(1)
        expect(prices(settingsPage("<p>Pro plan: $84.20</p>"), context)).toHaveLength(1)
        expect(prices(settingsPage("<p>$84.20 billed monthly</p>"), context)).toHaveLength(1)
        expect(prices(settingsPage("<p>Next invoice billed yearly at $84.20</p>"), context)).toHaveLength(1)
        // A list's rows are a data view's, whatever their words: never read
        for (const row of ["Renews at $84.20", "Pro plan: $84.20", "$84.20 billed monthly", "Next invoice billed yearly at $84.20"]) {
            expect(prices(settingsPage(`<h3>Your plan</h3><ul><li>${row}</li></ul>`), context)).toEqual([])
        }
        // A figure alone in its element reads the line beside it: <p>$48</p><p>per month</p>
        expect(prices(settingsPage('<div class="flex gap-1"><p class="t-h2">$48</p><p>per month</p></div>'), context)).toHaveLength(1)
    })

    it("never reads a data view's sample prices: a Listing page's Price column, a list's rows, a chart's labels", () => {
        const generic = (body: string) => `<div data-generated-ui><main>${body}</main></div>`
        const context = { mode: "initial", pageKind: "generic" } as const
        // A listing of sample products with a Price column, each row with its own buy button, under a pricing title
        const rows = [["Monstera Deliciosa", "$48"], ["Snake Plant", "$32"], ["ZZ Plant", "$27.50"], ["Fiddle Leaf Fig", "$64"]]
            .map(([name, price]) => `<tr><td>${name}</td><td>${price} each</td><td><button class="c-primary-bg">Add to cart</button></td></tr>`)
            .join("")
        const listing = `<section class="c-card-bg rounded-xl p-6"><h2>Listings and prices</h2><div class="relative"><div class="overflow-x-auto"><table><thead><tr><th>Plant</th><th>Price</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></div></section>`
        expect(prices(generic(listing), context)).toEqual([])
        expect(ofKind(validate(generic(listing), landing, { mode: "initial", pageKind: "landing" }), "price")).toEqual([])
        // An order history as a list, and as ARIA rows
        expect(prices(generic('<section><h2>Your plan</h2><ul><li>Order #1042, $48 a month</li><li>Order #1043, $32 a month</li></ul></section>'), context)).toEqual([])
        expect(prices(generic('<section><h2>Your plan</h2><div role="list"><div role="listitem">Invoice, $48 a month</div><div role="listitem">Invoice, $32 a month</div></div></section>'), context)).toEqual([])
        // A chart's value labels, in a pricing section with a buy button beside the chart
        const bar = (label: string, height: number) => `<div class="flex flex-col items-center gap-1"><span class="t-small">${label}</span><div class="c-primary-bg w-8" style="height: ${height}%"></div></div>`
        const chart = `<section><h2>Plans</h2><div class="flex items-end gap-2 h-40">${bar("$12k", 50)}${bar("$18k", 75)}${bar("$24k", 100)}</div><button class="c-primary-bg">Upgrade</button></section>`
        expect(prices(generic(chart), context)).toEqual([])
    })

    it("still reads a plan card built as a list item, and an offer card's price beside its button", () => {
        const plans = '<div data-generated-ui><section><h2>Boxes</h2><ul class="grid grid-cols-2 gap-4"><li class="c-card-bg rounded-xl p-6"><h3>Starter</h3><p>$9</p><a href="#">Choose Starter</a></li><li class="c-card-bg rounded-xl p-6"><h3>Grower</h3><p>$19</p><a href="#">Choose Grower</a></li></ul></section></div>'
        expect(quotedFigures(prices(plans, { mode: "initial", pageKind: "landing" })[0])).toEqual(["$9", "$19"])
        // A card that sells, by what its button says: run 5's "Select compact plant", Book, Get started
        for (const cta of ["Select compact plant", "Book a session", "Get started", "Start a free trial", "Shop the set"]) {
            const card = `<div data-generated-ui><main><div class="c-card-bg rounded-xl p-6"><h3>Desk plant</h3><p class="t-h2">$28</p><a href="#">${cta}</a></div></main></div>`
            expect(prices(card, { mode: "initial", pageKind: "generic" })).toHaveLength(1)
        }
        // A card whose link is a record's or a page's doesn't
        for (const cta of ["View order", "Download invoice", "Get help", "Edit"]) {
            const card = `<div data-generated-ui><main><div class="c-card-bg rounded-xl p-6"><h3>Desk plant</h3><p class="t-h2">$28</p><a href="#">${cta}</a></div></main></div>`
            expect(prices(card, { mode: "initial", pageKind: "generic" })).toEqual([])
        }
    })

    it("decides by the figure's own card: never a button elsewhere on the page, nor one that only looks like it sells", () => {
        const generic = (body: string) => `<div data-generated-ui><main>${body}</main></div>`
        const order = (name: string, price: string) => `<div class="c-card-bg rounded-xl p-6"><h3>${name}</h3><p>Delivered Nov 6</p><p class="t-h3">${price}</p><a href="#">View order</a></div>`
        // Orders, each with its own View order, and a Shop now link elsewhere on the page
        expect(prices(generic(`<a href="#">Shop new arrivals</a><a href="#" class="c-primary-bg px-4 py-2 rounded-lg">Shop now</a><div class="grid grid-cols-2 gap-4">${order("Monstera Deliciosa", "$48.00")}${order("Snake Plant", "$32.50")}</div>`), { mode: "workflow", pageKind: "generic" })).toEqual([])
        // Back to shop, a bare Select, Choose file: a page's or a form's, not a sale's
        expect(prices(generic('<section class="c-card-bg p-6"><h2>Thanks for your order</h2><p>Total paid: $54.50</p><a href="#">Back to shop</a></section>'), { mode: "workflow", pageKind: "generic" })).toEqual([])
        expect(prices(generic('<div class="c-card-bg rounded-xl p-6"><h3>Payment methods</h3><p>Account credit: $25.00</p><button>Select</button></div>'), { mode: "workflow", pageKind: "settings" })).toEqual([])
        expect(prices(generic('<section><h2>New expense</h2><p>Receipt total $84.20</p><button>Choose file</button></section>'), { mode: "workflow", pageKind: "generic" })).toEqual([])
        // The recipe's Upgrade beside this month's usage, in a plan section
        expect(prices(generic('<section><h2>Plan &amp; billing</h2><div class="c-card-bg rounded-xl p-6"><h3>Usage this month</h3><div class="flex justify-between"><span>Storage</span><span>$36.00</span></div><div class="flex justify-between"><span>Seats</span><span>$12.40</span></div><button>Upgrade</button></div></section>'), { mode: "workflow", pageKind: "settings" })).toEqual([])
    })

    it("lets the nearest title decide: a record's card in a plan section, records under a title with plan or price words", () => {
        const generic = (body: string, pageKind: "generic" | "settings" | "landing" = "generic") => prices(`<div data-generated-ui><main>${body}</main></div>`, { mode: "workflow", pageKind })
        expect(generic('<section><h2>Your subscription</h2><div class="c-card-bg rounded-xl p-6"><h3>Payment history</h3><div class="flex justify-between"><span>Nov 1, 2026</span><span>$52.80</span></div><div class="flex justify-between"><span>Oct 1, 2026</span><span>$47.10</span></div></div></section>', "settings")).toEqual([])
        const shipment = (id: number, value: string) => `<div class="c-card-bg rounded-xl p-6"><h3>Shipment #${id}</h3><p>Declared value ${value}</p></div>`
        expect(generic(`<section><h2>Packages in transit</h2><div class="grid grid-cols-2 gap-4">${shipment(1042, "$120.00")}${shipment(1043, "$64.00")}</div></section>`)).toEqual([])
        expect(generic(`<section><h2>Packages in transit</h2><ul class="grid grid-cols-2 gap-4">${shipment(1042, "$120.00").replace(/^<div|div>$/g, (part) => part.replace("div", "li"))}</ul></section>`)).toEqual([])
        expect(generic('<section><h2>Price history</h2><div class="c-card-bg p-4"><p>Paid $48.00 on Nov 1</p></div><div class="c-card-bg p-4"><p>Paid $32.00 on Oct 1</p></div></section>')).toEqual([])
        // A plan's own name doesn't undo the pricing title above it
        expect(quotedFigures(generic('<section><h2>Pricing</h2><div class="grid grid-cols-2 gap-4"><div class="c-card-bg rounded-xl p-6"><h3>Starter</h3><p>$9</p></div></div></section>', "landing")[0])).toEqual(["$9"])
        // Nor is a product section a record's for a word records use too
        for (const title of ["Activity kits", "Recent arrivals", "Weekly deliveries", "Statement plants"]) {
            const product = '<div class="c-card-bg rounded-xl p-6"><h3>Desk plant</h3><p class="t-h2">$28</p><button>Add to cart</button></div>'
            expect(generic(`<section><h2>${title}</h2>${product}</section>`, "landing"), title).toHaveLength(1)
        }
    })

    it("reads product and plan cards built as list items: a stack whose button sells, a card inside, a fill with padding at any size", () => {
        const landingPage = (body: string) => prices(`<div data-generated-ui><main>${body}</main></div>`, { mode: "initial", pageKind: "landing" })
        const product = (name: string, price: string) => `<li class="flex flex-col gap-3"><img src="https://placehold.co/400x300" alt=""><a href="#" class="t-label">${name}</a><p class="t-body">${price}</p><button class="c-primary-bg rounded-lg px-4 py-2">Add to cart</button></li>`
        expect(quotedFigures(landingPage(`<section><h2>Our plants</h2><ul class="grid grid-cols-3 gap-6">${product("Snake Plant", "$32")}${product("ZZ Plant", "$27")}</ul></section>`)[0])).toEqual(["$32", "$27"])
        const plan = (name: string, price: string) => `<li><div class="c-card-bg rounded-xl p-6"><p class="t-h3">${name}</p><p class="t-h2">${price}</p><p>a month</p><a href="#">Choose ${name}</a></div></li>`
        expect(quotedFigures(landingPage(`<section><h2>Plans</h2><ul class="grid grid-cols-2 gap-6">${plan("Starter", "$9")}${plan("Grower", "$19")}</ul></section>`)[0])).toEqual(["$9", "$19"])
        expect(quotedFigures(landingPage('<section><h2>Boxes</h2><ul class="grid grid-cols-2 gap-6"><li class="c-muted-bg md:p-8"><p>Starter</p><p>$9 / month</p></li><li class="c-muted-bg md:p-8"><p>Grower</p><p>$19 / month</p></li></ul></section>')[0])).toEqual(["$9", "$19"])
    })

    it("takes the other ways a card sells (Order the …, Get the …, Get yours, Add to order, an icon button's label), a pricing title on a div, and a price per unit", () => {
        for (const verb of ["Order the", "Get the"]) {
            const html = RUN5_LANDING_INITIAL.replace("Select compact plant", `${verb} compact plant`).replace("Select floor plant", `${verb} floor plant`)
            expect(quotedFigures(prices(html, run5)[0]), verb).toEqual(["$28", "$54"])
        }
        const card = (cta: string) => `<div data-generated-ui><main><div class="c-card-bg rounded-xl p-6"><h3>Desk plant</h3><p class="t-h2">$28</p>${cta}</div></main></div>`
        for (const cta of ['<a href="#">Order</a>', '<a href="#">Get yours</a>', '<button>Add to order</button>', '<button aria-label="Add to cart" class="c-primary-bg rounded-full p-2">+</button>']) {
            expect(prices(card(cta), { mode: "initial", pageKind: "generic" }), cta).toHaveLength(1)
        }
        const tier = (name: string, price: string) => `<div class="c-card-bg rounded-xl p-6"><h3>${name}</h3><p class="t-h2">${price}</p><a href="#">Get ${name}</a></div>`
        expect(quotedFigures(prices(`<div data-generated-ui><main><div id="pricing" class="py-16"><h2>Pricing</h2><div class="grid grid-cols-3 gap-6">${tier("Starter", "$9")}${tier("Grower", "$19")}${tier("Studio", "$39")}</div></div></main></div>`, { mode: "initial", pageKind: "landing" })[0])).toEqual(["$9", "$19", "$39"])
        // Run 3's product cards: "From $24" and "$18 per bag"; "$42", with nothing to say it's sold, is left
        const run3 = evalRequestFor("eval-2026-11-12/landing-initial.html")
        const html = readFileSync(new URL("./__fixtures__/eval-2026-11-12/landing-initial.html", import.meta.url), "utf8")
        expect(quotedFigures(prices(html, validationContextFor(run3), run3.contract)[0])).toEqual(["$24", "$18"])
    })

    it("never takes a record's Price label for an offer: a description list, a label beside its value", () => {
        const generic = (body: string) => prices(`<div data-generated-ui><main><section class="c-card-bg rounded-xl p-6"><h2>Order details</h2>${body}</section></main></div>`, { mode: "workflow", pageKind: "generic" })
        expect(generic("<dl><dt>Item</dt><dd>Monstera Deliciosa</dd><dt>Price</dt><dd>$48.00</dd><dt>Total</dt><dd>$54.50</dd></dl>")).toEqual([])
        expect(generic('<div class="flex justify-between"><span>Price</span><span>$48.00</span></div><div class="flex justify-between"><span>Total</span><span>$54.50</span></div>')).toEqual([])
    })

    it("never reads rows built of divs: a listing with a Price column and buy buttons, an activity log, rows laid out as a table", () => {
        const at = (body: string, pageKind: "generic" | "profile" | "landing") => prices(`<div data-generated-ui><main>${body}</main></div>`, { mode: "initial", pageKind })
        const listing = [["Monstera Deliciosa", "$48"], ["Snake Plant", "$32"], ["ZZ Plant", "$27.50"], ["Fiddle Leaf Fig", "$64"]]
            .map(([name, price]) => `<div class="grid grid-cols-3 gap-4 py-3 border-b"><span>${name}</span><span>${price} each</span><button class="c-primary-bg">Add to cart</button></div>`).join("")
        expect(at(`<section><h2>Listings and prices</h2><div>${listing}</div></section>`, "generic")).toEqual([])
        const activity = ["Nov 1", "Oct 1", "Sep 1"].map((date) => `<div class="flex justify-between py-2"><span>Renewed the Pro plan</span><span>$29.00</span><span>${date}</span></div>`).join("")
        expect(at(`<section><h2>Your account</h2><div>${activity}</div></section>`, "profile")).toEqual([])
        expect(at('<section><h2>Price list</h2><div class="table w-full"><div class="table-row"><div class="table-cell">Monstera</div><div class="table-cell">$48</div></div><div class="table-row"><div class="table-cell">Snake Plant</div><div class="table-cell">$32</div></div></div></section>', "landing")).toEqual([])
    })

    it("never reads a chart's labels beside its bars: a y-axis column, a row of values under them", () => {
        const bars = [40, 70, 55, 90].map((height) => `<div class="c-primary-bg w-8" style="height: ${height}%"></div>`).join("")
        const settingsPage = (card: string) => prices(`<div data-generated-ui><main><section><h2>Plan &amp; billing</h2>${card}</section></main></div>`, { mode: "workflow", pageKind: "settings" })
        // A y-axis beside the bars, the two alone in their row
        expect(settingsPage(`<div class="c-card-bg rounded-xl p-6"><h3>This month</h3><div class="flex gap-2"><div class="flex flex-col justify-between h-40"><span>$60</span><span>$30</span><span>$0</span></div><div class="flex items-end gap-2 h-40">${bars}</div></div><button>Upgrade</button></div>`)).toEqual([])
        // A y-axis as tall as the bars, among the card's other content
        expect(settingsPage(`<div class="c-card-bg rounded-xl p-6 flex gap-2"><h3>This month</h3><div class="flex flex-col justify-between h-40"><span>$60</span><span>$30</span><span>$0</span></div><div class="flex items-end gap-2 h-40">${bars}</div><button>Upgrade</button></div>`)).toEqual([])
        // A row of values under the bars, one per bar, in a section titled with a plan word
        expect(prices(`<div data-generated-ui><main><section><h2>Revenue by plan</h2><div class="flex items-end gap-4 h-40">${bars}</div><div class="flex justify-around"><span>$12k</span><span>$18k</span><span>$30k</span><span>$9k</span></div></section></main></div>`, { mode: "initial", pageKind: "generic" })).toEqual([])
    })

    it("lets a card nearer the figure decide under a title that names records, and never takes the page's h1 for a section's title", () => {
        const at = (body: string, pageKind: "settings" | "landing" | "generic" | "profile" = "settings", mode: "initial" | "workflow" = "workflow") => quotedFigures(prices(`<div data-generated-ui><main>${body}</main></div>`, { mode, pageKind })[0])
        const plan = (title: string, price: string, cta = "") => `<aside class="c-card-bg p-6 rounded-xl border"><div><h3>${title}</h3><p>Office Foliage Tier</p></div><div class="t-h2">${price}</div>${cta}</aside>`
        // A plan title, or its own Upgrade, nearer the figure than a section's Billing & usage
        expect(at(`<section><h2>Billing &amp; usage</h2>${plan("Your plan", "$48 <span>/ month</span>", '<a href="#">Upgrade plan</a>')}</section>`)).toEqual(["$48"])
        expect(at(`<section><h2>Billing &amp; usage</h2>${plan("Office Foliage", "$48", '<a href="#">Upgrade</a>')}</section>`)).toEqual(["$48"])
        // The page's own h1 names the page: Subscription & invoices isn't a record's title over the plan card
        expect(at(`<div class="mb-8"><h1>Subscription &amp; invoices</h1><p>Manage your plan.</p></div>${plan("Your plan", "$48 <span>/ month</span>")}`)).toEqual(["$48"])
        // Nor is Plan & billing a pricing title over the payment card's charges
        for (const title of ["Plan &amp; billing", "Subscription settings", "Membership"]) {
            expect(at(`<div class="mb-8"><h1>${title}</h1><p>Your payment details.</p></div><div class="c-card-bg rounded-xl p-6 border"><h2>Payment method</h2><p>Visa ending in 4242</p><p>Last charged $47.10 on Nov 1</p><p>Account credit: $12.40</p><button>Update card</button></div>`), title).toEqual([])
        }
    })

    it("takes Upgrade, Sign up and a bare Shop for selling, never Buy again", () => {
        const at = (body: string, pageKind: "settings" | "landing" | "generic") => quotedFigures(prices(`<div data-generated-ui><main>${body}</main></div>`, { mode: pageKind === "landing" ? "initial" : "workflow", pageKind })[0])
        expect(at('<div class="mb-8"><h1>Account settings</h1></div><aside class="c-card-bg p-6 rounded-xl"><span class="rounded-full">Active</span><h3>Office Foliage</h3><p class="t-h2">$48</p><ul><li>Up to 4 potted plants</li></ul><a href="#">Upgrade</a></aside>', "settings")).toEqual(["$48"])
        for (const cta of ["Sign up", "Shop"]) {
            const box = (name: string, price: string) => `<div class="c-card-bg rounded-xl p-6"><h3>${name}</h3><p class="t-h2">${price}</p><a href="#">${cta}</a></div>`
            expect(at(`<section><h2>Ready to green your space?</h2><div class="grid grid-cols-2 gap-6">${box("Starter box", "$58")}${box("Office box", "$149")}</div></section>`, "landing"), cta).toEqual(["$58", "$149"])
        }
        expect(at('<section><h2>Your orders</h2><div class="c-card-bg rounded-xl p-6"><h3>Monstera</h3><p>$48</p><button>Buy again</button></div></section>', "generic")).toEqual([])
        expect(at('<div class="c-card-bg rounded-xl p-6"><h3>Monstera</h3><p>$48</p><button>Buy again</button></div>', "generic")).toEqual([])
    })

    it("never takes a product's section or name for a record's: Pre-orders now open, bulk orders, Shop by activity, House blend #1, a log planter, a tracking collar", () => {
        const grid = (title: string, name: string) => `<div data-generated-ui><main><section><h2>${title}</h2><div class="grid grid-cols-2 gap-6"><article class="c-card-bg rounded-xl p-6 border"><h3>${name}</h3><p class="t-h3">$29</p><button>Add to cart</button></article><article class="c-card-bg rounded-xl p-6 border"><h3>${name} large</h3><p class="t-h3">$64</p><button>Add to cart</button></article></div></section></main></div>`
        for (const title of ["Pre-orders now open", "Corporate &amp; bulk orders", "Shop by activity"]) expect(quotedFigures(prices(grid(title, "Desk plant"), { mode: "initial", pageKind: "landing" })[0]), title).toEqual(["$29", "$64"])
        for (const name of ["House blend #1", "Birch log planter", "GPS tracking collar"]) expect(quotedFigures(prices(grid("Our plants", name), { mode: "initial", pageKind: "landing" })[0]), name).toEqual(["$29", "$64"])
        // Records' titles still are: Recent orders, Activity log, Order tracking, Invoice #2041
        for (const title of ["Recent orders", "Activity log", "Order tracking", "Invoice #2041"]) {
            expect(prices(`<div data-generated-ui><main><section><h2>${title}</h2><div class="c-card-bg rounded-xl p-6"><p>Monstera, $48 per pot</p></div></section></main></div>`, { mode: "workflow", pageKind: "generic" }), title).toEqual([])
        }
    })

    it("reads a card's own button past its badge, its image's box and its price's own box", () => {
        const at = (cards: string) => quotedFigures(prices(`<div data-generated-ui><main><section><h2>Bundles</h2><div class="grid grid-cols-2 gap-6">${cards}</div></section></main></div>`, { mode: "initial", pageKind: "landing" })[0])
        expect(at('<div class="c-card-bg rounded-xl p-6 relative"><div class="absolute top-4 right-4 c-secondary-bg px-3 py-1 rounded-full">Popular</div><h3>Trio Bundle</h3><div class="c-muted-bg rounded-lg p-4"><span class="t-h2">$149</span> <span class="t-small">one-time</span></div><button>Select trio bundle</button></div><div class="c-card-bg rounded-xl p-6"><h3>Duo</h3><div class="c-muted-bg rounded-lg p-4"><span class="t-h2">$99</span></div><button>Select duo bundle</button></div>')).toEqual(["$149", "$99"])
        const product = (name: string, price: string, badge: string) => `<div class="c-card-bg rounded-xl p-6">${badge}<div class="c-muted-bg rounded-lg p-6"><img src="https://placehold.co/200" alt=""></div><h3>${name}</h3><p>${price}</p><button>Add to cart</button></div>`
        expect(at(`${product("Snake Plant", "$29", '<div class="c-accent-bg px-2 py-1 rounded-full">New</div>')}${product("ZZ Plant", "$64", "")}`)).toEqual(["$29", "$64"])
    })

    it("leaves a line item's price per unit alone: what was bought is counted before it", () => {
        const at = (body: string, pageKind: "generic" | "profile") => prices(`<div data-generated-ui><main>${body}</main></div>`, { mode: "workflow", pageKind })
        expect(at('<section class="c-card-bg p-6 rounded-xl"><h2>Thanks for your order</h2><p>2 × Snake Plant, $29 each</p><p>1 × Ceramic pot, $14 each</p><p>Total paid: $118.50</p><a href="#">Track delivery</a></section>', "generic")).toEqual([])
        expect(at('<section class="c-card-bg p-6 rounded-xl"><h2>Thanks for your order</h2><p>Potting mix, 3 bags at $12 per bag</p><a href="#">Track delivery</a></section>', "generic")).toEqual([])
        expect(at('<div class="c-card-bg p-6 rounded-xl"><h2>Last delivery</h2><p>12 × Snake Plant (6-inch), $21 each</p><p>Delivered Nov 6</p></div>', "profile")).toEqual([])
        // A unit price with nothing counted before it is an offer's
        expect(quotedFigures(at('<div class="c-card-bg p-6 rounded-xl"><h2>Potting mix</h2><p>$12 per bag</p></div>', "generic")[0])).toEqual(["$12"])
    })

    it("reads a section's title beside its Compare plans link", () => {
        const card = (name: string, price: string) => `<div class="c-card-bg rounded-xl p-6 border"><h3>${name}</h3><p class="t-h2">${price}</p><ul><li>Two low-light plants</li></ul></div>`
        const html = `<div data-generated-ui><main><section id="plans"><div class="flex justify-between"><div><h2>Plans for every space</h2><p>Pick a size.</p></div><a href="#">Compare plans</a></div><div class="grid md:grid-cols-3">${card("Desk", "$58")}${card("Office", "$149")}</div><div class="mt-10 text-center"><a href="#">Talk to us</a></div></section></main></div>`
        expect(quotedFigures(prices(html, { mode: "initial", pageKind: "landing" })[0])).toEqual(["$58", "$149"])
    })

    it("stays quick with a sparkline in every row of a long listing", () => {
        const row = (index: number) => `<tr><td>Plant ${index}</td><td>$${10 + (index % 50)}</td><td><div class="flex items-end gap-1 h-6">${[30, 60, 90].map((height) => `<div class="c-primary-bg w-1" style="height: ${height}%"></div>`).join("")}</div></td></tr>`
        const html = `<div data-generated-ui><main><table><tbody>${Array.from({ length: 2_000 }, (_, index) => row(index)).join("")}</tbody></table></main></div>`
        const started = performance.now()
        expect(prices(html, { mode: "initial", pageKind: "generic" })).toEqual([])
        // Five seconds before, each chart's labels looked for again among every row
        expect(performance.now() - started).toBeLessThan(2_000)
    }, 30_000)

    it("stays quick on a long run of digits and commas, written by the model or carried in a refine", () => {
        const run = Array.from({ length: 80_000 }, (_, index) => index % 10).join(",")
        const started = performance.now()
        prices(page(`<p>${run} USD</p><p>${run}</p>`), { mode: "initial", pageKind: "landing", suppliedText: run })
        // Linear: a few milliseconds here. Read from every comma, as it once was, this took seconds
        expect(performance.now() - started).toBeLessThan(1000)
    })

    it("leaves a dashboard's amounts, and a refine, alone", () => {
        expect(ofKind(check(DASHBOARD_INITIAL, { mode: "initial", pageKind: "dashboard" }), "price")).toEqual([])
        expect(prices(page("<p>From $24 a month</p>"), { mode: "refine" })).toEqual([])
    })
})

describe("chart bars out of step with their numbers", () => {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun"]
    const column = (value: string, percent: number, label: string) =>
        `<div class="flex-1 flex flex-col h-full justify-end items-center gap-2">${value ? `<span class="t-small c-muted-fg">${value}</span>` : ""}<div class="w-full c-primary-bg rounded-t" style="height: ${percent}%;"></div><span class="t-small">${label}</span></div>`
    const chart = (columns: string) => `<div data-generated-ui><section id="orders" class="c-card-bg p-6"><h2 class="t-h2">Monthly orders</h2><div class="h-48 flex items-end gap-3">${columns}</div></section></div>`
    const bars = (pairs: [value: string, percent: number][], labels: string[] = months) => chart(pairs.map(([value, percent], index) => column(value, percent, labels[index])).join(""))
    const scale = (html: string) => ofKind(check(html), "chart-scale")
    const shares = (widths: number[]) => `<div data-generated-ui><section class="c-card-bg p-6"><h2>Sales by plant</h2><div class="flex flex-col gap-3">${[["Pothos", "42%"], ["Snake plant", "18%"], ["ZZ plant", "65%"]].map(([plant, share], index) => `<div><div class="flex justify-between"><span class="t-small">${plant}</span><span class="t-small">${share}</span></div><div class="h-2 rounded-full c-muted-bg"><div class="h-2 rounded-full c-primary-bg" style="width: ${widths[index]}%"></div></div></div>`).join("")}</div></section></div>`
    const tile = (label: string, value: string, delta: string, percent: number) => `<article class="c-card-bg p-4 flex flex-col gap-2"><span class="t-label">${label}</span><span class="t-h2">${value}</span><span class="t-small">${delta}</span><div class="h-2 c-muted-bg rounded-full"><div class="h-2 c-primary-bg rounded-full" style="width: ${percent}%"></div></div></article>`
    const fixture = (path: string) => readFileSync(new URL(`./__fixtures__/${path}`, import.meta.url), "utf8")
    const onRealPage = (path: string, html = fixture(path)) => {
        const request = evalRequestFor(path)
        return ofKind(validate(html, request.contract, validationContextFor(request)), "chart-scale")
    }

    it("flags the bars whose size doesn't follow their value, naming the worst with its size", () => {
        // 120, 80, 300 and 150 drawn at 90%, 85%, 40% and 60%
        const [issue] = scale(bars([["120", 90], ["80", 85], ["300", 40], ["150", 60]]))
        expect(issue).toMatchObject({ severity: "warning", key: 'chart-scale|#orders' })
        expect(issue.repairable).toBeUndefined()
        // One wrong of six: 120 drawn at 40%
        const [one] = scale(bars([["65", 45], ["82", 60], ["110", 80], ["95", 70], ["130", 95], ["120", 40]]))
        expect(one.count).toBe(1)
        // One size to draw it at, as the other bars have it (the tallest, 130, is drawn at 95%, not 100%)
        expect(one.message).toBe('1 chart bar (in #orders) out of step with its printed value: "120" is drawn at height 40%, where the other bars put it at 87%. Draw it at height: 87%, so the bars compare as the numbers do.')
        expect(MAX_BAR_DRIFT).toBe(0.25)
    })

    it("flags a cut-off baseline, a value printed inside its bar, horizontal bars and fixed heights", () => {
        expect(scale(bars([["90", 20], ["95", 60], ["100", 100]]))).toHaveLength(1)
        const inside = chart([["80", 80], ["40", 90], ["60", 60]].map(([value, percent], index) => `<div class="flex-1 flex flex-col h-full justify-end"><div class="w-full c-primary-bg" style="height: ${percent}%"><span class="t-small">${value}</span></div><span>${months[index]}</span></div>`).join(""))
        expect(scale(inside)).toHaveLength(1)
        expect(scale(shares([42, 18, 65]))).toEqual([])
        expect(scale(shares([80, 18, 65]))[0].message).toContain('"42%" is drawn at width 80%')
        const fixed = chart([["48", 96], ["62", 128], ["55", 112], ["84", 40]].map(([value, height], index) => `<div class="flex-1 flex flex-col h-full justify-end"><span>${value}</span><div class="w-full c-primary-bg" style="height: ${height}px"></div><span>Week ${index + 1}</span></div>`).join(""))
        expect(scale(fixed)[0].message).toContain('"84" is drawn at height 40px, where the other bars put it at 170px')
    })

    it("gives one size to draw the bar at in its own terms, and a new scale for all when the others' would overflow", () => {
        // A share drawn at 80%: draw it at its value
        const [share] = scale(shares([80, 18, 65]))
        expect(share.message).toMatch(/"42%" is drawn at width 80%, where the other bars put it at 42%\. Draw it at width: 42%, so the bars compare as the numbers do\.$/)
        // Following that clears the warning (the old advice, 42% of 65% = 65%, left it in place)
        expect(scale(shares([42, 18, 65]))).toEqual([])
        expect(scale(shares([65, 18, 65]))).toHaveLength(1)
        // 300 at 20% where the others' scale puts it at 173%: more than the row holds, so rescale all
        const [overflow] = scale(bars([["120", 90], ["80", 85], ["300", 20], ["150", 60]]))
        expect(overflow.message).toMatch(/"300" is drawn at height 20%, where the other bars put it at 173%\. That's more than its row holds, so size every bar as its value ÷ the largest value × 100% of a row with a set height instead \(300 of 300 is height: 100%\)\.$/)
        // A fixed bar's size in px
        const fixed = chart([["48", 96], ["62", 128], ["55", 112], ["84", 40]].map(([value, height], index) => `<div class="flex-1 flex flex-col h-full justify-end"><span>${value}</span><div class="w-full c-primary-bg" style="height: ${height}px"></div><span>Week ${index + 1}</span></div>`).join(""))
        expect(scale(fixed)[0].message).toMatch(/Draw it at height: 170px, so the bars compare as the numbers do\.$/)
    })

    it("reads a horizontal chart's h-full fills by their widths, and shadcn's slid Progress fills too", () => {
        // Each fill: its classes beside h-full and the primary fill, and its style
        const list = (fills: [classes: string, style: string][], values: string[]) => `<div data-generated-ui><section id="usage" class="c-card-bg p-6"><h2>Usage</h2><div class="flex flex-col gap-3">${values.map((value, index) => `<div><div class="flex justify-between"><span>${["Storage", "Seats", "Projects", "Exports"][index]}</span><span>${value}</span></div><div class="h-1.5 rounded-full c-muted-bg overflow-hidden"><div class="h-full c-primary-bg ${fills[index][0]}" style="${fills[index][1]}"></div></div></div>`).join("")}</div></section></div>`
        const inline = (widths: number[]): [string, string][] => widths.map((width) => ["", `width: ${width}%`])
        const slid = (shown: number[]): [string, string][] => shown.map((width) => ["w-full", `transform: translateX(-${100 - width}%)`])
        // Meters drawn at their values, and a bar list drawn as value ÷ largest: in step, in every way of drawing them
        expect(scale(list(inline([80, 50, 25]), ["80%", "50%", "25%"]))).toEqual([])
        expect(scale(list(inline([100, 75, 50, 25]), ["420", "315", "210", "105"]))).toEqual([])
        expect(scale(list([["w-[80%]", ""], ["w-1/2", ""], ["w-1/4", ""]], ["80%", "50%", "25%"]))).toEqual([])
        expect(scale(list(slid([80, 50, 25]), ["80%", "50%", "25%"]))).toEqual([])
        // Out of step, and each named by its width: so the checks above did read the widths
        expect(scale(list(inline([90, 85, 20, 60]), ["120", "80", "300", "150"]))[0]?.message).toContain('"300" is drawn at width 20%')
        expect(scale(list([["w-[80%]", ""], ["w-1/2", ""], ["w-3/4", ""]], ["80%", "50%", "25%"]))[0]?.message).toContain('"25%" is drawn at width 75%')
        expect(scale(list(slid([80, 50, 75]), ["80%", "50%", "25%"]))[0]?.message).toContain('"25%" is drawn at width 75%')
    })

    it("takes hours, dates and ranges for axis labels, with or without printed values", () => {
        const hours = ["9am", "11am", "1pm", "3pm", "5pm"]
        // No printed values: the labels aren't values, so there's nothing to compare
        expect(scale(bars([["", 40], ["", 80], ["", 100], ["", 70], ["", 50]], hours))).toEqual([])
        expect(scale(bars([["", 20], ["", 60], ["", 80], ["", 100]], ["1d", "7d", "14d", "30d"]))).toEqual([])
        expect(scale(bars([["", 20], ["", 60], ["", 80], ["", 100]], ["21 Nov", "28 Nov", "5 Dec", "12 Dec"]))).toEqual([])
        // Printed values beside them: checked, and a wrong bar is found
        for (const labels of [hours, ["Dec 1", "Dec 8", "Dec 15", "Dec 22"], ["1 Dec", "8 Dec", "15 Dec", "22 Dec"], ["12/01", "12/08", "12/15", "12/22"]]) {
            const [issue] = scale(bars([["120", 90], ["80", 85], ["300", 20], ["150", 60]], labels))
            expect(issue?.message).toContain('"300" is drawn at height 20%')
        }
    })

    it("leaves alone what isn't a chart: gridlines, dividers, image boxes, swatches, ranks and steps", () => {
        const page = (body: string) => `<div data-generated-ui><section id="part" class="c-card-bg p-6">${body}</section></div>`
        // A y-axis of 1px gridlines, ticks read top to bottom, beside a chart in step
        const ticks = (labels: string[]) => `<div class="flex flex-col justify-between h-48">${labels.map((label) => `<div class="flex items-center gap-2"><span class="t-small">${label}</span><div class="flex-1 h-px c-muted-bg"></div></div>`).join("")}</div>`
        expect(scale(page(ticks(["150", "100", "50"]) + bars([["120", 80], ["80", 53], ["150", 100]]).replace(/^<div data-generated-ui><section[^>]*>|<\/section><\/div>$/g, "")))).toEqual([])
        expect(scale(page(ticks(["$4k", "$3k", "$2k", "$1k"])))).toEqual([])
        // Add-ons, each row closed by a divider
        expect(scale(page(["$4", "$18", "$9", "$12"].map((price, index) => `<div class="flex flex-col"><div class="flex justify-between"><span>Add-on ${"ABCD"[index]}</span><span>${price}</span></div><div class="h-px c-muted-bg mt-3"></div></div>`).join("")))).toEqual([])
        // Offer cards, each with an image box of one height
        expect(scale(page(`<div class="grid grid-cols-3 gap-4">${["$28", "$34", "$19"].map((price) => `<div class="rounded-xl border c-border"><div class="h-56 bg-cover bg-center c-muted-bg"></div><p>${price}</p></div>`).join("")}</div>`))).toEqual([])
        // A shade ramp
        expect(scale(page(`<div class="flex gap-2">${["50", "100", "200", "300", "500"].map((shade) => `<div class="flex-1 flex flex-col"><div class="h-12 c-primary-bg"></div><span>${shade}</span></div>`).join("")}</div>`))).toEqual([])
        // A ranked list and a stepper: 1, 2, 3, 4 in order
        expect(scale(page(`<div class="flex flex-col gap-2">${["Pothos", "ZZ plant", "Monstera", "Fern"].map((plant, index) => `<div><div class="flex gap-2"><span>${index + 1}</span><span>${plant}</span></div><div class="h-2 c-muted-bg"><div class="h-2 c-primary-bg" style="width: ${[90, 70, 45, 20][index]}%"></div></div></div>`).join("")}</div>`))).toEqual([])
        expect(scale(page(`<div class="flex gap-2">${[1, 2, 3, 4].map((step) => `<div class="flex-1 flex flex-col gap-1"><span>${step}</span><div class="h-1 ${step <= 2 ? "c-primary-bg" : "c-muted-bg"}"></div></div>`).join("")}</div>`))).toEqual([])
    })

    it("leaves tiles alone: a figure with a goal bar on a tile of its own fill, not only a card", () => {
        const tiles = (surface: string) => `<div data-generated-ui><section id="kpis" class="c-bg p-6"><div class="grid grid-cols-3 gap-4">${[["Orders", "1,280", 64], ["Visitors", "24,500", 80], ["Refunds", "320", 45]].map(([label, value, percent]) => `<div class="${surface} p-4 rounded-lg flex flex-col gap-2"><span>${label}</span><span class="t-body">${value}</span><div class="h-2 c-card-bg rounded-full"><div class="h-2 c-primary-bg rounded-full" style="width: ${percent}%"></div></div></div>`).join("")}</div></section></div>`
        expect(scale(tiles("c-muted-bg"))).toEqual([])
        expect(scale(tiles("border c-border"))).toEqual([])
        // A muted column track holding only its bar is a track, not a tile
        const tracks = chart([["120", 90], ["80", 85], ["300", 20], ["150", 60]].map(([value, percent], index) => `<div class="flex-1 flex flex-col gap-1"><span>${value}</span><div class="h-40 c-muted-bg rounded flex items-end"><div class="w-full c-primary-bg" style="height: ${percent}%"></div></div><span>${months[index]}</span></div>`).join(""))
        expect(scale(tracks)[0]?.message).toContain('"300" is drawn at height 20%')
    })

    it("stays quick with a bar in every row of a long list, its rows closed or never closed", () => {
        // The same list with and without its bars (a fill with no color is no bar), so what's timed is the
        // bars' share: the rest of the check takes a second or more on 3,000 rows nested 3,000 deep
        const row = (index: number, fill: string) => `<div class="flex gap-2"><span>Item ${index}</span><span>${(index % 97) + 1}</span><div class="h-2 c-muted-bg flex-1"><div class="h-2 ${fill}" style="width: ${(index % 97) + 1}%"></div></div>`
        const list = (fill: string, closed: boolean) => `<div data-generated-ui><section id="list" class="p-6">${Array.from({ length: 3_000 }, (_, index) => `${row(index, fill)}${closed ? "</div>" : ""}`).join("")}</section></div>`
        const timed = (html: string) => {
            const started = performance.now()
            check(html)
            return performance.now() - started
        }
        for (const closed of [true, false]) {
            const without = timed(list("", closed))
            const withBars = timed(list("c-primary-bg", closed))
            // Two minutes on the closed rows once, grouping every bar with every other; tens of ms now
            expect(withBars).toBeLessThan(3 * without + 1_000)
        }
    }, 60_000)

    // Rows of a horizontal list: a label, a printed value and a bar in a track, drawn at the widths given
    const rows = (entries: [label: string, value: string, width: number][], id = "usage") => `<div data-generated-ui><section id="${id}" class="c-card-bg p-6"><h2>Usage</h2><div class="flex flex-col gap-3">${entries.map(([label, value, width]) => `<div class="flex flex-col gap-1"><div class="flex justify-between t-small"><span>${label}</span><span class="c-muted-fg">${value}</span></div><div class="h-2 c-muted-bg rounded-full"><div class="h-2 c-primary-bg rounded-full" style="width: ${width}%"></div></div></div>`).join("")}</div></section></div>`
    // Columns drawn at fixed heights in px, with the classes given on each bar, in a row of the height given
    const pxColumns = (entries: [value: string, height: number][], barClasses = "w-full", rowClasses = "h-48") => `<div data-generated-ui><section id="orders" class="c-card-bg p-6"><h2 class="t-h2">Weekly orders</h2><div class="${rowClasses} flex items-end gap-3">${entries.map(([value, height], index) => `<div class="flex-1 flex flex-col items-center justify-end gap-1"><span>${value}</span><div class="${barClasses} c-primary-bg rounded-t" style="height: ${height}px"></div><span>Week ${index + 1}</span></div>`).join("")}</div></section></div>`

    it("compares values in one unit only: 850 MB isn't 850 million, and GB beside MB, or minutes beside seconds, are left alone", () => {
        expect(scale(rows([["Photos", "1.2 GB", 100], ["Videos", "850 MB", 71], ["Documents", "120 MB", 10]]))).toEqual([])
        expect(scale(rows([["Plumbing", "12 bookings", 100], ["Wiring", "9", 75], ["Painting", "6", 50]]))).toEqual([])
        expect(scale(rows([["Mon", "12 min", 100], ["Tue", "8 min", 67], ["Wed", "45 sec", 6]]))).toEqual([])
        expect(scale(rows([["Seats", "3 seats", 60], ["Projects", "12 projects", 40], ["Storage", "4.2 GB", 42]]))).toEqual([])
        // One unit word throughout, a long one too, and a bar out of step: flagged
        expect(scale(rows([["North", "120 orders", 90], ["South", "80 orders", 85], ["East", "300 orders", 20], ["West", "150 orders", 60]]))[0]?.message).toContain('"300 orders" is drawn at width 20%')
        expect(scale(rows([["North", "120 shipments", 90], ["South", "80 shipments", 85], ["East", "300 shipments", 20], ["West", "150 shipments", 60]]))[0]?.message).toContain('"300 shipments" is drawn at width 20%')
    })

    it("passes a bar a page drew at the nearest whole size, and gives a target under 1 to a tenth", () => {
        // Shares of 1,633 rounded to whole percents: the 9 is 0.55%, drawn at 1%
        expect(scale(rows([["5 stars", "1,204", 74], ["4 stars", "312", 19], ["3 stars", "88", 5], ["2 stars", "20", 1], ["1 star", "9", 1]]))).toEqual([])
        expect(scale(bars([["420", 100], ["380", 90], ["300", 71], ["3", 1]]))).toEqual([])
        // A whole 4.75 points off is still out of step, and told a size it can be drawn at
        const [tiny] = scale(bars([["400", 100], ["380", 95], ["360", 90], ["1", 5]]))
        expect(tiny.message).toMatch(/"1" is drawn at height 5%, where the other bars put it at 0\.\d%\. Draw it at height: 0\.\d%/)
    })

    it("reads fixed heights on bars with a width of their own, as run 2 drew them, but not on squares", () => {
        expect(scale(pxColumns([["48", 96], ["62", 124], ["55", 110], ["84", 40]], "w-8"))[0]?.message).toContain('"84" is drawn at height 40px')
        expect(scale(pxColumns([["48", 96], ["62", 124], ["55", 110], ["84", 40]], "w-[40px]"))[0]?.message).toContain('"84" is drawn at height 40px')
        // Avatars and swatches as tall as they're wide, with a figure beside each: no chart
        const squares = `<div data-generated-ui><section class="c-card-bg p-6"><div class="flex flex-col gap-3">${[["48", 32], ["62", 40], ["55", 24]].map(([value, size]) => `<div class="flex items-center gap-2"><div class="c-primary-bg rounded-full" style="width: ${size}px; height: ${size}px"></div><span>${value}</span></div>`).join("")}${[["12", 8], ["30", 10], ["7", 12]].map(([value, size]) => `<div class="flex items-center gap-2"><div class="size-${size} c-primary-bg"></div><span>${value}</span></div>`).join("")}</div></section></div>`
        expect(scale(squares)).toEqual([])
    })

    it("leaves stats side by side alone: a strip split by dividers, each figure with its own goal bar", () => {
        const strip = (classes: string) => `<div data-generated-ui><section id="kpis" class="c-card-bg p-6"><div class="${classes}">${[["Orders", "1,280", 64], ["Visitors", "24,500", 80], ["Refunds", "320", 45]].map(([label, value, percent]) => `<div class="px-6 flex flex-col gap-2"><span>${label}</span><span class="t-body">${value}</span><div class="h-2 c-muted-bg rounded-full"><div class="h-2 c-primary-bg rounded-full" style="width: ${percent}%"></div></div></div>`).join("")}</div></section></div>`
        expect(scale(strip("grid grid-cols-3 divide-x c-border"))).toEqual([])
        expect(scale(strip("flex divide-x c-border"))).toEqual([])
        // Tiles with a ring or a shadow
        expect(scale(strip("flex flex-col gap-4").replaceAll('class="px-6 flex', 'class="ring-1 px-6 flex'))).toEqual([])
        expect(scale(strip("flex flex-col gap-4").replaceAll('class="px-6 flex', 'class="shadow-sm px-6 flex'))).toEqual([])
        // Stacked, the same rows are a chart, and the 320 is out of step
        expect(scale(strip("flex flex-col gap-4"))).toHaveLength(1)
    })

    it("gives a new scale when the one it would draw by puts another bar past its row, in % or in px", () => {
        // The 10 is the worst, and 8% fits, but at that scale the 300 needs 225%
        const [percent] = scale(bars([["120", 90], ["80", 85], ["300", 40], ["150", 60], ["10", 50]]))
        expect(percent.message).toMatch(/At that scale another of them would be more than its row holds, so size every bar as its value ÷ the largest value × 100% of a row with a set height instead \(10 of 300 is height: 3%\)\.$/)
        // A px chart in an h-48 row (192px): the 200 would be 400px tall
        const [px] = scale(pxColumns([["48", 96], ["62", 124], ["55", 110], ["78", 156], ["200", 176]]))
        expect(px.message).toMatch(/"200" is drawn at height 176px, where the other bars put it at 400px\. That's more than its row holds, so size every bar as its value ÷ the largest value × the chart's 192px instead \(200 of 200 is height: 192px\)\.$/)
    })

    it("holds exactly a quarter off as in step, whatever the float error", () => {
        expect(scale(bars([["150", 100], ["120", 80], ["90", 60], ["12", 10]]))).toEqual([])
        expect(scale(bars([["100", 100], ["80", 80], ["60", 60], ["8", 10]]))).toEqual([])
    })

    it("takes month and year, quarter and year, weekday and day, date ranges, age buckets and sprints for axis labels", () => {
        for (const labels of [["Jan 2024", "Feb 2024", "Mar 2024", "Apr 2024"], ["Q1 2024", "Q2 2024", "Q3 2024", "Q4 2024"], ["Mon 4", "Tue 5", "Wed 6", "Thu 7"], ["Dec 1–7", "Dec 8–14", "Dec 15–21", "Dec 22–28"], ["Jan '24", "Feb '24", "Mar '24", "Apr '24"], ["18–24", "25–34", "35–44", "65+"], ["Sprint 10", "Sprint 11", "Sprint 12", "Sprint 13"]]) {
            expect(scale(bars([["120", 90], ["80", 85], ["300", 20], ["150", 60]], labels))[0]?.message).toContain('"300" is drawn at height 20%')
        }
    })

    it("reads what a column prints, not a hidden tooltip that repeats it, and leaves a zero column out", () => {
        const withTip = (tip: (value: string) => string) => chart([["120", 90], ["80", 85], ["300", 20], ["150", 60]].map(([value, percent], index) => `<div class="group relative flex-1 flex flex-col h-full justify-end items-center gap-2"><span class="absolute -top-6 hidden group-hover:block c-popover-bg t-small px-2 rounded">${tip(String(value))}</span><span class="t-small c-muted-fg">${value}</span><div class="w-full c-primary-bg rounded-t" style="height: ${percent}%;"></div><span class="t-small">${months[index]}</span></div>`).join(""))
        expect(scale(withTip((value) => value))[0]?.message).toContain('"300" is drawn at height 20%')
        expect(scale(withTip((value) => `${value} orders`))[0]?.message).toContain('"300" is drawn at height 20%')
        // A week with no orders, drawn as a 4px stub
        expect(scale(pxColumns([["0", 4], ["48", 96], ["62", 124], ["55", 110], ["84", 40]]))[0]?.message).toContain('"84" is drawn at height 40px')
    })

    it("passes bars in step, the tallest drawn short of the top, and Week labels with digits", () => {
        expect(scale(bars([["50", 35], ["100", 70], ["75", 52.5]]))).toEqual([])
        expect(scale(bars([["48", 57], ["62", 74], ["55", 65], ["84", 100]], ["Week 1", "Week 2", "Week 3", "Week 4"]))).toEqual([])
        expect(scale(chart([["64", 45], ["82", 58], ["142", 100]].map(([value, percent], index) => `<div class="flex-1 flex flex-col h-full justify-end"><span>${value}</span><div class="w-full h-[${percent}%] c-primary-bg"></div><span>${months[index]}</span></div>`).join("")))).toEqual([])
    })

    it("leaves alone what it can't compare: no values, changes for values, day numbers, a separate value row, grouped bars, tiles and avatars", () => {
        expect(scale(bars([["", 66], ["", 80], ["", 60], ["", 100]]))).toEqual([])
        expect(scale(bars([["+12%", 60], ["-3%", 40], ["+8%", 90]]))).toEqual([])
        expect(scale(bars([["", 40], ["", 65], ["", 50], ["", 85]], ["1", "8", "15", "22"]))).toEqual([])
        expect(scale(`<div data-generated-ui><section class="c-card-bg p-6"><div class="h-48 flex items-end gap-3">${[45, 90, 30].map((percent) => `<div class="flex-1 flex flex-col h-full justify-end"><div class="w-full c-primary-bg" style="height: ${percent}%"></div></div>`).join("")}</div><div class="flex gap-3">${["50", "100", "75"].map((value) => `<span class="flex-1 t-small">${value}</span>`).join("")}</div></section></div>`)).toEqual([])
        expect(scale(chart([["120", 60, 40], ["80", 50, 70], ["150", 90, 30]].map(([value, a, b], index) => `<div class="flex-1 flex flex-col h-full justify-end"><span>${value}</span><div class="flex items-end h-full gap-1"><div class="w-1/2 c-primary-bg" style="height: ${a}%"></div><div class="w-1/2 c-secondary-bg" style="height: ${b}%"></div></div><span>${months[index]}</span></div>`).join("")))).toEqual([])
        // Goal bars under tiles, with or without a change beside the figure, and in mixed units
        expect(scale(`<div data-generated-ui><section class="grid grid-cols-3 gap-4">${tile("Revenue", "$12,450", "", 64)}${tile("Refunds", "$3,200", "", 80)}${tile("Fees", "$860", "", 45)}</section></div>`)).toEqual([])
        expect(scale(`<div data-generated-ui><section class="grid grid-cols-3 gap-4">${tile("Revenue", "$12,450", "+12% vs last month", 64)}${tile("Orders", "1,280", "", 80)}${tile("Conversion", "3.2%", "", 45)}</section></div>`)).toEqual([])
        expect(scale(`<div data-generated-ui><ul class="flex gap-3">${["12", "30", "7"].map((value) => `<li class="flex items-center gap-2"><div class="h-10 w-10 rounded-full c-muted-bg"></div><span>${value}</span></li>`).join("")}</ul></div>`)).toEqual([])
    })

    it("passes the six real charts that print their values, and reads them: one bar moved is flagged", () => {
        for (const path of ["eval-2026-11-12/dense-dashboard-initial.html", "eval-2026-11-12/workflow-dashboard.html", "eval-2026-11-12b/workflow-dashboard.html", "eval-2026-12-04/workflow-dashboard.html", "eval-2026-12-04b/workflow-dashboard.html", "eval-2026-12-05/workflow-dashboard.html"]) expect(onRealPage(path)).toEqual([])
        // Run 5's bars as h-[N%] classes: its 142 drawn at 30%
        const [classes] = onRealPage("eval-2026-12-04/workflow-dashboard.html", fixture("eval-2026-12-04/workflow-dashboard.html").replace("h-[100%] c-primary-bg", "h-[30%] c-primary-bg"))
        expect(classes.message).toContain('"142" is drawn at height 30%')
        // Run 6's fixed heights (h-24 to h-44): its 84 drawn at h-12
        const [fixed] = onRealPage("eval-2026-12-04b/workflow-dashboard.html", fixture("eval-2026-12-04b/workflow-dashboard.html").replace("max-w-[48px] h-44", "max-w-[48px] h-12"))
        expect(fixed.message).toContain('"84" is drawn at height 48px')
    })
})

describe("proof that the page made up", () => {
    const landingPage = (band: string) => `<div data-generated-ui>${DASHBOARD_STYLE}<main class="c-bg c-fg"><section><h1>Plants for small flats</h1></section>${band}</main></div>`
    const proof = (html: string, suppliedText = "") => ofKind(validate(html, dashboard, { mode: "initial", pageKind: "landing", suppliedText }), "proof")
    const strip = '<section><div class="grid grid-cols-3"><div><p>10k+</p><p>Happy customers</p></div><div><p>98%</p><p>Satisfaction</p></div><div><p>4.9</p><p>Average rating</p></div></div></section>'

    it("warns about a stat strip whose figures the request never gave", () => {
        const [issue] = proof(landingPage(strip))
        expect(issue).toMatchObject({ severity: "warning", count: 3 })
        expect(issue.message).toMatch(/^The proof band has figures the request never gave: "10k\+", "98%", "4\.9"/)
        expect(issue.message).toContain('make the proof qualitative: a short "Customer quote" slot, a row of partner names, or three checklist claims with no numbers')
    })

    it("passes figures the brief or the wireframe gave, qualitative proof, prices, and pages that aren't landings", () => {
        expect(proof(landingPage(strip), "Over 10k+ customers, 98% satisfied, rated 4.9")).toEqual([])
        expect(proof(landingPage('<section><h2>Trusted by plant lovers</h2><ul><li>Delivered in recycled boxes</li><li>Free swaps</li><li>Care guide in every box</li></ul></section>'))).toEqual([])
        expect(proof(landingPage('<section><h2>Pricing</h2><div class="grid grid-cols-3"><div><p>$12</p><p>Starter</p></div><div><p>$24</p><p>Grower</p></div></div></section>'))).toEqual([])
        expect(proof(RUN4_LANDING_INITIAL)).toEqual([])
        expect(ofKind(validate(landingPage(strip), dashboard, { mode: "initial", pageKind: "dashboard" }), "proof")).toEqual([])
    })

    it("counts figure tiles with words after them, as run 5's band had: 14 varieties, 2-day dispatch, 30-day guarantee", () => {
        const band = '<section><h2>Why Veridian</h2><div class="grid grid-cols-3"><div><p>14 varieties</p><p>In stock now</p></div><div><p>2-day dispatch</p><p>From our greenhouse</p></div><div><p>30-day guarantee</p><p>On every plant</p></div></div></section>'
        const [issue] = proof(landingPage(band))
        expect(issue).toMatchObject({ severity: "warning", count: 3 })
        expect(issue.message).toMatch(/^The proof band has figures the request never gave: "14", "2", "30"/)
        expect(proof(landingPage(band), "14 varieties, dispatched in 2 days, a 30-day guarantee")).toEqual([])
    })

    it("warns about run 5's own band, on the real page (eval-2026-12-04/landing-initial.html), with the request it was made from", () => {
        const context = validationContextFor(evalRequestFor("eval-2026-12-04/landing-initial.html"))
        expect(context).toMatchObject({ mode: "initial", pageKind: "landing" })
        const runFiveProof = (suppliedText: string) => ofKind(validate(RUN5_LANDING_INITIAL, landing, { ...context, suppliedText }), "proof")
        const [issue, ...others] = runFiveProof(context.suppliedText ?? "")
        expect(others).toEqual([])
        expect(issue).toMatchObject({ severity: "warning", count: 3 })
        expect(issue.message).toMatch(/^The proof band has figures the request never gave: "14", "2", "30"/)
        // The same band passes once the request gives its numbers
        expect(runFiveProof(`${context.suppliedText}\n14 varieties, dispatched in 2 days, a 30-day guarantee`)).toEqual([])
    })

    it("judges pricing by the band's own words or its section's title, not a word elsewhere in the section", () => {
        const section = (heading: string, intro: string) => landingPage(`<section><h2>${heading}</h2><p>${intro}</p><div class="grid grid-cols-3"><div><p>10k+</p><p>Customers</p></div><div><p>98%</p><p>Satisfied</p></div></div></section>`)
        expect(proof(section("Why Veridian", "Flexible plans for every flat."))).toHaveLength(1)
        expect(proof(section("Pricing", "Pick one."))).toEqual([])
        expect(proof(landingPage('<section><div class="grid grid-cols-2"><div><p>$12</p><p>per month</p></div><div><p>$24</p><p>per month</p></div></div></section>'))).toEqual([])
    })

    it("counts numbers in a section titled as proof", () => {
        expect(proof(landingPage('<section><h2>Trusted by customers</h2><p>Over 2,000 orders shipped this year</p></section>'))).toEqual([expect.objectContaining({ count: 1 })])
    })
})

describe("run 4 of the live eval (0f81aac): variants on contract classes", () => {
    const declare = (html: string) => html.replace("</style>", "[data-generated-ui] { --c-primary: #4F6F52 }\n</style>")

    it("settings: its switches' peer-checked:c-primary-bg is an error, with what to use instead", () => {
        const [issue, ...others] = ofKind(validate(RUN4_SETTINGS_INITIAL, settings, { mode: "initial" }), "contract-variant")
        expect(others).toEqual([])
        expect(issue).toMatchObject({ severity: "error", count: 2, key: "contract-variant|peer-checked:c-primary-bg" })
        expect(issue.message).toBe('peer-checked:c-primary-bg (2 places) (in [data-node="tgl-1"], [data-node="tgl-2"]) does nothing: Tailwind doesn\'t know the .c-* classes, so its peer-checked: variant never applies. Use peer-checked:!bg-[var(--c-primary)] instead, the ! included, and declare its variable on [data-generated-ui].')
    })

    it("passes the fix that paints (! and the variable declared), and the landing that has none", () => {
        const fixed = declare(RUN4_SETTINGS_INITIAL.replaceAll("peer-checked:c-primary-bg", "peer-checked:!bg-[var(--c-primary)]"))
        expect(validate(fixed, settings, { mode: "initial" }).filter((issue) => issue.kind.startsWith("contract-"))).toEqual([])
        expect(ofKind(validate(RUN4_LANDING_INITIAL, landing, { mode: "initial" }), "contract-variant")).toEqual([])
    })

    it("errors on the fix without !, which loses to the track's own c-muted-bg", () => {
        const [issue] = ofKind(validate(declare(RUN4_SETTINGS_INITIAL.replaceAll("peer-checked:c-primary-bg", "peer-checked:bg-[var(--c-primary)]")), settings, { mode: "initial" }), "contract-variant")
        expect(issue.message).toBe('peer-checked:bg-[var(--c-primary)] (2 places) (in [data-node="tgl-1"], [data-node="tgl-2"]) never shows: the element\'s own c-muted-bg wins over it, since Tailwind\'s classes sit in a layer. Use peer-checked:!bg-[var(--c-primary)] instead, the ! included.')
    })

    it("errors on a class-only repair that never declares the variable, with the declaration to add", () => {
        const classOnly = RUN4_SETTINGS_INITIAL.replaceAll("peer-checked:c-primary-bg", "peer-checked:!bg-[var(--c-primary)]")
        const [issue] = ofKind(validate(classOnly, settings, { mode: "initial" }), "contract-variable")
        expect(issue).toMatchObject({ severity: "error", key: "contract-variable|--c-primary" })
        expect(issue.message).toBe("The page uses var(--c-primary) but its <style> never declares it, so it paints nothing. Add [data-generated-ui] { --c-primary: #4F6F52 } to the <style> block.")
    })

    it("names the class to use for each kind of contract class, and leaves a variant the page defines itself", () => {
        const message = (name: string) => ofKind(check(card(`<p class="${name}">A</p>`)), "contract-variant")[0]?.message ?? null
        expect(message("hover:c-secondary-fg")).toContain("Use hover:!text-[var(--c-secondary-foreground)] instead")
        expect(message("group-hover:c-bg")).toContain("Use group-hover:!bg-[var(--c-background)] instead")
        expect(message("focus:c-border")).toContain("Use focus:!border-[var(--c-border)] instead")
        expect(message("md:c-card-bg")).toContain("Use md:!bg-[var(--c-card)] instead")
        // Without a .c-* class of its own to lose to, the plain form is fine
        expect(message("hover:bg-[var(--c-primary)]")).toBeNull()
        expect(message("c-primary-bg hover:!bg-[var(--c-primary)]")).toBeNull()
        expect(ofKind(check(card('<style>.peer:checked ~ .peer-checked\\:c-primary-bg { background-color: #0F766E }</style><input type="checkbox" class="peer sr-only"><span class="peer-checked:c-primary-bg">A</span>')), "contract-variant")).toEqual([])
    })
})

describe("settings sections", () => {
    it("warns about run 4's settings: four controls in one card, no section titles", () => {
        const [issue] = ofKind(validate(RUN4_SETTINGS_INITIAL, settings, { mode: "initial", pageKind: "settings" }), "sections")
        expect(issue).toMatchObject({ severity: "warning", count: 4 })
        expect(issue.message).toBe('4 settings controls in one card ([data-node="form01"]) with fewer than 2 section titles. Split them into titled section cards (such as Profile and Notifications), each with an h2 or h3 and a one-line description.')
    })

    it("passes run 4's workflow settings, with its titled sections, and only checks settings pages", () => {
        expect(ofKind(validate(RUN4_WORKFLOW_SETTINGS, settings, { mode: "workflow", pageKind: "settings" }), "sections")).toEqual([])
        expect(ofKind(validate(RUN4_SETTINGS_INITIAL, settings, { mode: "initial", pageKind: "dashboard" }), "sections")).toEqual([])
    })

    it("counts inputs, selects, text areas and switches, not buttons, and wants two titles", () => {
        const page = (titles: string, controls: string) => card(`<form>${titles}${controls}<button>Save</button></form>`)
        const four = '<input id="a"><select id="b"></select><textarea id="c"></textarea><span role="switch" aria-checked="true"></span>'
        const sections = (html: string) => ofKind(check(html, { mode: "initial", pageKind: "settings" }), "sections")
        expect(sections(page("<h2>Profile</h2>", four))).toHaveLength(1)
        expect(sections(page("<h2>Profile</h2><h3>Notifications</h3>", four))).toEqual([])
        expect(sections(page("", '<input id="a"><input id="b"><input type="hidden"><input type="submit"><button>Go</button>'))).toEqual([])
    })
})
