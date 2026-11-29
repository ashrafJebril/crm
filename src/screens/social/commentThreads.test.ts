import { describe, expect, it } from "vitest";
import type { SocialComment } from "@/lib/types";
import { threadComments } from "./commentThreads";

const c = (id: string, extra: Partial<SocialComment> = {}): SocialComment => ({
  id,
  author: id,
  authorHandle: `@${id}`,
  body: id,
  likes: 0,
  at: "1h",
  ...extra,
});

const shape = (list: SocialComment[], sort: "top" | "new" = "top") =>
  threadComments(list, sort).map((t) => [t.comment.id, t.replies.map((r) => r.id)]);

describe("threadComments", () => {
  it("puts a reply under the comment it answers, not beside it", () => {
    expect(shape([c("a"), c("a-reply", { parentId: "a" }), c("b")])).toEqual([
      ["a", ["a-reply"]],
      ["b", []],
    ]);
  });

  it("keeps a reply to a reply in the same thread", () => {
    expect(shape([c("a"), c("r1", { parentId: "a" }), c("r2", { parentId: "r1" })])).toEqual([
      ["a", ["r1", "r2"]],
    ]);
  });

  it("shows a reply whose parent is missing as a top-level comment", () => {
    expect(shape([c("orphan", { parentId: "gone" }), c("b")])).toEqual([
      ["orphan", []],
      ["b", []],
    ]);
  });

  it("sorts threads by the top-level comment's likes, never by a reply's", () => {
    const list = [c("a", { likes: 1 }), c("a-reply", { parentId: "a", likes: 99 }), c("b", { likes: 5 })];
    expect(shape(list, "top")).toEqual([
      ["b", []],
      ["a", ["a-reply"]],
    ]);
  });

  it("newest first reverses the threads but leaves replies in written order", () => {
    const list = [c("a"), c("r1", { parentId: "a" }), c("r2", { parentId: "a" }), c("b")];
    expect(shape(list, "new")).toEqual([
      ["b", []],
      ["a", ["r1", "r2"]],
    ]);
  });
});
