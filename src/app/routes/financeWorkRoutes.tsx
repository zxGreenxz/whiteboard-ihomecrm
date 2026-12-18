// Nhóm route: Tài chính + công việc. Tách khỏi App.tsx (Đợt 4).
//
// Xuất ra một Fragment chứa các <Route>. react-router 6 đệ quy vào Fragment khi
// dựng bảng route, nên cụm này cắm thẳng vào <Routes> mà KHÔNG cần thêm key cho
// từng route — tức JSX giữ nguyên từng ký tự so với bản trong App.tsx.
//
// Gate scripts/check-route-guards.mjs quét cả thư mục này, nên guard của các
// route ở đây vẫn được kiểm như khi chúng còn nằm trong App.tsx.
import { Route, Navigate } from "react-router-dom";
import { StaffDayViewerRoute } from "../../components/auth/StaffDayViewerRoute";
import {
  BankEventsPage,
  IncomeExpensePage,
  IncomeExpensePrintPage,
  InvoiceDetailPage,
  InvoicePrintPage,
  InvoicesPage,
  MeterReadingsPage,
  MyDayPage,
  TeamDayPage,
  HeldJobsPage,
  PostponeReviewPage,
  StaffDayPage,
  StaffJourneyPage,
  StaffCalendarPage,
  StaffReportPage,
  GpsCheckinPage,
  GpsCheckinSettingsPage,
  CallLogPage,
  PersonalTasksPage,
  OwnerDashboardV5,
  QuickEntryPage,
  RefundLogPage,
  TaskManagementPage,
  ThanhToan,
  ThuTien,
  VoucherDetailPage,
} from "../lazyPages";
import ProtectedRoute from "../../components/auth/ProtectedRoute";
import { RequirePermission } from "../../components/auth/RequirePermission";
import { lazyWithRetry } from "@/lib/lazyWithRetry";
import { Suspense, useEffect, useLayoutEffect, useState } from "react";

const WorkBookPage = lazyWithRetry(() => import("../../pages/my-day/WorkBookPage"));
const WorkAIPage = lazyWithRetry(() => import("../../pages/my-day/WorkAIPage"));
const RequireSuperAdmin = lazyWithRetry(() => import("../../components/auth/RequireSuperAdmin").then(module => ({ default: module.RequireSuperAdmin })));
const AdminOnlyRoute = lazyWithRetry(() => import("../../components/auth/AdminOnlyRoute").then(module => ({ default: module.AdminOnlyRoute })));

