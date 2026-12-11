import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, expect, it } from "vitest"
import type { DesignContract } from "./design-contract"
import { validationContextFor } from "./design-generation"
import { EVAL_RUN_DIRECTORIES, evalRequestFor, evalSweep, runFolders, visibleFiles } from "./design-validator.fixtures"
import { errorCount, needsRepair, repairIsBetter, validate, type Issue } from "./design-validator"

// What the validator finds today on every page the live evals kept, each checked against the request
// it was made from, as the eval checked it (evalRequestFor in design-validator.fixtures.ts). A change
// that moves a count shows here page by page: update the table in the same change, and say why.
const EXPECTED: Record<string, string> = {
    // Run 1
    "eval-2026-11-09/dense-dashboard-initial.html": "6 errors (contrast, name, placeholder, inline-svg, contract-variant, contract-variant), 0 warnings",
    "eval-2026-11-09/dense-dashboard-refine.html": "3 errors (contrast, name, duplicate-column), 4 warnings (placeholder, inline-svg, contract-variant, contract-variant)",
    "eval-2026-11-09/landing-initial.html": "3 errors (copy, copy, copy), 1 warning (copy)",
    "eval-2026-11-09/landing-refine.html": "1 error (copy), 4 warnings (color, copy, copy, copy)",
    "eval-2026-11-09/settings-form-initial.html": "0 errors, 1 warning (sections)",

    // Run 2
    "eval-2026-11-09b/dense-dashboard-initial.first.html": "3 errors (name, collapsed-height, contract-variant), 0 warnings",
    "eval-2026-11-09b/dense-dashboard-initial.html": "2 errors (collapsed-height, contract-variant), 1 warning (placeholder)",
    "eval-2026-11-09b/dense-dashboard-refine.html": "0 errors, 3 warnings (placeholder, collapsed-height, contract-variant)",
    "eval-2026-11-09b/landing-initial.first.html": "2 errors (copy, copy), 0 warnings",
    "eval-2026-11-09b/landing-initial.html": "1 error (copy), 0 warnings",
    "eval-2026-11-09b/landing-refine.html": "0 errors, 2 warnings (color, copy)",
    "eval-2026-11-09b/settings-form-initial.first.html": "5 errors (color, name, placeholder, placeholder, control), 1 warning (sections)",
    "eval-2026-11-09b/settings-form-initial.html": "3 errors (placeholder, placeholder, control), 1 warning (sections)",
    "eval-2026-11-09b/settings-form-refine.html": "3 errors (placeholder, placeholder, control), 0 warnings",

    // Run 3
    "eval-2026-11-12/dense-dashboard-initial.html": "1 error (contract-variant), 0 warnings",
    "eval-2026-11-12/landing-initial.html": "1 error (data-node), 1 warning (price)",
    "eval-2026-11-12/landing-refine.html": "0 errors, 1 warning (color)",
    "eval-2026-11-12/settings-form-initial.html": "1 error (control), 1 warning (sections)",
    "eval-2026-11-12/settings-form-refine.html": "1 error (control), 0 warnings",
    "eval-2026-11-12/workflow-dashboard.html": "0 errors, 0 warnings",
    "eval-2026-11-12/workflow-profile.html": "0 errors, 0 warnings",
    "eval-2026-11-12/workflow-settings.first.html": "2 errors (name, control), 0 warnings",
    "eval-2026-11-12/workflow-settings.html": "1 error (control), 0 warnings",

    // Run 4
    "eval-2026-11-12b/landing-initial.html": "0 errors, 1 warning (price)",
    "eval-2026-11-12b/landing-refine.html": "0 errors, 1 warning (color)",
    "eval-2026-11-12b/settings-form-initial.first.html": "2 errors (color, contract-variant), 1 warning (sections)",
    "eval-2026-11-12b/settings-form-initial.html": "1 error (contract-variant), 2 warnings (switch-track, sections)",
    "eval-2026-11-12b/settings-form-refine.html": "1 error (contract-variant), 1 warning (switch-track)",
    "eval-2026-11-12b/workflow-dashboard.html": "0 errors, 0 warnings",
    "eval-2026-11-12b/workflow-profile.html": "0 errors, 0 warnings",
    "eval-2026-11-12b/workflow-settings.html": "0 errors, 1 warning (color)",

    // Run 5
    "eval-2026-12-04/landing-initial.html": "0 errors, 2 warnings (proof, price)",
    "eval-2026-12-04/landing-refine.html": "0 errors, 1 warning (color)",
    "eval-2026-12-04/settings-form-initial.html": "0 errors, 1 warning (switch-track)",
    "eval-2026-12-04/settings-form-refine.html": "0 errors, 1 warning (switch-track)",
    "eval-2026-12-04/workflow-dashboard.html": "0 errors, 0 warnings",
    "eval-2026-12-04/workflow-profile.html": "1 error (control), 0 warnings",
    "eval-2026-12-04/workflow-settings.html": "0 errors, 3 warnings (color, switch-track, price)",

    // Run 6
    "eval-2026-12-04b/landing-initial.html": "0 errors, 1 warning (price)",
    "eval-2026-12-04b/settings-form-initial.html": "0 errors, 1 warning (switch-track)",
    "eval-2026-12-04b/workflow-dashboard.html": "0 errors, 0 warnings",
    "eval-2026-12-04b/workflow-settings.html": "0 errors, 1 warning (switch-track)",

    // Run 6b
    "eval-2026-12-05/dense-dashboard-initial.html": "0 errors, 0 warnings",
    "eval-2026-12-05/landing-initial.html": "0 errors, 1 warning (price)",
    "eval-2026-12-05/settings-form-initial.first.html": "1 error (contract-variant), 3 warnings (color, switch-track, sections)",
    "eval-2026-12-05/settings-form-initial.html": "0 errors, 3 warnings (color, switch-track, sections)",
    "eval-2026-12-05/workflow-dashboard.html": "0 errors, 0 warnings",
}

