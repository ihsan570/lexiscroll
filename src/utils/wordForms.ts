import type { LexiEntry, WordForm } from "../types/lexiscroll";

const suffixes = [
  "ations",
  "ators",
  "ating",
  "ated",
  "ates",
  "ation",
  "tion",
  "ator",
  "ate",
  "ment",
  "ness",
  "able",
  "ible",
  "est",
  "ing",
  "ity",
  "ly",
  "ed",
  "er",
  "es",
  "s",
].sort((left, right) => right.length - left.length);

export function getWordStem(term: string): string {
  let stem = term.normalize("NFKC").toLowerCase().replace(/[^a-z]/g, "");
  if (stem.length < 4) {
    return "";
  }

  for (let pass = 0; pass < 2; pass += 1) {
    const suffix = suffixes.find((candidate) => stem.endsWith(candidate));
    if (!suffix) {
      break;
    }

    let nextStem = stem.slice(0, -suffix.length);
    if (
      ["ed", "ing", "er", "est"].includes(suffix) &&
      /([^aeiou])\1$/.test(nextStem)
    ) {
      nextStem = nextStem.slice(0, -1);
    }
    if (nextStem.length < 4) {
      return "";
    }
    stem = nextStem;
  }

  return stem;
}

export function wordStemsMatch(leftTerm: string, rightTerm: string): boolean {
  const left = getWordStem(leftTerm);
  const right = getWordStem(rightTerm);
  if (!left || !right) {
    return false;
  }
  if (left === right) {
    return true;
  }

  const shorter = left.length < right.length ? left : right;
  const longer = left.length < right.length ? right : left;
  const difference = longer.slice(shorter.length);
  return (
    shorter.length >= 5 &&
    (difference === "e" || difference === "at") &&
    longer.startsWith(shorter)
  );
}

export function toWordForm(entry: LexiEntry): WordForm {
  const synonyms = [
    ...new Set(
      entry.meanings.flatMap((meaning) =>
        meaning.definitions.flatMap((definition) => definition.synonyms ?? []),
      ),
    ),
  ];

  return {
    term: entry.term,
    partOfSpeech: entry.partOfSpeech ?? entry.meanings[0]?.partOfSpeech ?? "",
    ...(entry.phonetic ? { phonetic: entry.phonetic } : {}),
    definition: entry.definition,
    ...(entry.examples[0] ? { example: entry.examples[0] } : {}),
    ...(synonyms.length > 0 ? { synonyms } : {}),
  };
}

export function mergeWordForm(
  canonical: LexiEntry,
  incoming: LexiEntry,
): LexiEntry {
  const normalizedCanonical = canonical.term.trim().toLowerCase();
  const forms = new Map(
    (canonical.forms ?? [])
      .filter(
        (form) =>
          form.term.trim().toLowerCase() !== normalizedCanonical,
      )
      .map((form) => [form.term.trim().toLowerCase(), form]),
  );
  const aliases = new Set(
    (canonical.aliases ?? [])
      .map((alias) => alias.trim().toLowerCase())
      .filter((alias) => alias && alias !== normalizedCanonical),
  );

  const addForm = (form: WordForm) => {
    const normalizedTerm = form.term.trim().toLowerCase();
    if (!normalizedTerm || normalizedTerm === normalizedCanonical) {
      return;
    }
    if (!forms.has(normalizedTerm)) {
      forms.set(normalizedTerm, form);
    }
    aliases.add(normalizedTerm);
  };

  addForm(toWordForm(incoming));
  for (const form of incoming.forms ?? []) {
    addForm(form);
  }
  for (const alias of incoming.aliases ?? []) {
    const normalizedAlias = alias.trim().toLowerCase();
    if (normalizedAlias && normalizedAlias !== normalizedCanonical) {
      aliases.add(normalizedAlias);
    }
  }

  return {
    ...canonical,
    forms: [...forms.values()],
    aliases: [...aliases],
    ...(canonical.familyFetched || incoming.familyFetched
      ? { familyFetched: true }
      : {}),
  };
}
