import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const FENCED_CODE = /```[\s\S]*?(?:```|$)/g;
const INLINE_CODE = /`[^`\n]*`/g;
const LINK_TARGET = /\]\([^)\n]*\)/g;
const BARE_URL = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const QUOTED_LINE = /^[ \t]*>.*$/gm;
// A chunk runs to its "?" or "!"; a period does not end one, so "www.example" stays whole.
const QUESTION_CHUNK = /[^?!\n]*\?+/g;
const CLAUSE_BREAK = /[,;:]\s+|\.{1,3}\s+|…\s*|\s[-–—]+\s|\s(?=(?:so|but|and|or|then)\s)/i;

const FILLERS =
  /^(?:(?:ok(?:ay)?|sweet|great|cool|nice|thanks|so|and|but|or|also|then|hey|hi|hm+|uh+|um+|er+|right|alright|yeah|yep|yes|nah+|no|well|oh|ah|now|just|wait|sorry|actually|btw|pls|please)\b[,.!]?\s+)*/i;
// "Can you fix it?" is a request phrased as a question; "can you explain why?" still asks.
const REQUEST =
  /^(?:can|could|would|will|wo)(?:n'?t)?\s+(?:you|u|we|ya)\s+(?:(?:please|pls|also|maybe|just|now|then|quickly)\s+)*(?!tell\b|explain\b|clarify\b|confirm\b|remind\b|describe\b|summari[sz]e\b|walk\b|think\b|guess\b|recall\b|remember\b)\p{L}/iu;
const REQUEST_PAIR = /\b(?:can|could|would|will|wo)(?:n'?t)?\s+(?:you|u|we|ya)\b/gi;
const QUESTION_START =
  /^(?:what|what's|whats|why|how|how's|hows|when|where|which|who|who's|whose|whom|is|isn't|are|aren't|am|was|wasn't|were|weren't|do|does|doesn't|did|didn't|don't|can|can't|could|couldn't|would|wouldn't|should|shouldn't|will|won't|shall|have|has|hasn't|haven't|had|any|anything|anyone|might|may|must)\b/i;
// "if we ship it, is it easy to roll back?" asks with its verb before the subject.
const INVERSION =
  /\b(?:is|isn't|are|aren't|was|were|do|does|did|don't|doesn't|didn't|can|can't|could|would|should|will|has|have|had)\s+(?:it|there|that|this|these|those|they|we|i|you|he|she)\b/i;
const TAG_QUESTION =
  /\b(?:right|correct|yeah|yes|no|ok|okay|eh|true|is it|isn't it|aren't they|don't you think|or not)\s*\?+$/i;

// Codex wraps a prompt in context blocks and puts the user's words under "## My request:".
const CODEX_REQUEST_HEADING = /^#{1,2} My request(?: for Codex)?:[ \t]*$/gm;
const CODEX_CONTEXT_BLOCK =
  /<(in-app-browser-context|image|skill|recommended_plugins|environment_context|user_instructions|INSTRUCTIONS|external_codex_apps_open_page)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g;
const AGENTS_INSTRUCTIONS_HEADING = /^# AGENTS\.md instructions\b.*$/gm;
const CODEX_PROMPT_REPLY =
  /^\s*<send_user_message_question_reply>([\s\S]*?)<\/send_user_message_question_reply>\s*$/;
const decodePromptReplies = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ question: Schema.String, answer: Schema.String })),
  ),
);

const quote = (text: string) => text.replace(/^/gm, "> ");

/**
 * The part of a message the user wrote, without the context blocks Codex adds. A reply to an
 * agent's prompt becomes the prompt as a quote followed by the user's answer.
 */
export function requestText(text: string): string {
  const reply = CODEX_PROMPT_REPLY.exec(text);
  if (reply) {
    return Option.match(decodePromptReplies(reply[1]), {
      onNone: () => text,
      onSome: (items) =>
        items.map(({ question, answer }) => `${quote(question)}\n\n${answer}`).join("\n\n"),
    });
  }
  let request = text;
  const headings = [...text.matchAll(CODEX_REQUEST_HEADING)];
  const last = headings.at(-1);
  if (last) request = text.slice(last.index + last[0].length);
  return request.replace(CODEX_CONTEXT_BLOCK, "").replace(AGENTS_INSTRUCTIONS_HEADING, "").trim();
}

/** The user's own words in a message: a quoted passage counts only through its comment. */
function userWords(text: string): string {
  const citations = collectAssistantCitations(text);
  if (citations.length === 0) return text;
  let cursor = 0;
  let words = "";
  for (const { start, end, citation } of citations) {
    words += `${text.slice(cursor, start)}\n${citation.comment ?? ""}\n`;
    cursor = end;
  }
  return words + text.slice(cursor);
}

function asksInChunk(chunk: string): boolean {
  if (TAG_QUESTION.test(chunk)) return true;
  // Clauses after a request carry on with it: "can you sort them, and what can be closed?"
  for (const clause of chunk.split(CLAUSE_BREAK)) {
    const words = clause.trim().replace(FILLERS, "");
    if (REQUEST.test(words)) return false;
    if (QUESTION_START.test(words)) return true;
  }
  return INVERSION.test(chunk.replace(REQUEST_PAIR, " "));
}

/**
 * Whether a user message asks something, as opposed to a task that happens to hold a "?"
 * in a URL, a code sample, a quoted passage, or a polite request such as "can you run the tests?".
 */
export function isQuestion(text: string): boolean {
  if (!text.includes("?")) return false;
  const prose = userWords(requestText(text))
    .replace(FENCED_CODE, " ")
    .replace(INLINE_CODE, " ")
    .replace(LINK_TARGET, "]")
    .replace(BARE_URL, " ")
    .replace(QUOTED_LINE, " ")
    .replaceAll("’", "'");
  return (prose.match(QUESTION_CHUNK) ?? []).some(
    (chunk) => /\p{L}/u.test(chunk) && asksInChunk(chunk.trim()),
  );
}
