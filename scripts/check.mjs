#!/usr/bin/env node
/**
 * The store's one gate, and the writer of its index.
 *
 *   node scripts/check.mjs                 check every canvas
 *   node scripts/check.mjs --base <ref>    also require a version bump where a package moved since <ref>
 *   node scripts/check.mjs --write         check, then write index.json pinned to HEAD
 *
 * A host installs only what the index pins, at the commit it names, by its SHA-256 (ADR 0180 in
 * hermesgots), and it re-checks the page with its own scan at install. This gate is what keeps the
 * index honest about the rest: the shape of a package, no data, no tools, recordings that are sound
 * and nothing else, a routine that asks for no more than it may, and a version that moves whenever the bytes do. A canvas's screenshots are pinned the same way, each by its own SHA-256.
 */
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = new URL("..", import.meta.url).pathname
const CANVASES = join(ROOT, "canvases")
const PACKAGE = "package.gots-canvas.json"
const MAX_BYTES = 9 * 1024 * 1024
const IMAGE_CHARS = 96 * 1024
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const VERSION = /^\d+\.\d+\.\d+$/
// In the order the Marketplace shelves them.
const CATEGORIES = ["Journal", "Health", "Food", "Travel", "Reading", "Learning", "Play", "Work", "Money", "Tools"]
// Screenshots: canvases/<slug>/screens/<n>-light.webp, with an optional <n>-dark.webp beside it.
const SCREEN = /^([1-9])-(light|dark)\.webp$/
const MOST_SCREENS = 4
const SCREEN_BYTES = 300 * 1024
// A package's `recordings` (ADR 0355 in hermesgots). The host holds them to the same rules in
// plugin/recordings.py, and one from before this version would install the canvas silent.
const RECORDINGS_PLUGIN = "0.182.0"
const RECORDINGS = { groups: 1000, clips: 1000, marks: 200, seconds: 600, name: 300, id: 64 }
const DOC_BYTES = 256 * 1024
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const BITRATES = {
  1: [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
}
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }

// The words a page carries for its bot's routine (ADR 0357 in hermesgots), found by the id every canvas
// uses. They run unattended with the reader's bot, so a store canvas asks for `gots`, which holds the canvas
// tools, and ways to look things up. 200 and 5,000 are Hermes's own bounds on a routine's name and prompt.
const ROUTINE = /<script\b[^>]*\bid=["']gots-routine["'][^>]*>([\s\S]*?)<\/script>/gi
const ROUTINE_KEYS = "name,prompt,schedule,toolsets,when"
const ROUTINE_TOOLSETS = ["gots", "web", "search", "vision"]
const ROUTINE_NAME = 200
const ROUTINE_PROMPT = 5000

const args = process.argv.slice(2)
const base = args.includes("--base") ? args[args.indexOf("--base") + 1] : null
const write = args.includes("--write")

const problems = []
const fail = (slug, words) => problems.push(`${slug}: ${words}`)

const git = (...rest) => execFileSync("git", rest, { cwd: ROOT, encoding: "utf8" }).trim()

/** The file at ``ref``, or null where it didn't exist there. */
function atBase(path) {
  try {
    return git("show", `${base}:${path}`)
  } catch {
    return null
  }
}

const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number))
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

