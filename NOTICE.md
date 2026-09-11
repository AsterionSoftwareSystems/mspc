# NOTICE

**Michael Scott Paper Company** (provisional name — `src/shared/fork.ts` for
code; this file is prose and carries it as text) is a PRIVATE fork of
**Munder Difflin**.

## Upstream

- Project: [Munder Difflin](https://github.com/chaitanyagiri/munder-difflin)
- Base: tag `v0.4.6`, commit `64bd64d`
- Licence: MIT, © 2026 Chaitanya Giri

Upstream's `LICENSE` is kept **verbatim** in this tree. Our changes are additions
under the same terms; renaming the application does not remove the copyright
notice, and this file is not a substitute for it.

The base was chosen because it is the only revision verified byte-corresponding
to the artifact this office actually runs: 34/34 declared dependencies, 411/411
vendored packages at the same resolved version, and two `.cjs` files byte-identical
between the source tag and the shipped `app.asar`.

## Pixel art — LimeZu (credit required)

The tilesets under `src/renderer/src/assets/` are **Modern Interiors — RPG Tileset
[16x16]** by **[LimeZu](https://limezu.itch.io/moderninteriors)**, used under the
Complete Version licence purchased by upstream (see
`src/renderer/src/assets/tilesets/LIMEZUASSETS-LICENSE.txt` and `ATTRIBUTION.md`).

**That licence requires a live credit.** It is kept in `README.md` and on the
in-app credits screen (Settings → General), and it stays there whether or not this
fork is ever published, and whether or not the application is renamed. A rename is
precisely the moment a credit like this gets dropped, so it is written down here.

The art and the two derived `.tmj` maps do **not** leave this private repository.

## Icons — Lucide (ISC)

In the Professional skin, `src/renderer/src/components/Icon.tsx` draws its icons
with **[Lucide](https://lucide.dev)** (`lucide-react`, pinned in `package.json`),
© 2026 Lucide Icons and Contributors, used under the **ISC licence** (full text:
`node_modules/lucide-react/LICENSE`). Only the icons imported by name are bundled.
The Office skin's pixel icons are this project's own and carry no third-party licence.

## What this fork changes

| area | change | why |
|---|---|---|
| Kimi | hook bridge + agent-file protocol seed + `canReceiveInbox` | existed only as hand-edited bundle bytes; the next build would have lost it |
| Kimi | inbox nudge sent as a bracketed paste | a raw write races Kimi's anti-paste window and the Enter becomes a newline |
| updater | disabled in three layers, `publish:` removed | upstream's feed is baked into the package; an install unlinks the running AppImage |
| analytics | outbound PostHog off structurally | was off only for lack of a build-time key |

Loopback-only instrumentation (`src/main/telemetry.ts`) is **kept**: it never opens
an outbound socket, and the circuit breaker and cost ledger read it.
