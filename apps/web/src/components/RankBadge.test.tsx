import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { creatorRank } from "../lib/creatorRank";
import { RankBadge } from "./RankBadge";

describe("RankBadge", () => {
  afterEach(cleanup);

  it("counts down to the next level", () => {
    render(<RankBadge rank={creatorRank(12, [12])} />);
    expect(screen.getByText(/次のレベルまであと \d+ 本/)).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "次のレベルまで" })).toBeTruthy();
  });

  it("explains how to break a cap and what it releases", () => {
    const rank = creatorRank(200, [200]);
    render(<RankBadge rank={rank} />);
    expect(screen.getByText(/2 種類の作品を 3 本ずつ（1\/2 種類）/)).toBeTruthy();
    expect(screen.getByText(`解放すると Lv ${rank.bankedLevel} へ`)).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "上限解放の条件" }).getAttribute("aria-valuenow")).toBe("50");
  });
});
