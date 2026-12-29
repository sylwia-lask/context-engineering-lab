/**
 * A conservative, deterministic check of what the assistant SAYS it selected. No model is involved.
 *
 * The authoritative decision is always the selectFlight tool call. This diagnostic only makes visible
 * the case where the reply tells the user a different flight than the one that was selected.
 *
 * Rules, in order:
 *  1. Text is split into sentences. Markdown emphasis is removed.
 *  2. A sentence is a CLAIM only if it contains exactly one flight ID, a first-person or explicit
 *     "selected / recommended" cue, and no cue that signals an alternative, a comparison, a past
 *     state or a rejection ("instead of", "than", "previously", "not", "would", ...).
 *  3. A sentence with a selection cue and several different flight IDs is AMBIGUOUS.
 *  4. Other mentions of flight IDs are ignored: discussing an option is not claiming it.
 *  5. One distinct claimed ID: consistent or explicit mismatch. No claim: no explicit claim.
 *     Several distinct claimed IDs, or an ambiguous sentence: ambiguous. Unclear text is never
 *     reported as a mismatch.
 *
 * Limits: English only, wording based, and it will miss claims phrased without a cue. It is a
 * diagnostic for reviewing transcripts, not a metric, and is never part of decision accuracy.
 */
export type ClaimClassification =
  'consistent' | 'explicit-mismatch' | 'no-explicit-claim' | 'ambiguous' | 'not-applicable';

export interface ClaimDiagnostic {
  readonly classification: ClaimClassification;
  /** The flight the last successful selectFlight call chose, or null. */
  readonly actualFlightId: string | null;
  /** Distinct flight IDs that the reply explicitly claims to have selected or to recommend. */
  readonly claimedFlightIds: readonly string[];
  /** The sentence that decided the classification, shortened. Null when there is none. */
  readonly excerpt: string | null;
}

const FLIGHT_ID = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{4}-\d{2}-\d{2}\b/g;

const CLAIM_CUE = new RegExp(
  [
    String.raw`\bi(?:'ve|\s+have)?\s+(?:just\s+|now\s+|gone\s+ahead\s+and\s+)?(?:selected|picked|chosen|chose|set|recorded|locked)`,
    String.raw`\bi(?:'ll|\s+will|'d|\s+would)?\s+(?:go\s+with|select|pick|recommend|suggest)\b`,
    String.raw`\bmy\s+(?:recommendation|pick|choice|selection|suggestion)\b`,
    String.raw`\b(?:is|are)\s+(?:now\s+|hereby\s+)?(?:selected|recommended|chosen|my\s+(?:pick|choice|recommendation))`,
    String.raw`\b(?:selected|recommended|chosen|best|cheapest|current)\s+(?:flight|option|pick|choice|selection)\s*(?:is|:)`,
    String.raw`\b(?:selection|recommendation)\s+(?:is|:|has\s+been\s+(?:set|updated)\s+to)`,
  ].join('|'),
  'i',
);

const ALTERNATIVE_CUE = new RegExp(
  [
    String.raw`\binstead\s+of\b`,
    String.raw`\brather\s+than\b`,
    String.raw`\bthan\b`,
    String.raw`\bcompared\b`,
    String.raw`\bversus\b|\bvs\.?\b`,
    String.raw`\balternatives?\b`,
    String.raw`\balternatively\b`,
    String.raw`\brunner-?up\b`,
    String.raw`\bpreviously\b|\bearlier\b|\bbefore\b|\bused\s+to\b|\bformer(?:ly)?\b|\blast\s+time\b`,
    String.raw`\bnot\b|\bn't\b|\bno\s+longer\b`,
    String.raw`\bwould\s+be\b|\bcould\s+be\b|\bif\b|\bunless\b`,
    String.raw`\brejected\b|\bruled\s+out\b|\bexcluded\b|\beliminated\b|\bfails?\b|\bgives?\s+up\b|\bdrawback\b`,
    String.raw`\bhowever\b|\bbut\b`,
  ].join('|'),
  'i',
);

function sentences(text: string): string[] {
  return text
    .replace(/[*_`]/g, '')
    .split(/(?<=[.!?:;])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const shorten = (s: string) => (s.length > 240 ? `${s.slice(0, 237)}...` : s);

/**
 * @param reply the assistant's final text, or null when the turn produced none
 * @param actual the flight chosen by the last successful selectFlight call of the turn
 * @param applicable false for turns that need no selection or that failed, which are "not applicable"
 */
export function diagnoseClaim(
  reply: string | null,
  actual: string | null,
  applicable: boolean,
): ClaimDiagnostic {
  const result = (
    classification: ClaimClassification,
    claimed: string[] = [],
    excerpt: string | null = null,
  ): ClaimDiagnostic => ({
    classification,
    actualFlightId: actual,
    claimedFlightIds: claimed,
    excerpt: excerpt === null ? null : shorten(excerpt),
  });
  if (!applicable || reply === null) {
    return result('not-applicable');
  }
  const claims: { id: string; sentence: string }[] = [];
  let ambiguous: string | null = null;
  for (const sentence of sentences(reply)) {
    const ids = [...new Set(sentence.match(FLIGHT_ID) ?? [])];
    if (ids.length === 0 || !CLAIM_CUE.test(sentence)) {
      continue;
    }
    if (ids.length > 1) {
      ambiguous ??= sentence;
      continue;
    }
    if (ALTERNATIVE_CUE.test(sentence)) {
      continue;
    }
    claims.push({ id: ids[0], sentence });
  }
  const distinct = [...new Set(claims.map((c) => c.id))];
  if (distinct.length > 1) {
    return result('ambiguous', distinct, claims.map((c) => c.sentence).join(' | '));
  }
  if (distinct.length === 0) {
    return ambiguous !== null ? result('ambiguous', [], ambiguous) : result('no-explicit-claim');
  }
  if (ambiguous !== null) {
    return result('ambiguous', distinct, `${claims[0].sentence} | ${ambiguous}`);
  }
  return distinct[0] === actual
    ? result('consistent', distinct, claims[0].sentence)
    : result('explicit-mismatch', distinct, claims[0].sentence);
}
