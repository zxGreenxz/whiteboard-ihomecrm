import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ai,
  type AIResult,
  canRank,
  type Evidence,
  type Proof,
  sameCandidates,
  type Target,
} from '@/lib/bank-reconcile/ai';
import { importInBackground } from '@/lib/chunkReload';
import { dateText, moneyText, vnDay, vnTime } from '@/lib/bank-reconcile/messages';
import type { Match } from '@/lib/bank-reconcile/service';
import { limitedRank, type Scope } from '@/lib/bank-reconcile/queries';
import { type BillStep, SendBillButton } from './BillCrop';
import { ReconcileBoundary } from './ReconcileBoundary';

type Props = {
  scope: Scope;
  target: Target;
  match: Match;
  amount: string;
  day: string;
  image?: string | null;
  attachments?: string[];
};
const unavailable = 'AI chưa đọc được, kết quả dò vẫn dùng được.';
const notices: Partial<Record<AIResult['state'], string>> = {
  paused: 'AI đang tạm nghỉ, kết quả dò vẫn dùng được',
  quota: 'Đã hết lượt AI hôm nay, kết quả dò vẫn dùng được.',
  unknown: 'Chưa rõ kết quả AI. Hệ thống sẽ không tự gửi lại.',
  running: 'Ảnh hoặc khoản này đang được xử lý.',
  obsolete: 'Dữ liệu vừa thay đổi, hãy kiểm tra lại.',
};

function EvidenceLine({ item, match, day, amount }: { item: Evidence } & Pick<Props, 'match' | 'day' | 'amount'>) {
  const f = item.facts;
  if (!f) return null;
  const at = f.at;
  const issues: string[] = [];
  if (f.amount && f.amount !== amount) issues.push('Số tiền trên bill khác số tiền thu.');
  if (f.status === 'failed') issues.push('Bill báo giao dịch thất bại.');
  if (f.status === 'pending') issues.push('Bill báo đang xử lý.');
  if (item.reused) issues.push('Ảnh đã dùng ở phiếu khác.');
  const bank = match.candidates.filter((c) => c.basis === 'bank');
  const same = at ? bank.filter(c => vnDay(c.at) === vnDay(at) && vnTime(c.at) === vnTime(at)) : [];
  const near = at && !same.length ? bank.filter(c => vnDay(c.at) === vnDay(at) &&
    Math.abs(Date.parse(c.at) - Date.parse(at)) <= 300_000) : [];
  const ref = item.refMatch && match.candidates.find((c) => c.txId === item.refMatch);
  if (at && vnDay(at) !== day) issues.push('Ngày trên bill khác ngày thu.');
  if (at && bank.length && bank.length === match.candidates.length && !same.length && !near.length) issues.push('Giờ trên bill khác giờ báo có.');
  const showTime = !match.candidates.length || bank.length > 0;
  const details = [
    f.amount && moneyText(f.amount),
    at && !showTime && dateText(vnDay(at)),
    at && showTime && (vnTime(at) + (vnDay(at) === day ? '' : ' ngày ' + dateText(vnDay(at)))),
    f.payer,
    f.bank,
    f.beneficiaryLast4 && '•••• ' + f.beneficiaryLast4,
  ].filter(Boolean);
  return (
    <div role='status' className='space-y-1 break-words rounded-lg border bg-background p-2 text-sm'>
      <p>
        <strong>Theo ảnh bill:</strong>{' '}
        {f.status === 'not_receipt'
          ? 'Không phải bill chuyển khoản.'
          : f.status === 'unreadable'
          ? 'Chưa đọc rõ.'
          : details.join(', ') || 'Thiếu dữ kiện.'}
      </p>
      {issues.map((text) => <p key={text} className='font-medium text-amber-900 dark:text-amber-300'>{text}</p>)}
      {f.status === 'success' && ref && (
        <p>Trùng mã giao dịch với báo có{ref.basis === 'bank' ? ' lúc ' + vnTime(ref.at) : ' ngày ' + dateText(vnDay(ref.at))}. Hãy kiểm tra trước khi ghép.</p>
      )}
      {f.status === 'success' && !ref && !issues.length && same.length === 1 && at && f.amount === amount &&
        same[0].amount === amount &&
        <p>Trùng giờ và số tiền với báo có lúc {vnTime(same[0].at)}. Hãy kiểm tra trước khi ghép.</p>}
      {f.status === 'success' && !ref && !issues.length && near.length === 1 && f.amount === amount &&
        near[0].amount === amount &&
        <p>Gần giờ báo có lúc {vnTime(near[0].at)} nhưng lệch phút. Hãy kiểm tra trước khi ghép.</p>}
    </div>
  );
}

