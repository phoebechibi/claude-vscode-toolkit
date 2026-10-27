/**
 * VS Code reads permanent command-line arguments from `argv.json` in the user
 * data directory. A third-party extension may only use a proposed menu
 * (`scm/inputBox`) when its id is listed under `enable-proposed-api` there,
 * so enabling the message-box button is a file edit followed by a restart.
 *
 * The file is JSON with comments (and possibly trailing commas), which is why
 * this module keeps a length-preserving "blanked" copy for index lookups and a
 * tolerant parse for verification instead of rewriting the file as plain JSON.
 */

const PROPOSAL_KEY = "enable-proposed-api";

/** Replaces comments with spaces, keeping every index (and newline) intact. */
export function blankComments(input: string): string {
  const out: string[] = [];
  let inString = false;
  let escaped = false;
  let inLine = false;
  let inBlock = false;

  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    const next = input[i + 1];

    if (inLine) {
      if (char === "\n") {
        inLine = false;
        out.push("\n");
      } else {
        out.push(" ");
      }
      continue;
    }

    if (inBlock) {
      if (char === "*" && next === "/") {
        out.push("  ");
        i++;
        inBlock = false;
      } else {
        out.push(char === "\n" ? "\n" : " ");
      }
      continue;
    }

    if (inString) {
      out.push(char);
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      out.push(char);
      continue;
    }
    if (char === "/" && next === "/") {
      inLine = true;
      out.push("  ");
      i++;
      continue;
    }
    if (char === "/" && next === "*") {
      inBlock = true;
      out.push("  ");
      i++;
      continue;
    }

    out.push(char);
  }

  return out.join("");
}

/** JSON.parse for JSONC, dropping trailing commas outside strings. */
function parseJsonc(input: string): unknown {
  const blanked = blankComments(input);
  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < blanked.length; i++) {
    const char = blanked[i];

    if (inString) {
      out += char;
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }

    if (char === ",") {
      let j = i + 1;
      while (j < blanked.length && /\s/.test(blanked[j])) {
        j++;
      }
      if (blanked[j] === "}" || blanked[j] === "]") {
        continue;
      }
    }

    out += char;
  }

  return JSON.parse(out);
}

function proposalList(text: string): string[] {
  try {
    const parsed = parseJsonc(text) as Record<string, unknown> | undefined;
    const list = parsed?.[PROPOSAL_KEY];
    return Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

export function hasProposal(text: string, extensionId: string): boolean {
  return proposalList(text).some((entry) => entry.toLowerCase() === extensionId.toLowerCase());
}

export interface AddProposalResult {
  text?: string;
  changed: boolean;
  error?: string;
}

/**
 * Adds `extensionId` to `enable-proposed-api`, preserving comments and the
 * rest of the file. Returns the original text unchanged when it is already
 * listed, and an error instead of a broken file when the result does not parse.
 */
export function addProposal(text: string, extensionId: string): AddProposalResult {
  if (hasProposal(text, extensionId)) {
    return { text, changed: false };
  }

  const blanked = blankComments(text);
  const keyMatch = /"enable-proposed-api"\s*:\s*\[([^\]]*)\]/.exec(blanked);
  let updated: string;

  if (keyMatch) {
    // Insert after `[` rather than before `]`: an array that ends in a comment
    // would otherwise put the comma after the comment, which does not parse.
    const openBracket = blanked.indexOf("[", keyMatch.index);
    const needsComma = keyMatch[1].trim().length > 0;
    updated =
      text.slice(0, openBracket + 1) +
      `${JSON.stringify(extensionId)}${needsComma ? ", " : ""}` +
      text.slice(openBracket + 1);
  } else {
    const openBrace = blanked.indexOf("{");
    if (openBrace < 0) {
      return { changed: false, error: "argv.json does not contain a JSON object." };
    }
    // Inserting directly after `{` sidesteps having to find the last property,
    // which may be followed by a comment. The trailing comma is valid JSONC.
    updated =
      text.slice(0, openBrace + 1) +
      `\n\t"${PROPOSAL_KEY}": [${JSON.stringify(extensionId)}],` +
      text.slice(openBrace + 1);
  }

  if (!hasProposal(updated, extensionId)) {
    return { changed: false, error: "Could not verify the edited argv.json." };
  }

  return { text: updated, changed: true };
}
