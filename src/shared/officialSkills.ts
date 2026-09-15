/**
 * OFFICIAL ANTHROPIC SKILLS (t-616) — a pinned, badged shelf for the Skills
 * Browse surface, sourced from `anthropics/skills` (verified against the repo
 * at commit tree `main`, 2026-09-15; not the community catalog in `skills.ts`,
 * and not upstream MSPC's 0.5.2 "Capabilities > Marketplace" — no 0.5.2 code,
 * copy, layout or assets were consulted for this file).
 *
 * The repo splits into two license groups (per-skill `LICENSE.txt`, no root
 * LICENSE): the 15 example skills are Apache 2.0 (`doc-coauthoring` ships with
 * no LICENSE.txt of its own, but the repo README states the example-skills set
 * as a whole is Apache 2.0, carving out only the four document skills below);
 * `docx`/`pdf`/`pptx`/`xlsx` are source-available ("Proprietary. LICENSE.txt
 * has complete terms" per their own frontmatter) — NOT open source, NEVER
 * bundled or auto-installed, link out only.
 *
 * Every URL is a GitHub folder inside `anthropics/skills` — exactly the shape
 * `installSkill` (skills.ts) already downloads for any catalog row, so the
 * Apache-2.0 shelf installs through the SAME existing route, zero new code
 * there. Descriptions here are written fresh for this UI (one line, no agent
 * trigger-condition prose), not copied from each SKILL.md's frontmatter,
 * which is written for an agent to parse, not for a person to skim.
 *
 * DOCUMENT_SKILLS is grouped by format (docx/pdf/pptx/xlsx), each holding TWO
 * rows: Anthropic's own (source-available, link only) and — since t-617 (Jim
 * vetted `claude-office-skills/skills`, MIT, script-free) — a vendored,
 * bundled row per format, `resources/skills/{docx,pdf,pptx,xlsx}-manipulation`
 * (the pdf one is `pdf-extraction`: extraction only, not full read/edit).
 * `pptx-manipulation`'s upstream frontmatter `description` was the mangled
 * literal `">"`; patched to one line (MIT permits it), noted in its own
 * `resources/skills/pptx-manipulation/NOTICE.md`. Every vendored SKILL.md is
 * otherwise byte-identical to the pinned commit, and every vendored folder
 * carries its own `LICENSE` + `NOTICE.md` (repo, sha, what changed).
 */

export interface OfficialSkillEntry {
  /** The skill's own folder name — also its installed dir name under ~/.claude/skills. */
  id: string;
  name: string;
  description: string;
  /** A GitHub folder URL inside anthropics/skills, installable via the existing installSkill route. */
  url: string;
  /** Shown first on the shelf: the meta-skill that lets an agent author its own skills. */
  pinned?: boolean;
}

/** The 15 Apache-2.0 example skills. skill-creator is pinned first. */
export const OFFICIAL_SKILLS: OfficialSkillEntry[] = [
  {
    id: 'skill-creator',
    name: 'skill-creator',
    description: 'Create a new skill, improve an existing one, or benchmark how well a skill triggers.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/skill-creator',
    pinned: true
  },
  {
    id: 'mcp-builder',
    name: 'mcp-builder',
    description: "Build a well-designed MCP server (Python FastMCP or Node/TypeScript) that exposes an external API to an agent.",
    url: 'https://github.com/anthropics/skills/tree/main/skills/mcp-builder'
  },
  {
    id: 'frontend-design',
    name: 'frontend-design',
    description: 'Guidance for a distinctive, intentional visual design instead of templated defaults.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/frontend-design'
  },
  {
    id: 'webapp-testing',
    name: 'webapp-testing',
    description: 'Test a local web app with Playwright — screenshots, browser logs, UI behaviour checks.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/webapp-testing'
  },
  {
    id: 'doc-coauthoring',
    name: 'doc-coauthoring',
    description: 'A structured, iterative workflow for co-authoring docs, proposals and specs with the user.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/doc-coauthoring'
  },
  {
    id: 'canvas-design',
    name: 'canvas-design',
    description: 'Create an original poster, piece of art or static design as a PNG or PDF.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/canvas-design'
  },
  {
    id: 'algorithmic-art',
    name: 'algorithmic-art',
    description: 'Generative art with p5.js — seeded randomness, flow fields, particle systems.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/algorithmic-art'
  },
  {
    id: 'brand-guidelines',
    name: 'brand-guidelines',
    description: "Apply Anthropic's own brand colors and typography to an artifact.",
    url: 'https://github.com/anthropics/skills/tree/main/skills/brand-guidelines'
  },
  {
    id: 'claude-api',
    name: 'claude-api',
    description: 'Reference for the Claude API and Anthropic SDK: models, pricing, tool use, MCP, caching.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/claude-api'
  },
  {
    id: 'academy-guide',
    name: 'academy-guide',
    description: 'Recommends Claude Academy courses and tutorials for "how do I use Claude" questions.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/academy-guide'
  },
  {
    id: 'discernment-nudge',
    name: 'discernment-nudge',
    description: 'Appends a few follow-up questions after a substantive answer, so the user double-checks it.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/discernment-nudge'
  },
  {
    id: 'internal-comms',
    name: 'internal-comms',
    description: 'Templates for internal communications: status reports, leadership updates, FAQs, incident reports.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/internal-comms'
  },
  {
    id: 'slack-gif-creator',
    name: 'slack-gif-creator',
    description: 'Build animated GIFs sized and validated for Slack.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/slack-gif-creator'
  },
  {
    id: 'theme-factory',
    name: 'theme-factory',
    description: 'Apply one of ten preset color/font themes to an artifact, or generate a new one.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/theme-factory'
  },
  {
    id: 'web-artifacts-builder',
    name: 'web-artifacts-builder',
    description: 'Scaffolds a multi-file React/Tailwind/shadcn artifact, bundled down to one HTML file.',
    url: 'https://github.com/anthropics/skills/tree/main/skills/web-artifacts-builder'
  }
];