function checkPage(slug, html) {
  if (typeof html !== "string" || !html.trim()) return fail(slug, "the package holds no page")
  if (!/^\s*<!doctype html>/i.test(html)) fail(slug, "the page doesn't start with <!doctype html>")
  if (!/<html[^>]*\slang=/i.test(html)) fail(slug, "the page's <html> names no lang")
  if (!/<title>[^<]+<\/title>/i.test(html)) fail(slug, "the page has no title")
  if (!/<meta[^>]+name=["']viewport["']/i.test(html)) fail(slug, "the page has no viewport meta")
  if (/<script[^>]+\ssrc=/i.test(html)) fail(slug, "the page loads a script from elsewhere")
  if (/<(iframe|object|embed|base)\b/i.test(html)) fail(slug, "the page embeds something from elsewhere")
  if (/\b(src|href)=["']https?:/i.test(html)) fail(slug, "the page loads a resource from the web")
}

/** Whether bytes are MP3 frames from the first to the last, with no tag before or after them. */
function isMp3(body) {
  let at = 0
  while (at < body.length) {
    if (at + 4 > body.length || body[at] !== 0xff || (body[at + 1] & 0xe0) !== 0xe0) return false
    const version = (body[at + 1] >> 3) & 3
    const layer = (body[at + 1] >> 1) & 3
    const bitrate = body[at + 2] >> 4
    const rate = (body[at + 2] >> 2) & 3
    if (version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || rate === 3) return false
    const kbps = BITRATES[version === 3 ? 1 : 2][bitrate - 1]
    const samples = version === 3 ? 144 : 72
    at += Math.floor((samples * kbps * 1000) / RATES[version][rate]) + ((body[at + 2] >> 1) & 1)
  }
  return at === body.length && at > 0
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value)
const isName = (value, most) =>
  typeof value === "string" && value.length > 0 && [...value].length <= most && !/[\u0000-\u001f\u007f]/.test(value)
const isNumber = (value, least, most) => Number.isFinite(value) && value >= least && value <= most

/** Why a clip isn't a recording, or null where it is one. */
function clipProblem(clip) {
  if (!isObject(clip) || !("audio" in clip) || !("seconds" in clip)) return "is its audio and its seconds"
  const extra = Object.keys(clip).find((key) => !["audio", "seconds", "marks"].includes(key))
  if (extra) return `holds ${extra}, and a clip is only its audio, its seconds and its marks`
  if (typeof clip.audio !== "string" || !BASE64.test(clip.audio) || !isMp3(Buffer.from(clip.audio, "base64")))
    return "isn't an MP3 with no tags"
  if (!isNumber(clip.seconds, 0.01, RECORDINGS.seconds)) return `lasts up to ${RECORDINGS.seconds} seconds`
  const marks = clip.marks ?? []
  if (!Array.isArray(marks) || marks.length > RECORDINGS.marks || !marks.every((one) => isNumber(one, 0, 1)))
    return `has up to ${RECORDINGS.marks} marks, each from 0 to 1`
  return null
}

/** A package's recordings: groups of clips, each an MP3, with room for nothing else. */
function checkRecordings(slug, pkg) {
  const groups = pkg.recordings
  if (groups === undefined) return
  if (!Array.isArray(groups) || groups.length > RECORDINGS.groups)
    return fail(slug, `recordings are a list of up to ${RECORDINGS.groups} groups`)
  const needs = pkg.requires?.plugin
  if (!VERSION.test(needs ?? "") || newer(RECORDINGS_PLUGIN, needs))
    fail(slug, `a canvas with recordings requires plugin ${RECORDINGS_PLUGIN} or newer`)
  const seen = new Set()
  for (const group of groups) {
    if (!isObject(group) || Object.keys(group).sort().join() !== "clips,id" || !isName(group.id, RECORDINGS.id)) {
      fail(slug, "each group of recordings is an id and its clips")
      continue
    }
    if (seen.has(group.id)) fail(slug, `two groups of recordings are both ${group.id}`)
    seen.add(group.id)
    const clips = isObject(group.clips) ? Object.entries(group.clips) : []
    if (!clips.length || clips.length > RECORDINGS.clips)
      fail(slug, `the recordings ${group.id} hold 1 to ${RECORDINGS.clips} clips`)
    // As the host stores it: every character past ASCII is written as an escape.
    const stored = JSON.stringify({ clips: group.clips }).replace(/[\u0080-\uffff]/g, "\\u0000")
    if (stored.length > DOC_BYTES * 0.98) fail(slug, `the recordings ${group.id} are over ${DOC_BYTES / 1024} KB`)
    for (const [words, clip] of clips) {
      if (!isName(words, RECORDINGS.name)) fail(slug, `a clip in ${group.id} is named in 1 to ${RECORDINGS.name} characters`)
      const problem = clipProblem(clip)
      if (problem) fail(slug, `the clip "${words.slice(0, 40)}" in ${group.id} ${problem}`)
    }
  }
}

/** Whether text holds a character a reviewer wouldn't see: a control but a new line, or an invisible one. */
const hides = (value) => /[^\P{C}\n]/u.test(value.replace(/\p{Extended_Pictographic}\uFE0F?\u200D/gu, ""))

/** The routine a page asks its reader to set up, held to what a stranger's words may ask for. */
function checkRoutine(slug, html) {
  const found = typeof html === "string" ? [...html.matchAll(ROUTINE)] : []
  if (!found.length) return null
  if (found.length > 1) return fail(slug, "a page declares one gots-routine")
  let routine
  try {
    routine = JSON.parse(found[0][1])
  } catch {
    return fail(slug, "gots-routine isn't JSON")
  }
  if (!isObject(routine) || Object.keys(routine).sort().join() !== ROUTINE_KEYS)
    return fail(slug, "gots-routine is its name, when, schedule, toolsets and prompt")
  for (const key of ["name", "when", "schedule"])
    if (!isName(routine[key], ROUTINE_NAME) || hides(routine[key]))
      fail(slug, `gots-routine's ${key} is 1 to ${ROUTINE_NAME} characters, all of them visible`)
  const { prompt, toolsets } = routine
  if (!Array.isArray(toolsets) || !toolsets.includes("gots") || !toolsets.every((one) => ROUTINE_TOOLSETS.includes(one)))
    fail(slug, `gots-routine's toolsets are gots and any of ${ROUTINE_TOOLSETS.slice(1).join(", ")}`)
  if (typeof prompt !== "string" || [...prompt].length > ROUTINE_PROMPT)
    return fail(slug, `gots-routine's prompt is at most ${ROUTINE_PROMPT} characters`)
  if (hides(prompt)) fail(slug, "gots-routine's prompt holds a character nobody can see")
  for (const word of ["{canvas}", "canvas_data_write"])
    if (!prompt.includes(word)) fail(slug, `gots-routine's prompt never says ${word}`)
  return routine
}

/** A WebP by its own bytes, and its width and height from its first chunk. */
function webpSize(body) {
  if (body.length < 30 || body.toString("latin1", 0, 4) !== "RIFF" || body.toString("latin1", 8, 12) !== "WEBP") return null
  const chunk = body.toString("latin1", 12, 16)
  if (chunk === "VP8X") return [1 + body.readUIntLE(24, 3), 1 + body.readUIntLE(27, 3)]
  if (chunk === "VP8 ") return [body.readUInt16LE(26) & 0x3fff, body.readUInt16LE(28) & 0x3fff]
  if (chunk === "VP8L") {
    const bits = body.readUInt32LE(21)
    return [1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)]
  }
  return null
}

/** A canvas's screenshots in order, each light one with its dark one where there is one. */
function checkScreens(slug, dir) {
  const folder = join(dir, "screens")
  if (!existsSync(folder)) return []
  const found = {}
  for (const name of readdirSync(folder).sort()) {
    const match = SCREEN.exec(name)
    if (!match) {
      fail(slug, `screens/${name} isn't named <n>-light.webp or <n>-dark.webp`)
      continue
    }
    const body = readFileSync(join(folder, name))
    const size = webpSize(body)
    if (!size) fail(slug, `screens/${name} isn't a WebP`)
    else if (size[0] >= size[1]) fail(slug, `screens/${name} is a phone's screen, taller than it is wide`)
    if (body.length > SCREEN_BYTES) fail(slug, `screens/${name} is over ${SCREEN_BYTES / 1024} KB`)
    ;(found[match[1]] ||= {})[match[2]] = {
      path: `canvases/${slug}/screens/${name}`,
      sha256: createHash("sha256").update(body).digest("hex"),
      size: body.length,
    }
  }
  const numbers = Object.keys(found).sort()
  if (numbers.length > MOST_SCREENS) fail(slug, `a canvas has at most ${MOST_SCREENS} screenshots`)
  numbers.forEach((n, i) => {
    if (Number(n) !== i + 1) fail(slug, `screenshots are numbered from 1 with no gap, and ${n} isn't ${i + 1}`)
    if (!found[n].light) fail(slug, `screenshot ${n} has no light one`)
  })
  return numbers.map((n) => found[n])
}

const entries = []
const routines = []
for (const slug of existsSync(CANVASES) ? readdirSync(CANVASES).sort() : []) {
  const dir = join(CANVASES, slug)
  if (!SLUG.test(slug)) {
    fail(slug, "a canvas's folder is a kebab-case slug")
    continue
  }
  const packagePath = join(dir, PACKAGE)
  const storePath = join(dir, "store.json")
  if (!existsSync(packagePath)) {
    fail(slug, `no ${PACKAGE}`)
    continue
  }
  if (!existsSync(storePath)) {
    fail(slug, "no store.json")
    continue
  }
  const raw = readFileSync(packagePath)
  if (raw.length > MAX_BYTES) fail(slug, `the package is over ${MAX_BYTES / 1024 / 1024} MB`)
  let pkg, store
  try {
    pkg = JSON.parse(raw.toString("utf8"))
  } catch {
    fail(slug, "the package isn't JSON")
    continue
  }
  try {
    store = JSON.parse(readFileSync(storePath, "utf8"))
  } catch {
    fail(slug, "store.json isn't JSON")
    continue
  }
  if (pkg.kind !== "gots-canvas" || pkg.format !== 1) fail(slug, "the package isn't a format 1 Gots canvas")
  const title = pkg.canvas?.title
  if (typeof title !== "string" || !title.trim()) fail(slug, "the package's canvas has no title")
  checkPage(slug, pkg.page?.html)
  if (Array.isArray(pkg.page?.tools) && pkg.page.tools.length) fail(slug, "a store canvas declares no tools")
  if (Array.isArray(pkg.data) && pkg.data.length) fail(slug, "a store canvas carries no data")
  checkRecordings(slug, pkg)
  const routine = checkRoutine(slug, pkg.page?.html)
  if (routine) routines.push([slug, routine])
  const image = pkg.canvas?.image
  if (image && (typeof image !== "string" || !image.startsWith("data:image/") || image.length > IMAGE_CHARS))
    fail(slug, "the canvas's image is an inline picture of at most 96 KB")

  if (typeof store.version !== "string" || !VERSION.test(store.version))
    fail(slug, "store.json's version is major.minor.patch")
  if (typeof store.summary !== "string" || !store.summary.trim() || store.summary.length > 400)
    fail(slug, "store.json's summary is one to 400 characters")
  if (!CATEGORIES.includes(store.category))
    fail(slug, `store.json's category is one of ${CATEGORIES.join(", ")}`)
  const screens = checkScreens(slug, dir)

  if (base) {
    const before = atBase(`canvases/${slug}/${PACKAGE}`)
    if (before !== null && before !== raw.toString("utf8").trim()) {
      const was = JSON.parse(atBase(`canvases/${slug}/store.json`) ?? "{}").version
      if (was && !newer(store.version, was))
        fail(slug, `the package changed, so store.json's version must move past ${was}`)
    }
  }

  entries.push({
    slug,
    path: `canvases/${slug}/${PACKAGE}`,
    sha256: createHash("sha256").update(raw).digest("hex"),
    size: raw.length,
    version: store.version,
    title: typeof title === "string" ? title.trim() : slug,
    summary: store.summary,
    category: store.category,
    ...(typeof pkg.canvas?.mark === "string" ? { mark: pkg.canvas.mark } : {}),
    ...(typeof image === "string" ? { image } : {}),
    ...(screens.length ? { screens } : {}),
    requires: { plugin: pkg.requires?.plugin ?? "0.129.0" },
  })
}

if (problems.length) {
  console.error(problems.map((one) => `✗ ${one}`).join("\n"))
  process.exit(1)
}
console.log(`✓ ${entries.length} canvas${entries.length === 1 ? "" : "es"}`)

// No check can judge what a prompt asks for, so whoever merges is shown every word of it. The bar in front
// keeps a line of it from reading as a command to GitHub's runner.
for (const [slug, one] of routines)
  console.log(
    [`${slug} asks for a routine: ${one.name} (${one.when}, ${one.toolsets.join(", ")})`, ...one.prompt.split("\n")].join("\n  | "),
  )

if (write) {
  const index = { format: 1, commit: git("rev-parse", "HEAD"), categories: CATEGORIES, canvases: entries }
  writeFileSync(join(ROOT, "index.json"), `${JSON.stringify(index, null, 2)}\n`)
  console.log(`✓ index.json pinned to ${index.commit}`)
}