export const financeWorkRoutes = (
  <>
    {/* === TÀI CHÍNH === */}
    <Route path="/bien-dong-so-du" element={<ProtectedRoute><RequireSuperAdmin><BankEventsPage /></RequireSuperAdmin></ProtectedRoute>} />
    <Route path="/meter-readings" element={<ProtectedRoute><RequirePermission module="meter_readings"><MeterReadingsPage /></RequirePermission></ProtectedRoute>} />
    <Route path="/thu-tien" element={<ProtectedRoute><RequirePermission module="thu_tien"><Suspense fallback={null}><ThuTien /></Suspense></RequirePermission></ProtectedRoute>} />
    {/* Gate `thu_tien.collect` (không phải `view`) — giữ NGUYÊN tầm với cũ:
        trước đây panel này chỉ mở được qua nút Plug vốn đã ẩn với người
        không có quyền thu. Dùng `view` sẽ mở rộng ai thấy được số liệu chi. */}
    <Route path="/thanh-toan" element={<ProtectedRoute><RequirePermission module="thu_tien" action="collect"><Suspense fallback={null}><ThanhToan /></Suspense></RequirePermission></ProtectedRoute>} />
    <Route path="/invoices" element={<ProtectedRoute><RequirePermission module="invoices"><InvoicesPage /></RequirePermission></ProtectedRoute>} />
    <Route path="/invoices/print/:id" element={<ProtectedRoute><RequirePermission module="invoices" action="print"><InvoicePrintPage /></RequirePermission></ProtectedRoute>} />
    <Route path="/invoices/:id" element={<ProtectedRoute><RequirePermission module="invoices"><InvoiceDetailPage /></RequirePermission></ProtectedRoute>} />
    {/* Primary route: /income-expense, redirect /payments → /income-expense */}
    <Route path="/income-expense" element={<ProtectedRoute><RequirePermission module="income_expenses"><IncomeExpensePage /></RequirePermission></ProtectedRoute>} />
    <Route path="/income-expense/print/:id" element={<ProtectedRoute><RequirePermission module="income_expenses" action="print"><IncomeExpensePrintPage /></RequirePermission></ProtectedRoute>} />
    <Route path="/income-expense/voucher/:id" element={<ProtectedRoute><RequirePermission module="income_expenses"><VoucherDetailPage /></RequirePermission></ProtectedRoute>} />
    <Route path="/finance/refund-log" element={<ProtectedRoute><RequirePermission module="deposits"><RefundLogPage /></RequirePermission></ProtectedRoute>} />
    {/* Màn "Chờ duyệt" đã bỏ 25/11/2026 (chủ chốt: duyệt phiếu MỘT đường ở Thu chi). Giữ đường dẫn cũ cho dấu trang /
        liên kết cũ: chuyển thẳng về tab "Chờ xử lý" của Thu chi (cần đủ hai tham số — xem notificationRoutes.ts). */}
    <Route path="/approvals" element={<Navigate to="/income-expense?approval_status=UNAPPROVED&layer=PENDING" replace />} />
    {/* Báo chi nhanh: KHÔNG gate RequirePermission — trang phục vụ HAI nhóm quyền
        (income_expenses.create ⇒ phiếu chi; personal_finance.create ⇒ Ví cá nhân) và tự rẽ
        bên trong; người không có quyền nào thấy câu báo. Chặn thật ở writer: phiếu chi qua
        create_income_expense_v1, khoản cá nhân qua RLS của personal_transactions. */}
    <Route path="/chi-tieu" element={<ProtectedRoute><QuickEntryPage /></ProtectedRoute>} />
    <Route path="/payments" element={<Navigate to="/income-expense" replace />} />
    <Route path="/payments/income-expenses" element={<Navigate to="/income-expense" replace />} />
    <Route path="/payments/income-expense" element={<Navigate to="/income-expense" replace />} />

    {/* === CÔNG VIỆC === */}
    <Route path="/tasks" element={<ProtectedRoute><RequirePermission module="tasks"><TaskManagementPage /></RequirePermission></ProtectedRoute>} />
    <Route path="/my-day/so-ngay" element={<ProtectedRoute><WorkBookPage /></ProtectedRoute>} />
    <Route path="/my-day/ai" element={<ProtectedRoute><WorkAIPage /></ProtectedRoute>} />
    <Route path="/my-day" element={<ProtectedRoute><MyDayPage /></ProtectedRoute>} />
    {/* Điểm danh tự động của chính quản lý; máy chủ tự trả "không áp dụng" cho người khác. */}
    <Route path="/my-day/diem-danh" element={<ProtectedRoute><GpsCheckinPage /></ProtectedRoute>} />
    {/* Nhật ký cuộc gọi: ai cũng mở được; staff_call_logs_v1 tự giao phạm vi (chủ/super admin cả công ty, người khác của mình). */}
    <Route path="/my-day/cuoc-goi" element={<ProtectedRoute><CallLogPage /></ProtectedRoute>} />
    {/* Chủ công ty/super admin xem theo từng quản lý. Hàng rào thật ở các hàm staff_day_* và gps_checkin_*. */}
    <Route path="/my-day/diem-danh/cai-dat" element={<ProtectedRoute><StaffDayViewerRoute><GpsCheckinSettingsPage /></StaffDayViewerRoute></ProtectedRoute>} />
    <Route path="/my-day/team" element={<ProtectedRoute><StaffDayViewerRoute><TeamDayPage /></StaffDayViewerRoute></ProtectedRoute>} />
    <Route path="/my-day/ly-do-doi" element={<ProtectedRoute><StaffDayViewerRoute><PostponeReviewPage /></StaffDayViewerRoute></ProtectedRoute>} />
    <Route path="/my-day/nghi-phep" element={<ProtectedRoute><StaffDayViewerRoute><HeldJobsPage /></StaffDayViewerRoute></ProtectedRoute>} />
    <Route path="/my-day/bao-cao" element={<ProtectedRoute><StaffDayViewerRoute><StaffReportPage /></StaffDayViewerRoute></ProtectedRoute>} />
    <Route path="/my-day/nguoi/:userId" element={<ProtectedRoute><StaffDayViewerRoute><StaffDayPage /></StaffDayViewerRoute></ProtectedRoute>} />
    <Route path="/my-day/nguoi/:userId/hanh-trinh" element={<ProtectedRoute><StaffDayViewerRoute><StaffJourneyPage /></StaffDayViewerRoute></ProtectedRoute>} />
    <Route path="/my-day/nguoi/:userId/lich" element={<ProtectedRoute><StaffDayViewerRoute><StaffCalendarPage /></StaffDayViewerRoute></ProtectedRoute>} />
    <Route path="/viec-cua-toi" element={<ProtectedRoute><PersonalTasksPage /></ProtectedRoute>} />
    <Route path="/reports/coverage" element={<ProtectedRoute><AdminOnlyRoute><OwnerDashboardV5 /></AdminOnlyRoute></ProtectedRoute>} />

  </>
);
