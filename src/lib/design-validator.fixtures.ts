import { readdirSync, readFileSync } from "node:fs"
import { EVAL_FIXTURES } from "../../scripts/eval-fixtures"
import { buildDesignContract } from "./design-contract"
import { validationContextFor } from "./design-generation"
import { WORKFLOW_PAGE_TYPES, type DesignRequest } from "./design-request"
import { validate, type Issue } from "./design-validator"
import { buildImageManifest, designHtmlForPrompt } from "./image-manifest"
import { outlineImageSlots, truncateOutline } from "./wireframe-outline"

// The designs the live eval on ed09207 wrote on 2026-11-09, as they came back from gemini-2.5-flash
// for the eval's fixtures (scripts/eval-fixtures.ts), images resolved. They're the validator's test
// pages: what's known to be wrong with each is checked in design-validator.test.ts.
const real = (name: string) => readFileSync(new URL(`./__fixtures__/eval-2026-11-09/${name}.html`, import.meta.url), "utf8")

// White-on-white status text (3 places), five made-up customers, a chart placeholder, a search icon in SVG
export const DASHBOARD_INITIAL = real("dense-dashboard-initial")
// "Make the table rows more compact and add a status column": a Delivery Status column beside Status
export const DASHBOARD_REFINE = real("dense-dashboard-refine")
// Banned words: explore, unique and perfect in its sentences, discover and explore in its links
export const LANDING_INITIAL = real("landing-initial")
// "Give the hero section a soft sage green background…": #E0EAE3, a color the request asked for
export const LANDING_REFINE = real("landing-refine")
// Nothing the check calls an error
export const SETTINGS_INITIAL = real("settings-form-initial")

// Applies each change to a page, and fails loudly if what it changes isn't there any more
const edited = (html: string, changes: [from: string | RegExp, to: string][]) =>
    changes.reduce((page, [from, to]) => {
        const next = typeof from === "string" ? page.split(from).join(to) : page.replace(from, to)
        if (next === page) throw new Error(`The fixture no longer has ${String(from)}`)
        return next
    }, html)

const bar = (day: string, height: number) =>
    `<div class="flex-1 flex flex-col items-center gap-1 h-full justify-end"><div class="chart-bar w-full rounded-t c-primary-bg" style="height: ${height}%"></div><span class="t-small c-muted-fg">${day}</span></div>`

// The real dashboard as a good repair would leave it: the status text on its own pairs, the customers
// by role, the chart drawn from divs and the search icon as a symbol. Every id and data-node stays.
export const DASHBOARD_REPAIRED = edited(DASHBOARD_INITIAL, [
    ['<td class="px-3 py-2 t-body c-primary-fg">Processing</td>', '<td class="px-3 py-2 t-body"><span class="rounded-full px-2 py-0.5 t-small c-primary-bg c-primary-fg">Processing</span></td>'],
    ['<td class="px-3 py-2 t-body c-destructive-fg">Cancelled</td>', '<td class="px-3 py-2 t-body"><span class="rounded-full px-2 py-0.5 t-small c-destructive-bg c-destructive-fg">Cancelled</span></td>'],
    ["Alice Smith", "Retail customer"],
    ["Bob Johnson", "Wholesale account"],
    ["Charlie Brown", "Retail customer"],
    ["Diana Prince", "Café account"],
    ["Eve Adams", "Retail customer"],
    ['<p class="t-body c-muted-fg">Placeholder for a detailed sales chart.</p>', `<div class="flex items-end gap-3 h-48 w-full">${bar("Mon", 45)}${bar("Tue", 62)}${bar("Wed", 54)}${bar("Thu", 80)}${bar("Fri", 100)}</div>`],
    [/<svg[\s\S]*?<\/svg>/, '<span aria-hidden="true">⌕</span>'],
    // Variants on contract classes do nothing; the contract's variables work, marked important and declared
    ["hover:c-secondary-bg hover:c-secondary-fg", "hover:!bg-[var(--c-secondary)] hover:!text-[var(--c-secondary-foreground)]"],
    ["</style>", "    [data-generated-ui] { --c-secondary: #E2E8F0; --c-secondary-foreground: #0F172A }\n  </style>"],
])

// Run 2 of the live eval, on 027f276 (2026-11-09), as it came back: the kept designs, and as .first the
// ones the check repaired
const run2 = (name: string) => readFileSync(new URL(`./__fixtures__/eval-2026-11-09b/${name}.html`, import.meta.url), "utf8")

