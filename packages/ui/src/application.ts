export type ApplicationTarget = "web" | "desktop"

export type Applications<Target extends ApplicationTarget = ApplicationTarget, Definition extends object = object> =
  Readonly<Partial<Record<Target, () => Promise<{ default: Definition }>>>>

export async function loadApplication<Target extends ApplicationTarget, Definition extends object>(
  applications: Applications<Target, Definition>,
  target: Target,
): Promise<Definition> {
  const load = applications[target]
  if (typeof load !== "function") throw new Error(`No Application declared for "${target}".`)
  const application = (await load()).default
  if (typeof application !== "object" || application === null) {
    throw new Error(`The "${target}" Application module must export its definition as default.`)
  }
  return application
}