export interface DocumentSkillEntry {
  /** Bundled rows use their `resources/skills/<id>` folder name, so the row is
   *  traceable to the vendored copy on disk. */
  id: string;
  /** Who publishes this row, shown next to the format so two rows for the same
   *  format read as different things — e.g. "Anthropic", "claude-office-skills". */
  publisher: string;
  description: string;
  /** 'link': the source to open externally. 'bundled': the pinned-commit
   *  source, for attribution — never used to install, it already ships. */
  url: string;
  /** Badge text for the license, e.g. "source-available", "MIT". */
  license: string;
  /** 'link' = Anthropic's own, source-available — Learn more only, never
   *  bundled. 'bundled' = vendored into `resources/skills/<id>` (t-617); ships
   *  with the app already, exactly like any other bundled skill — no install
   *  action, just the license badge and a "ships with the app" note. */
  kind: 'link' | 'bundled';
  /** A key suffix (t('skillsTab.note' + Note)) for a short qualifier next to
   *  the format name — 'extractionOnly' for the vendored pdf skill, since it
   *  reads a PDF and does not create or edit one. Not prose: the scanner in
   *  test/t590-english-literal-guard.test.cjs would flag literal English text
   *  here, so this is an identifier, translated at the render site. */
  note?: string;
}

/** One group per document format: Anthropic's own link-only row, and — since
 *  t-617 — a vendored, bundled MIT row for the same format. */
export interface DocumentFormatGroup {
  format: 'docx' | 'pdf' | 'pptx' | 'xlsx';
  entries: DocumentSkillEntry[];
}

/** claude-office-skills/skills commit vendored for t-617 (Jim vetted; excludes
 *  tfriedel/claude-office-skills, ComposioHQ and tristan-mcinnis, which Jim
 *  found republish or relabel Anthropic's own proprietary document skills). */
const T617_SHA = '9c4c7d5cd2813a8936bf2c9fdb174ea883b85a11';

const anthropicDoc = (
  format: DocumentFormatGroup['format'],
  description: string
): DocumentSkillEntry => ({
  id: `${format}-anthropic`,
  publisher: 'Anthropic',
  description,
  url: `https://github.com/anthropics/skills/tree/main/skills/${format}`,
  license: 'source-available',
  kind: 'link'
});

const vendoredDoc = (
  format: DocumentFormatGroup['format'],
  id: string,
  description: string,
  note?: string
): DocumentSkillEntry => ({
  id,
  publisher: 'claude-office-skills',
  description,
  url: `https://github.com/claude-office-skills/skills/tree/${T617_SHA}/${id}`,
  license: 'MIT',
  kind: 'bundled',
  note
});

export const DOCUMENT_SKILLS: DocumentFormatGroup[] = [
  {
    format: 'docx',
    entries: [
      anthropicDoc('docx', 'Create, read and edit Word documents (.docx, .dotx).'),
      vendoredDoc('docx', 'docx-manipulation', 'Create, edit, and manipulate Word documents programmatically using python-docx.')
    ]
  },
  {
    format: 'pdf',
    entries: [
      anthropicDoc('pdf', 'Read, create, merge, split and fill PDF files.'),
      vendoredDoc('pdf', 'pdf-extraction', 'Extract text, tables, and metadata from PDFs using pdfplumber.', 'extractionOnly')
    ]
  },
  {
    format: 'pptx',
    entries: [
      anthropicDoc('pptx', 'Create and edit PowerPoint slide decks (.pptx, .potx).'),
      vendoredDoc('pptx', 'pptx-manipulation', 'Create, edit, and manipulate PowerPoint presentations programmatically using python-pptx.')
    ]
  },
  {
    format: 'xlsx',
    entries: [
      anthropicDoc('xlsx', 'Create and edit spreadsheets (.xlsx, .csv) with formulas and formatting.'),
      vendoredDoc('xlsx', 'xlsx-manipulation', 'Create, edit, and manipulate Excel spreadsheets programmatically using openpyxl.')
    ]
  }
];