// The chart's bars at 66%, 80%… of columns with no set height, so 0px tall; customers as "Customer 1…5"
export const RUN2_DASHBOARD_INITIAL = run2("dense-dashboard-initial")
export const RUN2_DASHBOARD_REFINE = run2("dense-dashboard-refine")
export const RUN2_LANDING_INITIAL = run2("landing-initial")
export const RUN2_LANDING_REFINE = run2("landing-refine")
// value="Your Name" and your.email@example.com, left after its repair
export const RUN2_SETTINGS_INITIAL = run2("settings-form-initial")
export const RUN2_SETTINGS_REFINE = run2("settings-form-refine")

// Run 3 of the live eval, on 32c5390 (2026-11-12), as it came back
const run3 = (name: string) => readFileSync(new URL(`./__fixtures__/eval-2026-11-12/${name}.html`, import.meta.url), "utf8")

// Its 9 wireframe ids written as id= rather than data-node
export const RUN3_LANDING_INITIAL = run3("landing-initial")
// All 20 data-nodes kept
export const RUN3_DASHBOARD_INITIAL = run3("dense-dashboard-initial")
// All 15 data-nodes kept; its toggles are browser checkboxes with size and border classes only
export const RUN3_SETTINGS_INITIAL = run3("settings-form-initial")
export const RUN3_WORKFLOW_SETTINGS = run3("workflow-settings")

// Run 4 of the live eval, on 0f81aac (2026-11-12), as it came back
const run4 = (name: string) => readFileSync(new URL(`./__fixtures__/eval-2026-11-12b/${name}.html`, import.meta.url), "utf8")

// Its switches turn on with peer-checked:c-primary-bg, which Tailwind never compiles; four controls in
// one card with no section titles
export const RUN4_SETTINGS_INITIAL = run4("settings-form-initial")
// Five titled sections
export const RUN4_WORKFLOW_SETTINGS = run4("workflow-settings")
// 9/9 data-node
export const RUN4_LANDING_INITIAL = run4("landing-initial")

// Run 5 of the live eval (2026-12-04, after P4e merged), as it came back
const run5 = (name: string) => readFileSync(new URL(`./__fixtures__/eval-2026-12-04/${name}.html`, import.meta.url), "utf8")

// A proof band of figures the request never gave (14 varieties, 2-day dispatch, 30-day guarantee), and
// two prices it never gave either: $28 and $54
export const RUN5_LANDING_INITIAL = run5("landing-initial")
// Its two switches' off tracks, #E7E5E0 on the #FBFAF7 card: 1.21:1
export const RUN5_SETTINGS_INITIAL = run5("settings-form-initial")
// after:border-gray-300 on its three switches, and their off tracks at 1.02:1 against the card
export const RUN5_WORKFLOW_SETTINGS = run5("workflow-settings")
// Two browser checkboxes with neither an accent color nor appearance-none
export const RUN5_WORKFLOW_PROFILE = run5("workflow-profile")

// Run 6 of the live eval (2026-12-04, after P4f merged), as it came back
const run6 = (name: string) => readFileSync(new URL(`./__fixtures__/eval-2026-12-04b/${name}.html`, import.meta.url), "utf8")

// Its two switches' off tracks at 1.35:1 against the card
export const RUN6_SETTINGS_INITIAL = run6("settings-form-initial")
// Three switches' off tracks at 1.02:1 against the card
export const RUN6_WORKFLOW_SETTINGS = run6("workflow-settings")

// Run 6b, eval 6 run again (2026-12-05), as it came back, and as .first the settings form before its repair
const run6b = (name: string) => readFileSync(new URL(`./__fixtures__/eval-2026-12-05/${name}.html`, import.meta.url), "utf8")

// after:border-gray-300 on its two switches, their off tracks at 1.12:1, and four controls in one card
export const RUN6B_SETTINGS_INITIAL = run6b("settings-form-initial")
// The same form before its repair: hover:bg-[var(--c-border)] without the !, which the repair added
export const RUN6B_SETTINGS_INITIAL_FIRST = run6b("settings-form-initial.first")
// Set in Inter with #0F766E as its primary, both from its style guide
export const RUN6B_DASHBOARD_INITIAL = run6b("dense-dashboard-initial")

// --- The sweep: every page the live evals kept, with the eval's request, by today's rules ------------------

