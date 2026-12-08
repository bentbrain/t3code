import { createFileRoute } from "@tanstack/react-router";

import { QuestionsPage, type QuestionsSearch } from "../components/questions/QuestionsPage";

const searchText = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : undefined;

export const Route = createFileRoute("/_chat/questions")({
  // Every key is set, so a blank or non-string value cannot fall through from the raw search.
  validateSearch: (raw: Record<string, unknown>): QuestionsSearch => ({
    q: searchText(raw.q),
    env: searchText(raw.env),
  }),
  component: QuestionsPage,
});