describe("the validator over every page the live evals kept", () => {
    it("knows every run's directory", () => {
        expect(runFolders()).toEqual([...EVAL_RUN_DIRECTORIES].sort())
    })

    it("leaves dotfiles out: a folder holding only a .DS_Store, and a .DS_Store or ._ file beside the pages", () => {
        const root = mkdtempSync(path.join(tmpdir(), "linea-sweep-"))
        try {
            const write = (file: string) => {
                mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
                writeFileSync(path.join(root, file), "")
            }
            for (const file of [".DS_Store", "eval-run/landing-initial.html", "eval-run/.DS_Store", "eval-run/._landing-initial.html", "eval-left-behind/.DS_Store", ".hidden-run/landing-initial.html"]) write(file)
            const url = pathToFileURL(`${root}/`)
            expect(runFolders(url)).toEqual(["eval-run"])
            expect(visibleFiles(new URL("eval-run/", url))).toEqual(["landing-initial.html"])
        } finally {
            rmSync(root, { recursive: true, force: true })
        }
    })

    it("finds on each page what the table says", () => {
        expect(evalSweep()).toEqual(EXPECTED)
    })
})

// What the repair is asked to do for the warnings it's sent for, done by hand from their messages: each
// swap a gray hairline's message names, and the off tracks' fill replaced with the fill their message
// names (with its outline, when it names one). A contract variable the page then uses but never declared
// gets its declaration.
const applySuggestedFixes = (html: string, issues: Issue[], contract: DesignContract) => {
    let page = html
    const swap = (from: string, to: string, onlyTracks: boolean) => {
        page = page.replace(/class="([^"]*)"/g, (whole, list: string) => {
            const classes = list.split(/\s+/)
            if (!classes.includes(from) || (onlyTracks && !classes.some((name) => /(^|:)peer-checked:!?(bg-|c-)/.test(name)))) return whole
            return `class="${classes.flatMap((name) => (name === from ? to.split(" ") : [name])).filter(Boolean).join(" ")}"`
        })
    }
    for (const issue of issues.filter((found) => found.repairable)) {
        // Each swap in the list the message gives in parentheses: "(c-border in place of border-gray-200, …)"
        if (issue.kind === "color") for (const [, to, from] of issue.message.matchAll(/(?<=[(\s])([^\s(]\S*) in place of (\S+?)[,)]/g)) swap(from, to, false)
        if (issue.kind === "switch-track") {
            // Its fills, one or several ("in place of its bg-white and c-secondary-bg, all of them"): the new
            // color takes the first's place, and the others go
            const [, fill, list] = /Draw the off track in (\S+) \([^)]*\) in place of its (.+?)(?:, which|, all of them|, with a 1px outline|, declared|, and add|\.)/.exec(issue.message)!
            const outline = /, with a 1px outline: (.+?) \(/.exec(issue.message)?.[1]
            const [first, ...rest] = list.split(/, | and /)
            swap(first, outline ? `${fill} ${outline}` : fill, true)
            for (const fill of rest) swap(fill, "", true)
        }
    }
    const camel = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()) as keyof DesignContract["colors"]
    const missing = [...new Set([...page.matchAll(/var\(--c-([a-z-]+)\)/g)].map((match) => match[1]))].filter((name) => !page.includes(`--c-${name}:`))
    if (missing.length) page = page.replace("</style>", `[data-generated-ui] { ${missing.map((name) => `--c-${name}: ${contract.colors[camel(name)]}`).join("; ")} }\n</style>`)
    return page
}

