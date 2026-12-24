import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto"
import { readFileSync } from "node:fs"

/** Generate an Ed25519 key pair encoded as single-line base64 DER strings. */
export function generateUpdateKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  }
}

function loadPrivateKey(raw) {
  const trimmed = raw.trim()
  if (trimmed.startsWith("-----BEGIN")) return createPrivateKey(trimmed)
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed)
    if (typeof parsed.privateKey !== "string") throw new Error("Update key JSON is missing privateKey.")
    return loadPrivateKey(parsed.privateKey)
  }
  return createPrivateKey({ key: Buffer.from(trimmed, "base64"), format: "der", type: "pkcs8" })
}

export function loadPublicKey(raw) {
  const trimmed = raw.trim()
  if (trimmed.startsWith("-----BEGIN")) return createPublicKey(trimmed)
  return createPublicKey({ key: Buffer.from(trimmed, "base64"), format: "der", type: "spki" })
}

export function hashBuffer(bytes) {
  return createHash("sha256").update(bytes).digest("hex")
}

export function signUpdateArchive(archivePath, privateKeyRaw) {
  const bytes = readFileSync(archivePath)
  const sha256 = hashBuffer(bytes)
  const key = loadPrivateKey(privateKeyRaw)
  // Sign the canonical sha256 digest string so verification can stream large archives if needed.
  const signature = sign(null, Buffer.from(sha256, "utf8"), key).toString("base64")
  return { sha256, signature }
}

export function verifyUpdateArchive(bytes, expectedSha256, signatureBase64, publicKeyRaw) {
  const actual = hashBuffer(bytes)
  if (actual !== expectedSha256.toLowerCase()) return false
  const key = loadPublicKey(publicKeyRaw)
  return verify(null, Buffer.from(actual, "utf8"), key, Buffer.from(signatureBase64, "base64"))
}

export function mergeUpdateManifests(fragments, options = {}) {
  if (!fragments.length) throw new Error("At least one platform update fragment is required.")
  const version = options.version ?? fragments[0].version
  const platforms = {}
  for (const fragment of fragments) {
    if (fragment.version !== version) {
      throw new Error(`Mismatched update versions across fragments: ${version} vs ${fragment.version}.`)
    }
    const baseUrl = options.baseUrl?.replace(/\/+$/, "")
    const url = baseUrl ? `${baseUrl}/${fragment.filename}` : fragment.url ?? fragment.filename
    platforms[fragment.target] = {
      url,
      sha256: fragment.sha256,
      signature: fragment.signature,
    }
  }
  return {
    version,
    pubDate: options.pubDate ?? new Date().toISOString(),
    notes: options.notes ?? "",
    platforms,
  }
}
