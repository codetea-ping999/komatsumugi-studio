import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { en } from "../i18n/en";
import { availableFeatures, upcomingFeatures, upcomingStageLabels } from "../lib/featureGuide";
import { slideVisuals, upcomingPictures } from "../lib/featureSlides";
import { FeatureGuidePanel } from "./FeatureGuidePanel";

describe("FeatureGuidePanel", () => {
  afterEach(cleanup);

  it("opens the screen and media type of an available feature", async () => {
    const onOpen = vi.fn();
    render(<FeatureGuidePanel onOpen={onOpen} />);

    await userEvent.click(screen.getByRole("button", { name: "3D の基本の立体" }));
    await userEvent.click(screen.getByRole("button", { name: "3Dをつくる" }));

    expect(onOpen).toHaveBeenCalledWith("create", "3d");
  });

  it("turns slides only when asked, and wraps at both ends", async () => {
    render(<FeatureGuidePanel onOpen={() => {}} />);
    const last = availableFeatures.length;
    const heading = () => document.querySelector("#feature-slide h3")!.textContent;

    expect(heading()).toContain(availableFeatures[0].name);
    await userEvent.click(screen.getByRole("button", { name: "次へ" }));
    expect(heading()).toContain(availableFeatures[1].name);
    await userEvent.click(screen.getByRole("button", { name: "前へ" }));
    await userEvent.click(screen.getByRole("button", { name: "前へ" }));
    expect(heading()).toContain(availableFeatures[last - 1].name);
    expect(screen.getByText(`${last} / ${last}`)).toBeTruthy();
  });

  it("has a picture for every feature", () => {
    expect(availableFeatures.filter(({ id }) => !(id in slideVisuals))).toEqual([]);
    expect(upcomingFeatures.filter(({ id }) => !(id in upcomingPictures))).toEqual([]);
  });

  it("lists Live2D as a prototype that is not usable here, with no button", () => {
    render(<FeatureGuidePanel onOpen={() => {}} />);

    const row = screen.getByRole("heading", { name: /Live2D の着せ替え/ }).closest("li")!;
    expect(within(row).getByText("試作中")).toBeTruthy();
    expect(within(row).getByText(/この Studio からはまだ使えません/)).toBeTruthy();
    expect(within(row).queryByRole("button")).toBeNull();
    expect(
      within(row).getByRole("link", { name: "Live2D の着せ替え: 開発の状況" }).getAttribute("href"),
    ).toBe("https://github.com/codetea-ping999/komatsumugi-studio/issues/551");
  });

  it("has English copy for every entry", () => {
    const copy = [
      ...availableFeatures.flatMap((feature) => [feature.name, feature.description, feature.action, ...feature.steps]),
      ...upcomingFeatures.flatMap((feature) => [
        feature.name,
        feature.description,
        ...feature.links.map((link) => link.label),
      ]),
      ...Object.values(upcomingStageLabels),
    ];
    expect(copy.filter((text) => /[ぁ-んァ-ヶ一-龠]/.test(text) && !(text in en))).toEqual([]);
  });
});
