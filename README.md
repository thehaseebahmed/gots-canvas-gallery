# Gots canvas gallery

The canvases the Gots app's **Gallery** offers. A bot's host reads `index.json` from this
repository and installs a canvas by fetching its package at the commit the index pins and checking
its SHA-256, then imports it as a foreign canvas: no web images, and its reads of the bot's own
chats ask first.

## Publishing a canvas

1. In Gots, open the canvas, then **Options → Export** with *Include data* off.
2. Add a folder `canvases/<slug>/` with:
   - `package.gots-canvas.json`: the exported file, renamed.
   - `store.json`: `{ "version": "1.0.0", "summary": "…", "category": "Journal" }`.
   - `screens/`: one to four phone screenshots the Marketplace shows on the canvas's page, named
     `1-light.webp`, `1-dark.webp`, `2-light.webp` and so on. Take them at 390 × 844 at twice the
     pixels, with made-up data only, and keep each under 300 KB. A dark one is optional; where it is
     missing a dark phone shows the light one.
3. Open a pull request, one per canvas, titled `Add <Name> v1.0.0` or `Update <Name> to v1.1.0`, and
   fill in [the template](.github/pull_request_template.md). The **Check** job must pass.

### Recordings

A canvas that needs sound may carry it in the package, beside `page`. Nothing else a canvas saves can
ship.

```json
"requires": { "plugin": "0.182.0" },
"recordings": [
  { "id": "fr-1", "clips": { "Bonjour !": { "audio": "<base64 MP3>", "seconds": 0.8, "marks": [0] } } }
]
```

- `audio` is an MP3 with no tags: `ffmpeg -i in.wav -map_metadata -1 -id3v2_version 0 out.mp3`.
- `marks` is optional: where each word starts, from 0 to 1.
- A group is at most 256 KB, and the whole package 9 MB.
- The host stores each group in the canvas's `recordings` collection, so the page reads one with
  `canvas.data.get("recordings", "fr-1")`. Save what the reader makes in another collection: an update
  writes over this one.
- Ship only voices and sounds made for the canvas or licensed for it, and say which in the pull
  request.

An export never writes `recordings`, so add them to the exported file by hand.

### Routines

A page can't search the web or run on a schedule. A canvas that needs that carries the words for a
routine, which its reader copies and sends to their bot. Copy the block in
[`routine.md`](https://github.com/thehaseebahmed/hermesgots/blob/main/plugin/skills/canvas-craft/routine.md),
so every canvas asks the same way.

The words run unattended with somebody else's bot, so in this gallery:

- `toolsets` is `gots` and any of `web`, `search` and `vision`, so no terminal, files or connected apps.
  `gots` holds more than the canvas tools, such as asking another bot, so the prompt is read for that too.
- `prompt` is at most 5,000 characters, with none that are invisible. It writes only to its own canvas and
  sends nothing anywhere.
- The Check job prints the whole prompt. Paste it in the pull request too: the owner reads every word
  before merging.
- An update never changes a routine that a reader already set up. Keep drawing what the old words write.

### Rules

A store canvas carries no data and declares no tools. When you change a package, raise its
`store.json` version. Screenshots and `store.json` can change without one.

Categories, in the order the Marketplace shelves them: Journal, Health, Food, Travel, Reading,
Learning, Play, Work, Money, Tools.

Only the owner merges. After a merge, the **Index** job writes `index.json`.

## Checking locally

```sh
node scripts/check.mjs                     # every canvas
node scripts/check.mjs --base origin/main  # and the version bumps
```
