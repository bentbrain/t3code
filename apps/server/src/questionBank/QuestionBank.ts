import {
  IsoDateTime,
  MessageId,
  ProjectId,
  QUESTION_BANK_QUESTION_MAX_LENGTH,
  QUESTION_BANK_TEXT_MAX_LENGTH,
  type QuestionBankEntry,
  type QuestionBankInclusion,
  type QuestionBankListInput,
  type QuestionBankListResult,
  type QuestionBankStatus,
  type QuestionBankUpdateInput,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import {
  MARKDOWN_LINK,
  messageSearchText,
  nonPlaceholderMessageCondition,
  searchableThreadCondition,
} from "../orchestration-v2/messageSearchIndex.ts";
import { isQuestion, requestText } from "./isQuestion.ts";

const DEFAULT_LIMIT = 50;
// Candidates hold a "?"; the JS filter drops polite requests, so a page reads a few batches.
const CANDIDATE_BATCH = 200;
const MAX_CANDIDATE_BATCHES = 25;
const MAX_PINNED = 100;

export class QuestionBankError extends Schema.TaggedError<QuestionBankError>()(
  "QuestionBankError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Reading the Q&A bank failed.";
  }
}

export class QuestionNotFoundError extends Schema.TaggedError<QuestionNotFoundError>()(
  "QuestionNotFoundError",
  { messageId: MessageId },
) {
  override get message(): string {
    return `No message you sent has id ${this.messageId}.`;
  }
}

const CandidateRequest = Schema.Struct({
  query: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(ProjectId),
  removed: Schema.Boolean,
  resolved: Schema.NullOr(Schema.Boolean),
  pinned: Schema.NullOr(Schema.Boolean),
  beforeAt: Schema.NullOr(Schema.String),
  beforeId: Schema.NullOr(Schema.String),
  limit: Schema.Int,
});

const MarkFields = {
  inclusion: Schema.NullOr(Schema.Literals(["saved", "removed"])),
  resolvedAt: Schema.NullOr(IsoDateTime),
  pinnedAt: Schema.NullOr(IsoDateTime),
};

const CandidateRow = Schema.Struct({
  messageId: MessageId,
  threadId: ThreadId,
  threadTitle: Schema.String,
  projectId: ProjectId,
  projectTitle: Schema.String,
  text: Schema.String,
  askedAt: IsoDateTime,
  ...MarkFields,
});
type CandidateRow = typeof CandidateRow.Type;

const AnswerRow = Schema.Struct({
  questionId: MessageId,
  replyCount: Schema.Int,
  answerId: Schema.NullOr(MessageId),
  answerText: Schema.NullOr(Schema.String),
  answeredAt: Schema.NullOr(IsoDateTime),
});
type AnswerRow = typeof AnswerRow.Type;

const MessageRow = Schema.Struct({
  messageId: MessageId,
  threadId: ThreadId,
  text: Schema.String,
  ...MarkFields,
});
type MessageRow = typeof MessageRow.Type;

export class QuestionBank extends Context.Service<
  QuestionBank,
  {
    /** The user's questions across this environment's threads, newest first, with their answers. */
    readonly list: (
      input: QuestionBankListInput,
    ) => Effect.Effect<QuestionBankListResult, QuestionBankError>;
    /** Where one of the user's messages stands in the bank. */
    readonly status: (
      messageId: MessageId,
    ) => Effect.Effect<QuestionBankStatus, QuestionBankError | QuestionNotFoundError>;
    /** Saves, removes, resolves or pins one of the user's messages. */
    readonly update: (
      input: QuestionBankUpdateInput,
    ) => Effect.Effect<QuestionBankStatus, QuestionBankError | QuestionNotFoundError>;
  }
>()("t3/questionBank/QuestionBank") {}

/** Cuts markdown to `max` characters, before any link the cut would split. */
function cutMarkdown(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    if (match.index >= end) break;
    if (match.index + match[0].length > end) {
      end = match.index;
      break;
    }
  }
  const previous = text.charCodeAt(end - 1);
  if (previous >= 0xd800 && previous <= 0xdbff) end -= 1;
  return text.slice(0, end).trimEnd();
}

// The orchestrator stores the user's reply to an agent's prompt under this id; the agent asked.
const PROMPT_ANSWER_ID_PREFIX = "async-answer:";

function asksQuestion(row: { readonly messageId: MessageId; readonly text: string }): boolean {
  return !row.messageId.startsWith(PROMPT_ANSWER_ID_PREFIX) && isQuestion(row.text);
}

// A mark the user set keeps a message listed although the detector would now pass it over.
function inclusionOf(row: CandidateRow | MessageRow): QuestionBankInclusion | null {
  if (row.inclusion !== null) return row.inclusion;
  return row.resolvedAt !== null || row.pinnedAt !== null || asksQuestion(row) ? "detected" : null;
}

