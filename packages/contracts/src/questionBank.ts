import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";

/** The longest question or answer text a Q&A entry carries; the thread holds the rest. */
export const QUESTION_BANK_TEXT_MAX_LENGTH = 2000;

const QUESTION_BANK_MAX_LIMIT = 500;

export const QuestionBankListInput = Schema.Struct({
  /** Matches question text or thread title, ignoring case. */
  query: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(200))),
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

export const QuestionBankEntry = Schema.Struct({
  messageId: MessageId,
  threadId: ThreadId,
  threadTitle: Schema.String,
  projectId: ProjectId,
  projectTitle: Schema.String,
  question: Schema.String,
  /** The question was cut to QUESTION_BANK_TEXT_MAX_LENGTH. */
  questionTruncated: Schema.Boolean,
  askedAt: IsoDateTime,
  /** Null while the agent has not replied yet. */
  answer: Schema.NullOr(QuestionBankAnswer),
  /** Assistant replies to the question, including the one shown. */
  replyCount: Schema.Int,
});
export type QuestionBankEntry = typeof QuestionBankEntry.Type;

export const QuestionBankListResult = Schema.Struct({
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
