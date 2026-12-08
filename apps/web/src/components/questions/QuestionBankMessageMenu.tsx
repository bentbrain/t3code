import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, MessageId, QuestionBankUpdateInput } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  BookmarkMinusIcon,
  BookmarkPlusIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  PinIcon,
  PinOffIcon,
  RotateCcwIcon,
} from "lucide-react";

import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";

interface QuestionBankTarget {
  readonly environmentId: EnvironmentId;
  readonly messageId: MessageId;
}

/** Saves a message to Q&A or takes it out, so the bank holds what the detector missed. */
export function QuestionBankMessageMenu(props: QuestionBankTarget) {
  const gt = useGT();
  const canUpdate = useAtomValue(
    orchestrationEnvironment.updateQuestion.permissionAtom(props.environmentId),
  );
  if (!canUpdate) return null;
  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={<Button type="button" size="xs" variant="ghost" aria-label={gt`Q&A`} />}
          />
        }
        label={gt`Q&A`}
      >
        <MessageCircleQuestionIcon className="size-3" />
      </SharedTooltipTrigger>
      <MenuPopup align="end">
        <QuestionBankMenuItems {...props} />
      </MenuPopup>
    </Menu>
  );
}

// Mounted while the menu is open, so a thread asks for no status until someone opens one.
function QuestionBankMenuItems({ environmentId, messageId }: QuestionBankTarget) {
  const status = useEnvironmentQuery(
    orchestrationEnvironment.questionStatus({ environmentId, input: { messageId } }),
  );
  const runUpdate = useAtomCommand(orchestrationEnvironment.updateQuestion);
  const update = (change: Omit<QuestionBankUpdateInput, "messageId">) =>
    void runUpdate({ environmentId, input: { messageId, ...change } });

  if (status.data === null) {
    return (
      <MenuItem disabled>
        {status.error === null ? <Spinner /> : null}
        {status.error ?? <T>Checking Q&A…</T>}
      </MenuItem>
    );
  }
  const { inclusion, resolvedAt, pinnedAt } = status.data;
  if (inclusion === null || inclusion === "removed") {
    return (
      <MenuItem onClick={() => update({ inclusion: "saved" })}>
        <BookmarkPlusIcon />
        <T>Save to Q&A</T>
      </MenuItem>
    );
  }
  return (
    <>
      <MenuItem onClick={() => update({ resolved: resolvedAt === null })}>
        {resolvedAt === null ? <CircleCheckIcon /> : <RotateCcwIcon />}
        {resolvedAt === null ? (
          <T context="mark a question resolved">Mark resolved</T>
        ) : (
          <T context="mark a resolved question open again">Reopen</T>
        )}
      </MenuItem>
      <MenuItem onClick={() => update({ pinned: pinnedAt === null })}>
        {pinnedAt === null ? <PinIcon /> : <PinOffIcon />}
        {pinnedAt === null ? <T>Pin in Q&A</T> : <T>Unpin in Q&A</T>}
      </MenuItem>
      <MenuItem onClick={() => update({ inclusion: "removed" })}>
        <BookmarkMinusIcon />
        <T>Remove from Q&A</T>
      </MenuItem>
    </>
  );
}
