import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type QuestionBankEntry } from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { MessageCircleQuestionIcon, SearchIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
import ChatMarkdown from "../ChatMarkdown";
import { openThreadFindOnQuery } from "../chat/threadFindStore";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const PAGE_SIZE = 50;

export interface QuestionsSearch {
  readonly q?: string | undefined;
  readonly env?: string | undefined;
}

/** A short run of the question's words, which find in the thread can match as it renders. */
function findPhrase(question: string): string {
  const words = question.match(/[\p{L}\p{N}][\p{L}\p{N}'’ -]{2,}/u)?.[0] ?? question;
  return (
    words
      .slice(0, 40)
      .replace(/\s+\S*$/, "")
      .trim() || words.slice(0, 40).trim()
  );
}

export function QuestionsPage() {
  const search = useSearch({ from: "/_chat/questions" });
  const navigate = useNavigate();
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();
  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  const asked = search.env === undefined ? null : EnvironmentId.make(search.env);
  const environmentId =
    connected.find((environment) => environment.environmentId === asked)?.environmentId ??
    connected.find((environment) => environment.environmentId === primaryEnvironmentId)
      ?.environmentId ??
    connected[0]?.environmentId ??
    null;
  const [queryText, setQueryText] = useState(search.q ?? "");
  const query = useDebouncedValue(queryText.trim(), 250);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const questions = useEnvironmentQuery(
    environmentId === null
      ? null
      : orchestrationEnvironment.questions({
          environmentId,
          input: { limit, ...(query ? { query } : {}) },
        }),
  );
  const entries = questions.data?.entries ?? [];

  const updateSearch = (next: QuestionsSearch) =>
    void navigate({ to: "/questions", search: next, replace: true });

  const openEntry = async (entry: QuestionBankEntry) => {
    if (environmentId === null) return;
    const ref = scopeThreadRef(environmentId, entry.threadId);
    await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    openThreadFindOnQuery(scopedThreadKey(ref), {
      query: findPhrase(entry.question),
      start: { entryId: entry.messageId, occurrence: 0 },
    });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("questions", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Q&A breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T context="page title, questions the user asked agents and their answers">Q&A</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {connected.length > 1 && environmentId !== null ? (
            <Select
              value={environmentId}
              onValueChange={(value) => {
                if (value !== null) updateSearch({ ...search, env: value });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-72"
                aria-label={gt({ context: "a T3 Code server to pick" })`Environment`}
              >
                <SelectValue>
                  {connected.find((environment) => environment.environmentId === environmentId)
                    ?.label ?? environmentId}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {connected.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <InputGroup className="w-40 sm:w-56 [-webkit-app-region:no-drag]">
            <InputGroupAddon>
              <SearchIcon aria-hidden className="size-3" />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={gt`Search questions`}
              placeholder={gt`Search questions`}
              value={queryText}
              onChange={(event) => {
                const next = event.currentTarget.value;
                setQueryText(next);
                setLimit(PAGE_SIZE);
                updateSearch({ ...search, q: next.trim() || undefined });
              }}
            />
          </InputGroup>
        </WorkspacePageHeader>
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-5">
            {environmentId === null ? (
              <QuestionsEmpty
                title={gt`No environment connected`}
                description={gt`Connect to a T3 Code server to see the questions you asked there.`}
              />
            ) : questions.error !== null && entries.length === 0 ? (
              <QuestionsEmpty title={gt`Couldn't load questions`} description={questions.error} />
            ) : questions.data === null ? (
              <div className="flex justify-center py-10 text-muted-foreground">
                <Spinner />
              </div>
            ) : entries.length === 0 ? (
              <QuestionsEmpty
                title={query ? gt`No matching questions` : gt`No questions yet`}
                description={
                  query
                    ? gt`Try another word from the question or the thread title.`
                    : gt`Questions you ask agents in any thread appear here with their answers.`
                }
              />
            ) : (
              <>
                {entries.map((entry) => (
                  <QuestionCard
                    key={entry.messageId}
                    entry={entry}
                    onOpen={() => void openEntry(entry)}
                  />
                ))}
                {questions.data.hasMore ? (
                  <Button
                    variant="outline"
                    className="self-center"
                    disabled={questions.isPending}
                    onClick={() => setLimit((current) => current + PAGE_SIZE)}
                  >
                    {questions.isPending ? <Spinner /> : null}
                    <T>Show older questions</T>
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function QuestionsEmpty({ title, description }: { title: string; description: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MessageCircleQuestionIcon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function QuestionCard({ entry, onOpen }: { entry: QuestionBankEntry; onOpen: () => void }) {
  const gt = useGT();
  const messages = useMessages();
  const [expanded, setExpanded] = useState(false);
  const otherReplies = Math.max(0, entry.replyCount - 1);
  return (
    <article className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground">
      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
        <span className="truncate">{entry.projectTitle}</span>
        <span aria-hidden>·</span>
        <button
          type="button"
          onClick={onOpen}
          className="min-w-0 cursor-pointer truncate rounded-sm font-medium text-foreground/80 hover:text-foreground hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {entry.threadTitle}
        </button>
        <span aria-hidden>·</span>
        <time dateTime={entry.askedAt} className="shrink-0">
          {formatRelativeTimeLabel(entry.askedAt, undefined, messages)}
        </time>
      </div>
      <p
        className={cn(
          "whitespace-pre-wrap break-words font-medium text-sm",
          !expanded && "line-clamp-4",
        )}
      >
        {entry.question}
        {entry.questionTruncated ? "…" : null}
      </p>
      {entry.answer === null ? (
        <p className="text-muted-foreground text-sm italic">
          <T>No answer yet.</T>
        </p>
      ) : (
        <div
          className={cn(
            "relative overflow-hidden rounded-lg bg-muted/50 px-3 py-2 text-sm",
            !expanded && "max-h-48",
          )}
        >
          <ChatMarkdown text={entry.answer.text} cwd={undefined} />
          {expanded ? null : (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-t from-card to-transparent" />
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={onOpen}>
          <T>Open in thread</T>
        </Button>
        {entry.answer !== null ? (
          <Button size="sm" variant="ghost" onClick={() => setExpanded((current) => !current)}>
            {expanded ? <T>Show less</T> : <T>Show full answer</T>}
          </Button>
        ) : null}
        {otherReplies > 0 || entry.answer?.truncated ? (
          <span className="text-muted-foreground text-xs">
            {otherReplies > 0 ? (
              gt`${plural(
                { count: otherReplies },
                {
                  one: part`${{ count: otherReplies }} more reply in the thread`,
                  other: part`${{ count: otherReplies }} more replies in the thread`,
                },
              )}`
            ) : (
              <T>The rest of the answer is in the thread</T>
            )}
          </span>
        ) : null}
      </div>
    </article>
  );
}