function Reader({ props, source, proof }: { props: Props; source: string; proof?: Proof }) {
  const [step, setStep] = useState<BillStep>('idle');
  const [message, setMessage] = useState('');
  const [evidence, setEvidence] = useState<Evidence | undefined>(proof);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);

  async function submit() {
    if (pending.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setStep('preparing');
    setMessage('');
    let sent = false;
    try {
      const { prepareBillImage } = await importInBackground(() => import('@/lib/bank-reconcile/crop'));
      const image = await prepareBillImage(source, !!proof, signal);
      signal.throwIfAborted();
      setStep('reading');
      sent = true;
      const data = await ai.send(props.scope, props.target, props.match, signal, image, proof?.proofId);
      if (signal.aborted) return;
      if (data.state === 'done' && data.facts) setEvidence({ facts: data.facts, refMatch: data.refMatch, reused: !!data.reused });
      else setMessage(notices[data.state] ?? unavailable);
    } catch (error) {
      if (signal.aborted) return;
      setMessage(sent ? unavailable : error instanceof RangeError
        ? 'Chưa gửi ảnh. Hãy chọn ảnh có thể nén xuống 2 MiB.'
        : 'Chưa gửi ảnh. Kiểm tra quyền xem hoặc chọn lại ảnh JPEG, PNG hay WebP.');
    } finally {
      pending.current = null;
      if (!signal.aborted) setStep('idle');
    }
  }
  return (
    <div className='min-w-0 space-y-2'>
      {evidence && <EvidenceLine item={evidence} {...props} />}
      <SendBillButton number={proof?.number} step={step} onSend={() => void submit()} />
      {message && <p role='status' className='whitespace-normal'>{message}</p>}
    </div>
  );
}

function Analysis(props: Props) {
  // Remount theo đích, quyền, URL và phiên bản từng cạnh. Không giữ dữ liệu ảnh trong cache chung.
  const [input] = useState(props);
  const [proofs, setProofs] = useState<Proof[]>([]);
  const [proofError, setProofError] = useState(false);
  const [rank, setRank] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const { scope, target, attachments, match } = input;
    if (attachments?.length) {
      void ai.proofs(scope, target, attachments, signal)
        .then((rows) => {
          if (!signal.aborted) setProofs(rows);
        })
        .catch(() => {
          if (!signal.aborted) setProofError(true);
        });
    }
    if (canRank(match)) {
      void limitedRank(signal, () => ai.send(scope, target, match, signal)).then((data) => {
        if (signal.aborted) return;
        if (data.state !== 'done') setRank(notices[data.state] ?? unavailable);
        else if (
          data.rank?.reason === 'POSSIBLE_NAME_MATCH' && data.rank.candidate && sameCandidates(match, data)
        ) {
          const c = match.candidates[Number(data.rank.candidate.slice(1)) - 1];
          if (c) {
            setRank(
              'AI thấy tên có thể cùng một người · ' + (c.basis === 'bank' ? vnTime(c.at) + ' ngày ' : 'ngày ') + dateText(vnDay(c.at)) + '.',
            );
          }
        }
      }).catch(() => {
        if (!signal.aborted) setRank(unavailable);
      });
    }
    return () => controller.abort();
  }, [input]);
  return (
    <div className='min-w-0 space-y-2 text-left text-sm'>
      {rank && <p role='status'>{rank}</p>}
      {input.image && <Reader props={input} source={input.image} />}
      {proofs.map((p) => <Reader key={p.proofId} props={input} source={p.url} proof={p} />)}
      {proofError && <p>{unavailable}</p>}
    </div>
  );
}

export default function AIResult(props: Props) {
  const { scope, match, target, image, attachments, day, amount } = props;
  const key = JSON.stringify([
    scope.org,
    scope.actor,
    scope.permissions,
    target,
    image,
    attachments,
    day,
    amount,
    match.state,
    match.candidates.map((c) => [c.txId, c.version, c.at, c.basis, c.amount]),
  ]);
  return (
    <ReconcileBoundary>
      <Analysis key={key} {...props} />
    </ReconcileBoundary>
  );
}
