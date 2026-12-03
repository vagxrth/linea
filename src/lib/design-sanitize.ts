// How a design's HTML is cleaned before it's shown in its frame (src/hooks/use-styles.ts). DOMPurify's
// HTML profile keeps <style> blocks and forms, which designs use. The sandboxed frame the design is
// shown in is what keeps its CSS and forms away from the app. Shared so tests render a design the same way.
export const DESIGN_SANITIZE_CONFIG = {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["script", "iframe"],
    FORBID_ATTR: ["onerror", "onload", "onclick"],
    ALLOWED_URI_REGEXP: /^(?:(?!\s*(?:javascript|data):).)*$/i,
}
