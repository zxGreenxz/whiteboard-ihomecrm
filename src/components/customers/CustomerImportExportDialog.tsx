import {recordWriteMessage} from '@/lib/recordWriteOutcome';
/**
 * CustomerImportExportDialog
 * Dialog for importing customers from Excel and exporting customer list.
 * Requirements: 7.2, 7.3, 7.4, 7.6
 */

import { useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  downloadCustomerImportTemplate,
  parseCustomerExcel,
  type CustomerImportRow,
  type CustomerImportResult,
} from '@/lib/customerExcelHelpers';
import { useResetAfterClose } from '@/hooks/useResetAfterClose';
import { Download, Upload, FileSpreadsheet, AlertCircle, CheckCircle2, Loader2, AlertTriangle } from 'lucide-react';

// =============================================
// Props
// =============================================

interface CustomerImportExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Trả các dòng cần nhập lại (chưa rõ kết quả, chưa gửi); rỗng hoặc không trả là xong. */
  onImport: (validRows: CustomerImportRow[]) => Promise<CustomerImportRow[] | void>;
}

// =============================================
// Component
// =============================================

export function CustomerImportExportDialog({
  open,
  onOpenChange,
  onImport,
}: CustomerImportExportDialogProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const importing=useRef(false);
  const [parseResult, setParseResult] = useState<CustomerImportResult | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  // Lượt nhập trước còn dòng chưa xong: nút nhập chỉ gửi lại đúng các dòng đó (mỗi dòng giữ mã khách riêng).
  const [retryPending,setRetryPending]=useState(false);
  // Mã khách đã cấp cho từng dòng trong phiên mở trang này: đọc lại cùng file (hoặc file sửa một phần) thì dòng cùng
  // tên, SĐT, số giấy tờ giữ đúng mã cũ, nên dòng đã tạo ở lượt trước không bị tạo trùng.
  const rowIds=useRef(new Map<string,string>());
  const resetAfterClose = useResetAfterClose(open, () => {
    setSelectedFile(null);
    setParseResult(null);
    setParseError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  });

  // ---- handlers ----

  function selectFile(file?: File) {
    if (!file || importing.current || isParsing) return;
    if (!/\.xlsx?$/i.test(file.name)) {
      if (retryPending) {
        setParseError(`Tệp không hợp lệ, chưa thay thế ${selectedFile?.name ?? 'file đang nhập'}. Bấm «Nhập lại» để tiếp tục các dòng chưa xong của file cũ, hoặc chọn file .xlsx hoặc .xls.`);
      } else {
        setSelectedFile(null);
        setParseResult(null);
        setParseError('Chọn file Excel có đuôi .xlsx hoặc .xls.');
      }
      return;
    }
    setSelectedFile(file);
    setParseResult(null);
    setParseError(null);
    setRetryPending(false);
  }

  async function handleParse() {
    if (!selectedFile || importing.current) return;
    setIsParsing(true);
    setParseResult(null);
    setParseError(null);
    setRetryPending(false);
    try {
      const result = await parseCustomerExcel(selectedFile);
      const validRows = result.validRows.map(row => {
        const key = [row.full_name, row.phone, row.id_number ?? ''].join('|');
        const known = rowIds.current.get(key);
        if (known) return { ...row, client_id: known };
        if (row.client_id) rowIds.current.set(key, row.client_id);
        return row;
      });
      setParseResult({ ...result, validRows });
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Lỗi không xác định');
    } finally {
      setIsParsing(false);
    }
  }

  async function handleConfirmImport() {
    if (!parseResult || importing.current || isImporting) return;
    importing.current=true;
    setIsImporting(true);
    const rememberIds = () => {
      // Lượt nhập có thể đổi mã khách của dòng (khách cũ của dòng đã bị xoá ⇒ tạo lại bằng mã mới): nhớ mã thật.
      for (const row of parseResult.validRows) if (row.client_id) rowIds.current.set([row.full_name, row.phone, row.id_number ?? ''].join('|'), row.client_id);
    };
    try {
      const retryRows = await onImport(parseResult.validRows);
      rememberIds();
      importing.current=false;setIsImporting(false);setParseError(null);
      if (retryRows && retryRows.length) {
        // Không khoá hộp: giữ đúng các dòng chưa xong (cùng mã khách của từng dòng) để người dùng bấm nhập lại.
        setParseResult({ ...parseResult, validRows: retryRows, errors: [], warnings: [] });
        setRetryPending(true);
        setParseError(`Còn ${retryRows.length} dòng chưa xác nhận được kết quả hoặc chưa gửi. Bấm «Nhập lại» để gửi lại đúng các dòng này; dòng nào lần trước đã tạo sẽ không bị tạo trùng.`);
        return;
      }
      handleClose(true);
    } catch (error) {
      rememberIds();
      setParseError(recordWriteMessage(error,'nhập khách hàng'));
    } finally {
      importing.current=false;setIsImporting(false);
    }
  }

  function handleClose(confirmed=false) {
    if(!confirmed && (importing.current || isImporting || isParsing))return;
    onOpenChange(false);
    if(!confirmed && (parseError || retryPending))return;
    setRetryPending(false);
    resetAfterClose();
  }

  // ---- derived ----

  const hasResult = parseResult !== null;
  const validCount = parseResult?.validRows.length ?? 0;
  const errorCount = parseResult?.errors.length ?? 0;
  const warningCount = parseResult?.warnings.length ?? 0;
  const canConfirm = hasResult && validCount > 0;

  return (
    <Dialog open={open} onOpenChange={value => { if (!value && !isImporting) handleClose(); }}>
      <DialogContent aria-describedby={undefined} className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Nhập / Xuất dữ liệu khách hàng</DialogTitle>
        </DialogHeader>

        <Tabs defaultValue="import">
          <TabsList className="w-full">
            <TabsTrigger value="import" className="flex-1">
              Nhập dữ liệu
            </TabsTrigger>
            <TabsTrigger value="export" className="flex-1">
              Xuất dữ liệu
            </TabsTrigger>
          </TabsList>

          {/* ── Import Tab ── */}
          <TabsContent value="import" className="space-y-4 pt-2">
            {/* Step 1: Download template */}
            <div className="flex items-center justify-between rounded-lg border p-3 bg-muted/40">
              <div>
                <p className="text-sm font-medium">Bước 1: Tải file mẫu</p>
                <p className="text-xs text-muted-foreground">
                  Điền dữ liệu vào file mẫu trước khi nhập
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={downloadCustomerImportTemplate}
              >
                <Download className="mr-2 h-4 w-4" />
                Tải file mẫu
              </Button>
            </div>

            {/* Step 2: Upload file */}
            <div className="space-y-2">
              <p className="text-sm font-medium">Bước 2: Chọn file Excel</p>

              {/* Hidden file input */}
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls"
                className="hidden"
                disabled={isImporting || isParsing}
                onChange={event => {
                  selectFile(event.currentTarget.files?.[0]);
                  event.currentTarget.value = '';
                }}
              />

              {/* Upload zone */}
              <button
                type="button"
                aria-label="Chọn file Excel"
                disabled={isImporting || isParsing}
                onClick={() => fileInputRef.current?.click()}
                onDragOver={event => event.preventDefault()}
                onDrop={event => {
                  event.preventDefault();
                  selectFile(event.dataTransfer.files[0]);
                }}
                className="flex w-full min-w-0 flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-muted-foreground/30 p-8 cursor-pointer hover:border-primary/50 hover:bg-muted/30 transition-colors disabled:opacity-60"
              >
                <FileSpreadsheet className="h-10 w-10 text-muted-foreground" />
                {selectedFile ? (
                  <span className="max-w-full text-center [overflow-wrap:anywhere]">
                    <span className="block text-sm font-medium text-foreground">{selectedFile.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {(selectedFile.size / 1024).toFixed(1)} KB — Nhấn để đổi file
                    </span>
                  </span>
                ) : (
                  <span className="text-center">
                    <span className="block text-sm text-muted-foreground">
                      Nhấn để chọn file hoặc kéo thả vào đây
                    </span>
                    <span className="block text-xs text-muted-foreground">Hỗ trợ .xlsx, .xls</span>
                  </span>
                )}
              </button>
            </div>

            {/* Parse button */}
            <Button
              onClick={handleParse}
              disabled={!selectedFile || isParsing || isImporting}
              className="w-full"
            >
              {isParsing ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Đang xử lý...
                </>
              ) : (
                <>
                  <Upload className="mr-2 h-4 w-4" />
                  Nhập dữ liệu
                </>
              )}
            </Button>

            {/* Parse error */}
            {parseError && (
              <Alert role="alert" variant="destructive" className="[overflow-wrap:anywhere]">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{parseError}</AlertDescription>
              </Alert>
            )}

            {/* Parse result summary */}
            {hasResult && (
              <div className="space-y-3">
                {errorCount === 0 ? (
                  <Alert className="border-green-200 bg-green-50 text-green-800">
                    <CheckCircle2 className="h-4 w-4 text-green-600" />
                    <AlertDescription>
                      {validCount} dòng hợp lệ{warningCount > 0 ? `, ${warningCount} dòng cảnh báo SĐT` : ''}, sẵn sàng nhập
                    </AlertDescription>
                  </Alert>
                ) : (
                  <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription>
                      {validCount} dòng hợp lệ, {errorCount} dòng lỗi{warningCount > 0 ? `, ${warningCount} dòng cảnh báo SĐT` : ''}
                    </AlertDescription>
                  </Alert>
                )}

                {/* Error table */}
                {errorCount > 0 && (
                  <div className="rounded-md border overflow-hidden">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-20">Dòng</TableHead>
                          <TableHead>Lỗi</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {parseResult!.errors.map((err) => (
                          <TableRow key={err.row}>
                            <TableCell className="font-medium">{err.row}</TableCell>
                            <TableCell className="text-destructive text-sm">
                              {err.message}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}

                {/* Warning table — phone format warnings, does NOT block import */}
                {warningCount > 0 && (
                  <div className="rounded-md border border-amber-200 overflow-hidden">
                    <div className="flex items-center gap-2 px-3 py-2 bg-amber-50 border-b border-amber-200">
                      <AlertTriangle className="h-4 w-4 text-amber-600" />
                      <span className="text-sm font-medium text-amber-800">
                        Cảnh báo SĐT ({warningCount} dòng) — vẫn được nhập
                      </span>
                    </div>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-20">Dòng</TableHead>
                          <TableHead>Cảnh báo</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {parseResult!.warnings.map((w) => (
                          <TableRow key={w.row}>
                            <TableCell className="font-medium">{w.row}</TableCell>
                            <TableCell className="text-amber-700 text-sm">
                              {w.message}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}

                {/* Confirm import button */}
                {canConfirm && (
                  <Button onClick={() => { void handleConfirmImport(); }} disabled={isImporting} className="w-full">
                    <CheckCircle2 className="mr-2 h-4 w-4" />
                    {isImporting ? 'Đang nhập và kiểm tra từng dòng...' : retryPending ? `Nhập lại (${validCount} dòng chưa xong)` : `Xác nhận nhập (${validCount} dòng)`}
                  </Button>
                )}
              </div>
            )}
          </TabsContent>

          {/* ── Export Tab ── */}
          <TabsContent value="export" className="pt-2">
            <div className="flex flex-col items-center gap-4 py-8 text-center">
              <FileSpreadsheet className="h-12 w-12 text-muted-foreground" />
              <div>
                <p className="text-sm font-medium">Xuất danh sách khách hàng</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Xuất dữ liệu theo bộ lọc hiện tại từ trang danh sách
                </p>
              </div>
              <p className="text-xs text-muted-foreground">
                Sử dụng nút <strong>Xuất</strong> trên thanh công cụ để xuất dữ liệu theo bộ lọc hiện tại.
              </p>
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
