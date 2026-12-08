import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ProjectId,
  type QuestionBankFilter,
  type QuestionBankUpdateInput,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  PinIcon,
  PinOffIcon,
  RotateCcwIcon,
  SearchIcon,
  Trash2Icon,
  UndoDotIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { isElectron } from "~/env";
import type { MarkdownExtensions } from "~/markdown/wordsHast";
import ChatMarkdown, { type ChatMarkdownContextReference } from "../ChatMarkdown";
import { useTallEnoughToFold } from "../chat/useTallEnoughToFold";
import { openThreadFindOnQuery } from "../chat/threadFindStore";
import { ContextChip, ContextChipLabel, type ContextChipKind } from "../ContextChip";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProjects } from "../../state/entities";
import { useConnectedEnvironmentIds, useEnvironments } from "../../state/environments";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useDebouncedValue } from "../../state/queries";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { type QuestionBankItem, useQuestionBank } from "./questionBankSources";

const PAGE_SIZE = 50;
const ALL = "all";
const USER_MESSAGE_MARKDOWN: MarkdownExtensions = { userMessage: true, leadingWhitespace: true };

export interface QuestionsSearch {
  readonly q?: string | undefined;
  readonly env?: string | undefined;
  readonly project?: string | undefined;
  readonly filter?: Exclude<QuestionBankFilter, "all"> | undefined;
}

