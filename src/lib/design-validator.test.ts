import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { EVAL_FIXTURES } from "../../scripts/eval-fixtures"
import { BANNED_COPY_WORDS } from "../prompts/design"
import { buildDesignContract } from "./design-contract"
import { BANNED_PATTERNS, errorCount, touchedBy, issueSummary, MAX_BAR_DRIFT, needsRepair, REPAIR_LIST_LIMIT, repairablePlaces, repairIsBetter, repairProblems, validate, type Issue, type ValidationContext } from "./design-validator"
import { keepsContent, validationContextFor } from "./design-generation"
import { buildImageManifest } from "./image-manifest"
import { DASHBOARD_INITIAL, DASHBOARD_REFINE, DASHBOARD_REPAIRED, LANDING_INITIAL, LANDING_REFINE, RUN2_DASHBOARD_INITIAL, RUN2_DASHBOARD_REFINE, RUN2_LANDING_INITIAL, RUN2_SETTINGS_INITIAL, RUN3_DASHBOARD_INITIAL, RUN3_LANDING_INITIAL, RUN3_SETTINGS_INITIAL, RUN3_WORKFLOW_SETTINGS, RUN4_LANDING_INITIAL, RUN4_SETTINGS_INITIAL, RUN4_WORKFLOW_SETTINGS, RUN5_LANDING_INITIAL, SETTINGS_INITIAL, evalRequestFor } from "./design-validator.fixtures"

const [landingFixture, dashboardFixture, settingsFixture] = EVAL_FIXTURES
const [landing, dashboard, settings] = EVAL_FIXTURES.map((fixture) => buildDesignContract(fixture.guide))

const ofKind = (issues: Issue[], kind: Issue["kind"]) => issues.filter((issue) => issue.kind === kind)
const errors = (issues: Issue[]) => issues.filter((issue) => issue.severity === "error")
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
    const tracks = (html: string) => ofKind(validate(html, settings, { mode: "initial" }), "switch-track")
    const declared = RUN4_SETTINGS_INITIAL.replace("</style>", `[data-generated-ui] { --c-primary: #4F6F52; --c-border: #DAD9D7; --c-muted-foreground: ${settings.colors.mutedForeground} }\n</style>`)

    it("warns when run 4's off track barely shows on its card, with the first contract color that would show, in place of its fill", () => {
        const [issue] = tracks(RUN4_SETTINGS_INITIAL)
        // A warning, but one the repair is sent for
        expect(issue).toMatchObject({ severity: "warning", repairable: true, count: 2 })
        expect(issue.message).toMatch(/^2 switch tracks \(in \[data-node="tgl-1"\], \[data-node="tgl-2"\]\) 1\.12:1 against the card when off \(#EEEDEA on #FBFAF7\), under 1\.4:1, so the switch barely shows\. Draw the off track in bg-\[var\(--c-muted-foreground\)\] \(#[0-9A-F]{6}, \d+\.\d\d:1, with --c-muted-foreground declared on \[data-generated-ui\]\) in place of its c-muted-bg, which would win over it\.$/)
        // The contract's border color is too faint on this card as well (1.34:1), so no border is offered
        expect(issue.message).not.toContain("border")
    })

    it("offers a 1px border too when the contract's border color shows on the card", () => {
        const darkBorder = { ...settings, colors: { ...settings.colors, border: "#9A9893" } }
        const [issue] = ofKind(validate(RUN4_SETTINGS_INITIAL, darkBorder, { mode: "initial" }), "switch-track")
        expect(issue.message).toMatch(/in place of its c-muted-bg, which would win over it, or keep its fill and give it a 1px border: border c-border \(#9A9893, \d+\.\d\d:1\)\.$/)
    })

    it("passes a track whose fill or border shows on the card, and not one whose border is as faint as its fill", () => {
        // Its tracks already carry c-border, but that color is 1.34:1 on this card: a width alone doesn't do
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 c-muted-bg border'))).toHaveLength(1)
        // A border in a color that shows does, here an important one over the c-border it keeps
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 c-muted-bg border !border-[var(--c-muted-foreground)]'))).toEqual([])
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 bg-[var(--c-muted-foreground)]'))).toEqual([])
        // The contract's border color alone is too faint on this card (1.34:1)
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 bg-[var(--c-border)]'))).toHaveLength(1)
        // A border the element's own .c-* fill can't beat: c-border wins over a layered border color
        expect(tracks(declared.replaceAll('class="w-11 h-6 c-muted-bg', 'class="w-11 h-6 c-muted-bg border border-[var(--c-muted-foreground)]'))).toHaveLength(1)
    })

    it("leaves a switch that's on alone", () => {
        expect(tracks(`<div data-generated-ui><style>.c-card-bg { background-color: #FBFAF7 } .c-muted-bg { background-color: #EEEDEA }</style><div class="c-card-bg"><button role="switch" aria-checked="true" class="c-muted-bg w-10 h-6"></button></div></div>`)).toEqual([])
    })
})

describe("colors off the palette", () => {
    it("name the contract variable to use: --c-border for a leftover gray line", () => {
        // A workflow page, on the landing page's contract
        const [issue] = ofKind(validate(RUN4_WORKFLOW_SETTINGS, landing, { mode: "workflow" }), "color")
        // The knob's border: no .c-* class reaches a pseudo-element, so the swap keeps the after:
        expect(issue).toMatchObject({ severity: "warning", repairable: true, count: 2 })
        expect(issue.message).toBe("Color #D1D5DC isn't in the design contract: after:border-gray-300 ×2. Use the contract's colors instead: here --c-border (after:border-[var(--c-border)] in place of after:border-gray-300), declared on [data-generated-ui].")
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
        expect(lines.map((line) => /here --c-border \((.+)\), declared/.exec(line.message)?.[1]).sort()).toEqual([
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

    it("counts every money figure on a landing page, a table's included, but leaves a proof band's to the proof check", () => {
        const [table] = prices(page('<table><tr><td>Delivery</td><td>€9.50</td></tr></table><p>45 USD per crate</p>'), { mode: "initial", pageKind: "landing" })
        expect(table.message).toContain('"€9.50", "45 USD"')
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
        expect(one.message).toBe('1 chart bar (in #orders) out of step with its printed value: "120" is drawn at height 40%, where the other bars put it at 87%. Size every bar as its value ÷ the largest value × 100% of a row with a set height (120 of 130 is height: 92%), so the bars compare as the numbers do.')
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