// Every run kept here, oldest first, by its directory under __fixtures__
export const EVAL_RUN_DIRECTORIES = [
    "eval-2026-11-09", // run 1
    "eval-2026-11-09b", // run 2
    "eval-2026-11-12", // run 3
    "eval-2026-11-12b", // run 4
    "eval-2026-12-04", // run 5
    "eval-2026-12-04b", // run 6
    "eval-2026-12-05", // run 6b
]

const FIXTURES = new URL("./__fixtures__/", import.meta.url)

const fixturePage = (path: string) => readFileSync(new URL(path, FIXTURES), "utf8")

// The files in a folder, sorted, without its dotfiles (a Finder .DS_Store, a ._ copy)
export const visibleFiles = (folder: URL) => readdirSync(folder).filter((file) => !file.startsWith(".")).sort()

// The run folders under a fixtures folder: subfolders holding at least one file that isn't a dotfile, so
// one left with nothing but a Finder .DS_Store doesn't count
export const runFolders = (root: URL = FIXTURES) =>
    readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && visibleFiles(new URL(`${entry.name}/`, root)).length > 0)
        .map((entry) => entry.name)
        .sort()

// Every page the runs kept, as directory/file, the .first ones (a design before its repair) included
export const evalPagePaths = () =>
    EVAL_RUN_DIRECTORIES.flatMap((directory) =>
        visibleFiles(new URL(`${directory}/`, FIXTURES))
            .filter((file) => file.endsWith(".html"))
            .map((file) => `${directory}/${file}`),
    )

// An eval fixture as scripts/eval-generation.ts prepares it, by the name its pages are saved under
const prepared = (name: string) => {
    const fixture = EVAL_FIXTURES.find((item) => item.name.replace(/\s+/g, "-") === name)
    if (!fixture) throw new Error(`No eval fixture is saved as ${name}`)
    const contract = buildDesignContract(fixture.guide)
    const outline = truncateOutline(fixture.outline)
    return { fixture, contract, outline, manifest: buildImageManifest(fixture.images, outlineImageSlots(outline)) }
}

// The request the eval made for a kept page, built as scripts/eval-generation.ts builds it: a workflow
// page from its run's landing page, a refine from the page it changed
export const evalRequestFor = (path: string): Exclude<DesignRequest, { mode: "repair" }> => {
    const [directory, file] = path.split("/")
    const page = file.replace(/(\.first)?\.html$/, "")
    const read = (name: string) => fixturePage(`${directory}/${name}.html`)
    const workflow = /^workflow-([a-z]+)$/.exec(page)
    if (workflow) {
        const main = prepared("landing")
        const pageType = WORKFLOW_PAGE_TYPES.find((type) => type.split(":")[0].toLowerCase() === workflow[1])
        if (!pageType) throw new Error(`No workflow page type is called ${workflow[1]}`)
        return { mode: "workflow", contract: main.contract, manifest: main.manifest, pageType, mainHtml: designHtmlForPrompt(read("landing-initial"), main.manifest), imagesAttached: false }
    }
    const round = /^(.+)-(initial|refine)$/.exec(page)
    if (!round) throw new Error(`${path} isn't a page the eval writes`)
    const item = prepared(round[1])
    if (round[2] === "initial") return { mode: "initial", contract: item.contract, manifest: item.manifest, outline: item.outline, hasWireframe: false, imagesAttached: false }
    return {
        mode: "refine", contract: item.contract, manifest: item.manifest, message: item.fixture.refine,
        currentHtml: designHtmlForPrompt(read(`${round[1]}-initial`), item.manifest), outline: item.outline, hasWireframe: false, imagesAttached: false,
    }
}

// What the validator finds on a kept page, with the request it was made from
export const evalPageIssues = (path: string) => {
    const request = evalRequestFor(path)
    return validate(fixturePage(path), request.contract, validationContextFor(request))
}

// A page's issues in one line: how many of each severity, and their kinds in the order the check gives them
export const issueTally = (issues: Issue[]) =>
    (["error", "warning"] as const)
        .map((severity) => {
            const kinds = issues.filter((issue) => issue.severity === severity).map((issue) => issue.kind)
            return `${kinds.length} ${severity}${kinds.length === 1 ? "" : "s"}${kinds.length ? ` (${kinds.join(", ")})` : ""}`
        })
        .join(", ")

// Every kept page's tally, by directory/file
export const evalSweep = () => Object.fromEntries(evalPagePaths().map((path) => [path, issueTally(evalPageIssues(path))]))
