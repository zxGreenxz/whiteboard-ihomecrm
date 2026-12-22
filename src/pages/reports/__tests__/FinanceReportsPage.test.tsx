import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import FinanceReportsPage from "@/pages/reports/FinanceReportsPage";

vi.mock("@/components/layout/MainLayout", () => ({
  default: ({ children }: { children: ReactNode }) =>
    createElement(Fragment, null, children),
}));

it("liệt kê đúng các báo cáo tài chính còn lại", () => {
  const markup = renderToStaticMarkup(
    createElement(
      StaticRouter,
      { location: "/reports/finance" },
      createElement(FinanceReportsPage),
    ),
  );

  expect([...markup.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([
    "/reports/finance/ban-giao",
    "/reports/finance/thu-ban-giao",
    "/reports/finance/cash-flow",
    "/reports/finance/profit-distribution",
    "/reports/finance/payment-schedule",
    "/reports/finance/overpayment",
    "/reports/finance/deposits",
  ]);
  expect(markup).toContain(">7 lo");
});
