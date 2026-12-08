const FENCED_CODE = /```[\s\S]*?(?:```|$)/g;
const INLINE_CODE = /`[^`\n]*`/g;
const LINK_TARGET = /\]\([^)\n]*\)/g;
const BARE_URL = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const QUOTED_LINE = /^[ \t]*>.*$/gm;
const SENTENCE_BREAK = /(?<=[.!?])\s+|\n+/;
const ENDS_IN_QUESTION_MARK = /\?[\s"'”’)\]]*$/;
const CLAUSE_BREAK = /[,;:]\s+|\s[-–—]\s/;

// "Can you fix it?" is a request phrased as a question; "can you explain why?" still asks.
const POLITE_REQUEST =
  /^[^\p{L}]*(?:(?:ok(?:ay)?|sweet|great|cool|nice|thanks|so|and|also|hey|hi|right|alright|now|then|please|pls)[,.!]?\s+)*(?:can|could|would|will|wo)(?:n'?t)?\s+(?:you|u|we|ya)\s+(?:(?:please|pls|also|maybe|just|now|then)\s+)*(?!tell\b|explain\b|clarify\b|confirm\b|remind\b|describe\b|summari[sz]e\b|walk\b)\p{L}/iu;

/**
 * Whether a user message asks something, as opposed to a task that happens to hold a "?"
 * in a URL, a code sample, a quote, or a polite request such as "can you run the tests?".
 */
export function isQuestion(text: string): boolean {
  if (!text.includes("?")) return false;
  const prose = text
    .replace(FENCED_CODE, " ")
    .replace(INLINE_CODE, " ")
    .replace(LINK_TARGET, "]")
    .replace(BARE_URL, " ")
    .replace(QUOTED_LINE, " ");
  return prose
    .split(SENTENCE_BREAK)
    .map((sentence) => sentence.trim())
    .some(
      (sentence) =>
        /\p{L}/u.test(sentence) &&
        ENDS_IN_QUESTION_MARK.test(sentence) &&
        !POLITE_REQUEST.test(sentence) &&
        !POLITE_REQUEST.test(sentence.split(CLAUSE_BREAK).at(-1) ?? sentence),
    );
}
