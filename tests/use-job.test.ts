import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";
import { useJob } from "@/components/use-job";

it("works outside the app shell, where a floor login is held to no job", () => {
  const Probe = () => { const { job, may } = useJob(); return createElement("i", null, `${job} ${may("weigh")}`); };
  expect(renderToString(createElement(Probe))).toContain("null true");
});
