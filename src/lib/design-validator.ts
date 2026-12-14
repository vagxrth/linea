import { BANNED_COPY_WORDS } from "../prompts/design"
import { COLOR_ROLES, CONTRAST_PAIRS, LARGE_TEXT_CONTRAST, NORMAL_TEXT_CONTRAST, contrastRatio, luminance, type ColorRole, type DesignContract } from "./design-contract"
import { colorsIn, over, parseColor, rgbToOklch, tailwindColor, toHex, type Rgba } from "./design-colors"
import { compareClassNames, computeStyles, drawnColors, matchesSelector, parseDeclarations, parseSelector, parseStylesheet, resolveVariables, splitOutside, styleWithClasses, utility, type ComputedStyle, type Declaration, type StyleRule } from "./design-styles"
import { clipText, describeElement, elementChildren, elementsOf, isWithin, nearestLandmark, ownText, parseHtml, textContent, ROOT, type HtmlElement, type HtmlNode } from "./html-tree"

// Checks a finished design for what a reader would call broken, without judging taste: text that
// can't be read, colors from outside the design contract, copy the copy policy rules out, made-up
// people, figures and prices, placeholder text, a table column twice, images that collapse when they
// don't load, chart bars that don't match their numbers, and inline SVG, which the design's frame
// removes. Pure: the same HTML, contract and context always give the same issues. An error is worth
// one repair call (src/lib/design-generation.ts), and so is a warning marked repairable (a switch that
// barely shows, a gray hairline); any other warning is only reported.

export type IssueKind = "contrast" | "color" | "copy" | "name" | "placeholder" | "duplicate-column" | "image-size" | "collapsed-height" | "inline-svg" | "data-node" | "control" | "contract-variant" | "contract-variable" | "sections" | "proof" | "switch-track" | "price" | "chart-scale"

export type Issue = {
    kind: IssueKind
    severity: "error" | "warning"
    // What's wrong, where, and what fixes it, in one line: the repair request lists these as they are
    message: string
    // The same problem in another version of the page has the same key
    key: string
    // How many places it's in
    count: number
    // Words for the parts of the page it's in (its section's heading, ids and data-nodes, and what kind
    // of element it is), for telling whether a refine's request touches it
    regions?: string[]
    // A warning the repair is sent for all the same: it doesn't fail the design, but its message names a
    // fix the repair can make in place
    repairable?: boolean
}

export type ValidationContext = {
    mode?: "initial" | "refine" | "workflow"
    // Words the user supplied (the wireframe's copy, their request): the copy rules don't overrule them
    suppliedText?: string
    // Figures in the wireframe's component names ("Price $28" on a card): numbers the request gave, for
    // the proof and price checks, but not copy, so the copy, name and placeholder checks don't read them
    suppliedFigures?: string
    // The page this one was made from: a refine's current page, a workflow page's main page. A problem
    // it already had is a warning here, not an error, since a change shouldn't fix what nobody asked about.
    previousHtml?: string
    // A refine that asks for a color, which may be one the contract doesn't have
    colorRequested?: boolean
    // The frame's width in px, for media queries and sm:/md: classes
    width?: number
    // A refine's request: a problem the page already had stays an error when the request touches its part
    request?: string
    // An initial design's wireframe node ids, which its elements carry as data-node
    outlineNodes?: string[]
    // The kind of page the request builds (src/lib/design-request.ts pageKindFor), when it has one
    pageKind?: "landing" | "dashboard" | "settings" | "profile" | "generic"
}

export const DEFAULT_FRAME_WIDTH = 1280

// Where page text doesn't show, or isn't the page's copy
const NOT_COPY = new Set(["style", "script", "template", "noscript", "svg", "math", "title"])

// --- Reading the page --------------------------------------------------------------------------

type Page = {
    root: HtmlElement
    all: HtmlElement[]
    styles: Map<HtmlElement, ComputedStyle>
    sheet: ReturnType<typeof parseStylesheet>
    width: number
}

const readPage = (html: string, width: number): Page => {
    const root = parseHtml(html)
    const all = elementsOf(root)
    const css = all
        .filter((node) => node.tag === "style")
        .map((node) => node.children.map((child) => (child.kind === "text" ? child.text : "")).join(""))
        .join("\n")
    const sheet = parseStylesheet(css, width)
    return { root, all, styles: computeStyles(root, sheet, width), sheet, width }
}

// Where an element is, for a message: <td class="t-body c-primary-fg"> in [data-node="row-2"]
const where = (node: HtmlElement) => {
    const around = nearestLandmark(node.parent)
    return `${describeElement(node)}${around ? ` in ${around}` : ""}`
}

const places = (count: number) => (count > 1 ? ` (${count} places)` : "")

const quote = (text: string) => `"${clipText(text, 60)}"`

// --- Regions: which part of the page an issue is in ------------------------------------------------

// What a request would call an element of each kind
const TAG_WORDS: Record<string, string[]> = {
    table: ["table", "row", "column", "cell"], thead: ["table", "header", "column"], tbody: ["table", "row"], tr: ["table", "row"], td: ["table", "row", "cell", "column"], th: ["table", "column", "header"],
    nav: ["nav", "navigation", "menu", "link"], aside: ["sidebar", "side", "panel"], header: ["header", "top", "bar"], footer: ["footer", "bottom"],
    form: ["form", "field", "input"], input: ["form", "field", "input"], select: ["form", "field"], textarea: ["form", "field"], label: ["form", "field", "label"],
    button: ["button"], img: ["image", "photo", "picture"], h1: ["headline", "heading", "title"], blockquote: ["quote", "testimonial"],
}
// A table's part of the page is the section around it, with that section's heading
const SECTION_TAGS = new Set(["section", "article", "aside", "header", "nav", "footer", "form"])
// The outline's short ids for components, as a request would name them
const NODE_WORDS: Record<string, string> = { chrt: "chart", tabl: "table", srch: "search", btn: "button", kpi: "stat", img: "image", avat: "avatar", side: "sidebar", head: "header", tgl: "toggle", inp: "input", lbl: "label" }
// Words too general to say which part of a page is meant
const GENERAL_WORDS = new Set(["section", "page", "part", "area", "block", "container", "wrapper", "content", "main", "item", "text", "the", "and", "for", "with"])

const wordsOf = (text: string) =>
    text.toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3).map((word) => (word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word)).filter((word) => !GENERAL_WORDS.has(word))

// The part of the page around an element, as words: its own kind and its ancestors', their ids, and
// the nearest section's heading and the data-nodes in it (hero01 is "hero")
// A section's own words (its data-nodes and headings), read once per section however many issues
// sit in it: rescanning the section for every element made a long table quadratic
const sectionWordCache = new WeakMap<HtmlElement, Set<string>>()
const sectionWords = (section: HtmlElement) => {
    let words = sectionWordCache.get(section)
    if (!words) {
        words = new Set<string>()
        for (const inner of elementsOf(section)) {
            for (const word of wordsOf((inner.attributes.get("data-node") ?? "").replace(/\d+/g, " "))) words.add(NODE_WORDS[word] ?? word)
            if (/^h[1-3]$/.test(inner.tag)) for (const word of wordsOf(textContent(inner))) words.add(word)
        }
        sectionWordCache.set(section, words)
    }
    return words
}

// Each element's words from itself and its ancestors (their kinds and ids), with its nearest section,
// worked out once per element from its parent's: an element that adds nothing shares its parent's set
const ancestryCache = new WeakMap<HtmlElement, { words: Set<string>; section: HtmlElement | null }>()
const ancestry = (node: HtmlElement) => {
    // The uncached ancestors, nearest first, then filled in from the top down
    const pending: HtmlElement[] = []
    for (let at: HtmlElement | null = node; at && at.tag !== ROOT && !ancestryCache.has(at); at = at.parent) pending.push(at)
    for (let index = pending.length - 1; index >= 0; index--) {
        const at = pending[index]
        const above = at.parent && at.parent.tag !== ROOT ? ancestryCache.get(at.parent)! : { words: new Set<string>(), section: null }
        const own = [...(TAG_WORDS[at.tag] ?? []), ...wordsOf(at.attributes.get("id") ?? "")].filter((word) => !above.words.has(word))
        ancestryCache.set(at, {
            words: own.length ? new Set([...above.words, ...own]) : above.words,
            section: SECTION_TAGS.has(at.tag) ? at : above.section,
        })
    }
    return ancestryCache.get(node) ?? { words: new Set<string>(), section: null }
}

const regionWords = (node: HtmlElement) => {
    const { words: around, section } = ancestry(node)
    const words = new Set(around)
    if (section) for (const word of sectionWords(section)) words.add(word)
    return words
}

const regionsOf = (nodes: HtmlElement[]) => [...new Set(nodes.flatMap((node) => [...regionWords(node)]))].sort()

// Whether a refine's request names the part of the page an issue is in
export const touchedBy = (issue: Issue, request: string) => {
    const asked = new Set(wordsOf(request))
    return (issue.regions ?? []).some((word) => asked.has(word))
}

// --- Contrast ----------------------------------------------------------------------------------

const BACKGROUND_CLASS: Partial<Record<ColorRole, string>> = {
    background: "c-bg", card: "c-card-bg", popover: "c-popover-bg", primary: "c-primary-bg", secondary: "c-secondary-bg",
    muted: "c-muted-bg", accent: "c-accent-bg", destructive: "c-destructive-bg",
}
const TEXT_CLASS: Partial<Record<ColorRole, string>> = {
    foreground: "c-fg", cardForeground: "c-card-fg", popoverForeground: "c-popover-fg", primaryForeground: "c-primary-fg",
    secondaryForeground: "c-secondary-fg", mutedForeground: "c-muted-fg", accentForeground: "c-accent-fg", destructiveForeground: "c-destructive-fg",
}

// What to use on a surface: its own text class when the surface is one of the contract's
const contrastFix = (surface: string, contract: DesignContract) => {
    const role = COLOR_ROLES.find((name) => BACKGROUND_CLASS[name] && contract.colors[name].toUpperCase() === surface)
    const pair = role ? CONTRAST_PAIRS.find(([background]) => background === role) : null
    if (role && pair && TEXT_CLASS[pair[1]]) return `Use ${TEXT_CLASS[pair[1]]} on this ${BACKGROUND_CLASS[role]}, or give the text its own matching pair (c-primary-bg with c-primary-fg).`
    return "Give the text and its surface a matching .c-* pair (c-primary-bg with c-primary-fg, c-card-bg with c-card-fg)."
}

const isDisabled = (node: HtmlElement) => {
    for (let at: HtmlElement | null = node; at; at = at.parent) {
        if (at.attributes.has("disabled") || at.attributes.get("aria-disabled") === "true") return true
    }
    return false
}

// One issue for each pair of colors that fails, with up to three of the places it's in
const contrastIssues = (page: Page, contract: DesignContract): Issue[] => {
    const groups = new Map<string, { fg: string; bg: string; ratio: number; needed: number; count: number; samples: Map<string, string>; nodes: HtmlElement[] }>()
    for (const node of page.all) {
        const text = ownText(node)
        if (!/[\p{L}\p{N}]/u.test(text) || isWithin(node, NOT_COPY) || node.tag === "option" || node.tag === "textarea") continue
        const style = page.styles.get(node)!
        if (style.hidden || isDisabled(node)) continue
        const drawn = drawnColors(node, page.styles)
        if (!drawn) continue
        const [fg, bg] = [toHex(drawn.text), toHex(drawn.surface)]
        const ratio = contrastRatio(fg, bg)
        const large = style.fontSize >= 24 || (style.fontSize >= 18.66 && style.fontWeight >= 700)
        const needed = large ? LARGE_TEXT_CONTRAST : NORMAL_TEXT_CONTRAST
        if (ratio >= needed) continue
        const key = `contrast|${fg}|${bg}|${needed}`
        const group = groups.get(key) ?? { fg, bg, ratio, needed, count: 0, samples: new Map<string, string>(), nodes: [] }
        group.count++
        group.nodes.push(node)
        const spot = where(node)
        if (group.samples.size < 3 && !group.samples.has(spot)) group.samples.set(spot, text)
        groups.set(key, group)
    }
    return [...groups.entries()].map(([key, group]) => ({
        kind: "contrast",
        severity: "error",
        key,
        count: group.count,
        regions: regionsOf(group.nodes),
        message: `Contrast ${group.ratio.toFixed(2)}:1, under ${group.needed}:1: ${group.fg} text on ${group.bg}${places(group.count)}: ${[...group.samples].map(([spot, text]) => `${quote(text)} in ${spot}`).join("; ")}. ${contrastFix(group.bg, contract)}`,
    }))
}

// --- Colors outside the contract ---------------------------------------------------------------

// Properties that paint a color. Shadows and filters don't count: a soft black shadow isn't a palette color.
const PAINTS = /^(color|background(-color|-image)?|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?|outline(-color)?|text-decoration(-color)?|column-rule(-color)?|caret-color|accent-color|fill|stroke|stop-color|flood-color|--.+)$/

// States the design's frame never shows: it's inert, so nothing in it is hovered, focused or pressed
const STATE_SELECTOR = /:(?:hover|focus|focus-visible|focus-within|active|visited|checked|disabled)\b/i
const isStateClass = (name: string) =>
    splitOutside(name, ":").slice(0, -1).some((variant) => /^(?:hover|focus|focus-visible|focus-within|active|visited|checked|disabled|group-|peer-)/.test(variant))

// A Tailwind neutral on a border or a divider (border-gray-200, divide-slate-100, after:border-gray-300):
// a hairline the contract's border color would do better. Not an error, but one that shows (not only on
// hover) is sent to the repair.
const NEUTRAL_LINE = /^(?:border(?:-[xytrblse])?|divide)-(?:gray|zinc|neutral|slate|stone)-\d{2,3}(?:\/.+)?$/
const isNeutralLine = (name: string) => NEUTRAL_LINE.test((splitOutside(name, ":").pop() ?? "").replace(/^!|!$/g, ""))

// The class to write in place of a line color's. A plain border color is c-border, which needs no
// variable and wins over Tailwind's layer, unless its element also has another border color, which
// c-border would beat: a side's (border-l-[var(--c-primary)], an accent), or one for a state or a screen
// size. There it stays in the layer as border-[var(--c-border)], which Tailwind puts before a side's.
// Anything a .c-* class can't do (a variant, a divider's children, an opacity, a !) keeps its form with
// the contract's variable for its color: after:border-gray-300 is after:border-[var(--c-border)],
// md:divide-slate-200/60 is md:divide-[var(--c-border)]/60
const LINE_PREFIXES = ["border-x", "border-y", "border-t", "border-r", "border-b", "border-l", "border-s", "border-e", "border", "divide", "outline", "ring"]
const lineReplacement = (name: string, inLayer = false) => {
    const parts = splitOutside(name, ":")
    const base = parts.pop() ?? ""
    const core = base.replace(/^!|!$/g, "")
    for (const prefix of LINE_PREFIXES) {
        const color = core.startsWith(`${prefix}-`) ? core.slice(prefix.length + 1) : null
        if (!color || !tailwindColor(color)) continue
        const [, opacity] = splitOutside(color, "/")
        const border = prefix.startsWith("border")
        if (parts.length === 0 && core === base && !opacity && border && !inLayer) return "c-border"
        return [...parts, `${core !== base ? "!" : ""}${prefix}-[var(--c-border)]${opacity ? `/${opacity}` : ""}`].join(":")
    }
    return null
}

