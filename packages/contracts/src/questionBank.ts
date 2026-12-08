import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";

/** The longest answer text a Q&A entry carries; the thread holds the rest. */
export const QUESTION_BANK_TEXT_MAX_LENGTH = 2000;

/** The longest question text an entry carries. Quote links take room the reader never sees. */
export const QUESTION_BANK_QUESTION_MAX_LENGTH = 8000;

const QUESTION_BANK_MAX_LIMIT = 500;

/**
 * Which entries a listing holds. `open` and `resolved` split the bank by whether the user marked
 * the question resolved; `unanswered` is the open ones no agent replied to; `removed` holds the
 * messages the user took out of the bank.
 */
export const QuestionBankFilter = Schema.Literals([
  "all",
  "open",
  "unanswered",
  "resolved",
  "removed",
]);
export type QuestionBankFilter = typeof QuestionBankFilter.Type;

export const QuestionBankListInput = Schema.Struct({
  /** Matches question text or thread title, ignoring case. */
  query: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(200))),
  projectId: Schema.optionalKey(ProjectId),
  /** Defaults to `all`. */
  filter: Schema.optionalKey(QuestionBankFilter),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: QUESTION_BANK_MAX_LIMIT })),
  ),
});
export type QuestionBankListInput = typeof QuestionBankListInput.Type;

export const QuestionBankAnswer = Schema.Struct({
  messageId: MessageId,
  text: Schema.String,
  /** The text was cut to QUESTION_BANK_TEXT_MAX_LENGTH. */
  truncated: Schema.Boolean,
  answeredAt: IsoDateTime,
});
export type QuestionBankAnswer = typeof QuestionBankAnswer.Type;

/**
 * How a message is in the bank: `detected` as a question, `saved` by the user although it did not
 * read as one, or `removed` by the user.
 */
export const QuestionBankInclusion = Schema.Literals(["detected", "saved", "removed"]);
export type QuestionBankInclusion = typeof QuestionBankInclusion.Type;

export const QuestionBankEntry = Schema.Struct({
  messageId: MessageId,
  threadId: ThreadId,
  threadTitle: Schema.String,
  projectId: ProjectId,
  projectTitle: Schema.String,
  /** The message's raw text, markdown and quote links included. */
  question: Schema.String,
  /** The question was cut to QUESTION_BANK_QUESTION_MAX_LENGTH, before any link it would split. */
  questionTruncated: Schema.Boolean,
  askedAt: IsoDateTime,
  /** Null while the agent has not replied yet. */
  answer: Schema.NullOr(QuestionBankAnswer),
  /** Assistant replies to the question, including the one shown. */
  replyCount: Schema.Int,
  inclusion: QuestionBankInclusion,
  resolvedAt: Schema.NullOr(IsoDateTime),
  pinnedAt: Schema.NullOr(IsoDateTime),
});
export type QuestionBankEntry = typeof QuestionBankEntry.Type;

export const QuestionBankListResult = Schema.Struct({
  /** Pinned entries that match the listing, most recently pinned first, kept out of `entries`. */
  pinned: Schema.Array(QuestionBankEntry),
  entries: Schema.Array(QuestionBankEntry),
  /** Older questions exist beyond `limit`. */
  hasMore: Schema.Boolean,
});
export type QuestionBankListResult = typeof QuestionBankListResult.Type;

export class QuestionBankListError extends Schema.TaggedError<QuestionBankListError>()(
  "QuestionBankListError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const QuestionBankStatusInput = Schema.Struct({ messageId: MessageId });
export type QuestionBankStatusInput = typeof QuestionBankStatusInput.Type;

/** Where one of the user's messages stands in the bank. */
export const QuestionBankStatus = Schema.Struct({
  messageId: MessageId,
  threadId: ThreadId,
  /** Null when the message is not in the bank: it did not read as a question and was not saved. */
  inclusion: Schema.NullOr(QuestionBankInclusion),
  resolvedAt: Schema.NullOr(IsoDateTime),
  pinnedAt: Schema.NullOr(IsoDateTime),
});
export type QuestionBankStatus = typeof QuestionBankStatus.Type;

/** Changes one of the user's messages in the bank. Unset fields keep their value. */
export const QuestionBankUpdateInput = Schema.Struct({
  messageId: MessageId,
  /** `saved` puts the message in the bank, `removed` takes it out. */
  inclusion: Schema.optionalKey(Schema.Literals(["saved", "removed"])),
  resolved: Schema.optionalKey(Schema.Boolean),
  pinned: Schema.optionalKey(Schema.Boolean),
});
export type QuestionBankUpdateInput = typeof QuestionBankUpdateInput.Type;

export class QuestionBankUpdateError extends Schema.TaggedError<QuestionBankUpdateError>()(
  "QuestionBankUpdateError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
