import { msg } from "gt-i18n";

export const OPTIONAL_NAVIGATION_ENTRIES = [
  "pullRequests",
  "issues",
  "questions",
  "usage",
] as const;

export const NAVIGATION_ENTRY_LABELS = {
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "sidebar link to the list of issues" })`Issues`,
  questions: msg({ context: "sidebar link to questions asked to agents and their answers" })`Q&A`,
  usage: msg("Usage"),
};
