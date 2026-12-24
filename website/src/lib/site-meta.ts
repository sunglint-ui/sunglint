export const SITE_URL = "https://sunglint-ui.github.io/sunglint"
export const REPO_URL = "https://github.com/sunglint-ui/sunglint"

/** The path the site is served below, without a slash at the end. Empty at the root of a domain. */
export const BASE = new URL(SITE_URL).pathname.replace(/\/$/, "")