// SQLite compares a flag as 0 or 1.
function sqlFlag(flag: boolean | null): number | null {
  return flag === null ? null : flag ? 1 : 0;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Kept out of the migrations so it cannot collide with a future upstream migration.
  yield* sql`
    CREATE TABLE IF NOT EXISTS question_bank_marks (
      message_id TEXT PRIMARY KEY,
      inclusion TEXT CHECK (inclusion IN ('saved', 'removed')),
      resolved_at TEXT,
      pinned_at TEXT,
      updated_at TEXT NOT NULL
    )
  `;

  const userMessageCondition = sql.literal(`
    messages.role = 'user'
    AND messages.streaming = 0
    AND json_valid(messages.payload_json)
    AND COALESCE(json_extract(messages.payload_json, '$.createdBy'), 'user') = 'user'
    AND json_extract(messages.payload_json, '$.scheduledTaskId') IS NULL
    AND json_extract(messages.payload_json, '$.workflowScript') IS NOT 1
  `);

  const candidates = SqlSchema.findAll({
    Request: CandidateRequest,
    Result: CandidateRow,
    execute: (request) => {
      const resolved = sqlFlag(request.resolved);
      const pinned = sqlFlag(request.pinned);
      return sql`
        SELECT
          messages.message_id AS "messageId",
          messages.thread_id AS "threadId",
          threads.title AS "threadTitle",
          threads.project_id AS "projectId",
          projects.title AS "projectTitle",
          json_extract(messages.payload_json, '$.text') AS text,
          messages.created_at AS "askedAt",
          marks.inclusion AS inclusion,
          marks.resolved_at AS "resolvedAt",
          marks.pinned_at AS "pinnedAt"
        FROM orchestration_v2_projection_messages AS messages
        INNER JOIN orchestration_v2_projection_threads AS threads
          ON threads.thread_id = messages.thread_id
        INNER JOIN projection_projects AS projects
          ON projects.project_id = threads.project_id
        LEFT JOIN question_bank_marks AS marks
          ON marks.message_id = messages.message_id
        WHERE ${userMessageCondition}
          AND ${nonPlaceholderMessageCondition(sql)}
          AND ${searchableThreadCondition(sql, "threads")}
          AND projects.deleted_at IS NULL
          AND (CASE WHEN ${sqlFlag(request.removed)} = 1
            THEN marks.inclusion IS 'removed'
            ELSE marks.inclusion IS 'saved' OR (marks.inclusion IS NULL AND (
              (instr(${messageSearchText(sql)}, '?') > 0
                AND messages.message_id NOT LIKE ${`${PROMPT_ANSWER_ID_PREFIX}%`})
              OR marks.resolved_at IS NOT NULL
              OR marks.pinned_at IS NOT NULL))
            END)
          AND (${resolved} IS NULL OR (marks.resolved_at IS NOT NULL) = ${resolved})
          AND (${pinned} IS NULL OR (marks.pinned_at IS NOT NULL) = ${pinned})
          AND (${request.projectId} IS NULL OR threads.project_id = ${request.projectId})
          AND (${request.query} IS NULL
            OR instr(lower(${messageSearchText(sql)}), ${request.query}) > 0
            OR instr(lower(threads.title), ${request.query}) > 0)
          AND (${request.beforeAt} IS NULL
            OR (messages.created_at, messages.message_id) < (${request.beforeAt}, ${request.beforeId}))
        ORDER BY messages.created_at DESC, messages.message_id DESC
        LIMIT ${request.limit}
      `;
    },
  });

  // A question's replies are the assistant messages after it in its run, up to the user's next
  // message there. One asked while the agent already worked is answered by the first reply; one
  // that started the run, by the last, which is where agents conclude.
  const answers = SqlSchema.findAll({
    Request: Schema.Struct({ questionIds: Schema.fromJsonString(Schema.Array(MessageId)) }),
    Result: AnswerRow,
    execute: ({ questionIds }) => sql`
      WITH questions AS MATERIALIZED (
        SELECT messages.message_id, messages.thread_id, messages.run_id, messages.created_at
        FROM orchestration_v2_projection_messages AS messages
        WHERE messages.message_id IN (SELECT value FROM json_each(${questionIds}))
      ),
      replies AS MATERIALIZED (
        SELECT questions.message_id AS question_id, replies.message_id, replies.created_at
        FROM questions
        INNER JOIN orchestration_v2_projection_messages AS replies
          ON replies.thread_id = questions.thread_id
          AND replies.role = 'assistant'
          AND replies.streaming = 0
          AND (questions.run_id IS NULL OR replies.run_id = questions.run_id)
          AND (replies.created_at, replies.message_id) > (questions.created_at, questions.message_id)
        WHERE NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_messages AS later
          WHERE later.thread_id = questions.thread_id
            AND later.role = 'user'
            AND COALESCE(json_extract(later.payload_json, '$.createdBy'), 'user') = 'user'
            AND (questions.run_id IS NULL OR later.run_id = questions.run_id)
            AND (later.created_at, later.message_id) > (questions.created_at, questions.message_id)
            AND (later.created_at, later.message_id) < (replies.created_at, replies.message_id)
        )
      ),
      picked AS (
        SELECT
          questions.message_id AS question_id,
          (SELECT count(*) FROM replies WHERE replies.question_id = questions.message_id)
            AS reply_count,
          CASE
            WHEN questions.run_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM orchestration_v2_projection_messages AS earlier
              WHERE earlier.thread_id = questions.thread_id
                AND earlier.run_id = questions.run_id
                AND earlier.role = 'assistant'
                AND (earlier.created_at, earlier.message_id)
                  < (questions.created_at, questions.message_id)
            )
            THEN (
              SELECT replies.message_id FROM replies
              WHERE replies.question_id = questions.message_id
              ORDER BY replies.created_at ASC, replies.message_id ASC LIMIT 1
            )
            ELSE (
              SELECT replies.message_id FROM replies
              WHERE replies.question_id = questions.message_id
              ORDER BY replies.created_at DESC, replies.message_id DESC LIMIT 1
            )
          END AS answer_id
        FROM questions
      )
      SELECT
        picked.question_id AS "questionId",
        picked.reply_count AS "replyCount",
        picked.answer_id AS "answerId",
        substr(json_extract(answers.payload_json, '$.text'), 1, ${QUESTION_BANK_TEXT_MAX_LENGTH + 1})
          AS "answerText",
        answers.created_at AS "answeredAt"
      FROM picked
      LEFT JOIN orchestration_v2_projection_messages AS answers
        ON answers.message_id = picked.answer_id
    `,
  });

  const message = SqlSchema.findOneOption({
    Request: MessageId,
    Result: MessageRow,
    execute: (messageId) => sql`
      SELECT
        messages.message_id AS "messageId",
        messages.thread_id AS "threadId",
        json_extract(messages.payload_json, '$.text') AS text,
        marks.inclusion AS inclusion,
        marks.resolved_at AS "resolvedAt",
        marks.pinned_at AS "pinnedAt"
      FROM orchestration_v2_projection_messages AS messages
      LEFT JOIN question_bank_marks AS marks
        ON marks.message_id = messages.message_id
      WHERE messages.message_id = ${messageId}
        AND ${userMessageCondition}
    `,
  });

  const writeMark = SqlSchema.void({
    Request: Schema.Struct({ messageId: MessageId, ...MarkFields, updatedAt: IsoDateTime }),
    execute: (mark) =>
      mark.inclusion === null && mark.resolvedAt === null && mark.pinnedAt === null
        ? sql`DELETE FROM question_bank_marks WHERE message_id = ${mark.messageId}`
        : sql`
          INSERT INTO question_bank_marks
            (message_id, inclusion, resolved_at, pinned_at, updated_at)
          VALUES
            (${mark.messageId}, ${mark.inclusion}, ${mark.resolvedAt}, ${mark.pinnedAt}, ${mark.updatedAt})
          ON CONFLICT (message_id) DO UPDATE SET
            inclusion = excluded.inclusion,
            resolved_at = excluded.resolved_at,
            pinned_at = excluded.pinned_at,
            updated_at = excluded.updated_at
        `,
  });

  const answersFor = (rows: ReadonlyArray<CandidateRow>) =>
    rows.length === 0
      ? Effect.succeed(new Map<MessageId, AnswerRow>())
      : answers({ questionIds: rows.map((row) => row.messageId) }).pipe(
          Effect.map((found) => new Map(found.map((row) => [row.questionId, row]))),
        );

  const toEntry = (row: CandidateRow, answer: AnswerRow | undefined): QuestionBankEntry => {
    const question = cutMarkdown(requestText(row.text), QUESTION_BANK_QUESTION_MAX_LENGTH);
    return {
      messageId: row.messageId,
      threadId: row.threadId,
      threadTitle: row.threadTitle,
      projectId: row.projectId,
      projectTitle: row.projectTitle,
      question,
      questionTruncated: question.length < row.text.length,
      askedAt: row.askedAt,
      replyCount: answer?.replyCount ?? 0,
      answer:
        answer?.answerId && answer.answerText !== null && answer.answeredAt !== null
          ? {
              messageId: answer.answerId,
              text: cutMarkdown(answer.answerText, QUESTION_BANK_TEXT_MAX_LENGTH),
              truncated: answer.answerText.length > QUESTION_BANK_TEXT_MAX_LENGTH,
              answeredAt: answer.answeredAt,
            }
          : null,
      inclusion: inclusionOf(row) ?? "detected",
      resolvedAt: row.resolvedAt,
      pinnedAt: row.pinnedAt,
    };
  };

  const list = Effect.fn("QuestionBank.list")(
    function* (input: QuestionBankListInput) {
      const limit = input.limit ?? DEFAULT_LIMIT;
      const filter = input.filter ?? "all";
      const removed = filter === "removed";
      const unanswered = filter === "unanswered";
      const base = {
        query: input.query ? input.query.toLowerCase() : null,
        projectId: input.projectId ?? null,
        removed,
        resolved: filter === "resolved" ? true : filter === "open" || unanswered ? false : null,
      };
      const keep = (row: CandidateRow) => removed || inclusionOf(row) !== null;

      const pinnedRows = removed
        ? []
        : (yield* candidates({
            ...base,
            pinned: true,
            beforeAt: null,
            beforeId: null,
            limit: MAX_PINNED,
          })).filter(keep);
      const pinnedAnswers = yield* answersFor(pinnedRows);
      const pinned = pinnedRows
        .map((row) => toEntry(row, pinnedAnswers.get(row.messageId)))
        .filter((entry) => !unanswered || entry.answer === null)
        .toSorted((left, right) => (right.pinnedAt ?? "").localeCompare(left.pinnedAt ?? ""));

      const found: Array<CandidateRow> = [];
      const answersById = new Map<MessageId, AnswerRow>();
      let before: { at: string; id: string } | null = null;
      let exhausted = false;
      for (let batch = 0; batch < MAX_CANDIDATE_BATCHES && found.length <= limit; batch++) {
        const rows: ReadonlyArray<CandidateRow> = yield* candidates({
          ...base,
          pinned: removed ? null : false,
          beforeAt: before?.at ?? null,
          beforeId: before?.id ?? null,
          limit: CANDIDATE_BATCH,
        });
        let kept = rows.filter(keep);
        if (unanswered) {
          const batchAnswers = yield* answersFor(kept);
          kept = kept.filter((row) => !batchAnswers.get(row.messageId)?.answerText);
          for (const [id, answer] of batchAnswers) answersById.set(id, answer);
        }
        found.push(...kept);
        const last = rows.at(-1);
        if (rows.length < CANDIDATE_BATCH || last === undefined) {
          exhausted = true;
          break;
        }
        before = { at: last.askedAt, id: last.messageId };
      }
      const page = found.slice(0, limit);
      if (!unanswered) {
        for (const [id, answer] of yield* answersFor(page)) answersById.set(id, answer);
      }
      return {
        pinned,
        entries: page.map((row) => toEntry(row, answersById.get(row.messageId))),
        hasMore: found.length > limit || !exhausted,
      };
    },
    Effect.mapError((cause) => new QuestionBankError({ cause })),
  );

  const readMessage = (messageId: MessageId) =>
    message(messageId).pipe(
      Effect.mapError((cause) => new QuestionBankError({ cause })),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new QuestionNotFoundError({ messageId })),
          onSome: Effect.succeed,
        }),
      ),
    );

  const toStatus = (row: MessageRow): QuestionBankStatus => ({
    messageId: row.messageId,
    threadId: row.threadId,
    inclusion: inclusionOf(row),
    resolvedAt: row.resolvedAt,
    pinnedAt: row.pinnedAt,
  });

  const status = Effect.fn("QuestionBank.status")(function* (messageId: MessageId) {
    return toStatus(yield* readMessage(messageId));
  });

  const update = Effect.fn("QuestionBank.update")(function* (input: QuestionBankUpdateInput) {
    const current = yield* readMessage(input.messageId);
    const now = DateTime.formatIso(yield* DateTime.now);
    // Saving a message the detector already lists only clears a removal, so "saved" keeps
    // meaning the user added it by hand.
    const inclusion =
      input.inclusion === "saved" && asksQuestion(current)
        ? null
        : (input.inclusion ?? current.inclusion);
    const stamp = (set: boolean | undefined, at: IsoDateTime | null) =>
      set === undefined ? at : set ? (at ?? now) : null;
    const next = {
      inclusion,
      resolvedAt: stamp(input.resolved, current.resolvedAt),
      // A removed message leaves the pinned section with the rest of the bank.
      pinnedAt: inclusion === "removed" ? null : stamp(input.pinned, current.pinnedAt),
    };
    yield* writeMark({ messageId: current.messageId, ...next, updatedAt: now }).pipe(
      Effect.mapError((cause) => new QuestionBankError({ cause })),
    );
    return toStatus({ ...current, ...next });
  });

  return QuestionBank.of({ list, status, update });
});

export const layer = Layer.effect(QuestionBank, make);
