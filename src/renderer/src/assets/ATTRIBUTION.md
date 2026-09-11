# Asset attribution

The office tilesets and Tiled maps in this directory are vendored from
[`shahar061/the-office`](https://github.com/shahar061/the-office) (project code: ISC).

## Pixel art from LimeZu (licensed)

The tilesets (`tilesets/*.png`) are from **Modern Interiors - RPG Tileset [16X16]** by
[LimeZu](https://limezu.itch.io/moderninteriors), used under the **Complete Version licence**
purchased on 2026-08-20 (see `tilesets/LIMEZUASSETS-LICENSE.txt`):

- ✅ May be **edited and used in any commercial or non-commercial project**.
- ❌ May not be resold, or edited and resold.
- ⚠️ **Credits are required**, linking to <https://limezu.itch.io/>. This obligation is live. The
  link must stay in the README acknowledgements, in the app's about/credits surface, and on the
  website. Removing it breaks the licence.

The three bundled tilesets are `interiors.png`, `office-tileset.png` and
`a5-office-floors-walls.png`. Each one is imported by `scene/office/themeRegistry.ts` and actually
drawn on the office floor. Nothing else in this directory is LimeZu art.

## The Office cast is *not* LimeZu art

Every character, meaning the card portraits and the walking sprites on the office floor, is drawn
procedurally in [`scene/office/portraitArt.ts`](../scene/office/portraitArt.ts) from per-character
recipes. These are original, fully custom-drawn busts, not recolours of anyone else's sprites, and
they carry no third-party licence.

This was not always true. The cast was once recoloured from LimeZu's `Adam/Alex/Amelia/Bob` walk
sheets; those sheets were deleted on 2026-08-20 once nothing referenced them any more. If you are
reading old commits or an old copy of this file, that is the change you are looking at.

## Tiled map

`maps/office.tmj` and `maps/brooklyn99.tmj` are Tiled JSON maps built on the LimeZu tilesets
above. Both are imported by `themeRegistry.ts`; a map that nothing imports is not shipped, and
should be deleted rather than left to imply an asset is in use.

## Knight Rider info-card art — Nicolás (own art)

`cast/knight-rider-cards/*-portrait.png` (8 files: devon, michael, bonnie, rc3, april, wilton,
elliot, chuck) are **original art by Nicolás**, the project's owner, drawn by him for this app. Kevin
cut them from Nicolás's sheet (`references/knight-rider/`, outside the repo, never modified); they
are copied here byte for byte. They are not LimeZu art and carry no third-party licence. They are
shown only as info cards in Pro mode (`components/KnightRiderInfoCard.tsx`); the floor's Knight
Rider sprites are still borrowed Office frames. "Knight Rider", FLAG and the character names belong
to their rights holders; the drawings are Nicolás's.
