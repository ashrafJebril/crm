import { describe, expect, it } from "vitest";
import { commentsPath, commentsToShow, prefetchTargets } from "./commentsLoad";

const row = (id: string, postId: string) => ({ id, postId });

describe("commentsToShow", () => {
  const mine = [row("c1", "A"), row("c2", "A")];

  it("shows the answer once the request has finished", () => {
    expect(commentsToShow({ data: mine, loading: false, nativePostId: "A", known: false })).toEqual(mine);
    // A post with no comments is a real answer too.
    expect(commentsToShow({ data: [], loading: false, nativePostId: "A", known: true })).toEqual([]);
  });

  it("shows this post's cached comments at once while the refresh is in flight", () => {
    expect(commentsToShow({ data: mine, loading: true, nativePostId: "A", known: false })).toEqual(mine);
  });

  it("never shows the previous post's list under a newly opened post", () => {
    expect(commentsToShow({ data: mine, loading: true, nativePostId: "B", known: false })).toBeNull();
    // Empty while loading is ambiguous: wait for the answer.
    expect(commentsToShow({ data: [], loading: true, nativePostId: "B", known: false })).toBeNull();
    expect(commentsToShow({ data: [row("c1", "A"), row("c9", "B")], loading: true, nativePostId: "B", known: false })).toBeNull();
  });

  it("leaves comments already on screen alone until the fresh answer arrives", () => {
    // What is on screen may hold a reply the cached copy does not.
    expect(commentsToShow({ data: mine, loading: true, nativePostId: "A", known: true })).toBeNull();
  });

  it("has nothing to show before any data exists", () => {
    expect(commentsToShow({ data: null, loading: true, nativePostId: "A", known: false })).toBeNull();
  });
});

describe("prefetchTargets", () => {
  const native = (id: string) => (id === "no-native" ? null : `n-${id}`);

  it("takes the first posts of the feed, skipping the open one", () => {
    const feed = ["p1", "p2", "p3", "p4", "p5"].map((id) => ({ id, commentCount: 2 }));
    expect(prefetchTargets(feed, "p1", native)).toEqual(["n-p2", "n-p3", "n-p4"]);
    expect(prefetchTargets(feed, null, native)).toEqual(["n-p1", "n-p2", "n-p3"]);
  });

  it("skips posts known to have no comments, and ones it cannot ask about", () => {
    const feed = [
      { id: "p1", commentCount: 0 },
      { id: "no-native", commentCount: 4 },
      { id: "p3", commentCount: undefined },
      { id: "p4", commentCount: 1 },
    ];
    expect(prefetchTargets(feed, null, native)).toEqual(["n-p3", "n-p4"]);
  });

  it("asks for nothing on an empty feed", () => {
    expect(prefetchTargets([], null, native)).toEqual([]);
  });
});

describe("commentsPath", () => {
  it("escapes the post id", () => {
    expect(commentsPath("instagram", "17_ab/c")).toBe("/integrations/zernio/comments?platform=instagram&postId=17_ab%2Fc");
  });
});