// A color for the element's own border, without the !: plain (border-gray-200, border-l-[var(--c-primary)],
// an outline's border-[color-mix(…)]) or for a state or a screen size (focus:border-[var(--c-primary)],
// md:border-gray-200), not a knob's (after:border-gray-300). A c-border on the same element wins over every
// one of them.
const ownBorderColor = (name: string) => {
    const parts = splitOutside(name, ":")
    const base = parts.pop() ?? ""
    const value = /^border(?:-[xytrblse])?-(.+)$/.exec(base)?.[1]
    if (!value || /^!|!$/.test(base) || parts.some((variant) => PSEUDO_ELEMENT.test(variant))) return null
    return tailwindColor(value) || /^\[(?:color:)?(?:var\(--|#|rgba?\(|hsla?\(|oklch\(|color-mix\()/.test(value) ? { variant: parts.length > 0 } : null
}

// Whether the page's <style> writes a contract class's rule (.c-border { border-color: … }), which is
// unlayered CSS and so wins over any Tailwind class for the same property; one it never wrote does nothing
const writesClass = (page: Page, name: string, property: RegExp) =>
    page.sheet.rules.some((rule) => rule.text.endsWith(`.${name}`) && /(?:^|[\s>+~])\.[\w-]+$/.test(rule.text) && rule.declarations.some((declaration) => property.test(declaration.property)))

// The --c-* variables a page's <style> declares
const declaredVariables = (page: Page) => new Set(page.sheet.written.map((declaration) => declaration.property).filter((property) => property.startsWith("--c-")))

// What a fix that uses the contract's variables says about declaring them: one the page doesn't declare
// paints nothing, so the fix adds it, with the contract's color
const declarationNote = (use: string, declared: Set<string>, contract: DesignContract) => {
    const variables = [...new Set([...use.matchAll(/var\((--c-[a-z-]+)\)/g)].map(([, variable]) => variable))]
    const missing = variables.filter((variable) => !declared.has(variable))
    const colors = contract.colors as Record<string, string>
    if (missing.length > 0) return `, and add [data-generated-ui] { ${missing.map((variable) => `${variable}: ${(colors[roleOfVariable(variable)] ?? "<the contract's color>").toUpperCase()}`).join("; ")} } to the <style> block, since the page doesn't declare ${missing.length === 1 ? "it" : "them"}`
    return variables.length > 0 ? ", declared on [data-generated-ui]" : ""
}

// The contract variable to use for an off-palette color: --c-border for a line, with the class to
// write in place of each one, otherwise the contract color nearest to it
const kebab = (role: string) => role.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
const LINE_PLACE = /(^|[\s:!])(border|divide|outline|ring)(-|\b)|\{ (border|outline|column-rule)/
const contractVariableFor = (hex: string, places: string[], contract: DesignContract, inLayer = new Set<string>()) => {
    if (places.every((place) => LINE_PLACE.test(place))) {
        const swaps = places.flatMap((place) => {
            const name = place.replace(/ \(Linea's own theme color\)$/, "")
            const swap = lineReplacement(name, inLayer.has(name))
            return swap ? [`${swap} in place of ${name}`] : []
        })
        return { variable: "--c-border", use: swaps.length ? swaps.slice(0, 3).join(", ") : "border-color: var(--c-border)" }
    }
    const rgb = (value: string) => [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16))
    const [r, g, b] = rgb(hex)
    const [role] = Object.entries(contract.colors)
        .map(([name, value]) => { const [r2, g2, b2] = rgb(value.toUpperCase()); return [name, (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2] as const })
        .sort((x, y) => x[1] - y[1])[0]
    const variable = `--c-${kebab(role)}`
    const text = places.every((place) => /(^|[:!])text-|\{ color \}/.test(place))
    return { variable, use: `${text ? "text" : "bg"}-[var(${variable})]` }
}

const colorIssues = (page: Page, contract: DesignContract, context: ValidationContext): Issue[] => {
    const palette = new Set(Object.values(contract.colors).map((hex) => hex.toUpperCase()))
    const declared = declaredVariables(page)
    // Class names whose swap stays in the layer: on an element with another border color
    const inLayer = new Set<string>()
    const contractBorderWritten = writesClass(page, "c-border", /^border(?:-color)?$/)
    // Each color's places, whether every one is minor (a state the frame never shows, or a neutral
    // hairline), and whether one is a hairline that shows
    const found = new Map<string, { spots: Map<string, number>; allMinor: boolean; hairline: boolean }>()
    const add = (color: Rgba, place: string, minor: boolean, hairline = false) => {
        if (color.a === 0) return
        const hex = toHex(color)
        // Any shade of the contract's colors is the contract's color, and see-through black or white is a
        // scrim, a hairline or a shadow rather than a palette color
        if (palette.has(hex) || (color.a < 1 && (hex === "#000000" || hex === "#FFFFFF"))) return
        const entry = found.get(hex) ?? { spots: new Map<string, number>(), allMinor: true, hairline: false }
        entry.spots.set(place, (entry.spots.get(place) ?? 0) + 1)
        entry.allMinor &&= minor
        entry.hairline ||= hairline
        found.set(hex, entry)
    }
    for (const declaration of page.sheet.written) {
        if (!PAINTS.test(declaration.property)) continue
        for (const { color } of colorsIn(declaration.value)) add(color, `${clipText(declaration.selector, 40)} { ${declaration.property} }`, STATE_SELECTOR.test(declaration.selector))
    }
    for (const node of page.all) {
        if (node.tag === ROOT || isWithin(node, new Set(["svg", "math"]))) continue
        for (const declaration of parseDeclarations(node.attributes.get("style") ?? "")) {
            if (!PAINTS.test(declaration.property)) continue
            for (const { color } of colorsIn(declaration.value)) add(color, `style="${declaration.property}: …" on ${describeElement(node)}`, false)
        }
        const borders = node.classes.map(ownBorderColor).filter((found) => found !== null)
        const otherBorder = borders.length > 1 || borders.some((found) => found.variant)
        const contractBorder = contractBorderWritten && node.classes.includes("c-border")
        for (const name of node.classes) {
            if (otherBorder) inLayer.add(name)
            // Beside c-border, the element's own border color never paints: c-border wins over the layer
            if (contractBorder && ownBorderColor(name)) continue
            for (const painted of utility(name, page.width).colors) add(painted.color, painted.theme ? `${name} (Linea's own theme color)` : name, isStateClass(name) || isNeutralLine(name), isNeutralLine(name) && !isStateClass(name))
        }
    }
    return [...found.entries()].map(([hex, { spots, allMinor, hairline }]) => {
        const count = [...spots.values()].reduce((sum, value) => sum + value, 0)
        const list = [...spots.entries()].slice(0, 3).map(([place, times]) => (times > 1 ? `${place} ×${times}` : place))
        // Off the contract all the same, but a hover color no one sees in the frame, or a gray hairline,
        // doesn't fail the design; nor does a color a refine asked for
        const requested = context.mode === "refine" && context.colorRequested
        const warning = allMinor || requested
        // A gray hairline that shows is still sent to the repair, which writes the swap its message names
        // for each place: so only when every place is a line
        const repairable = allMinor && hairline && !requested && [...spots.keys()].every((place) => LINE_PLACE.test(place))
        const instead = contractVariableFor(hex, [...spots.keys()], contract, inLayer)
        return {
            kind: "color",
            severity: warning ? "warning" : "error",
            ...(repairable ? { repairable } : {}),
            key: `color|${hex}`,
            count,
            message: `Color ${hex} isn't in the design contract: ${list.join(", ")}${spots.size > 3 ? ` and ${spots.size - 3} more` : ""}. Use the contract's colors instead: here ${instead.variable} (${instead.use})${declarationNote(instead.use, declared, contract)}.`,
        } satisfies Issue
    })
}

// --- Copy --------------------------------------------------------------------------------------

// A piece of the page's copy and the element it's in: text, and what form fields show
// field: a form field's value or placeholder, rather than text on the page
type Copy = { text: string; node: HtmlElement; field?: boolean }

const copyOf = (page: Page): Copy[] => {
    const copy: Copy[] = []
    for (const node of page.all) {
        if (isWithin(node, NOT_COPY)) continue
        const text = ownText(node)
        if (text) copy.push({ text, node })
        if (node.tag === "input" || node.tag === "textarea") {
            const type = (node.attributes.get("type") ?? "text").toLowerCase()
            if (type === "hidden" || type === "password") continue
            for (const attribute of ["value", "placeholder"]) {
                const value = node.attributes.get(attribute)
                if (value) copy.push({ text: value, node, field: true })
            }
        }
    }
    return copy
}

// A banned word and the forms of it the policy means: "explore" is explored and exploring too, and
// "transform (in any form)" is transformation and transformative
const bannedPattern = (entry: string): RegExp => {
    const word = entry.replace(/\s*\(.*\)$/, "").toLowerCase()
    const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    let body: string
    if (/\(in any form\)/.test(entry)) body = `${escape(word)}\\w*`
    else if (word.includes(" ")) body = `${escape(word)}s?`
    else if (word.includes("-")) body = escape(word).replace(/\\?-/g, "[- ]")
    else if (word.endsWith("ated")) body = `${escape(word.slice(0, -2))}(?:e|es|ed|ing|ion|ions)`
    else if (word.endsWith("e")) body = `${escape(word.slice(0, -1))}(?:e|es|ed|ing|ely|eness)`
    else if (word.endsWith("ry")) body = `${escape(word.slice(0, -1))}(?:y|ies)`
    else if (word.endsWith("is")) body = `${escape(word.slice(0, -2))}(?:is|es)`
    else body = `${escape(word)}(?:s|es|ed|ing|ly|ness)?`
    return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "giu")
}

export const BANNED_PATTERNS = BANNED_COPY_WORDS.map((entry) => ({ word: entry.replace(/\s*\(.*\)$/, ""), pattern: bannedPattern(entry) }))

// Copy that names a thing rather than says something: a link, a table's column, a figure's label. A
// banned word there ("Explore the map", "Unique visitors") is reported, but isn't worth a repair.
const LABEL_TAGS = new Set(["a", "th", "thead", "dt"])

// A figure as a stat card shows it: 1,234, $45,231, +12%, 8.2k
const FIGURE = /^[+\-−]?[$€£¥]?\d[\d,.]*\s?(?:%|[kmb]|ms|s)?$/i

// A short label in a small box with a figure in it: a stat card's label and value
const isMetricLabel = (node: HtmlElement, text: string) => {
    if (text.split(/\s+/).length > 5 || /[.!?]$/.test(text)) return false
    for (const box of [node.parent, node.parent?.parent]) {
        if (!box || box.tag === ROOT) continue
        const inside = elementsOf(box)
        if (inside.length <= 12 && inside.some((other) => other !== node && FIGURE.test(ownText(other)))) return true
    }
    return false
}

const isLabelCopy = (item: Copy) => isWithin(item.node, LABEL_TAGS) || isMetricLabel(item.node, item.text)

const copyIssues = (copy: Copy[], context: ValidationContext): Issue[] => {
    const issues: Issue[] = []
    for (const { word, pattern } of BANNED_PATTERNS) {
        // A word the user wrote themselves stays
        if (context.suppliedText && new RegExp(pattern.source, "iu").test(context.suppliedText)) continue
        const hits: { form: string; item: Copy }[] = []
        for (const item of copy) {
            for (const match of item.text.matchAll(pattern)) hits.push({ form: match[0], item })
        }
        if (hits.length === 0) continue
        // An error once it's in the page's sentences; only in its labels, a warning
        const prose = hits.find((hit) => !isLabelCopy(hit.item))
        const shown = prose ?? hits[0]
        issues.push({
            kind: "copy",
            severity: prose ? "error" : "warning",
            key: `copy|${word}`,
            count: hits.length,
            regions: regionsOf(hits.map((hit) => hit.item.node)),
            message: `Banned word ${quote(shown.form)}${places(hits.length)}: ${quote(shown.item.text)} in ${where(shown.item.node)}. Say it plainly instead, as the copy policy asks.`,
        })
    }
    return issues
}

// Common given names: with any capitalized word after them, a person ("Sarah Chen")
const FIRST_NAMES = new Set(`
    aaron adam adrian adriana ahmed aisha alan albert alejandra alejandro alex alexander alexandra ali alice alicia amanda amelia amy ana
    ananya andre andrea andrew andy angela anna anne anthony antonio anya aria arjun arthur ashley astrid audrey ava barbara beatriz ben
    benjamin beth betty bob brandon brenda brian brittany bruce bryan camila carl carla carlos carmen carol caroline catherine charles
    charlotte chiara chloe chris christina christine christopher claire clara colin connor cynthia dan daniel daniela danielle david
    deborah debra denise dennis derek diana diane diego dmitri dominic donald donna doris dorothy douglas dylan edward elena eli elijah
    elizabeth ella ellie emilia emily emma eric ethan eugene evan evelyn fatima felix fernanda fernando francis francisco freya
    gabriel gabriela gary george gerald giulia gloria greg gregory greta hannah hans harold harper harry harvey haruka heidi helen henry
    hiroshi hugo ian ines ingrid irina isaac isabel isabella ivan jacob jacqueline jake james jane janet janice jason javier jeff jeffrey
    jennifer jeremy jesse jessica jim joan joanna joe joel john jon jonathan jorge jose joseph josh joshua juan judith julia julian julie
    justin kai karen karl katherine kathleen kathryn kayla keiko keith kelly kenji kenneth kevin kimberly kristen kyle lars laura lauren
    lawrence layla leah leila leo leon liam linda lisa logan lorenzo louis luca lucas lucia lucy luis luke madison malik manuel marco
    marcus margaret maria mariana marie mario marilyn martha martin mary mateo matt matthew maya megan mei melissa mia michael
    michelle miguel mike milo mohammed monica muhammad nancy natalie natasha nathan nicholas nick nicole nina noah noor nora olga olivia
    omar oscar owen pablo pamela patricia patrick paul paula pedro pete peter philip priya rachel rafael rahul raj ralph ramon randy
    raymond rebecca ricardo richard rita rob robert roberto roger ronald russell ruth ryan sam samantha samuel sandra sara sarah scott
    sean sebastian sergio sharon shirley simon sofia sophia sophie stefan stephanie stephen steve steven susan svetlana sven tatiana
    ted teresa theo theresa thomas tim timothy tom tony tyler valentina vanessa veronica victor vincent walter wayne wendy william
    xavier yara yuki yusuf zachary zara zoe
`.trim().split(/\s+/))

// Given names that are also ordinary words or colors (Charlie, Eve, Will, Mark, Grace, Rose): a person
// only with a surname after them ("Charlie Brown", "Eve Adams"), never on their own or before an
// ordinary word ("Grant Access", "Mark Complete", "Max Users")
const WORD_FIRST_NAMES = new Set(`
    charlie eve will mark grace may june april august rose lily ivy jade ruby amber hazel olive sage dawn joy faith hope summer autumn
    max jack bill frank ray dean miles grant chase hunter austin jordan guy art don pat rich gene sue terry penny sandy crystal holly
    heather violet iris daisy pearl angel christian river sky page carter morgan taylor drew reed wade earl victoria virginia georgia
    florence sydney paris dallas
`.trim().split(/\s+/))

// Common surnames, for the given names that are also words
const SURNAMES = new Set(`
    smith johnson williams brown jones garcia miller davis rodriguez martinez hernandez lopez gonzalez wilson anderson thomas taylor
    moore jackson martin lee perez thompson white harris sanchez clark ramirez lewis robinson walker young allen king wright scott torres
    nguyen hill flores green adams nelson baker hall rivera campbell mitchell carter roberts gomez phillips evans turner diaz parker cruz
    edwards collins reyes stewart morris morales murphy cook rogers gutierrez ortiz morgan cooper peterson bailey reed kelly howard ramos
    kim cox ward richardson watson brooks chavez wood james bennett gray grey mendoza ruiz hughes price alvarez castillo sanders patel
    myers long ross foster jimenez powell jenkins perry russell sullivan bell coleman butler henderson barnes fisher vasquez simmons
    romero jordan patterson alexander hamilton graham reynolds griffin wallace moreno west cole hayes bryant herrera gibson ellis tran
    medina aguilar stevens murray ford castro marshall owens harrison fernandez mcdonald woods washington kennedy wells vargas henry chen
    freeman webb tucker guzman burns crawford olson simpson porter hunter gordon mendez silva shaw snyder mason dixon munoz hunt hicks
    holmes palmer wagner black robertson boyd rose stone salazar fox warren mills meyer rice schmidt garza daniels ferguson nichols
    stephens soto weaver ryan gardner payne grant dunn kelley spencer hawkins arnold pierce hansen peters santos hart bradley knight
    elliott cunningham duncan armstrong hudson carroll lane riley andrews berry perkins hoffman johnston matthews richards willis
    carpenter lawrence chapman watkins greene wheeler harper burke larson morrison franklin carlson austin lawson jacobs obrien o'brien
    oconnor o'connor lynch singh bishop montgomery oliver jensen harvey williamson gilbert dean wong reid hanson li wang zhang liu yang
    huang zhao wu zhou xu park choi jung kang cho yoon tanaka sato suzuki takahashi watanabe ito yamamoto nakamura kobayashi kumar sharma
    gupta shah mehta khan ahmed ali hassan hussain ibrahim rahman mueller muller schneider becker hoffmann schulz koch richter wolf
    schroeder rossi russo ferrari esposito bianchi romano colombo ricci marino greco bruno conti costa dubois bernard petit durand leroy
    moreau laurent michel oliveira souza pereira ferreira almeida carvalho gomes ribeiro novak kowalski nowak ivanov petrov nielsen
    andersen larsen johansson karlsson nilsson eriksson berg walsh byrne doyle brennan quinn fitzgerald prince doe
`.trim().split(/\s+/))

// Olive Green, Sage Green, Rose Gold, Ruby Red, Sky Blue: colors, not people
const COLOR_NAMES = new Set(["olive", "sage", "ruby", "rose", "ivy", "jade", "amber", "hazel", "violet", "sky", "hunter", "iris", "daisy", "pearl"])
const COLOR_WORDS = new Set(["green", "gold", "red", "blue", "brown", "white", "black", "gray", "grey", "pink", "purple", "silver"])

// Words after a given name that make it a place or a business, not a person
const NOT_SURNAMES = new Set(["street", "avenue", "road", "lane", "park", "square", "hall", "center", "centre", "university", "college", "school", "hospital", "clinic", "bank", "group", "inc", "ltd", "llc", "studio", "studios", "labs", "cafe", "café", "hotel", "gardens", "garden", "plaza", "tower", "station", "airport", "beach", "lake", "market", "foundation", "institute", "museum", "library", "collection", "plan", "pro", "plus", "office", "offices", "store", "shop", "headquarters", "branch", "campus", "chair", "sofa", "lamp", "table", "bowl", "jar"])

// "Alice Smith", "María García-López", "Sarah K."
const PERSON = /(?<![\p{L}])(\p{Lu}\p{Ll}+)\s+(\p{Lu}\p{Ll}+(?:[-'’]\p{Lu}\p{Ll}+)?|\p{Lu}\.)(?![\p{L}])/gu

// María is maria to the lists
const plain = (word: string) => word.normalize("NFD").replace(/\p{M}/gu, "").replace(/’/g, "'").toLowerCase()

const isPerson = (first: string, last: string) => {
    const [given, family] = [plain(first), plain(last)]
    if (NOT_SURNAMES.has(family)) return false
    if (FIRST_NAMES.has(given)) return true
    if (!WORD_FIRST_NAMES.has(given) || (COLOR_NAMES.has(given) && COLOR_WORDS.has(family))) return false
    return family.split("-").some((part) => SURNAMES.has(part))
}

// A quote and who said it: a testimonial, which the copy policy rules out too, but its name is a
// warning, not a repair
const QUOTE_TAGS = new Set(["blockquote", "q", "cite", "figcaption"])
const inTestimonial = (node: HtmlElement) => {
    for (let at: HtmlElement | null = node; at; at = at.parent) {
        if (QUOTE_TAGS.has(at.tag)) return true
        if ([at.attributes.get("id") ?? "", ...at.classes].some((name) => /testimonial|quote|review/i.test(name))) return true
    }
    return false
}

const nameIssues = (copy: Copy[], context: ValidationContext): Issue[] => {
    const supplied = (context.suppliedText ?? "").toLowerCase()
    const prose = new Map<string, Copy>()
    const quotes = new Map<string, Copy>()
    for (const item of copy) {
        for (const match of item.text.matchAll(PERSON)) {
            const [whole, first, last] = match
            // "Sarah Lawrence College" is a place, by the word after the name as much as in it
            const next = /^\s+(\p{L}+)/u.exec(item.text.slice((match.index ?? 0) + whole.length))?.[1]?.toLowerCase()
            if (!isPerson(first, last) || (next && NOT_SURNAMES.has(next))) continue
            if (supplied.includes(whole.toLowerCase()) || prose.has(whole) || quotes.has(whole)) continue
            ;(inTestimonial(item.node) ? quotes : prose).set(whole, item)
        }
    }
    const issue = (names: Map<string, Copy>, testimonial: boolean): Issue[] => {
        if (names.size === 0) return []
        const listed = [...names.keys()].slice(0, 5).map((name) => `"${name}"`)
        const spots = [...new Set([...names.values()].map((item) => nearestLandmark(item.node) ?? describeElement(item.node)))].slice(0, 3)
        return [{
            kind: "name",
            severity: testimonial ? "warning" : "error",
            key: testimonial ? "name|testimonial" : "name",
            count: names.size,
            regions: regionsOf([...names.values()].map((item) => item.node)),
            message: `Made-up people's names${testimonial ? " in a testimonial" : ""}: ${listed.join(", ")}${names.size > 5 ? ` and ${names.size - 5} more` : ""} (in ${spots.join(", ")}). Use realistic company names (Northwind Traders) or roles instead, as the copy policy asks.`,
        }]
    }
    return [...issue(prose, false), ...issue(quotes, true)]
}

// --- Placeholders ------------------------------------------------------------------------------

// The box a chart was meant to fill, by its id or class: revenue-chart, chart, chart-area (not chart-bar)
const CHART_BOX = /^(?:[\w-]*-)?(?:chart|graph)(?:-(?:area|container|wrapper|placeholder|box|canvas|panel))?$/i

const COPY_FIX = "Write the real copy, as the copy policy asks."
const CHART_FIX = "Draw the chart instead: bars built from divs, each a share of the largest, with labels."
const IMAGE_FIX = 'Show the picture instead: an <img src="placeholder"> in a box with a fixed shape.'

// What a placeholder stood for decides its fix: a chart, a picture, or copy ("Your text goes here")
const placeholderFix = (item: Copy) => {
    const inChartBox = (() => {
        for (let at: HtmlElement | null = item.node; at; at = at.parent) {
            if ([at.attributes.get("id") ?? "", ...at.classes].some((name) => CHART_BOX.test(name))) return true
        }
        return false
    })()
    if (inChartBox || /\b(?:chart|graph|plot|trend|visuali[sz]ation)s?\b/i.test(item.text)) return CHART_FIX
    if (/\b(?:image|photo|picture|illustration)s?\b/i.test(item.text)) return IMAGE_FIX
    return COPY_FIX
}

// fieldsOnly: "Your email" is a fine label or heading, and a stand-in only as what a field holds
const PLACEHOLDER_TEXT: { pattern: RegExp; fix: (item: Copy) => string; fieldsOnly?: boolean }[] = [
    { pattern: /\blorem\b|\bipsum\b|\bdolor sit amet\b/i, fix: () => COPY_FIX },
    { pattern: /\bplaceholder\b|\b(?:goes|go|will go|will appear|will be shown) here\b/i, fix: placeholderFix },
    { pattern: /\[[^\]]*\b(?:insert|your|name|company|logo|image|chart|title|text|here|placeholder)\b[^\]]*\]/i, fix: () => COPY_FIX },
    { pattern: /\b(?:john|jane) doe\b|[\w.+-]+@example\.(?:com|org|net)\b/i, fix: () => SAMPLE_FIX },
    { pattern: /^your (?:full |first |last )?(?:name|e-?mail(?: address)?|company|business|phone(?: number)?|title|address)$/i, fix: () => SAMPLE_FIX, fieldsOnly: true },
]

const SAMPLE_FIX = "Use a realistic sample value: an address at the brand's own domain (hello@terrabloom.co), a business or team name where a name goes, as the copy policy asks."

// "Customer 1", "Customer 2": a list numbered instead of filled in
const NUMBERED = /^(customer|user|item|client|product|project)\s*#?\s*(\d+)$/i

const placeholderIssues = (page: Page, copy: Copy[], context: ValidationContext): Issue[] => {
    const supplied = context.suppliedText ?? ""
    const groups = new Map<string, { message: string; count: number; nodes: HtmlElement[]; severity: Issue["severity"] }>()
    const add = (key: string, message: string, node: HtmlElement, severity: Issue["severity"] = "error") => {
        const group = groups.get(key) ?? { message, count: 0, nodes: [], severity }
        group.count++
        group.nodes.push(node)
        groups.set(key, group)
    }
    for (const item of copy) {
        for (const { pattern, fix, fieldsOnly } of PLACEHOLDER_TEXT) {
            if (fieldsOnly && !item.field) continue
            const match = pattern.exec(item.text)
            if (!match || pattern.test(supplied)) continue
            add(`placeholder|${match[0].toLowerCase()}`, `Placeholder text ${quote(item.text)} in ${where(item.node)}. ${fix(item)}`, item.node)
            break
        }
    }
    // A numbered sequence is a warning: the page works, it just reads as unfinished
    const numbered = new Map<string, Copy[]>()
    for (const item of copy) {
        const match = NUMBERED.exec(item.text.trim())
        if (match) numbered.set(match[1].toLowerCase(), [...(numbered.get(match[1].toLowerCase()) ?? []), item])
    }
    for (const [word, items] of numbered) {
        if (new Set(items.map((item) => item.text.trim().toLowerCase())).size < 2) continue
        const listed = items.slice(0, 3).map((item) => `"${item.text.trim()}"`).join(", ")
        for (const item of items) {
            add(`placeholder|numbered|${word}`, `Numbered stand-ins ${listed}${items.length > 3 ? "…" : ""} in ${nearestLandmark(item.node) ?? describeElement(item.node)}: use realistic, varied sample values (company names such as Northwind Traders for customers).`, item.node, "warning")
        }
    }
    for (const node of page.all) {
        if (isWithin(node, NOT_COPY) || page.styles.get(node)?.hidden) continue
        if (node.tag === "canvas") add("placeholder|canvas", `<canvas> in ${where(node)} draws nothing: scripts don't run in the design's frame. Draw the chart as bars from divs, with labels.`, node)
        const named = [node.attributes.get("id") ?? "", ...node.classes].some((name) => CHART_BOX.test(name))
        if (named && elementChildren(node).length === 0 && !textContent(node) && !/gradient/i.test(node.attributes.get("style") ?? "")) {
            add(`placeholder|empty|${describeElement(node)}`, `Empty chart box ${where(node)}. ${CHART_FIX}`, node)
        }
    }
    return [...groups.entries()].map(([key, group]) => ({ kind: "placeholder", severity: group.severity, key, count: group.count, regions: regionsOf(group.nodes), message: `${group.message}${group.count > 1 ? ` (${group.count} places)` : ""}` }))
}

// --- Tables ------------------------------------------------------------------------------------

const normalizeHeader = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim()

const singular = (text: string) => text.replace(/s\b/g, "")

const editDistance = (a: string, b: string) => {
    const row = Array.from({ length: b.length + 1 }, (_, index) => index)
    for (let i = 1; i <= a.length; i++) {
        let previous = row[0]
        row[0] = i
        for (let j = 1; j <= b.length; j++) {
            const current = row[j]
            row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
            previous = current
        }
    }
    return row[b.length]
}

// Two headers that say the same thing: "Status" and "Order status", "Order" and "Orders"
const nearDuplicates = (a: string, b: string) => {
    if (a === b) return false
    const [wordsA, wordsB] = [a.split(" "), b.split(" ")]
    const within = (small: string[], large: string[]) => small.length < large.length && small.every((word) => large.includes(word))
    return singular(a) === singular(b) || within(wordsA, wordsB) || within(wordsB, wordsA) || (Math.min(a.length, b.length) >= 5 && editDistance(a, b) <= 1)
}

const headerCells = (table: HtmlElement) => {
    // Its rows, not a nested table's, in order
    const rows: HtmlElement[] = []
    const pending = elementChildren(table).reverse()
    while (pending.length > 0) {
        const node = pending.pop()!
        if (node.tag === "table") continue
        if (node.tag === "tr") rows.push(node)
        else pending.push(...elementChildren(node).reverse())
    }
    const head = rows.find((row) => row.parent?.tag === "thead") ?? rows.find((row) => elementChildren(row).some((cell) => cell.tag === "th"))
    return head ? elementChildren(head).filter((cell) => cell.tag === "th" || cell.tag === "td") : []
}

const tableIssues = (page: Page, context: ValidationContext): Issue[] => {
    const issues: Issue[] = []
    page.all.filter((node) => node.tag === "table").forEach((table, index) => {
        const label = nearestLandmark(table) ?? `${index + 1}`
        const headers = headerCells(table).map((cell) => ({ text: textContent(cell), normal: normalizeHeader(textContent(cell)) })).filter((header) => header.normal)
        const seen = new Map<string, number>()
        for (const header of headers) seen.set(header.normal, (seen.get(header.normal) ?? 0) + 1)
        for (const [normal, times] of seen) {
            if (times < 2) continue
            const text = headers.find((header) => header.normal === normal)!.text
            issues.push({ kind: "duplicate-column", severity: "error", key: `duplicate-column|${normal}`, count: times, regions: regionsOf([table]), message: `Table ${label} has the column ${quote(text)} ${times === 2 ? "twice" : `${times} times`}. Keep one, and drop the others from the header and every row.` })
        }
        if (context.mode !== "refine") return
        const unique = [...new Map(headers.map((header) => [header.normal, header])).values()]
        for (let i = 0; i < unique.length; i++) {
            for (let j = i + 1; j < unique.length; j++) {
                if (!nearDuplicates(unique[i].normal, unique[j].normal)) continue
                const pair = [unique[i].normal, unique[j].normal].sort()
                issues.push({ kind: "duplicate-column", severity: "error", key: `duplicate-column|${pair.join("|")}`, count: 1, regions: regionsOf([table]), message: `Table ${label} has the columns ${quote(unique[i].text)} and ${quote(unique[j].text)}, which say the same thing. Keep one, and drop the other from the header and every row.` })
            }
        }
    })
    return issues
}

// --- Images ------------------------------------------------------------------------------------

// A box that keeps its size without its image: an aspect ratio, or a height that isn't a percentage
const holdsSize = (values: Map<string, string>) => {
    const aspect = values.get("aspect-ratio")?.trim().toLowerCase()
    if (aspect && aspect !== "auto") return true
    return ["height", "min-height"].some((property) => {
        const value = values.get(property)?.trim().toLowerCase()
        return Boolean(value && /^(?:calc\(|clamp\(|min\(|max\()?[\d.]+(px|rem|em|vh|svh|dvh|lvh)\b/.test(value) && parseFloat(value.replace(/^[a-z]+\(/, "")) > 0)
    })
}

const imageIssues = (page: Page): Issue[] => {
    const issues: Issue[] = []
    for (const node of page.all) {
        if (node.tag !== "img" || isWithin(node, new Set(["svg", "math"])) || page.styles.get(node)?.hidden) continue
        const own = page.styles.get(node)!.values
        const attributeSize = ["width", "height"].every((name) => Number.parseFloat(node.attributes.get(name) ?? "") > 0)
        if (holdsSize(own) || attributeSize) continue
        // Its box keeps the space even if it's empty
        const boxes = [node.parent, node.parent?.parent].filter((box): box is HtmlElement => Boolean(box && box.tag !== ROOT))
        if (boxes.some((box) => holdsSize(page.styles.get(box)!.values))) continue
        const alt = node.attributes.get("alt") ?? ""
        issues.push({
            kind: "image-size",
            severity: "error",
            key: `image-size|${alt}|${node.attributes.get("data-slot") ?? ""}`,
            count: 1,
            regions: regionsOf([node]),
            message: `${where(node)} has no height or aspect ratio, so it collapses to nothing when the image doesn't load. Give its box an aspect-[w/h] class (the slot's shape) with c-muted-bg behind it.`,
        })
    }
    return issues
}

// --- Heights that resolve to nothing --------------------------------------------------------------

const STRETCH = new Set(["", "auto", "normal", "stretch"])

// Whether a flex or grid item takes its height from its container: stretched across a row's cross
// axis (align-items and align-self left to stretch), grown along a column (flex-1, grow), or a grid
// item, which stretches by default
const takesContainerHeight = (node: HtmlElement, styles: Map<HtmlElement, ComputedStyle>) => {
    if (!node.parent) return false
    const own = styles.get(node)!.values
    const container = styles.get(node.parent)!.values
    const display = container.get("display")?.trim().toLowerCase() ?? ""
    const alignSelf = own.get("align-self")?.trim().toLowerCase() ?? ""
    const alignItems = container.get("align-items")?.trim().toLowerCase() ?? ""
    const stretched = STRETCH.has(alignSelf) && (alignSelf === "stretch" || STRETCH.has(alignItems))
    if (display === "grid" || display === "inline-grid") return stretched
    if (display !== "flex" && display !== "inline-flex") return false
    if ((container.get("flex-direction")?.trim().toLowerCase() ?? "row").startsWith("column")) {
        const grow = own.get("flex-grow") ?? own.get("flex")?.trim().split(/\s+/)[0]
        return Number.parseFloat(grow ?? "0") > 0
    }
    return stretched
}

// Whether an element's height is set: a length, an aspect ratio, a percentage of a parent whose height
// is set in turn, or a flex or grid item sized by a container whose height is set. auto, min-height
// alone, fit-content and a calc() with a percentage in it aren't.
const definiteHeight = (node: HtmlElement | null, styles: Map<HtmlElement, ComputedStyle>): boolean => {
    for (let at = node; at && at.tag !== ROOT; at = at.parent) {
        const values = styles.get(at)!.values
        const aspect = values.get("aspect-ratio")?.trim().toLowerCase()
        if (aspect && aspect !== "auto") return true
        const height = values.get("height")?.trim().toLowerCase()
        if (!height || height === "auto") {
            if (takesContainerHeight(at, styles)) continue
            return false
        }
        if (/content|inherit|initial|unset/.test(height)) return false
        if (height.endsWith("%")) continue
        if (height.includes("%")) return false
        return parseFloat(height.replace(/^[a-z]+\(/, "")) > 0
    }
    return false
}

// An empty element sized as a percentage of a box with no set height draws 0px tall: a chart's bars
// in columns that only fit their content
const collapsedHeightIssues = (page: Page): Issue[] => {
    const groups = new Map<string, HtmlElement[]>()
    for (const node of page.all) {
        if (node.tag === "img" || node.tag === ROOT || isWithin(node, new Set(["svg", "math"]))) continue
        const style = page.styles.get(node)!
        const height = style.values.get("height")?.trim()
        if (style.hidden || !height?.endsWith("%") || parseFloat(height) <= 0) continue
        if (/^(absolute|fixed)$/.test(style.values.get("position")?.trim() ?? "")) continue
        if (elementChildren(node).length > 0 || textContent(node)) continue
        if (definiteHeight(node.parent, page.styles)) continue
        const key = `collapsed-height|${describeElement(node)}`
        groups.set(key, [...(groups.get(key) ?? []), node])
    }
    return [...groups.entries()].map(([key, nodes]) => ({
        kind: "collapsed-height",
        severity: "error",
        key,
        count: nodes.length,
        regions: regionsOf(nodes),
        message: `${describeElement(nodes[0])}${places(nodes.length)}${nearestLandmark(nodes[0].parent) ? ` in ${nearestLandmark(nodes[0].parent)}` : ""} has a percentage height inside a box with no set height, so it draws 0px tall. Give each bar's column h-full and justify-end inside a row with a fixed height (h-48), or give the bars fixed px heights.`,
    }))
}

// --- Wireframe markers ---------------------------------------------------------------------------

// An initial design built from a wireframe carries data-node="<id>" for its outline items; one that
// drops more than this share can't be refined in place
export const MAX_DROPPED_NODES = 0.25

const dataNodeIssues = (page: Page, context: ValidationContext): Issue[] => {
    const wanted = [...new Set(context.outlineNodes ?? [])]
    if (context.mode !== "initial" || wanted.length === 0) return []
    const carried = new Set(page.all.map((node) => node.attributes.get("data-node")).filter(Boolean))
    const missing = wanted.filter((id) => !carried.has(id))
    if (missing.length / wanted.length <= MAX_DROPPED_NODES) return []
    // The model sometimes writes the outline's ids as id= instead
    const asIds = missing.filter((id) => page.all.some((node) => node.attributes.get("id") === id))
    return [{
        kind: "data-node",
        severity: "error",
        key: "data-node",
        count: missing.length,
        message: `Only ${wanted.length - missing.length} of the wireframe's ${wanted.length} items carry their data-node (missing: ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? "…" : ""})${asIds.length ? `; ${asIds.length} are written as id= instead` : ""}. Put data-node="<id>" on the element built for each outline item.`,
    }]
}

// --- Form controls ---------------------------------------------------------------------------------

// An accent color through a contract variable
const CONTRACT_ACCENT = /(^|:)!?accent-\[var\(--c-[a-z-]+\)\]!?$/

// A checkbox or radio the page styles on the contract's palette: appearance-none with its own look,
// accent-[var(--c-…)] (or an accent color that is the contract's), or the hidden peer of a custom switch.
// .c-* classes alone don't count: c-border c-input-bg on a native checkbox (run 3's settings) still
// leaves the browser's blue check, since only accent-color or appearance-none reach it.
const styledControl = (node: HtmlElement, page: Page, palette: Set<string>) => {
    if (node.classes.some((name) => /(^|:)(appearance-none|peer$|sr-only$)/.test(name) || name === "peer" || CONTRACT_ACCENT.test(name))) return true
    const values = page.styles.get(node)!.values
    if (/none/.test(values.get("appearance") ?? values.get("-webkit-appearance") ?? "")) return true
    // accent-[#0F766E] with the contract's own hex
    if (node.classes.some((name) => palette.has((/(?:^|:)!?accent-\[(#[0-9a-f]{6})\]$/i.exec(name)?.[1] ?? "").toUpperCase()))) return true
    const accent = values.get("accent-color")
    if (accent && colorsIn(accent).some(({ color }) => palette.has(toHex(color)))) return true
    // A switch around it, or a sibling drawn as one
    const around = node.parent
    return Boolean(around && [around, ...elementChildren(around)].some((other) => other.attributes.get("role") === "switch" || other.classes.some((name) => /^peer-/.test(name) || /(^|:)peer-checked:/.test(name))))
}

// A browser checkbox or radio in the design is the system's blue square on a palette that has no blue:
// an error, which the repair fixes by restyling it, keeping its id and data-node
const controlIssues = (page: Page, contract: DesignContract): Issue[] => {
    const palette = new Set(Object.values(contract.colors).map((hex) => hex.toUpperCase()))
    const bare = page.all.filter((node) => node.tag === "input" && /^(checkbox|radio)$/i.test(node.attributes.get("type") ?? "") && node.attributes.get("role") !== "switch" && !page.styles.get(node)!.hidden && !styledControl(node, page, palette))
    if (bare.length === 0) return []
    const kinds = [...new Set(bare.map((node) => node.attributes.get("type")!.toLowerCase()))].sort()
    const noun = kinds.map((kind) => `${kind === "radio" ? "radio button" : "checkbox"}${bare.length === 1 ? "" : "es"}`.replace("buttones", "buttons")).join(" and ")
    return [{
        kind: "control",
        severity: "error",
        key: `control|${kinds.join("+")}`,
        count: bare.length,
        regions: regionsOf(bare),
        message: `${bare.length} unstyled browser ${noun} (in ${[...new Set(bare.map((node) => nearestLandmark(node) ?? describeElement(node)))].slice(0, 3).join(", ")}): the browser's own blue, off the palette. Restyle each one, keeping its id and data-node: at least accent-[var(--c-primary)] (with --c-primary declared on [data-generated-ui]), or appearance-none with a c-border box. A toggle is a switch: an sr-only peer checkbox with a track that turns on with peer-checked:!bg-[var(--c-primary)].`,
    }]
}

// --- Switch tracks -------------------------------------------------------------------------------------

// The least contrast an "off" switch track needs against the card it sits on to read as a control
export const MIN_TRACK_CONTRAST = 1.4

// A box's width and height in px from its size classes (w-11, h-6, size-5, w-[44px]), each null when no
// plain class sets it
const boxSize = (node: HtmlElement) => {
    const size: { width: number | null; height: number | null } = { width: null, height: null }
    for (const name of node.classes) {
        const [, prefix, value] = /^(w|h|size)-(.+)$/.exec(name.replace(/^!|!$/g, "")) ?? []
        if (!prefix || name.includes(":")) continue
        const arbitrary = /^\[([\d.]+)(px|rem)\]$/.exec(value)
        const px = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 4 : arbitrary ? parseFloat(arbitrary[1]) * (arbitrary[2] === "rem" ? 16 : 1) : null
        if (px === null) continue
        if (prefix !== "h") size.width = px
        if (prefix !== "w") size.height = px
    }
    return size
}

// The checkbox or radio a peer-checked: class reads: the nearest earlier sibling marked peer
const peerOf = (node: HtmlElement) => {
    const siblings = node.parent ? elementChildren(node.parent) : []
    for (let index = siblings.indexOf(node) - 1; index >= 0; index--) if (siblings[index].classes.includes("peer")) return siblings[index]
    return null
}

// A switch's track: what role="switch" draws, or a box that turns on with peer-checked: from a checkbox,
// with no text of its own, and wider than it's tall when its size is set. A radio's card, a segmented
// control's label or a filter chip turns on the same way, and a custom checkbox or radio dot is as tall
// as it's wide: none of them is a switch, and its off state painted dark would read as on. Nor is a
// role="switch" row that holds its label beside the track it draws.
const isTrack = (node: HtmlElement, page: Page) => {
    if (node.attributes.get("role") !== "switch") {
        if (!node.classes.some((name) => /(^|:)peer-checked:!?(bg-|c-)/.test(name))) return false
        if (/^radio$/i.test(peerOf(node)?.attributes.get("type") ?? "")) return false
    }
    if (elementsOf(node).some((inner) => ownText(inner) && !page.styles.get(inner)?.hidden)) return false
    const { width, height } = boxSize(node)
    return width === null || height === null || width > height
}

// Tailwind 4's border classes: a width (border, border-2, border-[1px]) sets border-style to the
// --tw-border-style a style class (border-none, border-solid) sets, solid when none does
const BORDER_WIDTH_CLASS = /^border(?:-(\d+(?:\.\d+)?)|-\[(\d*\.?\d+(?:px|rem)|thin|medium|thick)\])?$/
const BORDER_STYLE_CLASS = /^border-(none|hidden|solid|dashed|dotted|double)$/
// A CSS border width in px (1px, thin, 0.0625rem), its narrowest side's when it gives several
const BORDER_KEYWORD: Record<string, number> = { thin: 1, medium: 3, thick: 5 }
const borderPx = (value: string) => Math.min(...value.trim().split(/\s+/).map((part) => BORDER_KEYWORD[part.toLowerCase()] ?? parseFloat(part) * (/rem$/i.test(part) ? 16 : 1)))
const hides = (line: string) => line.trim().split(/\s+/).some((part) => /^(?:none|hidden)$/i.test(part))

// A track's border classes that apply when off, in the order they apply: the last of a kind wins, one
// with the ! over any without (a state's, a knob's after:, never)
const borderClassesOf = (node: HtmlElement, page: Page) => {
    const style = page.styles.get(node)!
    const variable = (name: string) => style.variables.get(name) ?? null
    const attribute = (name: string) => node.attributes.get(name)
    return node.classes
        .map((name) => ({ name, base: (splitOutside(name, ":").pop() ?? "").replace(/^!|!$/g, ""), ...utility(name, page.width, variable, attribute) }))
        .filter((item) => item.applies && (BORDER_WIDTH_CLASS.test(item.base) || BORDER_STYLE_CLASS.test(item.base)))
        .sort((a, b) => Number(a.important) - Number(b.important) || a.rank - b.rank || compareClassNames(a.base, b.base))
}

// The --tw-border-style a track's classes set, which every border class of its draws with
const twBorderStyle = (node: HtmlElement, page: Page) => {
    const style = borderClassesOf(node, page).findLast(({ base }) => BORDER_STYLE_CLASS.test(base))
    return style ? BORDER_STYLE_CLASS.exec(style.base)![1] : "solid"
}

// A track's classes once the repair has swapped its gray lines for the contract's border color, as the
// gray-line warning on the same page tells it to (border-gray-300 for c-border, or for
// border-[var(--c-border)] beside another border color); those in the palette aren't swapped
const withLinesSwapped = (node: HtmlElement, page: Page, contract: DesignContract) => {
    const palette = new Set(Object.values(contract.colors).map((hex) => hex.toUpperCase()))
    const borders = node.classes.map(ownBorderColor).filter((found) => found !== null)
    const otherBorder = borders.length > 1 || borders.some((found) => found.variant)
    return node.classes.map((name) => {
        if (!isNeutralLine(name) || isStateClass(name)) return name
        const color = utility(name, page.width).colors[0]?.color
        return color && !palette.has(toHex(color)) ? lineReplacement(name, otherBorder) ?? name : name
    })
}

// A track with its own border that shows on the card: a 1px line is enough to show where the switch is,
// if, drawn over the card, it's as far from it as a track would have to be (border-transparent or
// border-black/5 doesn't set it apart). Its width and style as the browser draws them: Tailwind's last
// width class (border-2 after border-0, which comes after border), drawn in the --tw-border-style its
// style classes set (border-none hides even an !border, unless an !border-solid pins it); the page's own
// CSS wins over a class without the !, a class with the ! over the CSS, and an inline style with the !
// over both. A border-top alone doesn't outline it. Its color as drawn once the same repair has swapped
// its gray lines for the contract's border color: whatever wins then, a later class, a dark: one, the
// page's CSS or an inline style, as the browser picks it.
const bordered = (node: HtmlElement, page: Page, below: Rgba, contract: DesignContract) => {
    const style = page.styles.get(node)!
    const classes = borderClassesOf(node, page)
    const widthClass = classes.findLast(({ base }) => BORDER_WIDTH_CLASS.test(base))
    const styleClass = classes.findLast(({ base }) => BORDER_STYLE_CLASS.test(base))
    const tw = twBorderStyle(node, page)
    const classWidth = widthClass ? (([, px, arbitrary]) => (px !== undefined ? Number(px) : arbitrary !== undefined ? borderPx(arbitrary) : 1))(BORDER_WIDTH_CLASS.exec(widthClass.base)!) : undefined
    // An inline style with the ! wins over everything
    let [pinnedWidth, pinnedLine]: (string | undefined)[] = [undefined, undefined]
    for (const { property, value } of parseDeclarations(node.attributes.get("style") ?? "").filter(({ important }) => important)) {
        if (property === "border-width") pinnedWidth = value
        else if (property === "border-style") pinnedLine = value
        else if (property === "border") {
            const parts = splitOutside(value.trim().replace(/\s+/g, " "), " ").filter(Boolean)
            pinnedLine = parts.find((part) => BORDER_STYLE_CLASS.test(`border-${part.toLowerCase()}`)) ?? "none"
            pinnedWidth = hides(pinnedLine) ? "0" : parts.find((part) => /^(?:\d|\.|thin|medium|thick)/i.test(part)) ?? "medium"
        }
    }
    const [cssWidth, cssLine] = [style.values.get("border-width"), style.values.get("border-style")]
    const important = Boolean(widthClass?.important || styleClass?.important)
    const width = pinnedWidth !== undefined ? borderPx(pinnedWidth)
        : widthClass?.important ? classWidth!
            : cssWidth !== undefined ? borderPx(cssWidth)
                : classWidth ?? 0
    const line = pinnedLine ?? (important ? tw : cssLine ?? tw)
    if (!(width > 0) || hides(line)) return false
    const parent = page.styles.get(node.parent!)!
    // The contract's border color as the gray-line warning has it declared when the page doesn't
    const variables = parent.variables.has("--c-border") ? parent : { ...parent, variables: new Map([...parent.variables, ["--c-border", contract.colors.border]]) }
    const repaired = styleWithClasses(node, withLinesSwapped(node, page, contract), variables, page.sheet, page.width)
    const written = repaired.values.get("border-color") ?? ""
    const color = /^\s*currentcolor\s*$/i.test(written) ? repaired.color : parseColor(written) ?? colorsIn(written)[0]?.color
    return Boolean(color) && contrastRatio(toHex(over(color!, below)), toHex(below)) >= MIN_TRACK_CONTRAST
}

// How far an off track has to stand from the color it turns on to, or off and on look alike
export const MIN_ON_OFF_CONTRAST = 2

// The OKLCH chroma under which a color reads as a gray, not a color: how far from gray it looks, alike at
// any lightness. Tailwind's slates (slate-500 is 0.041) and run 5's warm beiges (#CDBFB2, 0.024) are
// neutral; run 4's muted green primary (#4F6F52, 0.059) and its tan accent (#C9A27E, 0.067) aren't.
export const NEUTRAL_CHROMA = 0.05
const neutral = (hex: string) => rgbToOklch(parseColor(hex)!).chroma < NEUTRAL_CHROMA

// Contract colors an off track can be drawn in, in order: neutrals only. Secondary may be any hue (green on
// run 5's contract, where an off switch would read as on), and primary and accent are what "on" looks like.
const TRACK_ROLES = ["border", "input", "mutedForeground"] as const
// How much of the muted text color a tint toward the card takes, %, tried in order when no role will do
const TRACK_TINTS = [20, 25, 30, 35, 40, 45, 50, 55, 60] as const

// The contract role each .c-* fill class paints
const FILL_ROLE: Record<string, ColorRole> = { ...Object.fromEntries(Object.entries(BACKGROUND_CLASS).map(([role, name]) => [name, role as ColorRole])), "c-input-bg": "input" }

// A bg- class whose color can't be read here but that paints a fill all the same: a variable the page
// doesn't declare (bg-[var(--c-border)], bg-(--c-border)), or a color-mix() of one. Declared later, by
// the repair or by hand, it paints, and it can win over a class put beside it.
const UNREAD_FILL = /^bg-(?:\[(?:color:)?(?:var|color-mix)\(.*\)\]|\(--[\w-]+\))(?:\/.+)?$/

// The classes that paint a track's fill, for a fix to replace: its .c-* fills and bg- utilities that
// aren't for a state, every one, since one left beside the new class can win over it (a .c-* class is
// unlayered, and Tailwind puts bg-white after bg-[…]), and those under a variant its own attributes hold
// when off (aria-[checked=false]:, data-[state=unchecked]:), which win over a plain class. [] when the
// track has no fill (a class added paints it); null when its background is set by the page's own CSS
// (other than a .c-* class's rule) or an inline style, which a class beside it can't win over.
const fillsOf = (node: HtmlElement, page: Page): string[] | null => {
    const style = page.styles.get(node)!
    const variable = (name: string) => style.variables.get(name) ?? null
    const attribute = (name: string) => node.attributes.get(name)
    const elsewhere = /(^|;)\s*background/i.test(node.attributes.get("style") ?? "")
        || page.sheet.rules.some((rule) => !/(?:^|[\s>+~])\.c-[\w-]+$/.test(rule.text) && rule.declarations.some((declaration) => /^background(?:-color)?$/.test(declaration.property)) && matchesSelector(node, rule.selector))
    if (elsewhere) return null
    return node.classes.filter((name) => {
        if (FILL_ROLE[name]) return true
        if (isStateClass(name)) return false
        const found = utility(name, page.width, variable, attribute)
        const base = (splitOutside(name, ":").pop() ?? "").replace(/^!|!$/g, "")
        return found.applies && (found.colors.some((entry) => entry.property === "background-color") || UNREAD_FILL.test(base))
    })
}

// A list as written: a, b and c
const listed = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`)

// The variants a track's on fill is written under: peer-checked: on a track beside its checkbox, checked:
// on a checkbox drawn as the track, and aria-checked: or data-[state=checked]: on a role="switch"
const ON_VARIANT = /^(?:peer-checked|checked|aria-checked|aria-\[checked=true\]|data-\[state=checked\]|data-checked)$/

// A page rule read as on: its selector with :checked and an on attribute ([aria-checked="true"],
// [data-state=checked]) taken out, whether its own element has to be checked, and its specificity counting a
// :checked; null for a rule with no on state, or one only when not checked. Read once per rule, not per track.
type OnRule = { selector: NonNullable<ReturnType<typeof parseSelector>>; checksItself: boolean; specificity: number } | null
const ON_RULES = new WeakMap<StyleRule, OnRule>()
const onRuleOf = (rule: StyleRule): OnRule => {
    if (ON_RULES.has(rule)) return ON_RULES.get(rule)!
    const on = rule.text.replace(/:checked\b/gi, "").replace(/\[\s*(aria-checked|data-state)\s*=\s*(["']?)(?:true|checked)\2\s*\]/gi, "[$1]")
    const subject = splitOutside(rule.text.trim().replace(/\s*([>+~])\s*/g, " "), " ").pop() ?? ""
    const selector = /:not\([^)]*checked/i.test(rule.text) || on === rule.text ? null : parseSelector(on)
    const read = selector && { selector, checksItself: /:checked\b/i.test(subject), specificity: rule.specificity + 100 * (rule.text.match(/:checked\b/gi)?.length ?? 0) }
    ON_RULES.set(rule, read)
    return read
}

// The color a track turns on to: its on fill (peer-checked:!bg-[var(--c-primary)], checked:!bg-…,
// aria-checked:!bg-…, or peer-checked:c-primary-bg, which a check of its own says never shows), drawn
// over its card, or the contract's color for a variable the page doesn't declare yet (the check for that
// has it declared); the contract's primary when it has none (a role="switch" a script paints)
const onColorOf = (node: HtmlElement, page: Page, contract: DesignContract, below: Rgba) => {
    const style = page.styles.get(node)!
    const variable = (name: string) => style.variables.get(name) ?? null
    for (const name of node.classes) {
        const parts = splitOutside(name, ":")
        const base = (parts.pop() ?? "").replace(/^!|!$/g, "")
        if (parts.length !== 1 || !ON_VARIANT.test(parts[0])) continue
        if (FILL_ROLE[base]) return contract.colors[FILL_ROLE[base]].toUpperCase()
        const fill = utility(base, page.width, variable).colors.find((entry) => entry.property === "background-color")
        if (fill) return toHex(over(fill.color, below))
        const named = /^bg-(?:\[(?:color:)?var\(\s*(--c-[\w-]+)\s*\)\]|\((--c-[\w-]+)\))$/.exec(base)
        const color = named ? (contract.colors as Record<string, string>)[roleOfVariable(named[1] ?? named[2])] : undefined
        if (color) return color.toUpperCase()
    }
    // Or the page's own CSS for it when on (input:checked + .slider, .toggle[aria-checked="true"]): of the
    // rules that match it read as on, the one the cascade picks, by specificity (a :checked counts, though
    // the check reads it as a state the page is never in) and then order. A :checked on the track itself
    // only when it's an input; a <div> is never checked. And only when it wins over the track's off fill:
    // an inline style, an !bg- class or a stronger rule for it keeps the fill when on.
    const background = ({ property }: { property: string }) => /^background(?:-color)?$/.test(property)
    let best: { declaration: Declaration; specificity: number; order: number } | null = null
    for (const rule of page.sheet.rules) {
        const read = onRuleOf(rule)
        if (!read || (read.checksItself && node.tag !== "input")) continue
        const declaration = matchesSelector(node, read.selector) ? rule.declarations.findLast(background) : undefined
        if (!declaration) continue
        const { specificity } = read
        const beats = (other: { declaration: Declaration; specificity: number; order: number }) =>
            declaration.important !== other.declaration.important ? declaration.important : specificity !== other.specificity ? specificity > other.specificity : rule.order > other.order
        if (!best || beats(best)) best = { declaration, specificity, order: rule.order }
    }
    if (best) {
        const winner = best
        const inline = parseDeclarations(node.attributes.get("style") ?? "").filter(background)
        const pinned = node.classes.some((name) => {
            const found = utility(name, page.width, variable, (attribute) => node.attributes.get(attribute))
            return found.applies && found.important && found.colors.some((entry) => entry.property === "background-color")
        })
        const offRules = page.sheet.rules.filter((rule) => matchesSelector(node, rule.selector) && rule.declarations.some(background))
        const shows = !pinned
            && inline.every((declaration) => winner.declaration.important && !declaration.important)
            && offRules.every((rule) => {
                const declaration = rule.declarations.findLast(background)!
                return winner.declaration.important !== declaration.important ? winner.declaration.important
                    : winner.specificity !== rule.specificity ? winner.specificity > rule.specificity : winner.order > rule.order
            })
        const value = shows ? resolveVariables(winner.declaration.value, style.variables) : ""
        const color = parseColor(value) ?? colorsIn(value)[0]?.color
        if (color) return toHex(over(color, below))
    }
    return contract.colors.primary.toUpperCase()
}

type OffTrack = { node: HtmlElement; track: string; surface: string; on: string }
// The card a track sits on and the color it turns on to
type TrackPair = { surface: string; on: string }
// A contract color for an off track, its outline or its knob: as a class's arbitrary value, as CSS, and its color
type TrackColor = { arbitrary: string; value: string; hex: string }
type TrackFix =
    | { kind: "fill"; color: TrackColor }
    // The card's own color with a 1px gray outline that shows on the card
    | { kind: "outline"; stroke: TrackColor }
    // Nothing will do: the card's own color would show by itself on a colored band (shown) and look like a
    // color there, look like on, or stand past on, heavier than it; outlined where it doesn't show, it would
    // look like on or like a color; or no gray outline shows on the card
    | { kind: "lost"; band: (TrackPair & { reason: "color" | "alike" | "heavier"; shown: boolean }) | null }

// Each card and on color the tracks have, once
const pairsOf = (tracks: TrackPair[]) => [...new Map(tracks.map(({ surface, on }) => [`${surface}|${on}`, { surface, on }])).values()]
// An on color that's pale on its card (under 2:1, #5EEAD4 on white), which an off track may go past
const paleOn = ({ surface, on }: TrackPair) => contrastRatio(on, surface) < MIN_ON_OFF_CONTRAST
// On the card's side of the pair's on color (lighter than on, on a light card), not past it
const cardSide = (hex: string, { surface, on }: TrackPair) => Math.sign(luminance(hex) - luminance(on)) === Math.sign(luminance(surface) - luminance(on))

// The contract colors an off track, its outline or its knob may take: the card's, the roles', and the
// muted text color mixed toward the card. Usable when a gray that isn't the primary or the accent, which
// are what on looks like.
const trackColors = (contract: DesignContract) => {
    const avoid = new Set([contract.colors.primary, contract.colors.accent].map((hex) => hex.toUpperCase()))
    const [card, muted] = [contract.colors.card.toUpperCase(), contract.colors.mutedForeground.toUpperCase()]
    const role = (name: ColorRole): TrackColor => ({ arbitrary: `var(--c-${kebab(name)})`, value: `var(--c-${kebab(name)})`, hex: contract.colors[name].toUpperCase() })
    const tints = TRACK_TINTS.map((share): TrackColor => ({
        arbitrary: `color-mix(in_srgb,var(--c-muted-foreground)_${share}%,var(--c-card))`,
        value: `color-mix(in srgb, var(--c-muted-foreground) ${share}%, var(--c-card))`,
        hex: toHex(parseColor(`color-mix(in srgb, ${muted} ${share}%, ${card})`)!),
    }))
    return { card, role, tints, usable: (hex: string) => neutral(hex) && !avoid.has(hex) }
}

// What to draw off tracks in, so each shows on its card (1.4:1) and stands 2:1 from the color it turns on
// to, never past an on color that's a mid-tone, heavier than it. A solid gray fill first: the first
// contract color (--c-border, --c-input, --c-muted-foreground), then the muted text color mixed toward the
// card, as little of it as does, on the card's side of every on color (lighter than on, on a light card).
// Only past an on color that's itself pale on its card (under 2:1, #5EEAD4 on white) may it go the other
// way, darker. When the card and on are too close for a fill between them (under about 2.8:1, 1.4 × 2: run
// 5's beige card and its terracotta on, 2.21:1), the track takes the card's own color with a 1px gray
// outline, the faintest that shows on the card. When even that won't do, nothing in the contract does.
const trackFix = (tracks: TrackPair[], contract: DesignContract): TrackFix => {
    const pairs = pairsOf(tracks)
    const { card, role, tints, usable } = trackColors(contract)
    const onCard = (hex: string, among = pairs) => Math.min(...among.map(({ surface }) => contrastRatio(hex, surface)))
    const fromOn = (hex: string) => Math.min(...pairs.map(({ on }) => contrastRatio(hex, on)))
    const fills = [...TRACK_ROLES.map(role), ...tints].filter(({ hex }) => usable(hex) && onCard(hex) >= MIN_TRACK_CONTRAST && fromOn(hex) >= MIN_ON_OFF_CONTRAST)
    // Past a pale on color first; on the card's side of any other, always
    const fill = fills.find(({ hex }) => pairs.every((pair) => cardSide(hex, pair) !== paleOn(pair)))
        ?? fills.find(({ hex }) => pairs.every((pair) => paleOn(pair) || cardSide(hex, pair)))
    if (fill) return { kind: "fill", color: fill }
    // The card's own color, outlined. Where that color shows by itself (a track on a colored band), it has
    // to look off there as a fill would, on the card's side of on, and needs no outline; where it doesn't,
    // the outline has to show, on the card's side of an on color that isn't pale
    const shown = pairs.filter(({ surface }) => contrastRatio(card, surface) >= MIN_TRACK_CONTRAST)
    const reasonOn = (pair: TrackPair): "color" | "alike" | "heavier" | null => (!usable(card) ? "color" : contrastRatio(card, pair.on) < MIN_ON_OFF_CONTRAST ? "alike" : !paleOn(pair) && !cardSide(card, pair) ? "heavier" : null)
    const band = shown.map((pair) => ({ ...pair, reason: reasonOn(pair) })).find((pair) => pair.reason !== null)
    if (band) return { kind: "lost", band: { ...band, reason: band.reason!, shown: true } }
    const hidden = pairs.filter(({ surface }) => contrastRatio(card, surface) < MIN_TRACK_CONTRAST)
    if (hidden.length === 0) return { kind: "fill", color: role("card") }
    // Where it takes the outline, the card's own color has to stand 2:1 from on too (an on color pale on its
    // card, or a track on the page's background, which the card's color is close to and on isn't), and be a
    // gray where it isn't the very color the track sits on
    const close = hidden.map((pair) => ({ ...pair, reason: contrastRatio(card, pair.on) < MIN_ON_OFF_CONTRAST ? "alike" as const : card !== pair.surface && !usable(card) ? "color" as const : null }))
        .find((pair) => pair.reason !== null)
    if (close) return { kind: "lost", band: { ...close, reason: close.reason!, shown: false } }
    // The faintest that shows, a role before a tint as faint
    const [stroke] = [role("border"), role("input"), ...tints, role("mutedForeground")]
        .filter(({ hex }) => usable(hex) && onCard(hex, hidden) >= MIN_TRACK_CONTRAST && hidden.every((pair) => paleOn(pair) || cardSide(hex, pair)))
        .sort((a, b) => onCard(a.hex, hidden) - onCard(b.hex, hidden))
    return stroke ? { kind: "outline", stroke } : { kind: "lost", band: null }
}

// The variant a track's on fill is written under (peer-checked, aria-checked, …), or null
// The variant a track turns on with: its on class's, or, when the page's own CSS turns it on, its markup's
// (aria-checked: on a role="switch" with aria-checked, data-[state=checked]: on one with data-state,
// checked: on a checkbox drawn as the track, peer-checked: on a box beside its checkbox)
const onVariantOf = (node: HtmlElement) => node.classes.map((name) => splitOutside(name, ":")).find((parts) => parts.length === 2 && ON_VARIANT.test(parts[0]))?.[0]
    ?? (node.attributes.get("role") === "switch"
        ? node.attributes.has("aria-checked") ? "aria-checked" : node.attributes.has("data-state") ? "data-[state=checked]" : null
        : node.tag === "input" ? "checked" : peerOf(node) ? "peer-checked" : null)
// The class a track's on fill is (peer-checked:!bg-[var(--c-accent)]), or null
const onClassOf = (node: HtmlElement) => node.classes.find((name) => {
    const parts = splitOutside(name, ":")
    return parts.length === 2 && ON_VARIANT.test(parts[0]) && /^!?(?:bg-|c-)/.test(parts[1])
}) ?? null

// An off switch track has to show where the switch is and look off. Three ways it doesn't, read from
// the contract's colors as declared: the same tone as its card (c-muted-bg on a near-white card), unless
// a border sets it apart; a color (the primary, the accent, a green), so the off switch looks on; or too
// close to the color it turns on to, so off and on look alike. Warnings, but ones the repair is sent for
// when the fix is a class swap in place.
const trackIssues = (page: Page, contract: DesignContract): Issue[] => {
    const found: Record<"faint" | "looks-on" | "alike", (OffTrack & { ratio: number })[]> = { faint: [], "looks-on": [], alike: [] }
    const [primary, accent] = [contract.colors.primary.toUpperCase(), contract.colors.accent.toUpperCase()]
    for (const node of page.all) {
        if (!isTrack(node, page) || node.attributes.get("aria-checked") === "true" || node.attributes.get("data-state") === "checked") continue
        const style = page.styles.get(node)!
        const below = node.parent ? page.styles.get(node.parent)?.surface : null
        if (style.hidden || !style.surface || !below) continue
        const [track, surface] = [toHex(style.surface), toHex(below)]
        const off = { node, track, surface, on: onColorOf(node, page, contract, below) }
        const ratio = contrastRatio(track, surface)
        // A fill the card hides: a border that shows draws the switch, or nothing does. Drawn, it still has
        // to look off, a gray 2:1 from on, unless it's the very color of its card (an outlined track's),
        // which looks empty rather than on.
        if (ratio < MIN_TRACK_CONTRAST && !bordered(node, page, below, contract)) found.faint.push({ ...off, ratio })
        else if (track !== surface && (!neutral(track) || track === primary || track === accent)) found["looks-on"].push({ ...off, ratio })
        else if (contrastRatio(track, off.on) < MIN_ON_OFF_CONTRAST) found.alike.push({ ...off, ratio: contrastRatio(track, off.on) })
    }
    const all = [...found.faint, ...found["looks-on"], ...found.alike]
    if (all.length === 0) return []
    const colors = trackColors(contract)
    // One fill for every one of them, so the switches on a page agree, when one does for all
    const pooled = trackFix(all, contract)
    // The tracks that share a fix: all of a problem's, when one does for them. Otherwise each card and on
    // color's own (a switch on a dark band, or one turning on to a pale accent, beside a card's), so none
    // takes a fix past its on color, or an outline it has no need of, for another's sake; those whose own
    // fix is the same together.
    const partsOf = <T extends OffTrack>(tracks: T[]): { tracks: T[]; fix: TrackFix }[] => {
        const whole = pooled.kind === "fill" ? pooled : trackFix(tracks, contract)
        const byPair = new Map<string, T[]>()
        for (const track of tracks) byPair.set(`${track.surface}|${track.on}`, [...(byPair.get(`${track.surface}|${track.on}`) ?? []), track])
        if (whole.kind === "fill" || byPair.size === 1) return [{ tracks, fix: whole }]
        const own = [...byPair.values()].map((group) => ({ tracks: group, fix: trackFix(group, contract) }))
        if (whole.kind === "outline" && own.every(({ fix }) => fix.kind === "outline")) return [{ tracks, fix: whole }]
        const parts = new Map<string, { tracks: T[]; fix: TrackFix }>()
        for (const part of own) {
            const same = part.fix.kind === "fill" ? part.fix.color.hex : part.fix.kind === "outline" ? `outline ${part.fix.stroke.hex}` : "lost"
            const kept = parts.get(same)
            if (kept) kept.tracks.push(...part.tracks)
            else parts.set(same, { tracks: [...part.tracks], fix: part.fix })
        }
        return [...parts.values()]
    }
    const declared = declaredVariables(page)
    // An !border-solid beside a border the fix adds, when a border-none or border-hidden on a track would
    // hide it: those set the --tw-border-style that even an !border draws with
    const solidFor = (tracks: OffTrack[]) => (tracks.some(({ node }) => hides(twBorderStyle(node, page))) ? " !border-solid" : "")
    // Where the tracks are; and, when a problem's tracks take fixes of their own, the classes they turn on
    // with, which tell apart switches in one place
    const where = (tracks: OffTrack[], apart: boolean) => {
        const at = [...new Set(tracks.map(({ node }) => nearestLandmark(node) ?? describeElement(node)))].slice(0, 3).join(", ")
        const ons = apart ? [...new Set(tracks.map(({ node }) => onClassOf(node)).filter((name) => name !== null))] : []
        return `${tracks.length} switch track${tracks.length === 1 ? "" : "s"} (in ${at}${ons.length > 0 ? `, turning on with ${listed(ons)}` : ""})`
    }
    // The fix written for the tracks: the class in place of their fills, every track's, every one, since
    // one left beside it can win over it (a .c-* class is unlayered, and Tailwind puts bg-white after
    // bg-[…]). A fill from the page's own CSS or an inline style is changed where it's set. An outlined
    // track's knob takes a gray when off, since a white or card-colored knob is lost on a track the card's
    // own color. Its figures are for these tracks' own cards and on colors. Sent to the repair when it's a
    // class swap: not when nothing in the contract does.
    const draw = ({ tracks, fix }: { tracks: OffTrack[]; fix: TrackFix }) => {
        const [first] = tracks
        const pairs = pairsOf(tracks)
        const ons = [...new Set(pairs.map(({ on }) => on))]
        const onColor = ons.length === 1 ? `the on color ${ons[0]}` : `the on colors ${listed(ons)}`
        const onCard = (hex: string, among = pairs) => Math.min(...among.map(({ surface }) => contrastRatio(hex, surface)))
        const fromOn = (hex: string) => Math.min(...pairs.map(({ on }) => contrastRatio(hex, on)))
        const each = tracks.map(({ node }) => fillsOf(node, page))
        const fills = each.some((list) => list === null) ? null : [...new Set(each.flatMap((list) => list ?? []))]
        if (fix.kind === "lost") {
            const shown = fix.band && `the card's own color (${colors.card}) with an outline would show by itself on ${fix.band.surface}`
            const why = !fix.band ? `nor does a 1px gray outline show on the card at ${MIN_TRACK_CONTRAST}:1`
                : !fix.band.shown ? fix.band.reason === "alike"
                    ? `the card's own color (${colors.card}), outlined, would be ${contrastRatio(colors.card, fix.band.on).toFixed(2)}:1 from ${fix.band.on}, so off and on would look alike`
                    : `the card's own color (${colors.card}), outlined, would look like a color on ${fix.band.surface}, not a gray`
                : fix.band.reason === "alike" ? `${shown}, ${contrastRatio(colors.card, fix.band.on).toFixed(2)}:1 from ${fix.band.on}, so off and on would look alike there`
                    : fix.band.reason === "heavier" ? `${shown}, past ${fix.band.on} and heavier than it there`
                        : `${shown} and look like a color there, not a gray`
            return { text: `Nothing in the contract draws an off track there that shows on its card at ${MIN_TRACK_CONTRAST}:1 and stands ${MIN_ON_OFF_CONTRAST}:1 from ${(fix.band ?? first).on} on the card's side of it, and ${why}: set the switch on a card of its own, or turn it on to a color further from its card`, repairable: false, outlined: false }
        }
        const replaced = !fills?.length ? ""
            : fills.length > 1 ? ` in place of its ${listed(fills)}, all of them, since one left beside it can win over it`
                : ` in place of its ${fills[0]}${fills[0].startsWith("c-") ? ", which would win over it" : ""}`
        if (fix.kind === "fill") {
            const swap = `bg-[${fix.color.arbitrary}]`
            const color = `(${fix.color.hex}, ${onCard(fix.color.hex).toFixed(2)}:1 on the card, ${fromOn(fix.color.hex).toFixed(2)}:1 from ${onColor})`
            const note = declarationNote(swap, declared, contract)
            const text = fills === null
                ? `Draw the off track in ${fix.color.value} ${color}: its fill comes from the page's own CSS or an inline style, so change it there, since a class beside it would lose${note}`
                : `Draw the off track in ${swap} ${color}${replaced}${note}`
            return { text, repairable: fills !== null, outlined: false }
        }
        // Why an outline: too little room between the card and on for a fill, or no gray that fits there
        const rooms = pairs.map(({ surface, on }) => contrastRatio(surface, on))
        const why = rooms.every((room) => room >= MIN_ON_OFF_CONTRAST && room < MIN_TRACK_CONTRAST * MIN_ON_OFF_CONTRAST)
            ? `${pairs.length === 1 ? `the card and the on color ${first.on} are ${rooms[0].toFixed(2)}:1 apart` : `each card and its on color (${listed(ons)}) are under ${(MIN_TRACK_CONTRAST * MIN_ON_OFF_CONTRAST).toFixed(1)}:1 apart`}, too close for a fill between them that shows on the card at ${MIN_TRACK_CONTRAST}:1 and stands ${MIN_ON_OFF_CONTRAST}:1 from on`
            : `no neutral fill in the contract shows on the card at ${MIN_TRACK_CONTRAST}:1 and stands ${MIN_ON_OFF_CONTRAST}:1 from ${onColor}${rooms.every((room) => room >= MIN_ON_OFF_CONTRAST) ? " on the card's side of it" : ""}`
        const hidden = pairs.filter(({ surface }) => contrastRatio(colors.card, surface) < MIN_TRACK_CONTRAST)
        const stroke = `!border${solidFor(tracks)} !border-[${fix.stroke.arbitrary}]`
        // A gray knob that shows on the card-colored track: the muted text color, or as much of it toward
        // the card as is a gray when it's itself a color (#606F9D, from a navy text color); the outline's
        // own color at the least
        const knob = [colors.role("mutedForeground"), ...[...colors.tints].reverse()].find(({ hex }) => colors.usable(hex) && contrastRatio(hex, colors.card) >= MIN_TRACK_CONTRAST) ?? fix.stroke
        const knobClass = `bg-[${knob.arbitrary}]`
        // Each track's own on variant: one named for all only when they all turn on with it
        const turns = tracks.map(({ node }) => onVariantOf(node))
        const variants = [...new Set(turns.filter((variant) => variant !== null))]
        const note = declarationNote(`bg-[var(--c-card)] ${stroke} ${knobClass}`, declared, contract)
        const color = `(${colors.card}, the card's own color, outlined: ${why})`
        const shows = `(${fix.stroke.hex}, ${onCard(fix.stroke.hex, hidden).toFixed(2)}:1 on the card)`
        // Only when off: on the on color, the knob keeps the fill it had
        const thumb = fills === null
            ? `. Give its knob a neutral fill when off too, ${knob.value} (${knob.hex}), set where its white or card-colored fill is set, and keep that fill when on, so the handle shows on the card-colored track`
            : `. Give its knob a neutral fill when off, ${knobClass} (${knob.hex}), in place of its white or card-colored fill, and keep that fill when on${variants.length === 1 && !turns.includes(null) ? ` (for a white knob drawn with after:, after:${knobClass} ${variants[0]}:after:!bg-white in place of after:bg-white)`
                : variants.length > 0 ? ` (for a white knob drawn with after:, in place of after:bg-white, ${variants.map((variant) => `after:${knobClass} ${variant}:after:!bg-white on a track that turns on with ${variant}:`).join(", ")})` : ""}, so the handle shows on the card-colored track`
        const text = fills === null
            ? `Draw the off track in var(--c-card) ${color}, with a 1px solid ${fix.stroke.value} border ${shows}: its fill comes from the page's own CSS or an inline style, so change it there, since a class beside it would lose${note}${thumb}`
            : `Draw the off track in bg-[var(--c-card)] ${color}${replaced}, with a 1px outline: ${stroke} ${shows}${note}${thumb}`
        return { text, repairable: fills !== null, outlined: true }
    }
    const issues: Issue[] = []
    for (const problem of ["faint", "looks-on", "alike"] as const) {
        if (found[problem].length === 0) continue
        // A part's tracks a class fills apart from those the page's own CSS or an inline style fills, since
        // their fixes are written apart: a class swap, or a change where the CSS sets it
        const parts = partsOf(found[problem]).flatMap((part) => {
            const css = part.tracks.filter(({ node }) => fillsOf(node, page) === null)
            return css.length === 0 || css.length === part.tracks.length ? [part] : [{ ...part, tracks: part.tracks.filter((track) => !css.includes(track)) }, { ...part, tracks: css }]
        })
        for (const part of parts) {
            const [first] = part.tracks
            const { text, repairable, outlined } = draw(part)
            // A part of a problem whose tracks need different fixes: its card and on color tell it apart
            const apart = parts.length > 1 ? `|${first.surface}|${first.on}${fillsOf(first.node, page) === null && parts.some((other) => other !== part && other.tracks[0].surface === first.surface && other.tracks[0].on === first.on) ? "|css" : ""}` : ""
            const issue = { kind: "switch-track" as const, severity: "warning" as const, count: part.tracks.length, regions: regionsOf(part.tracks.map(({ node }) => node)) }
            if (problem === "faint") {
                // A 1px border does as well, when the contract's border color is a gray that shows on their
                // cards, on the card's side of on as an outline would be, and the fill it keeps looks off: a gray
                // 2:1 from on. With the !, since a border color or a border-0 already on the track, or the
                // page's own border: 0, would win over it, and with !border-solid past a border-none.
                const border = colors.role("border")
                const partPairs = pairsOf(part.tracks)
                const onCards = Math.min(...partPairs.map(({ surface }) => contrastRatio(border.hex, surface)))
                const kept = part.tracks.every(({ track, on }) => neutral(track) && track !== primary && track !== accent && contrastRatio(track, on) >= MIN_ON_OFF_CONTRAST)
                const offer = kept && colors.usable(border.hex) && onCards >= MIN_TRACK_CONTRAST && partPairs.every((pair) => paleOn(pair) || cardSide(border.hex, pair))
                    ? ` Or instead keep the track's fill and give the track a 1px border: !border${solidFor(part.tracks)} !border-[var(--c-border)] (${border.hex}, ${onCards.toFixed(2)}:1)${declarationNote("!border-[var(--c-border)]", declared, contract)}${outlined ? ", with its knob as it is" : ""}.`
                    : ""
                issues.push({
                    ...issue,
                    ...(repairable || offer ? { repairable: true } : {}),
                    key: `switch-track|faint|${first.track}|${first.surface}${apart}`,
                    message: `${where(part.tracks, parts.length > 1)} ${first.ratio.toFixed(2)}:1 against the card when off (${first.track} on ${first.surface}), under ${MIN_TRACK_CONTRAST}:1, so the switch barely shows. ${text}.${offer}`,
                })
            } else if (problem === "looks-on") {
                const what = first.track === primary ? "the primary color" : first.track === accent ? "the accent color" : "a color, not a gray"
                issues.push({
                    ...issue,
                    ...(repairable ? { repairable: true } : {}),
                    key: `switch-track|looks-on|${first.track}${apart}`,
                    message: `${where(part.tracks, parts.length > 1)} ${first.track} when off, ${what}, so the off switch looks on. ${text}.`,
                })
            } else {
                issues.push({
                    ...issue,
                    ...(repairable ? { repairable: true } : {}),
                    key: `switch-track|alike|${first.track}|${first.on}${apart}`,
                    message: `${where(part.tracks, parts.length > 1)} ${first.track} when off and ${first.on} when on, ${first.ratio.toFixed(2)}:1 apart, under ${MIN_ON_OFF_CONTRAST}:1, so off and on look alike. ${text}.`,
                })
            }
        }
    }
    return issues
}

// --- Proof that the page made up --------------------------------------------------------------------

// A figure, alone or with up to three words after it: 12k, 98%, $2M, 4.9, 10,000+, 14 varieties,
// 2-day dispatch, 30-day guarantee
const STAT = /^[+~]?[$€£¥]?\d[\d,.]*\s?(?:%|[kmb]|x|\+)?\+?(?:[-\s][a-z][a-z-]*){0,3}$/i
// A section that is proof by its title
const PROOF_TITLE = /\b(trusted|customers?|clients?|proof|results|numbers|by the numbers|testimonials?|reviews?|loved|why (?:us|choose))\b/i
// Pricing isn't proof: its prices are what's sold
const PRICING = /\b(?:pric(?:e|es|ing)|plans?|subscribe|subscriptions?|(?:per|a) (?:month|year|user|seat)|monthly|yearly|annually)\b|\/\s?(?:mo|month|yr|year)\b/i
// Numbers as written: 12k, 98%, $2,000, 4.9
const NUMBERS = /[$€£¥]?\d[\d,.]*(?:\s?%|[kmb]\+?(?![a-z])|\+)?/gi
const numberKey = (text: string) => text.toLowerCase().replace(/[\s,+]/g, "").replace(/\.$/, "")

const statLeaf = (node: HtmlElement) => STAT.test(ownText(node).trim())
// A stat tile: a figure and a short label, nothing else. A product card with its price isn't one: it
// has a name, a picture or a button too.
const statTile = (node: HtmlElement) => {
    const inside = elementsOf(node)
    return inside.some(statLeaf) && textContent(node).replace(/\s+/g, " ").trim().length <= 60 && !inside.some((inner) => /^(img|a|button|input|picture)$/.test(inner.tag))
}

// Whether inner is outer or inside it
const contains = (outer: HtmlElement, inner: HtmlElement) => {
    for (let at: HtmlElement | null = inner; at; at = at.parent) if (at === outer) return true
    return false
}

// A landing page's proof bands: a strip of two or more figures side by side, or a section titled as
// proof (Trusted by, Results), and never its pricing
const proofBands = (page: Page) => {
    const bands: HtmlElement[] = []
    const within = (node: HtmlElement) => bands.some((band) => contains(band, node))
    for (const node of page.all) {
        if (within(node) || isWithin(node, NOT_COPY)) continue
        const title = SECTION_TAGS.has(node.tag) ? elementsOf(node).find((inner) => /^h[1-4]$/.test(inner.tag)) : undefined
        const titled = title && PROOF_TITLE.test(textContent(title))
        const strip = elementChildren(node).filter(statTile).length >= 2
        // Pricing by the band's own words, or its section's title: not the whole section's text, where
        // one "plans" in a paragraph would hide a made-up stat strip
        let heading = title
        for (let at: HtmlElement | null = node; !heading && at && at.tag !== ROOT; at = at.parent) {
            if (SECTION_TAGS.has(at.tag)) heading = elementsOf(at).find((inner) => /^h[1-4]$/.test(inner.tag))
        }
        const words = (at: HtmlElement) => elementsOf(at).map(ownText).join(" ")
        if ((titled || strip) && !PRICING.test(words(node)) && !(heading && PRICING.test(words(heading)))) bands.push(node)
    }
    return bands
}

// A landing page's proof band, whose numbers must come from the request: the copy policy bans made-up
// stats, so a band of "10k+ customers, 98% satisfaction" the user never gave is invented.
const proofIssues = (page: Page, context: ValidationContext): Issue[] => {
    if (context.pageKind !== "landing") return []
    const bands = proofBands(page)
    const supplied = new Set([...[context.suppliedText ?? "", context.suppliedFigures ?? ""].join("\n").matchAll(NUMBERS)].map(([found]) => numberKey(found)))
    const invented = new Map<string, HtmlElement>()
    for (const band of bands) {
        for (const node of elementsOf(band)) {
            if (isWithin(node, NOT_COPY)) continue
            for (const [found] of ownText(node).matchAll(NUMBERS)) {
                if (!supplied.has(numberKey(found)) && !invented.has(found.trim())) invented.set(found.trim(), node)
            }
        }
    }
    if (invented.size === 0) return []
    const nodes = [...invented.values()]
    return [{
        kind: "proof",
        severity: "warning",
        key: "proof|figures",
        count: invented.size,
        regions: regionsOf(nodes),
        message: `The proof band has figures the request never gave: ${[...invented.keys()].slice(0, 5).map((figure) => `"${figure}"`).join(", ")} (in ${[...new Set(nodes.map((node) => nearestLandmark(node) ?? describeElement(node)))].slice(0, 3).join(", ")}). Use only numbers from the brief or the wireframe; with none, make the proof qualitative: a short "Customer quote" slot, a row of partner names, or three checklist claims with no numbers.`,
    }]
}

// --- Prices the request never gave ------------------------------------------------------------------

// An amount as written, its separators either way: 28, 1,234.50, 1.234,50, 28,00
const AMOUNT = String.raw`\d(?:[\d.,]*\d)?`
// Money as written: a symbol or a code before the amount ($28, € 9.50, £1,200, $2k, USD 45, Rs. 499) or
// after it (28 €, 45 USD). An amount after which a symbol may come is read from its first digit only, so
// a long run of digits and commas is tried once, not once per comma.
const MONEY = new RegExp(String.raw`(?:[$€£¥₹]|\b(?:USD|EUR|GBP|JPY|INR|Rs\.?)\s?)\s?${AMOUNT}(?:\s?[kmb](?![a-z]))?|(?<![\d.,])${AMOUNT}\s?(?:[€£¥₹]|(?:USD|EUR|GBP|JPY|INR)\b)`, "gi")
const AMOUNTS = new RegExp(String.raw`${AMOUNT}(?:\s?[kmb](?![a-z]))?`, "gi")
const AMOUNT_IN = new RegExp(String.raw`(${AMOUNT})\s?([kmb](?![a-z]))?`, "i")
const SCALES: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 }
// The amount a figure stands for, whatever its symbol or form: $28, 28, $28.00 and €28,00 are all 28,
// $2k is 2,000, 1,234 and 1.234 are 1,234, and 1,20,000 is 1,20,000 in lakhs (one kind of separator, the
// last group three digits and any between two or three), and 1 200 is 1,200 (see spacedAmounts)
const amountOf = (figure: string) => {
    const spaced = /^\D*?(\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?!\d)/.exec(figure)
    if (spaced) return Number(spaced[1].replace(/\D/g, ""))
    const [, run, scale] = AMOUNT_IN.exec(figure) ?? []
    if (run === undefined) return null
    const groups = run.split(/[.,]/)
    const rest = groups.slice(1)
    const thousands = new Set(run.replace(/\d/g, "")).size === 1 && rest.length > 0 && rest[rest.length - 1].length === 3 && rest.slice(0, -1).every((group) => group.length === 2 || group.length === 3) && !/^0/.test(groups[0])
    const at = Math.max(run.lastIndexOf(","), run.lastIndexOf("."))
    const value = thousands || at === -1 ? Number(run.replace(/[.,]/g, "")) : Number(`${run.slice(0, at).replace(/[.,]/g, "")}.${run.slice(at + 1)}`)
    return Number.isFinite(value) ? Math.round(value * (SCALES[(scale ?? "").toLowerCase()] ?? 1) * 100) / 100 : null
}
// Thousands set apart by spaces (1 200, 12 500): read whole, from a run of three-digit groups
const SPACED = /\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)/g
// The amounts the request gives, written any way ("28", "$28", "€28,00/mo", "1 200"); a "free" plan
// gives 0, a "gluten-free" loaf doesn't
const suppliedAmounts = (text: string) => {
    const amounts = new Set([...text.matchAll(AMOUNTS), ...text.matchAll(SPACED)].map(([found]) => amountOf(found)))
    if (/(?<![\w-])free\b/i.test(text)) amounts.add(0)
    return amounts
}

// Elements that sit inside a line of text: a price split across them ($<span>28</span>/mo) is read as
// the line it makes
const PHRASING = new Set(["a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "del", "dfn", "em", "i", "ins", "kbd", "label", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var", "br", "wbr"])
// Boxes of their own, and the containers whose children are each one: their text doesn't run on
// into the next element's
const OWN_BOX = /^(?:block|flex|grid|table|list-item|flow-root)$/
const ITEMS_BOX = /^(?:inline-)?(?:flex|grid)$/
// An element's text as one line, as it reads on the page: inline elements run together ($<sup>.</sup>99
// is $.99, $48<span>/mo</span> is $48/mo), while a box of its own, a flex or grid item, or a <br> is set
// apart by a space
const lineText = (node: HtmlElement, page: Page) => {
    const display = (element: HtmlElement | null) => (element ? page.styles.get(element)?.values.get("display")?.trim().toLowerCase() : null) ?? ""
    const parts: string[] = []
    const pending: (HtmlNode | " ")[] = [...node.children].reverse()
    while (pending.length > 0) {
        const current = pending.pop()!
        if (current === " ") parts.push(" ")
        else if (current.kind === "text") parts.push(current.text)
        else if (current.tag === "br") parts.push(" ")
        else if (!NOT_COPY.has(current.tag)) {
            // Cents set as a superscript ($48<sup>99</sup>) read as $48.99
            if (current.tag === "sup" && /^\d{2}$/.test(textContent(current).trim()) && /\d$/.test(parts.join(""))) parts.push(".")
            const apart = OWN_BOX.test(display(current)) || ITEMS_BOX.test(display(current.parent))
            if (apart) pending.push(" ")
            for (let index = current.children.length - 1; index >= 0; index--) pending.push(current.children[index])
            if (apart) pending.push(" ")
        }
    }
    return parts.join("").replace(/\s+/g, " ").trim()
}

// What makes a figure a price: a period or a unit right after it ($48 / month, $18 per bag, $32 billed
// monthly), a lead right before it (from, starting at, billed yearly at), plan words in its own line or
// in the heading of the card it's in, or a button in its card that sells it (Add to cart).
// A plan word elsewhere in the card (an activity list's "Switched to the Pro plan") says nothing about
// an order total beside it.
const PERIOD_AFTER = /^\s*(?:\/\s?(?:mo|month|yr|year|wk|week)\b|per (?:month|year|week|day|user|seat|member)\b|(?:a|an|each|every) (?:month|year|week|user|seat)\b|billed\b|(?:monthly|annually|yearly|weekly)\b)/i
// A unit right after it ($18 per bag, $4 each): a price, unless its line counts what was bought first
// (2 × Snake Plant, $29 each; 3 bags at $12 per bag), as a receipt's or an order's line item does
const UNIT_AFTER = /^\s*(?:per [a-z]+\b|each\b)/i
const QUANTITY_BEFORE = /\b\d+\s*[×x]\s|\b\d+\s+[a-z]+(?:\s+[a-z]+)?\s+(?:at|@)\s*$|\bqty\.?:?\s*\d/i
const PRICE_LEAD = /\b(?:from|starting at|starts at|only|just|billed (?:\w+ )?at)\s*$/i
const PLAN_WORDS = /\b(?:plans?|tiers?|subscriptions?|membership|pricing|prices?|upgrade|packages?)\b/i
// The same in a figure's own line or the line beside it, without "price": there it's a record's label
// (Price $48.00 on an order), not a plan's
const LINE_PLAN_WORDS = /\b(?:plans?|tiers?|subscriptions?|membership|pricing|upgrade|packages?)\b/i
// A title that names a record, not an offer: a history, transactions, invoices, receipts, statements,
// shipments or usage; a log (Activity log, Watering log); the orders (Recent orders, Your orders); (recent)
// activity as the whole title; a record's number (Order #1042); order tracking. What's under it is a data
// view's, unless the title is a pricing one too (Usage-based pricing). Not words a product's section or
// name uses too: Activity kits, Shop by activity, Recent arrivals, Weekly deliveries, Statement plants,
// Pre-orders now open, Bulk orders, Birch log planter, House blend #1, GPS tracking collar.
const RECORD_TITLE = new RegExp([
    String.raw`\b(?:history|transactions|invoices?|receipts?|statements|shipments?|usage|in transit)\b`,
    String.raw`\blogs?$`,
    String.raw`^orders\b|\b(?:your|my|recent|past|previous|open|pending|active|completed|upcoming|latest|all)\s+orders\b`,
    String.raw`^(?:recent |account |your |team )?activity(?:\s+(?:log|feed))?$`,
    String.raw`\b(?:order|invoice|receipt|shipment|statement|ticket|case|booking|reservation|transaction|payment)\s*#\s?\d`,
    String.raw`\b(?:order|package|parcel|shipment|delivery)\s+tracking\b|^tracking\b`,
].join("|"), "i")
const OFFER_TITLE = /\b(?:pricing|plans?|tiers?)\b/i
// A button or link that sells what's in its card, by its words or its aria-label: Add to cart (or bag,
// basket, order), Buy, Order (now, the …, one), Purchase, Pre-order, Checkout, Subscribe, Upgrade, Sign
// up, Get started, Get yours, Get the …, Start a free trial, Contact sales, Shop, Shop now or Shop the …,
// or one that opens with Book, Reserve, Join or Claim, or with Select, Choose or Pick and what's chosen
// (run 5's "Select compact plant", "Choose Starter"). Not a record's or a page's: View order, Buy again,
// Download invoice, Get help, Back to shop, Shop new arrivals, a bare Select, Choose file. (An Upgrade on
// a usage record's own card is the record's: its title decides.)
const SELLS = new RegExp([
    String.raw`\b(?:add to (?:cart|bag|basket|order)|buy(?! again)|purchase|pre-?order|order (?:now|today|online|it|one|yours|the|this|a|an)|place (?:an |your |the )?order|checkout|check out|subscribe|upgrade|sign up|enrol+|change plans?|switch plans?|contact sales|get (?:it|started|yours|one|the)|start (?:a |your )?(?:free )?(?:trial|plan|subscription)|try (?:it )?(?:free|for free)|shop (?:now|today|the|this|these|it))\b`,
    String.raw`^\s*(?:order|shop)\s*$`,
    String.raw`^\s*(?:book|reserve|join|claim)\b`,
    String.raw`^\s*(?:select|choose|pick)\s+(?!(?:a |an |the |your |this )?(?:files?|photos?|images?|dates?|times?|payment|method|card|address|account|avatar|folder|all|none|language|theme|country|region)\b)\w`,
].join("|"), "i")
const sells = (action: HtmlElement) => SELLS.test(textContent(action)) || SELLS.test(action.attributes.get("aria-label") ?? "")
// A box drawn as a card around what it holds: the card fill, or padding (for any screen size, md:p-8 too)
// with a fill or a frame (rounded corners, a full border, a ring, a shadow). A row's border-b and py-3,
// or a bare flex line, don't make one.
const boxed = (node: HtmlElement, page: Page) => {
    if (node.classes.includes("c-card-bg")) return true
    const bases = node.classes
        .filter((name) => splitOutside(name, ":").slice(0, -1).every((variant) => /^(?:sm|md|lg|xl|2xl)$/.test(variant)))
        .map((name) => (splitOutside(name, ":").pop() ?? "").replace(/^!|!$/g, ""))
    if (!bases.some((name) => /^p[xytrblse]?-(?:[1-9]|0\.5|\[)/.test(name))) return false
    return painted(node, page) || bases.some((name) => /^(?:rounded(?:-(?!none\b)[\w[\].-]+)?|border(?:-[248])?|ring(?:-\d+)?|shadow(?:-(?!none\b)[\w-]+)?)$/.test(name))
}
// The heading that titles a box: one among its first two elements, or the first heading of a title block
// that opens it (a header, or a div of text only: an intro above a grid, a title beside a View all link),
// or of a title row (such a block first, then only links or buttons: a title and its intro beside a
// Compare plans link). Never one further in (a nested card's), and never the page's own h1 (Plan &
// billing, Billing & usage), which names the page, not what's in each part of it.
const ownTitle = (node: HtmlElement) => {
    const children = elementChildren(node)
    for (const child of children.slice(0, 2)) if (/^h[2-4]$/.test(child.tag)) return textContent(child).slice(0, 200)
    const [first] = children
    const inner = first && /^(?:header|hgroup|div)$/.test(first.tag) ? elementChildren(first) : []
    const text = (child: HtmlElement) => /^(?:h[1-6]|p)$/.test(child.tag) || PHRASING.has(child.tag)
    const lead = inner[0] && /^(?:div|hgroup)$/.test(inner[0].tag) ? elementChildren(inner[0]) : []
    const block = inner.length > 0 && inner.every(text) ? inner
        : lead.length > 0 && lead.every(text) && inner.length > 1 && inner.slice(1).every((child) => PHRASING.has(child.tag) || child.tag === "button") ? lead : []
    const heading = block.find((child) => /^h[2-4]$/.test(child.tag))
    return heading ? textContent(heading).slice(0, 200) : ""
}
// What a figure is when its label says so, whatever period follows it: a salary, a budget or a balance
// isn't a price (Desired salary $90k a year, spending passes $500 a month)
const NOT_PRICE = /\b(?:salar(?:y|ies)|wages?|compensation|stipend|budgets?(?!-)|spend(?:ing)?|spent|balance|income|earnings?|revenue)\b/i
// A currency symbol or code alone, set apart from its figure ($ in one box, 28 in the next)
const LONE_CURRENCY = /^(?:[$€£¥₹]|USD|EUR|GBP|JPY|INR|Rs\.?)$/
// The card or section a figure sits in, a few levels up at most
const cardOf = (node: HtmlElement) => {
    let at = node.parent
    for (let depth = 0; at && at.tag !== ROOT && depth < 4; depth++, at = at.parent) {
        if (SECTION_TAGS.has(at.tag) || at.classes.some((name) => /c-card-bg|rounded/.test(name))) return at
    }
    return node.parent ?? node
}
// The cards around a figure, nearest first: a price's own box (a rounded current-plan box) and the card
// it's in, up to the section
const cardsAround = function* (node: HtmlElement) {
    let card = cardOf(node)
    for (let step = 0; step < 3; step++) {
        yield card
        if (SECTION_TAGS.has(card.tag) || !card.parent || card.parent.tag === ROOT) return
        card = cardOf(card)
    }
}
// A card's title: the first heading among its first elements (a card's title comes before its body)
const headingOf = (card: HtmlElement) => {
    const pending = elementChildren(card).reverse()
    for (let seen = 0; pending.length > 0 && seen < 200; seen++) {
        const current = pending.pop()!
        if (/^h[1-4]$/.test(current.tag)) return textContent(current).slice(0, 200)
        const children = elementChildren(current)
        for (let index = children.length - 1; index >= 0; index--) pending.push(children[index])
    }
    return ""
}

// Prices the request never gave, in an offer. The copy policy allows a price there only when the brief or
// the wireframe gives it: a figure with a period or a unit after it ($48 / month, $18 per bag, but not a
// line item's 2 × Snake Plant, $29 each) or a lead before it (from, starting at), plan words in its line
// or its card's title, a pricing title over it (Pricing, Your plan) with no record's nearer, or its own
// card's button that sells it (Add to cart, Select compact plant). Never a data view's sample values: a
// table's or a description list's, a list's or div rows', a chart's labels beside its bars as well as
// among them, what a record's title is over (Payment history, Order #1042) unless a card nearer the
// figure sells it, or a dashboard's. A refine keeps what it was given.
const priceIssues = (page: Page, context: ValidationContext): Issue[] => {
    const kind = context.pageKind
    if (!kind || kind === "dashboard") return []
    // A workflow page may show the prices its main page shows: those were checked there
    const shown = context.mode === "workflow" && context.previousHtml ? [...context.previousHtml.replace(/<[^>]*>/g, " ").matchAll(MONEY)].map(([found]) => found).join("\n") : ""
    const supplied = suppliedAmounts([context.suppliedText ?? "", context.suppliedFigures ?? "", shown].join("\n"))
    // Which elements hold only a line of text (phrasing inside), worked out from the leaves up: such an
    // element is read as one line, and the phrasing inside it isn't read again on its own
    const line = new Map<HtmlElement, boolean>()
    for (let index = page.all.length - 1; index >= 0; index--) {
        const node = page.all[index]
        const children = elementChildren(node)
        // A row of short lines with its currency in a box of its own ($ beside 28) is one line too
        const style = page.styles.get(node)?.values
        const row = /^(?:inline-)?flex$/.test(style?.get("display")?.trim() ?? "") && !/column/.test(style?.get("flex-direction") ?? "")
        const priceRow = row && children.length > 1 && children.every((child) => line.get(child)) && children.some((child) => LONE_CURRENCY.test(textContent(child).trim())) && textContent(node).trim().length <= 30
        line.set(node, priceRow || children.every((child) => PHRASING.has(child.tag) && line.get(child)))
    }
    // Where a figure is a data view's sample value, never an offer's price. The prompt asks those to be
    // realistic, prices included, and never "Contact us". Worked out from the top down, once.
    // A chart's labels: the box that holds three or more bars, with no title or button of its own, and the
    // labels beside it. Beside a box of only the chart and its labels, all of them; beside a card's other
    // content, a box that lines up with the bars: one label per bar (a row of values under them), or the
    // bars' own height (a y-axis beside them).
    const labelCounts = new Map<HtmlElement, number>()
    const labelsIn = (node: HtmlElement) => {
        if (!labelCounts.has(node)) {
            const inside = elementsOf(node)
            labelCounts.set(node, inside.some((inner) => /^(?:h[1-6]|button|a|input|select|textarea|img)$/.test(inner.tag) || ownText(inner).length > 16) ? -1 : inside.filter((inner) => ownText(inner)).length)
        }
        return labelCounts.get(node)!
    }
    const bars = barsOf(page)
    const chartParts = new Set<HtmlElement>()
    for (const [chart, members] of bars.length >= 3 ? chartsOf(page, bars) : []) {
        if (members.length < 3 || elementsOf(chart).some((inner) => /^(?:h[1-4]|button|a)$/.test(inner.tag))) continue
        chartParts.add(chart)
        const height = chart.classes.find((name) => /^h-(?:\d+|\[[^\]]+\])$/.test(name))
        let region = chart
        // Not past a box another chart's labels already take in: all of it is a data view's already
        for (let step = 0; step < 3 && region.parent && region.parent.tag !== ROOT && !chartParts.has(region.parent); step++) {
            const others = elementChildren(region.parent).filter((child) => child !== region)
            const counts = others.map(labelsIn)
            if (counts.every((count) => count >= 0)) {
                others.forEach((other) => chartParts.add(other))
                region = region.parent
                chartParts.add(region)
                continue
            }
            others.forEach((other, at) => {
                if (counts[at] >= 0 && (counts[at] === members.length || (height !== undefined && other.classes.includes(height)))) chartParts.add(other)
            })
            break
        }
    }
    // A list's rows: an li or ARIA list item that is one line, or laid out across (a name, an amount, a date
    // side by side), or anything else that isn't a card. A card is a box drawn as one or holding one, one
    // with a title, or a stack (an image, a name, a price, then its button) whose button sells it.
    const titledInside = (node: HtmlElement) => elementsOf(node).some((inner) => /^h[1-4]$/.test(inner.tag))
    const listRow = (node: HtmlElement) => {
        if (boxed(node, page) || elementsOf(node).some((inner) => inner !== node && /^(?:div|section|article|aside)$/.test(inner.tag) && boxed(inner, page))) return false
        if (titledInside(node)) return false
        if (line.get(node) || sideBySide(node, page)) return true
        return !elementsOf(node).some((inner) => /^(?:button|a)$/.test(inner.tag) && sells(inner))
    }
    // Rows built of divs (a listing, an activity log): three or more siblings of one shape (the same tag and
    // classes), each laid out across, that aren't cards and hold no title
    const rows = new Set<HtmlElement>()
    for (const node of page.all) {
        const shapes = new Map<string, HtmlElement[]>()
        for (const child of elementChildren(node)) {
            if (PHRASING.has(child.tag) && child.tag !== "a") continue
            const shape = `${child.tag}|${child.classes.join(" ")}`
            const group = shapes.get(shape)
            if (group) group.push(child)
            else shapes.set(shape, [child])
        }
        for (const members of shapes.values()) {
            if (members.length >= 3 && members.every((member) => sideBySide(member, page) && !boxed(member, page) && !titledInside(member))) members.forEach((member) => rows.add(member))
        }
    }
    // What the nearest title over a figure makes of it, and the box it titles: a record's (Payment history,
    // Recent activity, Order #1042, Packages in transit) a data view's value, a pricing or plan title's
    // (Pricing, Your plan) an offer's. A name (a plan's, a product's) leaves what the title above it says.
    const titled = new Map<HtmlElement, { kind: "record" | "pricing"; at: HtmlElement } | null>()
    // A data view: a table, a description list or a grid, a list's or div rows, anything laid out as a
    // table (Tailwind's table, table-row), or a chart's parts
    const data = new Map<HtmlElement, boolean>()
    for (const node of page.all) {
        const title = node.tag === ROOT || /^(?:body|html)$/.test(node.tag) ? "" : ownTitle(node)
        const own = !title ? null : RECORD_TITLE.test(title) && !OFFER_TITLE.test(title) ? "record" : PLAN_WORDS.test(title) ? "pricing" : null
        titled.set(node, own ? { kind: own, at: node } : node.parent ? titled.get(node.parent) ?? null : null)
        const role = node.attributes.get("role")?.trim().toLowerCase() ?? ""
        const display = page.styles.get(node)?.values.get("display")?.trim() ?? ""
        const row = role === "row" || ((node.tag === "li" || role === "listitem") && listRow(node)) || rows.has(node)
        const view = /^(?:table|dl)$/.test(node.tag) || /^(?:table|grid|treegrid)$/.test(role) || /^table/.test(display) || row || chartParts.has(node)
        data.set(node, view || Boolean(node.parent && data.get(node.parent)))
    }
    // A figure in a proof band is the proof check's
    const bands = kind === "landing" ? proofBands(page) : []
    // The line next to an element on either side, for a figure alone in its own (<p>$48</p><p>per
    // month</p>): only a neighbor that is itself one line of text, so no figure reads a whole block
    const places = new Map<HtmlElement, { before: HtmlElement | undefined; after: HtmlElement | undefined }>()
    const neighbors = (node: HtmlElement) => {
        if (!places.has(node) && node.parent) {
            const siblings = elementChildren(node.parent)
            siblings.forEach((sibling, at) => places.set(sibling, { before: siblings[at - 1], after: siblings[at + 1] }))
        }
        const { before, after } = places.get(node) ?? { before: undefined, after: undefined }
        const read = (sibling: HtmlElement | undefined) => (sibling && line.get(sibling) && !NOT_COPY.has(sibling.tag) ? lineText(sibling, page) : "")
        return { before: read(before), after: read(after) }
    }
    // The heading of the nearest card around a figure that has one
    const headings = new Map<HtmlElement, string>()
    const headingAbove = (node: HtmlElement) => {
        for (const card of cardsAround(node)) {
            if (!headings.has(card)) headings.set(card, headingOf(card))
            if (headings.get(card)) return headings.get(card)!
        }
        return ""
    }
    // The figure's own card when it sells it: the nearest box around it with buttons or links decides (a
    // product card's Add to cart, a record's View order), never a box of two or more cards (a grid, whose
    // buttons are its cards'), nor past a section, nor the page's (a nav's Shop link). A card is a box with
    // a title, a button or a link of its own, so a card's badge, its image's box or its price's own box
    // isn't one.
    const card = (child: HtmlElement) => child.tag === "li"
        || (/^(?:div|section|article|aside)$/.test(child.tag) && boxed(child, page) && !child.classes.some((name) => /^(?:absolute|fixed)$/.test(name))
            && elementsOf(child).some((inner) => /^(?:h[1-6]|button|a)$/.test(inner.tag)))
    const selling = new Map<HtmlElement, boolean | null>()
    const seller = (node: HtmlElement): HtmlElement | null => {
        for (let at = node.parent; at && at.tag !== ROOT && !/^(?:main|body|html)$/.test(at.tag); at = at.parent) {
            if (!selling.has(at)) {
                const cards = elementChildren(at).filter(card).length
                const actions = cards >= 2 ? [] : elementsOf(at).filter((inner) => /^(?:button|a)$/.test(inner.tag))
                selling.set(at, cards >= 2 ? false : actions.length === 0 ? null : actions.some(sells))
            }
            const found = selling.get(at)
            if (found === true) return at
            if (found === false || SECTION_TAGS.has(at.tag)) return null
        }
        return null
    }
    const invented = new Map<number, { figure: string; node: HtmlElement }>()
    for (const node of page.all) {
        if (PHRASING.has(node.tag) && node.parent && line.get(node.parent)) continue
        const text = line.get(node) ? lineText(node, page) : ownText(node)
        if (!/\d/.test(text)) continue
        const matches = [...text.matchAll(MONEY)]
        if (matches.length === 0 || isWithin(node, NOT_COPY) || page.styles.get(node)?.hidden || bands.some((band) => contains(band, node))) continue
        for (const match of matches) {
            // Thousands set apart by spaces on either side of what MONEY read (€1 200, 1 200 €)
            const start = match.index
            const end = match.index + match[0].length
            const head = /^\d{3}(?!\d)/.test(match[0]) ? /\d{1,3}(?:[ \u00a0\u202f]\d{3})*[ \u00a0\u202f]$/.exec(text.slice(Math.max(0, start - 40), start))?.[0] ?? "" : ""
            const tail = /\d$/.test(match[0]) ? /^(?:[ \u00a0\u202f]\d{3})+(?!\d)/.exec(text.slice(end))?.[0] ?? "" : ""
            const figure = `${head}${match[0]}${tail}`.trim()
            const amount = amountOf(figure)
            if (amount === null || supplied.has(amount) || invented.has(amount)) continue
            if (data.get(node)) continue
            // A record's title over it, unless a card nearer the figure sells it (a product card's own Add to
            // cart under a Recent orders title): a usage record's Upgrade, on the record's own card, is its
            const title = titled.get(node) ?? null
            const sale = seller(node)
            if (title?.kind === "record" && !(sale && sale !== title.at && contains(title.at, sale))) continue
            // The figure's own line, and its neighbors' when it's alone in its element
            const own = { before: text.slice(0, start - head.length), after: text.slice(end + tail.length) }
            const alone = !/[a-z]/i.test(own.before + own.after)
            const near = alone ? neighbors(node) : { before: "", after: "" }
            const before = `${near.before} ${own.before}`.trim().slice(-60)
            const after = `${own.after} ${near.after}`.trim().slice(0, 60)
            // Labelled as a salary, a budget or a balance, by its line or the line above it, and not led
            // in or named as a plan's
            const label = `${neighbors(node).before} ${own.before}`.trim().slice(-60)
            if (NOT_PRICE.test(label) && !PRICE_LEAD.test(before) && !LINE_PLAN_WORDS.test(`${own.before} ${own.after}`)) continue
            const offered = PERIOD_AFTER.test(after) || (UNIT_AFTER.test(after) && !QUANTITY_BEFORE.test(before)) || PRICE_LEAD.test(before) || LINE_PLAN_WORDS.test(`${before} ${after}`)
                || PLAN_WORDS.test(headingAbove(node)) || title?.kind === "pricing" || sale !== null
            if (!offered) continue
            invented.set(amount, { figure, node })
        }
    }
    if (invented.size === 0) return []
    const nodes = [...invented.values()].map(({ node }) => node)
    return [{
        kind: "price",
        severity: "warning",
        key: "price|figures",
        count: invented.size,
        regions: regionsOf(nodes),
        message: `Prices the request never gave: ${[...invented.values()].slice(0, 5).map(({ figure }) => `"${figure}"`).join(", ")} (in ${[...new Set(nodes.map((node) => nearestLandmark(node) ?? describeElement(node)))].slice(0, 3).join(", ")}). In an offer (a pricing section, a plan card, a card that sells something), show a price only when the brief or the wireframe gives it; with none, name what's sold or the plan and what it includes, with a "Contact us" or "See plans" button in place of the figure. Tables, lists and charts keep their sample values.`,
    }]
}

// --- Chart bars that don't match their numbers --------------------------------------------------------

// How far a bar may be from its printed value, against the chart's other bars, before it's flagged:
// its size per unit off the chart's median by more than a quarter
export const MAX_BAR_DRIFT = 0.25
// The shortest bar drawn at a fixed height, px: a 1px or 2px box is a divider or a gridline
const MIN_FIXED_BAR = 3

type Axis = "height" | "width" | "fixed"
// A box that could be a chart's bar, with each way it's sized (null where it isn't sized that way): a
// percent height, a percent width, a fixed height in px. Which one carries the chart's numbers is
// decided per chart: an h-full fill is 100% tall in every row of a horizontal chart.
type Bar = { node: HtmlElement } & Record<Axis, number | null>
const percentOf = (value: string | undefined) => (value && /^\s*[\d.]+%\s*$/.test(value) ? parseFloat(value) : null)
const inRange = (value: number | null) => (value !== null && value > 0 && value <= 100 ? value : null)
// A bar's width as a percentage: inline (width: 42%), a class (w-[42%], w-1/2, w-full), less a slide to
// the left (shadcn's Progress fill is w-full with transform: translateX(-58%), showing 42%). The style
// engine doesn't read widths.
const widthPercent = (node: HtmlElement) => {
    const style = node.attributes.get("style") ?? ""
    const inline = /(?:^|;)\s*width\s*:\s*([\d.]+)%/i.exec(style)
    let width = inline ? parseFloat(inline[1]) : null
    for (const name of width === null ? node.classes : []) {
        if (name.includes(":")) continue
        const base = name.replace(/^!|!$/g, "")
        const arbitrary = /^w-\[([\d.]+)%\]$/.exec(base)
        const fraction = /^w-(\d+)\/(\d+)$/.exec(base)
        width = arbitrary ? parseFloat(arbitrary[1]) : fraction ? (Number(fraction[1]) / Number(fraction[2])) * 100 : base === "w-full" ? 100 : null
        if (width !== null) break
    }
    const slid = /(?:^|;)\s*transform\s*:\s*translateX\(\s*-([\d.]+)%\s*\)/i.exec(style)
    return width !== null && slid ? width - parseFloat(slid[1]) : width
}
// A box with a fill of its own: one of the contract's fill classes, or as the page draws it, a background
// color that shows or a gradient. An image box's bg-cover or bg-center is no fill.
const painted = (node: HtmlElement, page: Page) => {
    if (node.classes.some((name) => name in FILL_ROLE || /^!?bg-(?:gradient|linear|radial|conic)-/.test(name))) return true
    const values = page.styles.get(node)?.values
    const color = parseColor(values?.get("background-color")?.trim() ?? "transparent")
    return Boolean(color && color.a > 0) || /gradient\(/i.test(values?.get("background-image") ?? "")
}
// A bar: a painted box, empty or holding only its own short number
const NUMBER_ONLY = /^[$€£¥]?\d[\d,]*(?:\.\d+)?\s?(?:%|[kmb])?$/i
const barLike = (node: HtmlElement, page: Page) => {
    const children = elementChildren(node)
    if (children.some((child) => elementChildren(child).length > 0) || !painted(node, page)) return false
    const text = textContent(node)
    return (children.length === 0 && !text) || (text.length <= 12 && NUMBER_ONLY.test(text))
}
// A length in px, from px or rem
const pxOf = (value: string | undefined) => {
    const length = /^([\d.]+)(px|rem)$/.exec(value?.trim() ?? "")
    return length ? parseFloat(length[1]) * (length[2] === "rem" ? 16 : 1) : null
}
const barsOf = (page: Page): Bar[] => {
    const bars: Bar[] = []
    for (const node of page.all) {
        if (node.tag === ROOT || /^(img|input|br|hr|span|a|button|p|h\d|li|td|th|label)$/.test(node.tag) || !barLike(node, page) || isWithin(node, NOT_COPY)) continue
        const style = page.styles.get(node)!
        if (style.hidden || /^(absolute|fixed)$/.test(style.values.get("position")?.trim() ?? "")) continue
        // A fixed height (h-24, 120px) on an empty box: the prompt's other way to draw bars, with or
        // without a width of its own (run 2's w-8 bars). Never an avatar or a dot (a circle) or a box sized
        // with size-*: a bar can be as wide as it's tall, but not round.
        const tall = pxOf(style.values.get("height")) ?? 0
        const wide = boxSize(node).width ?? pxOf(/(?:^|;)\s*width\s*:\s*([\d.]+px)/i.exec(node.attributes.get("style") ?? "")?.[1])
        const dot = node.classes.some((name) => /^!?size-/.test(name)) || (wide === tall && node.classes.some((name) => /^!?rounded-full$/.test(name)))
        const fixed = tall >= MIN_FIXED_BAR && elementChildren(node).length === 0 && !textContent(node) && !dot ? tall : null
        const bar = { node, height: inRange(percentOf(style.values.get("height"))), width: inRange(widthPercent(node)), fixed }
        if (bar.height !== null || bar.width !== null || bar.fixed !== null) bars.push(bar)
    }
    return bars
}

// A printed value: no sign (a +12% is a change, not a size), a number, a k, m, b or %, and maybe a unit
// word (120 orders, 850 MB: an M with a letter after it is a unit's, not a million). Never an axis label:
// a month, a day, a quarter, a year, an hour, a date or a range.
const BAR_VALUE = /^([$€£¥]?)(\d[\d,]*(?:\.\d+)?)\s?(%|[kmb](?![a-z]))?(?:\s?([a-z]{1,14}))?$/i
const AXIS_WORD = /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun|q[1-4]|w\d+|(?:19|20)\d\d)$/i
const MONTH = String.raw`(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`
// Axis labels that hold digits: Week 1, Day 5, Sprint 10, Q3, Q1 2024, 2024, Jan 2024, Jan '24, Mon 4, 9am,
// 14:00, a range of time (7d, 12h, 6mo, 1y), a date (5 Dec, Dec 5, 12/05), a range of dates (Dec 1–7) or
// of numbers (18–24, 65+)
const AXIS_LABEL = new RegExp(String.raw`^(?:(?:week|wk|day|month|sprint|q|w)\s?\d{1,2}|q[1-4]\s?(?:'?\d{2}|(?:19|20)\d\d)|(?:19|20)\d\d|${MONTH}\s?(?:'\d{2}|(?:19|20)\d\d)|(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\s\d{1,2}|\d{1,2}\s?(?:am|pm)|\d{1,2}:\d\d(?:\s?(?:am|pm))?|\d{1,3}(?:d|h|w|wk|mo|y|yr)|\d{1,2}(?:st|nd|rd|th)?\s${MONTH}|${MONTH}\s\d{1,2}(?:st|nd|rd|th)?(?:\s?[–-]\s?(?:${MONTH}\s)?\d{1,2})?|\d{1,2}/\d{1,2}|\d{1,3}\s?[–-]\s?\d{1,3}|\d{1,3}\+)$`, "i")
// A printed value and its unit: its currency, a %, and its unit word without a plural's s, so 1.2 GB and
// 850 MB, or 12 min and 45 sec, aren't compared as one quantity
const barValue = (text: string) => {
    const trimmed = text.trim()
    const match = BAR_VALUE.exec(trimmed)
    if (!match || AXIS_WORD.test(trimmed) || AXIS_LABEL.test(trimmed)) return null
    const [, currency, number, scale, word] = match
    return {
        value: Number(number.replace(/,/g, "")) * (SCALES[(scale ?? "").toLowerCase()] ?? 1),
        unit: `${currency}${scale === "%" ? "%" : ""}${(word ?? "").toLowerCase().replace(/s$/, "")}`,
    }
}
const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b)
    const middle = Math.floor(sorted.length / 2)
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
// Padding on a box: a card or a tile has it, a bar's track doesn't
const padded = (node: HtmlElement) => node.classes.some((name) => /^!?p[xytrblse]?-(?:[1-9]|0\.5|\[)/.test(name))
// A box whose children sit side by side at the frame's width: a grid of two or more columns, a flex row,
// or children split by vertical dividers
const sideBySide = (node: HtmlElement, page: Page) => {
    const values = page.styles.get(node)?.values
    const display = values?.get("display")?.trim() ?? ""
    // The grid-cols-N that applies last: the one for the widest screen size that applies
    const columns = node.classes.map((name) => ({ name, found: utility(name, page.width) }))
        .filter(({ name, found }) => /(?:^|:)grid-cols-\d+$/.test(name) && found.applies)
        .sort((a, b) => a.found.rank - b.found.rank)
        .map(({ name }) => Number(/(\d+)$/.exec(name)![1]))
    return (/grid$/.test(display) && (columns.at(-1) ?? 1) > 1) || (/flex$/.test(display) && !/column/.test(values?.get("flex-direction") ?? "")) || node.classes.some((name) => /^divide-x(?:-|$)/.test(name))
}

// A page's charts, each the lowest box that holds two or more bars, with its bars
const chartsOf = (page: Page, bars: Bar[]) => {
    const barAt = new Map(bars.map((bar) => [bar.node, bar]))
    // How many bars each element holds, counted once from the leaves up
    const held = new Map<HtmlElement, number>()
    for (let index = page.all.length - 1; index >= 0; index--) {
        const node = page.all[index]
        const count = (held.get(node) ?? 0) + (barAt.has(node) ? 1 : 0)
        held.set(node, count)
        if (node.parent && count > 0) held.set(node.parent, (held.get(node.parent) ?? 0) + count)
    }
    // A chart: the lowest box that holds two or more bars. Each bar's walk up passes only boxes that hold
    // it alone, so the walks together cover the page once.
    const charts = new Map<HtmlElement, Bar[]>()
    for (const bar of bars) {
        for (let at = bar.node.parent; at && at.tag !== ROOT; at = at.parent) {
            if ((held.get(at) ?? 0) < 2) continue
            const members = charts.get(at)
            if (members) members.push(bar)
            else charts.set(at, [bar])
            break
        }
    }
    return charts
}

// A chart whose bars print their values, drawn at sizes that don't follow them: a 120 bar shorter than an
// 80 one. Each bar's size per unit is compared with the chart's median, so a chart whose tallest bar is
// drawn at 70% still passes. Charts without a printed value per bar, stacked or grouped bars, mixed
// units, bars all one size (a divider per row, an image box per card) and tiles with a delta or a goal
// beside their number are left alone.
const chartScaleIssues = (page: Page): Issue[] => {
    const bars = barsOf(page)
    if (bars.length < 3) return []
    const charts = chartsOf(page, bars)
    const issues: Issue[] = []
    for (const [chart, members] of charts) {
        if (members.length < 3) continue
        // The chart's axis: the way its bars are sized that changes from bar to bar
        const axis = (["height", "width", "fixed"] as const).find((candidate) => {
            const sizes = members.flatMap((bar) => (bar[candidate] === null ? [] : [bar[candidate]!]))
            return sizes.length >= members.length * 0.75 && new Set(sizes.map((size) => Math.round(size * 10))).size > 1
        })
        if (!axis) continue
        const sized = members.filter((bar) => bar[axis] !== null)
        // Each bar's item, the chart's child it sits in, and how many bars each item holds
        const itemOf = new Map<Bar, HtmlElement>()
        const perItem = new Map<HtmlElement, number>()
        for (const bar of sized) {
            let item = bar.node
            while (item.parent && item.parent !== chart) item = item.parent
            itemOf.set(bar, item)
            perItem.set(item, (perItem.get(item) ?? 0) + 1)
        }
        // A box of its own per item, a card or a tile with its own fill, border, ring or shadow and padding,
        // holding words besides its bar, is a row of tiles (a figure with a goal bar under it), not a chart
        const tile = (item: HtmlElement, bar: Bar) =>
            item.tag === "article" || item.classes.includes("c-card-bg") ||
            (item !== bar.node && padded(item) && (painted(item, page) || item.classes.some((name) => /^!?(?:border(?:-[248])?|ring(?:-\d+)?|shadow(?:-[a-z0-9]+)?)!?$/.test(name))) && textContent(item).length > textContent(bar.node).length)
        if (sized.some((bar) => tile(itemOf.get(bar)!, bar))) continue
        // Bars sized by width compare only when stacked: items side by side (a grid of two or more columns,
        // a row, or split by dividers) are stats with goal bars, each on its own scale
        if (axis === "width" && sideBySide(chart, page)) continue
        let pairs: { bar: Bar; size: number; value: number; unit: string; text: string; label: string }[] = []
        for (const bar of sized) {
            const item = itemOf.get(bar)!
            // One bar per item: a stacked or grouped column is left alone
            if ((perItem.get(item) ?? 0) > 1) continue
            // What it prints, not a hidden tooltip that repeats it
            const texts = elementsOf(item).filter((node) => !page.styles.get(node)?.hidden && !node.classes.some((name) => /^t-h[1-3]$/.test(name))).map(ownText).filter(Boolean)
            const values = texts.flatMap((text) => {
                const found = barValue(text)
                return found ? [{ text, ...found }] : []
            })
            if (values.length === 0 || values.some((entry) => entry.value !== values[0].value)) continue
            const others = texts.filter((text) => !values.some((entry) => entry.text === text))
            // Another number beside it that isn't an axis label (a delta, a goal): a tile, not a column
            if (others.some((text) => /\d/.test(text) && !AXIS_LABEL.test(text))) continue
            pairs.push({ bar, size: bar[axis]!, value: values[0].value, unit: values[0].unit, text: values[0].text, label: others.join(" ") })
        }
        // A bar at zero is a stub of no size to compare: left out, and so is its share of the chart
        const zero = pairs.filter((pair) => pair.value === 0).length
        pairs = pairs.filter((pair) => pair.value > 0)
        if (pairs.length < 3 || pairs.length < (members.length - zero) * 0.75) continue
        const numbers = pairs.map((pair) => pair.value)
        const steps = numbers.slice(1).map((value, index) => value - numbers[index])
        // Numbers that are each item's only text and step evenly, up or down (1, 8, 15, 22; 150, 100, 50),
        // are an axis's labels or ticks; 1, 2, 3 … in order are ranks or steps, whatever else is beside them
        if (pairs.every((pair) => !pair.label) && numbers.every(Number.isInteger) && steps.every((step) => step !== 0 && step === steps[0])) continue
        if (numbers.every((value, index) => value === index + 1)) continue
        if (new Set(pairs.map((pair) => pair.unit)).size > 1) continue
        const perUnit = pairs.map((pair) => pair.size / pair.value)
        const typical = median(perUnit)
        // More than a quarter off (a hair's float error past it isn't), and by a whole % or px at least: a
        // bar drawn at 1% for a 0.6% share is as close as a page draws it
        const off = pairs
            .map((pair, index) => ({ ...pair, drift: perUnit[index] / typical - 1, target: pair.value * typical }))
            .filter((pair) => Math.abs(pair.drift) > MAX_BAR_DRIFT + 1e-9 && Math.abs(pair.target - pair.size) >= 1)
        if (off.length === 0) continue
        const worst = off.reduce((a, b) => (Math.abs(b.drift) > Math.abs(a.drift) ? b : a))
        const largest = pairs.reduce((a, b) => (b.value > a.value ? b : a))
        const property = axis === "width" ? "width" : "height"
        const unit = axis === "fixed" ? "px" : "%"
        const shown = (size: number) => (size < 1 ? size.toFixed(1) : String(Math.round(size)))
        const others = off.length - 1
        // What a bar's track or row holds: 100%, or the chart's own height in px when it's set
        const holds = unit === "%" ? 100 : pxOf(page.styles.get(chart)?.values.get("height"))
        const passes = (pair: { target: number }) => holds !== null && pair.target > holds
        const rescaled = Math.round((worst.value / largest.value) * (holds ?? 100))
        // One size to draw it at, in its own terms; when that scale puts a bar past what its row or track
        // holds, a new scale for all
        const fix = off.some(passes)
            ? `${passes(worst) ? "That's" : "At that scale another of them would be"} more than its ${axis === "width" ? "track" : "row"} holds, so size every bar as its value ÷ the largest value × ${unit === "%" ? `100% of ${axis === "width" ? "its track" : "a row with a set height"}` : `the chart's ${holds}px`} instead (${worst.text} of ${largest.text} is ${property}: ${rescaled}${unit}).`
            : `Draw it at ${property}: ${shown(worst.target)}${unit}${others ? ` and the other ${others === 1 ? "one" : others} at the same scale` : ""}, so the bars compare as the numbers do.`
        const where = nearestLandmark(chart) ?? describeElement(chart)
        issues.push({
            kind: "chart-scale",
            severity: "warning",
            key: `chart-scale|${where}`,
            count: off.length,
            regions: regionsOf(off.map((pair) => pair.bar.node)),
            message: `${off.length} chart bar${off.length === 1 ? "" : "s"} (in ${where}) out of step with ${off.length === 1 ? "its" : "their"} printed value${off.length === 1 ? "" : "s"}: "${worst.text}" is drawn at ${property} ${shown(worst.size)}${unit}, where the other bars put it at ${shown(worst.target)}${unit}. ${fix}`,
        })
    }
    return issues
}

// --- Variants on contract classes --------------------------------------------------------------------

// The variable a contract class's color is in, for a variant to use: c-primary-bg is bg-[var(--c-primary)]
const variableFor = (contractClass: string) => {
    const match = /^c-(.+?)(?:-(bg|fg))?$/.exec(contractClass)
    if (!match) return null
    const [, role, side] = match
    if (contractClass === "c-bg") return "bg-[var(--c-background)]"
    if (contractClass === "c-fg") return "text-[var(--c-foreground)]"
    if (role === "border") return "border-[var(--c-border)]"
    if (role === "ring") return "ring-[var(--c-ring)]"
    if (role === "input") return "bg-[var(--c-input)]"
    return side === "fg" ? `text-[var(--c-${role}-foreground)]` : `bg-[var(--c-${role})]`
}

// A Tailwind variant on a .c-* class (peer-checked:c-primary-bg, hover:c-secondary-bg) does nothing:
// Tailwind compiles only the classes it knows, and the page's <style> defines .c-primary-bg for the
// plain class alone. Run 4's settings switches stayed pale when on because of it.
const contractVariantIssues = (page: Page): Issue[] => {
    const css = page.sheet.written.map((declaration) => declaration.selector.replace(/\\/g, "")).join("\n")
    const groups = new Map<string, HtmlElement[]>()
    for (const node of page.all) {
        for (const name of node.classes) {
            const parts = splitOutside(name, ":")
            const base = (parts.pop() ?? "").replace(/^!|!$/g, "")
            if (parts.length === 0 || !/^c-[a-z]+(?:-[a-z]+)*$/.test(base)) continue
            // A page may define the variant itself (.peer:checked ~ .peer-checked\:c-primary-bg)
            if (css.includes(`.${name}`)) continue
            groups.set(name, [...(groups.get(name) ?? []), node])
        }
    }
    return [...groups.entries()].map(([name, nodes]) => {
        const parts = splitOutside(name, ":")
        const base = parts.pop()!
        const instead = variableFor(base)
        return {
            kind: "contract-variant",
            severity: "error",
            key: `contract-variant|${name}`,
            count: nodes.length,
            regions: regionsOf(nodes),
            message: `${name}${places(nodes.length)} (in ${[...new Set(nodes.map((node) => nearestLandmark(node) ?? describeElement(node)))].slice(0, 3).join(", ")}) does nothing: Tailwind doesn't know the .c-* classes, so its ${parts.join(":")}: variant never applies.${instead ? ` Use ${parts.join(":")}:!${instead} instead, the ! included, and declare its variable on [data-generated-ui].` : ""}`,
        } satisfies Issue
    })
}

// What a contract class sets, as the utility kind that competes with it: c-muted-bg and bg-[…]
const contractSide = (name: string) => (/^c-(?:.+-)?fg$/.test(name) ? "text" : /^c-border$/.test(name) ? "border" : /^c-(?:.+-)?bg$/.test(name) ? "bg" : null)

// Variants that style a pseudo-element (a switch's knob is its ::after), which the element's own .c-*
// classes never reach: c-border with after:border-[var(--c-border)] colors two different borders
const PSEUDO_ELEMENT = /^(before|after|placeholder|file|marker|selection|first-letter|first-line|backdrop)$/

// A variant with the contract's variable but no ! (peer-checked:bg-[var(--c-primary)]) loses to the
// element's own .c-* class for the same property: that's unlayered CSS, and Tailwind's classes sit in a
// layer, so an "on" switch still shows its c-muted-bg. Checked in a real browser by
// design-frame.render.test.ts.
const layeredVariantIssues = (page: Page): Issue[] => {
    const groups = new Map<string, { nodes: HtmlElement[]; against: string }>()
    for (const node of page.all) {
        const sides = new Map<string, string>()
        for (const name of node.classes) {
            const side = contractSide(name)
            if (side) sides.set(side, name)
        }
        for (const name of node.classes) {
            const parts = splitOutside(name, ":")
            const base = parts.pop() ?? ""
            if (parts.length === 0 || base.startsWith("!") || base.endsWith("!") || parts.some((variant) => PSEUDO_ELEMENT.test(variant))) continue
            const side = /^(bg|text|border)-\[(?:color:)?var\(--c-[a-z-]+\)\]$/.exec(base)?.[1]
            const against = side ? sides.get(side) : undefined
            if (!against) continue
            const group = groups.get(name) ?? { nodes: [], against }
            group.nodes.push(node)
            groups.set(name, group)
        }
    }
    return [...groups.entries()].map(([name, { nodes, against }]) => {
        const parts = splitOutside(name, ":")
        const base = parts.pop()!
        return {
            kind: "contract-variant",
            severity: "error",
            key: `contract-variant|${name}`,
            count: nodes.length,
            regions: regionsOf(nodes),
            message: `${name}${places(nodes.length)} (in ${[...new Set(nodes.map((node) => nearestLandmark(node) ?? describeElement(node)))].slice(0, 3).join(", ")}) never shows: the element's own ${against} wins over it, since Tailwind's classes sit in a layer. Use ${parts.join(":")}:!${base} instead, the ! included.`,
        } satisfies Issue
    })
}

// The contract's role for a variable: --c-primary-foreground is primaryForeground
const roleOfVariable = (variable: string) => variable.replace(/^--c-/, "").replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())

// A var(--c-…) the page's <style> never declares paints nothing: the prompt asks for the contract's
// colors as variables on [data-generated-ui], and a repair that only fixes the classes would leave
// the switch pale again
const contractVariableIssues = (page: Page, contract: DesignContract): Issue[] => {
    const declared = new Set(page.sheet.written.map((declaration) => declaration.property).filter((property) => property.startsWith("--c-")))
    const used = new Map<string, HtmlElement[]>()
    for (const node of page.all) {
        const text = [...node.classes, node.attributes.get("style") ?? ""].join(" ")
        for (const match of text.matchAll(/var\((--c-[a-z-]+)/g)) used.set(match[1], [...(used.get(match[1]) ?? []), node])
    }
    for (const declaration of page.sheet.written) {
        for (const match of declaration.value.matchAll(/var\((--c-[a-z-]+)/g)) if (!used.has(match[1])) used.set(match[1], [])
    }
    const missing = [...used.keys()].filter((variable) => !declared.has(variable)).sort()
    if (missing.length === 0) return []
    const colors = contract.colors as Record<string, string>
    const declarations = missing.map((variable) => `${variable}: ${colors[roleOfVariable(variable)] ?? "<the contract's color>"}`)
    const nodes = missing.flatMap((variable) => used.get(variable) ?? [])
    return [{
        kind: "contract-variable",
        severity: "error",
        key: `contract-variable|${missing.join("|")}`,
        count: missing.length,
        regions: regionsOf(nodes),
        message: `The page uses ${missing.map((variable) => `var(${variable})`).join(", ")} but its <style> never declares ${missing.length === 1 ? "it" : "them"}, so ${missing.length === 1 ? "it paints" : "they paint"} nothing. Add [data-generated-ui] { ${declarations.join("; ")} } to the <style> block.`,
    }]
}

// --- Settings sections --------------------------------------------------------------------------

const CONTROL_TAGS = new Set(["select", "textarea"])
const isControl = (node: HtmlElement) =>
    CONTROL_TAGS.has(node.tag) || node.attributes.get("role") === "switch" ||
    (node.tag === "input" && !/^(hidden|submit|button|reset|image)$/i.test(node.attributes.get("type") ?? "text"))

// A settings page whose controls sit in one card with fewer than two titled sections reads as a dump
// of fields: the recipe asks for Profile, Notifications and the like, each with its title
const sectionIssues = (page: Page, context: ValidationContext): Issue[] => {
    if (context.pageKind !== "settings") return []
    const cards = page.all.filter((node) => node.classes.includes("c-card-bg") || node.tag === "form")
    const crowded = cards.filter((card) => {
        const inside = elementsOf(card)
        const controls = inside.filter(isControl).length
        const headings = inside.filter((node) => /^h[2-4]$/.test(node.tag)).length
        return controls >= 4 && headings < 2
    })
    // The innermost: a form inside a card is the one to split
    const holds = (outer: HtmlElement, inner: HtmlElement) => {
        for (let at = inner.parent; at; at = at.parent) if (at === outer) return true
        return false
    }
    const innermost = crowded.filter((card) => !crowded.some((other) => other !== card && holds(card, other)))
    if (innermost.length === 0) return []
    const card = innermost[0]
    const controls = elementsOf(card).filter(isControl).length
    return [{
        kind: "sections",
        severity: "warning",
        key: "sections",
        count: controls,
        regions: regionsOf([card]),
        message: `${controls} settings controls in one card (${nearestLandmark(card) ?? describeElement(card)}) with fewer than 2 section titles. Split them into titled section cards (such as Profile and Notifications), each with an h2 or h3 and a one-line description.`,
    }]
}

// --- Inline SVG --------------------------------------------------------------------------------

const svgIssues = (page: Page): Issue[] => {
    const svgs = page.all.filter((node) => (node.tag === "svg" || node.tag === "math") && !isWithin(node.parent, new Set(["svg", "math"])))
    if (svgs.length === 0) return []
    const spots = [...new Set(svgs.map((node) => nearestLandmark(node.parent) ?? describeElement(node.parent!)))].slice(0, 3)
    return [{
        kind: "inline-svg",
        severity: "error",
        key: "inline-svg",
        count: svgs.length,
        regions: regionsOf(svgs),
        message: `${svgs.length} inline <svg>${svgs.length === 1 ? "" : "s"} (in ${spots.join(", ")}): the design's frame removes inline SVG, so ${svgs.length === 1 ? "it shows" : "they show"} as nothing. Use a short text label or a plain Unicode symbol (→ ✓ ✕ •) for each icon, and draw any chart from divs.`,
    }]
}

// --- Checking a design -------------------------------------------------------------------------

const findIssues = (html: string, contract: DesignContract, context: ValidationContext): Issue[] => {
    const page = readPage(html, context.width ?? DEFAULT_FRAME_WIDTH)
    const copy = copyOf(page)
    return [
        ...contrastIssues(page, contract),
        ...colorIssues(page, contract, context),
        ...copyIssues(copy, context),
        ...nameIssues(copy, context),
        ...placeholderIssues(page, copy, context),
        ...tableIssues(page, context),
        ...imageIssues(page),
        ...collapsedHeightIssues(page),
        ...svgIssues(page),
        ...dataNodeIssues(page, context),
        ...controlIssues(page, contract),
        ...trackIssues(page, contract),
        ...contractVariantIssues(page),
        ...layeredVariantIssues(page),
        ...contractVariableIssues(page, contract),
        ...sectionIssues(page, context),
        ...proofIssues(page, context),
        ...priceIssues(page, context),
        ...chartScaleIssues(page),
    ]
}

// Whether the repair is sent for an issue: an error, or a warning marked repairable
const repairs = (issue: Issue) => issue.severity === "error" || issue.repairable === true

// Every problem the checks find in a design, errors and warnings. With context.previousHtml, a problem
// the earlier page already had, as often, is a warning the repair isn't sent for: only what this
// version brought in is an error, or a repairable warning.
export const validate = (html: string, contract: DesignContract, context: ValidationContext = {}): Issue[] => {
    const issues = findIssues(html, contract, context)
    if (!context.previousHtml) return issues
    const earlier = new Map(findIssues(context.previousHtml, contract, { ...context, previousHtml: undefined }).map((issue) => [issue.key, issue]))
    return issues.map((issue) => {
        const before = earlier.get(issue.key)
        if (!before || before.count < issue.count || !repairs(issue)) return issue
        // Carried over: still sent to the repair where the refine's request works, only reported anywhere else
        if (context.mode === "refine" && context.request && touchedBy(issue, context.request)) return { ...issue, message: `${issue.message} (It was already there, in the part this request changes.)` }
        return { ...issue, severity: "warning", ...(issue.repairable ? { repairable: false } : {}), message: `${issue.message} (It was already there.)` }
    })
}

export const errorCount = (issues: Issue[]) => issues.filter((issue) => issue.severity === "error").length

// Whether the check's issues send a design to the repair
export const needsRepair = (issues: Issue[]) => issues.some(repairs)

// How many places the repairable warnings are in, so a repair that fixes some of them counts
export const repairablePlaces = (issues: Issue[]) => issues.reduce((sum, issue) => sum + (issue.severity === "warning" && issue.repairable ? issue.count : 0), 0)

// Whether a repair beat the design it repaired: fewer errors; or the same errors, in no more places, and
// fewer places with a repairable warning. A repair that trades one error for another isn't better.
export const repairIsBetter = (before: Issue[], after: Issue[]) => {
    const errorsOf = (issues: Issue[]) => issues.filter((issue) => issue.severity === "error")
    const [was, now] = [errorsOf(before), errorsOf(after)]
    if (now.length !== was.length) return now.length < was.length
    const keys = new Set(was.map((issue) => issue.key))
    const places = (issues: Issue[]) => issues.reduce((sum, issue) => sum + issue.count, 0)
    return now.every((issue) => keys.has(issue.key)) && places(now) <= places(was) && repairablePlaces(after) < repairablePlaces(before)
}

// The problems as the repair request lists them, one per line, most important first: the errors, then
// the warnings the repair is sent for
export const REPAIR_LIST_LIMIT = 20

const KIND_ORDER: IssueKind[] = ["contrast", "duplicate-column", "image-size", "collapsed-height", "contract-variant", "contract-variable", "inline-svg", "data-node", "placeholder", "name", "copy", "color", "control", "switch-track", "sections", "proof", "price", "chart-scale"]

export const repairProblems = (issues: Issue[]) => {
    const problems = issues
        .filter(repairs)
        .sort((a, b) => Number(a.severity !== "error") - Number(b.severity !== "error") || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
    const listed = problems.slice(0, REPAIR_LIST_LIMIT).map((issue) => issue.message)
    if (problems.length > REPAIR_LIST_LIMIT) listed.push(`And ${problems.length - REPAIR_LIST_LIMIT} more problems of the kinds above.`)
    return listed
}

// Counts for a log line, with none of the page's words in it: errors by kind, and how many warnings
// the repair is sent for, when there are any
export const issueSummary = (issues: Issue[]) => {
    const repairable = issues.filter((issue) => issue.severity === "warning" && issue.repairable).length
    return {
        errors: errorCount(issues),
        warnings: issues.length - errorCount(issues),
        ...(repairable ? { repairable } : {}),
        kinds: Object.fromEntries(KIND_ORDER.map((kind) => [kind, issues.filter((issue) => issue.kind === kind && issue.severity === "error").length]).filter(([, count]) => count)),
    }
}
