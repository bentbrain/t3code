import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, type QuestionBankEntry, QuestionBankListInput } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";

import { orchestrationEnvironment } from "../../state/orchestration";
import { formatEnvironmentQueryError } from "../../state/query";

export interface QuestionBankItem extends QuestionBankEntry {
  readonly environmentId: EnvironmentId;
}

export interface QuestionBankSourceFailure {
  readonly environmentId: EnvironmentId;
  readonly error: string;
}

export interface QuestionBankView {
  readonly pinned: ReadonlyArray<QuestionBankItem>;
  readonly entries: ReadonlyArray<QuestionBankItem>;
  readonly hasMore: boolean;
  /** No source has answered yet. */
  readonly loading: boolean;
  /** Some source is reading again. */
  readonly refreshing: boolean;
  readonly failures: ReadonlyArray<QuestionBankSourceFailure>;
}

const newestFirst = (left: QuestionBankItem, right: QuestionBankItem) =>
  right.askedAt.localeCompare(left.askedAt);
const pinnedFirst = (left: QuestionBankItem, right: QuestionBankItem) =>
  (right.pinnedAt ?? "").localeCompare(left.pinnedAt ?? "");

// Keyed by value, so a render that rebuilds the same listing reads the same atom.
const SourcesKey = Schema.fromJsonString(
  Schema.Tuple([Schema.Array(EnvironmentId), QuestionBankListInput]),
);
const decodeSourcesKey = Schema.decodeSync(SourcesKey);
const encodeSourcesKey = Schema.encodeSync(SourcesKey);
const sourcesAtom = Atom.family((key: string) => {
  const [environmentIds, input] = decodeSourcesKey(key);
  return Atom.make((get) =>
    environmentIds.map((environmentId) => ({
      environmentId,
      result: get(orchestrationEnvironment.questions({ environmentId, input })),
    })),
  );
});

/** Reads the bank on every environment in `environmentIds` and merges them newest first. */
export function useQuestionBank(
  environmentIds: ReadonlyArray<EnvironmentId>,
  input: QuestionBankListInput,
): QuestionBankView {
  const sources = useAtomValue(sourcesAtom(encodeSourcesKey([environmentIds, input])));
  const limit = input.limit ?? 50;
  const pinned: Array<QuestionBankItem> = [];
  const entries: Array<QuestionBankItem> = [];
  const failures: Array<QuestionBankSourceFailure> = [];
  let hasMore = false;
  let answered = 0;
  for (const { environmentId, result } of sources) {
    const data = AsyncResult.getOrElse(result, () => null);
    if (result._tag === "Failure") {
      failures.push({ environmentId, error: formatEnvironmentQueryError(result.cause) });
    }
    if (data === null) continue;
    answered += 1;
    if (data.hasMore) hasMore = true;
    for (const entry of data.pinned) pinned.push({ ...entry, environmentId });
    for (const entry of data.entries) entries.push({ ...entry, environmentId });
  }
  entries.sort(newestFirst);
  pinned.sort(pinnedFirst);
  return {
    pinned,
    entries: entries.slice(0, limit),
    hasMore: hasMore || entries.length > limit,
    loading: answered === 0 && failures.length < sources.length,
    refreshing: sources.some(({ result }) => result.waiting),
    failures,
  };
}
