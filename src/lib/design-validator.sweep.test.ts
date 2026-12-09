import { readdirSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { EVAL_RUN_DIRECTORIES, evalSweep } from "./design-validator.fixtures"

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
    "eval-2026-11-12/landing-initial.html": "1 error (data-node), 0 warnings",
    "eval-2026-11-12/landing-refine.html": "0 errors, 1 warning (color)",
    "eval-2026-11-12/settings-form-initial.html": "1 error (control), 1 warning (sections)",
    "eval-2026-11-12/settings-form-refine.html": "1 error (control), 0 warnings",
    "eval-2026-11-12/workflow-dashboard.html": "0 errors, 0 warnings",
    "eval-2026-11-12/workflow-profile.html": "0 errors, 0 warnings",
    "eval-2026-11-12/workflow-settings.first.html": "2 errors (name, control), 0 warnings",
    "eval-2026-11-12/workflow-settings.html": "1 error (control), 0 warnings",

    // Run 4
    "eval-2026-11-12b/landing-initial.html": "0 errors, 0 warnings",
    "eval-2026-11-12b/landing-refine.html": "0 errors, 1 warning (color)",
    "eval-2026-11-12b/settings-form-initial.first.html": "2 errors (color, contract-variant), 1 warning (sections)",
    "eval-2026-11-12b/settings-form-initial.html": "1 error (contract-variant), 2 warnings (switch-track, sections)",
    "eval-2026-11-12b/settings-form-refine.html": "1 error (contract-variant), 1 warning (switch-track)",
    "eval-2026-11-12b/workflow-dashboard.html": "0 errors, 0 warnings",
    "eval-2026-11-12b/workflow-profile.html": "0 errors, 0 warnings",
    "eval-2026-11-12b/workflow-settings.html": "0 errors, 1 warning (color)",

    // Run 5
    "eval-2026-12-04/landing-initial.html": "0 errors, 1 warning (proof)",
    "eval-2026-12-04/landing-refine.html": "0 errors, 1 warning (color)",
    "eval-2026-12-04/settings-form-initial.html": "0 errors, 1 warning (switch-track)",
    "eval-2026-12-04/settings-form-refine.html": "0 errors, 1 warning (switch-track)",
    "eval-2026-12-04/workflow-dashboard.html": "0 errors, 0 warnings",
    "eval-2026-12-04/workflow-profile.html": "1 error (control), 0 warnings",
    "eval-2026-12-04/workflow-settings.html": "0 errors, 2 warnings (color, switch-track)",

    // Run 6
    "eval-2026-12-04b/landing-initial.html": "0 errors, 0 warnings",
    "eval-2026-12-04b/settings-form-initial.html": "0 errors, 1 warning (switch-track)",
    "eval-2026-12-04b/workflow-dashboard.html": "0 errors, 0 warnings",
    "eval-2026-12-04b/workflow-settings.html": "0 errors, 1 warning (switch-track)",

    // Run 6b
    "eval-2026-12-05/dense-dashboard-initial.html": "0 errors, 0 warnings",
    "eval-2026-12-05/landing-initial.html": "0 errors, 0 warnings",
    "eval-2026-12-05/settings-form-initial.first.html": "1 error (contract-variant), 3 warnings (color, switch-track, sections)",
    "eval-2026-12-05/settings-form-initial.html": "0 errors, 3 warnings (color, switch-track, sections)",
    "eval-2026-12-05/workflow-dashboard.html": "0 errors, 0 warnings",
}

describe("the validator over every page the live evals kept", () => {
    it("knows every run's directory", () => {
        const directories = readdirSync(new URL("./__fixtures__/", import.meta.url), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
        expect(directories.sort()).toEqual([...EVAL_RUN_DIRECTORIES].sort())
    })

    it("finds on each page what the table says", () => {
        expect(evalSweep()).toEqual(EXPECTED)
    })
})