describe("the warnings the repair is sent for, on the settings pages of runs 5, 6 and 6b", () => {
    const SETTINGS_PAGES = [
        "eval-2026-12-04/settings-form-initial.html",
        "eval-2026-12-04/settings-form-refine.html",
        "eval-2026-12-04/workflow-settings.html",
        "eval-2026-12-04b/settings-form-initial.html",
        "eval-2026-12-04b/workflow-settings.html",
        "eval-2026-12-05/settings-form-initial.html",
    ]
    const GRAY_LINE = /(?:^|[\s":!])(?:[a-z-]+:)*!?(?:border(?:-[xytrblse])?|divide)-(?:gray|slate|zinc|neutral|stone)-\d/

    it.each(SETTINGS_PAGES)("%s: send it to the repair, and done as their messages say, leave no off track under 1.4:1 and no gray hairline", (page) => {
        const html = readFileSync(new URL(`./__fixtures__/${page}`, import.meta.url), "utf8")
        const request = evalRequestFor(page)
        const context = validationContextFor(request)
        const before = validate(html, request.contract, context)
        expect(errorCount(before)).toBe(0)
        expect(needsRepair(before)).toBe(true)
        // Each page's tracks are faint, and the color named for them clears 1.4:1 on its card and stands
        // 2:1 from the color the track turns on to
        const [track] = before.filter((issue) => issue.kind === "switch-track")
        expect(track.repairable).toBe(true)
        const [, onCard, fromOn] = /Draw the off track in \S+ \(#[0-9A-F]{6}, ([\d.]+):1 on the card, ([\d.]+):1 from the on color/.exec(track.message)!
        expect(Number(onCard)).toBeGreaterThanOrEqual(1.4)
        expect(Number(fromOn)).toBeGreaterThanOrEqual(2)

        const fixed = applySuggestedFixes(html, before, request.contract)
        const after = validate(fixed, request.contract, context)
        expect(after.filter((issue) => issue.kind === "switch-track")).toEqual([])
        expect(after.filter((issue) => issue.repairable)).toEqual([])
        expect([...fixed.matchAll(/class="([^"]*)"/g)].some(([, list]) => GRAY_LINE.test(list))).toBe(false)
        // And it's a repair the check keeps: nothing it brings in is an error
        expect(errorCount(after)).toBe(0)
        expect(repairIsBetter(before, after)).toBe(true)
    })

    it("writes each swap the way the message names it, the first in its list included", () => {
        const page = '<div data-generated-ui><style>.c-border { border-color: var(--c-border) }</style><div class="relative after:absolute after:border after:border-gray-300"><div class="border-b border-gray-200 md:border-b-0 md:border-r md:border-gray-200">A</div></div></div>'
        const contract = evalRequestFor("eval-2026-12-04/settings-form-initial.html").contract
        const fixed = applySuggestedFixes(page, validate(page, contract, { mode: "initial" }), contract)
        expect(fixed).toContain('class="relative after:absolute after:border after:border-[var(--c-border)]"')
        expect(fixed).toContain('class="border-b border-[var(--c-border)] md:border-b-0 md:border-r md:border-[var(--c-border)]"')
        expect([...fixed.matchAll(/class="([^"]*)"/g)].flatMap(([, list]) => list.split(" ")).filter((name) => name.startsWith("("))).toEqual([])
    })

    it("knows a gray hairline when it sees one, the way the swaps above are checked", () => {
        expect(["after:border-gray-300", "border-b border-zinc-200", "md:divide-slate-100", "!border-t-stone-200"].every((list) => GRAY_LINE.test(list))).toBe(true)
        expect(["c-border", "after:border-[var(--c-border)]", "border-2 divide-y bg-gray-100", "text-gray-500"].some((list) => GRAY_LINE.test(list))).toBe(false)
    })
})
