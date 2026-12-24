import { BASE } from "../lib/site-meta.ts"

interface MdastNode {
  type: string
  url?: string
  children?: MdastNode[]
}

/** Documents link to `/docs/…`. This adds the path that the site is served below. */
export function remarkBasePath() {
  return function visit(node: MdastNode): void {
    if (node.url?.startsWith("/") && !node.url.startsWith("//")) node.url = BASE + node.url
    node.children?.forEach(visit)
  }
}
