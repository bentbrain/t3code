import {
  IsoDateTime,
  MessageId,
  ProjectId,
  QUESTION_BANK_TEXT_MAX_LENGTH,
  type QuestionBankEntry,
  type QuestionBankListInput,
  type QuestionBankListResult,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import {
  messageSearchText,
  nonPlaceholderMessageCondition,
  searchableThreadCondition,
} from "../orchestration-v2/messageSearchIndex.ts";
import { isQuestion } from "./isQuestion.ts";

const DEFAULT_LIMIT = 50;
// Candidates hold a "?"; the JS filter drops polite requests, so a page reads a few batches.
const CANDIDATE_BATCH = 200;
const MAX_CANDIDATE_BATCHES = 25;

export class QuestionBankError extends Schema.TaggedError<QuestionBankError>()(
  "QuestionBankError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Listing questions failed.";
  }
}

const CandidateRequest = Schema.Struct({
  query: Schema.NullOr(Schema.String),
  beforeAt: Schema.NullOr(Schema.String),
  beforeId: Schema.NullOr(Schema.String),
  limit: Schema.Int,
});

const CandidateRow = Schema.Struct({
  messageId: MessageId,
  threadId: ThreadId,
  threadTitle: Schema.String,
  projectId: ProjectId,
  projectTitle: Schema.String,
  question: Schema.String,
  askedAt: IsoDateTime,
});

const AnswerRow = Schema.Struct({
  questionId: MessageId,
  replyCount: Schema.Int,
  answerId: Schema.NullOr(MessageId),
  answerText: Schema.NullOr(Schema.String),
  answeredAt: Schema.NullOr(IsoDateTime),
});

export class QuestionBank extends Context.Service<
  QuestionBank,
  {
    /** The user's questions across this environment's threads, newest first, with their answers. */
    readonly list: (
      input: QuestionBankListInput,
    ) => Effect.Effect<QuestionBankListResult, QuestionBankError>;
  }
>()("t3/questionBank/QuestionBank") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const candidates = SqlSchema.findAll({
    Request: CandidateRequest,
    Result: CandidateRow,
    execute: ({ query, beforeAt, beforeId, limit }) => sql`
      SELECT
        messages.message_id AS "messageId",
        messages.thread_id AS "threadId",
        threads.title AS "threadTitle",
        threads.project_id AS "projectId",
        projects.title AS "projectTitle",
        ${messageSearchText(sql)} AS question,
        messages.created_at AS "askedAt"
      FROM orchestration_v2_projection_messages AS messages
      INNER JOIN orchestration_v2_projection_threads AS threads
        ON threads.thread_id = messages.thread_id
      INNER JOIN projection_projects AS projects
        ON projects.project_id = threads.project_id
      WHERE messages.role = 'user'
        AND messages.streaming = 0
        AND json_valid(messages.payload_json)
        AND COALESCE(json_extract(messages.payload_json, '$.createdBy'), 'user') = 'user'
        AND json_extract(messages.payload_json, '$.scheduledTaskId') IS NULL
        AND json_extract(messages.payload_json, '$.workflowScript') IS NOT 1
        AND instr(${messageSearchText(sql)}, '?') > 0
        AND ${nonPlaceholderMessageCondition(sql)}
        AND ${searchableThreadCondition(sql, "threads")}
        AND projects.deleted_at IS NULL
        AND (${query} IS NULL
          OR instr(lower(${messageSearchText(sql)}), ${query}) > 0
          OR instr(lower(threads.title), ${query}) > 0)
        AND (${beforeAt} IS NULL
          OR (messages.created_at, messages.message_id) < (${beforeAt}, ${beforeId}))
      ORDER BY messages.created_at DESC, messages.message_id DESC
      LIMIT ${limit}
    `,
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

  const list = Effect.fn("QuestionBank.list")(
    function* (input: QuestionBankListInput) {
      const limit = input.limit ?? DEFAULT_LIMIT;
      const query = input.query ? input.query.toLowerCase() : null;
      const found: Array<typeof CandidateRow.Type> = [];
      let before: { at: string; id: string } | null = null;
      let exhausted = false;
      for (let batch = 0; batch < MAX_CANDIDATE_BATCHES && found.length <= limit; batch++) {
        const rows: ReadonlyArray<typeof CandidateRow.Type> = yield* candidates({
          query,
          beforeAt: before?.at ?? null,
          beforeId: before?.id ?? null,
          limit: CANDIDATE_BATCH,
        });
        found.push(...rows.filter((row) => isQuestion(row.question)));
        const last = rows.at(-1);
        if (rows.length < CANDIDATE_BATCH || last === undefined) {
          exhausted = true;
          break;
        }
        before = { at: last.askedAt, id: last.messageId };
      }
      const page = found.slice(0, limit);
      const answerRows =
        page.length === 0 ? [] : yield* answers({ questionIds: page.map((row) => row.messageId) });
      const answersById = new Map(answerRows.map((row) => [row.questionId, row]));
      const entries = page.map((row): QuestionBankEntry => {
        const answer = answersById.get(row.messageId);
        return {
          ...row,
          question: row.question.slice(0, QUESTION_BANK_TEXT_MAX_LENGTH),
          questionTruncated: row.question.length > QUESTION_BANK_TEXT_MAX_LENGTH,
          replyCount: answer?.replyCount ?? 0,
          answer:
            answer?.answerId && answer.answerText !== null && answer.answeredAt !== null
              ? {
                  messageId: answer.answerId,
                  text: answer.answerText.slice(0, QUESTION_BANK_TEXT_MAX_LENGTH),
                  truncated: answer.answerText.length > QUESTION_BANK_TEXT_MAX_LENGTH,
                  answeredAt: answer.answeredAt,
                }
              : null,
        };
      });
      return { entries, hasMore: found.length > limit || !exhausted };
    },
    Effect.mapError((cause) => new QuestionBankError({ cause })),
  );

  return QuestionBank.of({ list });
});

export const layer = Layer.effect(QuestionBank, make);
