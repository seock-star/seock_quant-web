import { fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, test, vi } from "vitest";
import PageGuideModal from "../components/PageGuideModal";
import HomePage from "../pages/HomePage";

async function expectNoAxeViolations(container) {
  const result = await axe.run(container, {
    rules: {
      "color-contrast": { enabled: false },
    },
  });
  expect(
    result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => node.html),
    }))
  ).toEqual([]);
}

afterEach(() => {
  document.body.innerHTML = "";
  document.body.style.overflow = "";
});

describe("automatic accessibility checks", () => {
  test("home page has no detectable structural accessibility violations", async () => {
    const { container } = render(
      <HomePage profileId="bogle" navigate={() => {}} />
    );
    await expectNoAxeViolations(container);
  });

  test("page guide traps focus, closes with Escape and passes axe", async () => {
    const onClose = vi.fn();
    const opener = document.createElement("button");
    opener.textContent = "가이드 열기";
    document.body.appendChild(opener);
    opener.focus();
    render(
      <PageGuideModal
        guide={{
          title: "접근성 테스트 가이드",
          slides: [["첫 단계", "키보드로도 내용을 탐색할 수 있습니다."]],
        }}
        onClose={onClose}
      />
    );

    const dialog = screen.getByRole("dialog");
    const closeButton = screen.getByRole("button", { name: "가이드 닫기" });
    const startButton = screen.getByRole("button", { name: "시작하기" });
    expect(document.activeElement).toBe(closeButton);

    startButton.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(closeButton);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    await expectNoAxeViolations(dialog);
  });
});
