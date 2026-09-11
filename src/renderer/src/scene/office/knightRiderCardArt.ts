// Knight Rider INFO-CARD art (t-499): Nicolás's own drawings, one portrait per
// core character, cut from his sheet by Kevin (references/knight-rider/). These
// are NOT the 18x28 scene-sprite portraits of the SPEC (castSheet.ts): they are
// ~152x176 illustrations for the Pro (focus) view. They live in their own folder,
// assets/cast/knight-rider-cards/, precisely so knightRiderCast's sprite glob
// (assets/cast/knight-rider/*.png, which matches `<id>-portrait.png`) never
// mistakes them for sprite portraits. Pure: the URLs are passed in.

/** Engine id → the file's short name (Kevin's crops use the SPEC short names).
 *  Stevie (bench) is not on Nicolás's sheet, so she has no card. */
export const KR_CARD_FILE_ID: Readonly<Record<string, string>> = {
  'devon-miles': 'devon', 'michael-knight': 'michael', 'bonnie-barstow': 'bonnie', 'rc3': 'rc3',
  'april-curtis': 'april', 'wilton-knight': 'wilton', 'elliot-sykes': 'elliot', 'chuck-wallyburton': 'chuck'
};

/** Each character's role as the sheet prints it (DIRECTOR, FIELD OPERATIVE, …),
 *  as the i18n key under `knightRider.roles`. */
export const KR_CARD_ROLE: Readonly<Record<string, string>> = {
  'devon-miles': 'director',
  'michael-knight': 'fieldOperative',
  'bonnie-barstow': 'chiefEngineer',
  'rc3': 'fieldSupport',
  'april-curtis': 'technicalSpecialist',
  'wilton-knight': 'founder',
  'elliot-sykes': 'engineerOperative',
  'chuck-wallyburton': 'federalAgent'
};

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** The card portrait's URL for a character, or undefined — an Office character,
 *  Stevie, or a missing file all mean "no card", and the caller keeps the sprite. */
export function krCardPortraitFor(character: string, urls: Readonly<Record<string, string>>): string | undefined {
  if (!own(KR_CARD_FILE_ID, character)) return undefined;
  const want = `${KR_CARD_FILE_ID[character]}-portrait.png`;
  for (const [p, url] of Object.entries(urls)) if (p.slice(p.lastIndexOf('/') + 1) === want) return url;
  return undefined;
}

/** The role key, or undefined for anyone without a card. */
export function krCardRole(character: string): string | undefined {
  return own(KR_CARD_ROLE, character) ? KR_CARD_ROLE[character] : undefined;
}