/** A short run of the question's words, which find in the thread can match as it renders. */
function findPhrase(question: string): string {
  const prose = question.replace(/!?\[([^\]]*)\]\([^)]*\)/g, " ");
  const words = prose.match(/[\p{L}\p{N}][\p{L}\p{N}'’ -]{2,}/u)?.[0] ?? prose;
  return (
    words
      .slice(0, 40)
      .replace(/\s+\S*$/, "")
      .trim() || words.slice(0, 40).trim()
  );
}

const CHIP_KINDS: ReadonlySet<string> = new Set(["image", "video", "file", "skill", "terminal"]);

function renderContextReference(reference: ChatMarkdownContextReference): ReactNode {
  const kind = (CHIP_KINDS.has(reference.kind) ? reference.kind : "neutral") as ContextChipKind;
  return (
    <ContextChip kind={kind}>
      <ContextChipLabel className="max-w-[16em]">{reference.label}</ContextChipLabel>
    </ContextChip>
  );
}

export function QuestionsPage() {
  const search = useSearch({ from: "/_chat/questions" });
  const navigate = useNavigate();
  const gt = useGT();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();
  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  const labelOf = (environmentId: EnvironmentId) =>
    connected.find((environment) => environment.environmentId === environmentId)?.label ??
    environmentId;
  const machine =
    connected.find((environment) => environment.environmentId === search.env)?.environmentId ??
    null;
  const projects = useProjects().filter(
    (project) =>
      connectedIds.includes(project.environmentId) &&
      (machine === null || project.environmentId === machine),
  );
  const project =
    machine === null
      ? null
      : (projects.find((candidate) => candidate.id === search.project) ?? null);
  const filter = search.filter ?? ALL;

  const [queryText, setQueryText] = useState(search.q ?? "");
  const query = useDebouncedValue(queryText.trim(), 250);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const bank = useQuestionBank(machine === null ? connectedIds : [machine], {
    limit,
    filter,
    ...(query ? { query } : {}),
    ...(project === null ? {} : { projectId: ProjectId.make(project.id) }),
  });
  const multipleMachines = connected.length > 1;

  const updateSearch = (next: Partial<QuestionsSearch>) => {
    setLimit(PAGE_SIZE);
    void navigate({ to: "/questions", search: { ...search, ...next }, replace: true });
  };

  const openEntry = async (entry: QuestionBankItem) => {
    const ref = scopeThreadRef(entry.environmentId, entry.threadId);
    await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
    openThreadFindOnQuery(scopedThreadKey(ref), {
      query: findPhrase(entry.question),
      start: { entryId: entry.messageId, occurrence: 0 },
    });
  };

  const filters: ReadonlyArray<readonly [QuestionBankFilter, string]> = [
    [ALL, gt({ context: "Q&A filter, every question" })`All`],
    ["open", gt({ context: "Q&A filter, questions not marked resolved" })`Open`],
    ["unanswered", gt({ context: "Q&A filter, questions no agent replied to" })`Unanswered`],
    ["resolved", gt({ context: "Q&A filter, questions marked resolved" })`Resolved`],
    ["removed", gt({ context: "Q&A filter, messages taken out of the Q&A bank" })`Removed`],
  ];
  const nothing = bank.pinned.length === 0 && bank.entries.length === 0;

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
                updateSearch({ q: next.trim() || undefined });
              }}
            />
          </InputGroup>
        </WorkspacePageHeader>
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
          <ToggleGroup
            aria-label={gt`Show questions`}
            value={[filter]}
            onValueChange={(next) => {
              const value = filters.find(([key]) => key === next[0])?.[0];
              if (value !== undefined) updateSearch({ filter: value === ALL ? undefined : value });
            }}
          >
            {filters.map(([key, label]) => (
              <Toggle key={key} value={key}>
                {label}
              </Toggle>
            ))}
          </ToggleGroup>
          <div className="flex-1" />
          {multipleMachines ? (
            <Select
              value={machine ?? ALL}
              onValueChange={(value) => {
                if (value === null) return;
                updateSearch({ env: value === ALL ? undefined : value, project: undefined });
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-auto max-w-56"
                aria-label={gt({ context: "a T3 Code server to show questions from" })`Machine`}
              >
                <SelectValue>{machine === null ? gt`All machines` : labelOf(machine)}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={ALL}>
                  <T>All machines</T>
                </SelectItem>
                {connected.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <Select
            value={project?.id ?? ALL}
            onValueChange={(value) => {
              if (value === null) return;
              const picked = projects.find((candidate) => candidate.id === value);
              updateSearch({
                project: picked?.id,
                env: picked?.environmentId ?? machine ?? undefined,
              });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-auto max-w-56"
              aria-label={gt({ context: "a project to show questions from" })`Project`}
            >
              <SelectValue>{project === null ? gt`All projects` : project.title}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={ALL}>
                <T>All projects</T>
              </SelectItem>
              {projects.map((candidate) => (
                <SelectItem key={`${candidate.environmentId} ${candidate.id}`} value={candidate.id}>
                  {multipleMachines && machine === null
                    ? `${candidate.title} · ${labelOf(candidate.environmentId)}`
                    : candidate.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-5">
            {bank.failures.map((failure) => (
              <p
                key={failure.environmentId}
                className="rounded-lg border border-dashed px-3 py-2 text-muted-foreground text-xs"
              >
                {gt`Couldn't read questions from ${{ machine: labelOf(failure.environmentId) }}: ${{ error: failure.error }}`}
              </p>
            ))}
            {connected.length === 0 ? (
              <QuestionsEmpty
                title={gt`No environment connected`}
                description={gt`Connect to a T3 Code server to see the questions you asked there.`}
              />
            ) : bank.loading ? (
              <div className="flex justify-center py-10 text-muted-foreground">
                <Spinner />
              </div>
            ) : nothing ? (
              <QuestionsEmpty
                title={
                  query
                    ? gt`No matching questions`
                    : filter === "removed"
                      ? gt`Nothing removed`
                      : filter === "resolved"
                        ? gt`No resolved questions`
                        : filter === "unanswered"
                          ? gt`Every question has an answer`
                          : gt`No questions yet`
                }
                description={
                  query
                    ? gt`Try another word from the question or the thread title.`
                    : filter === "removed"
                      ? gt`Messages you remove from Q&A wait here, so you can restore them.`
                      : gt`Questions you ask agents in any thread appear here with their answers.`
                }
              />
            ) : (
              <>
                {bank.pinned.length > 0 ? (
                  <section className="flex flex-col gap-3" aria-label={gt`Pinned questions`}>
                    {bank.pinned.map((entry) => (
                      <QuestionCard
                        key={`${entry.environmentId} ${entry.messageId}`}
                        entry={entry}
                        machine={multipleMachines ? labelOf(entry.environmentId) : null}
                        onOpen={() => void openEntry(entry)}
                      />
                    ))}
                    {bank.entries.length > 0 ? <hr className="my-1" /> : null}
                  </section>
                ) : null}
                {bank.entries.map((entry) => (
                  <QuestionCard
                    key={`${entry.environmentId} ${entry.messageId}`}
                    entry={entry}
                    machine={multipleMachines ? labelOf(entry.environmentId) : null}
                    onOpen={() => void openEntry(entry)}
                  />
                ))}
                {bank.hasMore ? (
                  <Button
                    variant="outline"
                    className="self-center"
                    disabled={bank.refreshing}
                    onClick={() => setLimit((current) => current + PAGE_SIZE)}
                  >
                    {bank.refreshing ? <Spinner /> : null}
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

/** Clips tall content and offers to open it. Short content shows whole, with no control. */
function Fold({ children, className }: { children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const { ref, tallEnough } = useTallEnoughToFold();
  const folded = tallEnough && !open;
  return (
    <div className={cn("flex min-w-0 flex-col items-start gap-1", className)}>
      <div className={cn("w-full min-w-0", folded && "max-h-44 overflow-hidden mask-b-from-80%")}>
        <div ref={ref}>{children}</div>
      </div>
      {tallEnough ? (
        <Button size="xs" variant="ghost" className="-ms-2" onClick={() => setOpen(!open)}>
          {open ? <T>Show less</T> : <T>Show more</T>}
        </Button>
      ) : null}
    </div>
  );
}

function QuestionCard({
  entry,
  machine,
  onOpen,
}: {
  entry: QuestionBankItem;
  machine: string | null;
  onOpen: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canUpdate = useAtomValue(
    orchestrationEnvironment.updateQuestion.permissionAtom(entry.environmentId),
  );
  const runUpdate = useAtomCommand(orchestrationEnvironment.updateQuestion);
  const [busy, setBusy] = useState(false);
  const update = async (change: Omit<QuestionBankUpdateInput, "messageId">) => {
    setBusy(true);
    await runUpdate({
      environmentId: entry.environmentId,
      input: { messageId: entry.messageId, ...change },
    });
    setBusy(false);
  };
  const removed = entry.inclusion === "removed";
  const resolved = entry.resolvedAt !== null;
  const pinned = entry.pinnedAt !== null;
  const otherReplies = Math.max(0, entry.replyCount - 1);

  return (
    <article
      className={cn(
        "flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground",
        resolved && "bg-card/60",
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
        {pinned ? <PinIcon aria-label={gt`Pinned`} className="size-3 shrink-0" /> : null}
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
        {machine === null ? null : (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0">{machine}</span>
          </>
        )}
        <div className="flex-1" />
        {resolved ? (
          <Badge variant="success" size="sm">
            <T context="a question the user marked resolved">Resolved</T>
          </Badge>
        ) : null}
        {entry.inclusion === "saved" ? (
          <Badge variant="secondary" size="sm">
            <T context="a message the user added to Q&A by hand">Saved</T>
          </Badge>
        ) : null}
      </div>
      <Fold>
        <ChatMarkdown
          text={entry.question}
          cwd={undefined}
          environmentId={entry.environmentId}
          lineBreaks
          parseRawHtml={false}
          extensions={USER_MESSAGE_MARKDOWN}
          renderContextReference={renderContextReference}
          className="font-medium"
        />
        {entry.questionTruncated ? (
          <p className="text-muted-foreground text-xs">
            <T>The rest of the question is in the thread.</T>
          </p>
        ) : null}
      </Fold>
      {entry.answer === null ? (
        <p className="text-muted-foreground text-sm italic">
          <T>No answer yet.</T>
        </p>
      ) : (
        <Fold className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
          <ChatMarkdown
            text={entry.answer.text}
            cwd={undefined}
            environmentId={entry.environmentId}
          />
        </Fold>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={onOpen}>
          <T>Open in thread</T>
        </Button>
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
        <div className="flex-1" />
        {canUpdate ? (
          removed ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void update({ inclusion: "saved" })}
            >
              <UndoDotIcon aria-hidden />
              <T context="put a removed message back in Q&A">Restore</T>
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void update({ pinned: !pinned })}
              >
                {pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
                {pinned ? <T>Unpin</T> : <T>Pin</T>}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void update({ resolved: !resolved })}
              >
                {resolved ? <RotateCcwIcon aria-hidden /> : <CircleCheckIcon aria-hidden />}
                {resolved ? (
                  <T context="mark a resolved question open again">Reopen</T>
                ) : (
                  <T context="mark a question resolved">Resolve</T>
                )}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={gt`Remove from Q&A`}
                onClick={() => void update({ inclusion: "removed" })}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </>
          )
        ) : null}
      </div>
    </article>
  );
}
