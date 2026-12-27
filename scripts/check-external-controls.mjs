#!/usr/bin/env node
// Kiểm các kiểm soát nằm NGOÀI repo: visibility + secret scanning/push protection
// của repo GitHub, ruleset + classic protection của `main` và `production`, Cloudflare Workers.
//
// Vì sao cần script thay vì ảnh chụp màn hình: một control có thể bị TẮT VỀ SAU.
// Ảnh chụp chứng minh "lúc đó đã bật", không chứng minh "bây giờ vẫn bật" — mà
// điều thứ hai mới là thứ giữ cho production an toàn. Script này chạy lại được
// bất cứ lúc nào và ghi bằng chứng dạng máy đọc.
//
//   node scripts/check-external-controls.mjs              # kiểm, in trạng thái
//   node scripts/check-external-controls.mjs --write      # ghi docs/generated/external-controls.json
//   --so-ban-commit --write --output <path>               # so bản chuẩn, ghi artifact riêng
//
// Credential: GH_TOKEN/GITHUB_TOKEN (hoặc `gh auth login`), IHOME_CF_PROFILE hoặc CLOUDFLARE_API_TOKEN.
// THIẾU credential KHÔNG phải là pass — kết quả sẽ là "unverified", và
// unverified được đối xử như chưa an toàn (§0.4 của plan kiến trúc).
// Repo public (từ 07/10/2026): không có token thì vẫn đọc ẩn danh được visibility
// và ruleset; secret scanning/push protection và bypass_actors chỉ hiện với quyền
// admin, nên GITHUB_TOKEN của Actions chỉ cho "unverified" ở hai chỗ đó.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(repoRoot, 'docs', 'generated', 'external-controls.json');

const REPO = 'zxGreenxz/whiteboard-ihomecrm';

const NHANH_PHAT_HANH = 'production';

/**
 * Nhánh phải được chặn xoá + chặn force-push (ruleset hoặc classic protection).
 * Mỗi nhánh là MỘT control riêng: gộp lại thì `production` hỏng vẫn có thể bị
 * `main` còn tốt che mất trong một dòng ✅.
 */
export const NHANH_CAN_BAO_VE = ['main', NHANH_PHAT_HANH];
const TEN_CONTROL_NHANH = { main: 'githubBranchMain', [NHANH_PHAT_HANH]: 'githubBranchProduction' };

const RELEASE_CHECK = 'ihomecrm-main-verified';
const ACTIONS_APP_ID = 15368;

export const UNVERIFIED = 'unverified';

function ghToken() {
  return process.env.GH_TOKEN || process.env.GITHUB_TOKEN || null;
}

/**
 * Lý do thất bại từ mã HTTP. 404 ẨN DANH KHÔNG phải "không có": GitHub trả 404 cho
 * mọi thứ người lạ không được thấy (repo private, endpoint cần quyền). Đọc 404 ẩn
 * danh thành `not-found` là biến "không nhìn được" thành "đã tắt".
 */
export function lyDoTuHttp(status, anDanh) {
  if (status === 404) return anDanh ? 'an-danh-khong-thay' : 'not-found';
  return `http-${status}`;
}

async function ghFetch(path, token) {
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com/${path.replace(/^\//, '')}`, { headers });
  if (!res.ok) return { ok: false, reason: lyDoTuHttp(res.status, !token) };
  return { ok: true, data: await res.json() };
}

async function ghApi(path) {
  const token = ghToken();
  if (!token) {
    // Thử gh CLI nếu người dùng đã `gh auth login`.
    try {
      const out = execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return { ok: true, data: JSON.parse(out) };
    } catch {
      // Repo public: visibility, ruleset và metadata nhánh đọc được không cần
      // token. Phần cần quyền admin vẫn ra unverified ở bước phán quyết.
      return ghFetch(path, null);
    }
  }
  return ghFetch(path, token);
}

/** Classic branch protection của một nhánh (ruleset đọc riêng ở readBranchControl). */
export async function readBranchProtection(request = ghApi, nhanh = 'main') {
  const detail = await request(`repos/${REPO}/branches/${nhanh}/protection`);
  if (!detail.ok && (detail.reason === 'http-403' || detail.reason === 'http-401')) {
    // GITHUB_TOKEN has contents:read but cannot request Administration:read;
    // anonymous callers get 401. The branch endpoint needs only metadata and can
    // prove ABSENCE of classic protection: protected:false, or protection.enabled
    // false (protected:true alone may come from a ruleset, not classic rules).
    // protected:true cannot prove effective checks; details remain unverified.
    const branch = await request(`repos/${REPO}/branches/${nhanh}`);
    if (branch.ok && branch.data?.name === nhanh && branch.data.protected === false) {
      return {
        status: 'absent',
        note: `GitHub branch metadata xác nhận ${nhanh} protected=false. Token không đọc được chi tiết protection (${detail.reason}); không cần quyền quản trị để xác minh nhánh chưa được bảo vệ.`,
      };
    }
    if (branch.ok && branch.data?.name === nhanh && branch.data.protection?.enabled === false) {
      return {
        status: 'absent',
        note: `Metadata nhánh ${nhanh}: classic protection enabled=false (protected=true nếu có là do ruleset). Token không đọc được chi tiết protection (${detail.reason}).`,
      };
    }
  }
  return interpretProtection(detail);
}

export function interpretProtection(result) {
  if (!result.ok && result.reason === 'no-credential') {
    return { status: UNVERIFIED, note: 'Không có GH_TOKEN/GITHUB_TOKEN và `gh` chưa đăng nhập.' };
  }
  if (!result.ok && result.reason === 'not-found') {
    // 404 có token ở endpoint protection nghĩa là nhánh KHÔNG có classic branch
    // protection. Lớp chặn xoá/ghi đè lịch sử có thể nằm ở ruleset — phần đó
    // readBranchControl đọc và phán riêng.
    return {
      status: 'absent',
      note: 'Nhánh không có classic branch protection (endpoint 404). Chặn xoá/force-push phải đến từ ruleset — xem trường rules.',
    };
  }
  if (!result.ok) return { status: UNVERIFIED, note: `Gọi API thất bại: ${result.reason}` };

  const p = result.data;
  const requiredChecks = p.required_status_checks?.contexts ?? [];
  const requiredApprovals = p.required_pull_request_reviews?.required_approving_review_count ?? 0;
  const enforceAdmins = Boolean(p.enforce_admins?.enabled);
  const choPhepForcePush = Boolean(p.allow_force_pushes?.enabled);
  const choPhepXoaNhanh = Boolean(p.allow_deletions?.enabled);

  // HTTP 200 chỉ nói "có một object protection", KHÔNG nói nó chặn được gì.
  // Bản đầu chấm 'present' cho mọi phản hồi 200, dù required_status_checks rỗng,
  // required_approvals = 0, enforce_admins = false, và cho phép cả force-push
  // lẫn xoá nhánh. Ba con số đó ĐƯỢC TÍNH RỒI GHI VÀO JSON nhưng không bao giờ
  // tham gia phán quyết — tức gate BÁO CÁO giá trị chứ không SO giá trị với kỳ
  // vọng. Một protection rỗng ruột bảo vệ đúng bằng không có protection.
  const rong = requiredChecks.length === 0 && requiredApprovals === 0 && !enforceAdmins;
  return {
    status: rong || choPhepForcePush || choPhepXoaNhanh ? 'hollow' : 'present',
    requiredChecks,
    requiredApprovals,
    enforceAdmins,
    choPhepForcePush,
    choPhepXoaNhanh,
    note: rong
      ? 'Có object protection nhưng RỖNG RUỘT: không required check, không cần duyệt, không áp cho admin — bảo vệ đúng bằng không có gì.'
      : choPhepForcePush || choPhepXoaNhanh
        ? 'Protection có nội dung nhưng vẫn cho force-push hoặc xoá nhánh — lịch sử main có thể bị ghi đè.'
        : undefined,
  };
}

/**
 * Visibility + secret scanning/push protection từ `GET repos/{repo}`.
 *
 * Repo PUBLIC mà secret scanning hoặc push protection TẮT ⇒ `failed`: mọi commit,
 * log Actions và artifact đều ai cũng đọc, một secret lỡ tay là lộ ngay, và push
 * protection là lớp duy nhất chặn TRƯỚC khi nó lên. Khối `security_and_analysis`
 * chỉ trả cho người có quyền admin; thiếu khối đó là CHƯA XÁC MINH, không phải tắt.
 */
export function danhGiaRepo(result) {
  if (!result.ok) {
    const note = `Không đọc được repo (${result.reason}). Chưa xác minh ≠ đang bật.`;
    return {
      visibility: { status: UNVERIFIED, visibility: null, note },
      secretScanning: { status: UNVERIFIED, visibility: null, secretScanning: null, pushProtection: null, note },
    };
  }
  const d = result.data ?? {};
  const visibility =
    typeof d.visibility === 'string' ? d.visibility : d.private === true ? 'private' : d.private === false ? 'public' : null;
  if (!visibility) {
    const note = 'Phản hồi repo không có visibility/private — không phán được.';
    return {
      visibility: { status: UNVERIFIED, visibility: null, note },
      secretScanning: { status: UNVERIFIED, visibility: null, secretScanning: null, pushProtection: null, note },
    };
  }
  const congKhai = visibility === 'public';
  const visibilityControl = {
    status: 'checked',
    visibility,
    note: congKhai
      ? 'Repo PUBLIC: mã, lịch sử commit, log Actions và artifact ai cũng đọc được. Không đưa secret, số tiền production hay dữ liệu cá nhân vào đó. Ruleset dùng được cho repo public ở gói Free.'
      : `Repo ${visibility}.`,
  };

  const saa = d.security_and_analysis;
  if (!saa || typeof saa !== 'object') {
    return {
      visibility: visibilityControl,
      secretScanning: {
        status: UNVERIFIED,
        visibility,
        secretScanning: null,
        pushProtection: null,
        note: 'Phản hồi không có security_and_analysis — GitHub chỉ trả khối này cho người có quyền admin (GITHUB_TOKEN của Actions không có). Chưa xác minh ≠ đang bật.',
      },
    };
  }
  const doc = (k) => {
    const s = saa[k]?.status;
    return s === 'enabled' || s === 'disabled' ? s : null;
  };
  const secretScanning = doc('secret_scanning');
  const pushProtection = doc('secret_scanning_push_protection');
  const base = { visibility, secretScanning, pushProtection };
  const tat = [
    secretScanning === 'disabled' && 'secret scanning',
    pushProtection === 'disabled' && 'push protection',
  ].filter(Boolean);

  if (congKhai && tat.length > 0) {
    return {
      visibility: visibilityControl,
      secretScanning: {
        status: 'failed',
        ...base,
        note: `Repo PUBLIC nhưng ${tat.join(' + ')} đang TẮT — secret lỡ commit sẽ lên công khai mà không ai chặn.`,
      },
    };
  }
  if (secretScanning === 'enabled' && pushProtection === 'enabled') {
    return {
      visibility: visibilityControl,
      secretScanning: { status: 'present', ...base, note: 'Secret scanning và push protection đều bật.' },
    };
  }
  if (secretScanning === null || pushProtection === null) {
    return {
      visibility: visibilityControl,
      secretScanning: {
        status: UNVERIFIED,
        ...base,
        note: 'security_and_analysis thiếu hoặc có giá trị lạ cho secret scanning/push protection — không phán được.',
      },
    };
  }
  return {
    visibility: visibilityControl,
    secretScanning: {
      status: 'absent',
      ...base,
      note: `Repo ${visibility}: ${tat.join(' + ')} tắt. Chưa công khai nên không tính là control hỏng; đổi sang public thì phải bật trước.`,
    },
  };
}

async function readRepoSecurity(request = ghApi) {
  return danhGiaRepo(await request(`repos/${REPO}`));
}

const docTapChuoi = (xs) => [...new Set(xs.filter((x) => typeof x === 'string' && x))].sort();

/**
 * Phán quyết cho MỘT nhánh từ ruleset (`GET rules/branches/{nhanh}`, chỉ trả rule
 * đang active) và classic protection.
 *
 * `present` = chặn được CẢ xoá nhánh lẫn force-push, và không actor nào bypass
 * được ngoài đường PR. Required status check KHÔNG nằm trong điều kiện: chưa bật
 * là khoảng trống có hồ sơ riêng (known-gap), và một control đỏ vĩnh viễn vì thứ
 * đã biết sẽ bị ngừng đọc. Nó vẫn được ghi vào `requiredChecks` để so drift.
 *
 * Không đọc được ruleset thì classic `absent` KHÔNG chứng minh được nhánh trống
 * trơn — ruleset là đường bảo vệ chính của repo này.
 */
export function danhGiaNhanh(nhanh, rulesResult, classic, bypassTheoRuleset = {}) {
  const docDuocRules = rulesResult?.ok === true && Array.isArray(rulesResult.data);
  const rules = docDuocRules ? rulesResult.data : [];
  const loai = docTapChuoi(rules.map((r) => r?.type));
  const rulesetIds = [...new Set(rules.map((r) => r?.ruleset_id).filter(Number.isInteger))].sort((a, b) => a - b);
  const requiredChecks = docTapChuoi([
    ...rules
      .filter((r) => r?.type === 'required_status_checks')
      .flatMap((r) => r.parameters?.required_status_checks ?? [])
      .map((c) => c?.context),
    ...(classic?.requiredChecks ?? []),
  ]);
  const classicStatus = classic?.status ?? UNVERIFIED;
  const classicDuManh = classicStatus === 'present';
  const chanXoa = loai.includes('deletion') || classicDuManh;
  const chanGhiDe = loai.includes('non_fast_forward') || classicDuManh;

  const bypassDocDuoc = rulesetIds.length > 0 && rulesetIds.every((id) => Array.isArray(bypassTheoRuleset[id]));
  const bypassActors = bypassDocDuoc
    ? rulesetIds.flatMap((id) =>
        bypassTheoRuleset[id].map((a) => ({ type: a?.actor_type ?? null, id: a?.actor_id ?? null, mode: a?.bypass_mode ?? null })),
      )
    : undefined;
  // `pull_request` chỉ cho bypass qua merge PR — merge không force-push, không xoá
  // nhánh. Mọi chế độ khác (always, exempt, …) là một actor đi vòng qua rule.
  const vuotRao = (bypassActors ?? []).filter((a) => a.mode !== 'pull_request');

  const base = { branch: nhanh, rules: loai, rulesetIds, requiredChecks, classicProtection: classicStatus };
  if (bypassActors) base.bypassActors = bypassActors;
  const ghiChuBypass = rulesetIds.length > 0 && !bypassDocDuoc
    ? ' bypass_actors không đọc được với token này (cần quyền admin) — chưa xác minh ai được đi vòng.'
    : '';
  const ghiChuChecks = requiredChecks.length > 0
    ? ` Required checks: ${requiredChecks.join(', ')}.`
    : ' Nhánh tích hợp cho phép push sau kiểm tra cục bộ.';

  if (nhanh === NHANH_PHAT_HANH) {
    const pinned = rules.some(rule => rule.type === 'required_status_checks' &&
      rule.parameters?.required_status_checks?.some(
        c => c.context === RELEASE_CHECK && c.integration_id === ACTIONS_APP_ID));
    if (!docDuocRules || !bypassDocDuoc) {
      return { status: UNVERIFIED, ...base, note: 'Chưa xác minh được quy tắc phát hành và quyền bỏ qua.' };
    }
    if (!pinned || bypassActors.length > 0) {
      return { status: 'hollow', ...base, note: 'Production phải bắt buộc ' + RELEASE_CHECK + ' từ GitHub Actions và không có ngoại lệ.' };
    }
  }
  if (!docDuocRules) {
    if (classicDuManh) {
      return { status: 'present', ...base, note: `Không đọc được ruleset (${rulesResult?.reason}); classic protection của ${nhanh} đủ chặn xoá + force-push.${ghiChuChecks}` };
    }
    return {
      status: UNVERIFIED,
      ...base,
      note: `Không đọc được ruleset của ${nhanh} (${rulesResult?.reason}); classic protection: ${classicStatus}. Chưa xác minh ≠ không có.`,
    };
  }
  if (loai.length === 0 && classicStatus === 'absent') {
    return {
      status: 'absent',
      ...base,
      note: `${nhanh} không có ruleset active và không có classic protection — xoá nhánh hay force-push đều không bị chặn.`,
    };
  }
  if (loai.length === 0 && classicStatus === UNVERIFIED) {
    return { status: UNVERIFIED, ...base, note: `${nhanh} không có ruleset active; classic protection chưa xác minh được.` };
  }
  if (chanXoa && chanGhiDe && vuotRao.length === 0) {
    return { status: 'present', ...base, note: `${nhanh}: chặn xoá nhánh + force-push.${ghiChuChecks}${ghiChuBypass}` };
  }
  const thieu = [
    !chanXoa && 'không chặn xoá nhánh',
    !chanGhiDe && 'không chặn force-push',
    vuotRao.length > 0 && `${vuotRao.length} bypass actor đi vòng được rule (${vuotRao.map((a) => `${a.type}:${a.mode}`).join(', ')})`,
  ].filter(Boolean);
  return {
    status: 'hollow',
    ...base,
    note: `${nhanh} có bảo vệ nhưng RỖNG RUỘT: ${thieu.join('; ')} — lịch sử nhánh vẫn ghi đè/xoá được.${ghiChuBypass}`,
  };
}

/** Đọc ruleset + classic protection + bypass actors của một nhánh rồi phán. */
export async function readBranchControl(nhanh, request = ghApi) {
  const rules = await request(`repos/${REPO}/rules/branches/${nhanh}`);
  const classic = await readBranchProtection(request, nhanh);
  const bypass = {};
  if (rules.ok && Array.isArray(rules.data)) {
    const ids = [...new Set(rules.data.map((r) => r?.ruleset_id).filter(Number.isInteger))];
    for (const id of ids) {
      const rs = await request(`repos/${REPO}/rulesets/${id}`);
      bypass[id] = rs.ok && Array.isArray(rs.data?.bypass_actors) ? rs.data.bypass_actors : null;
    }
  }
  return danhGiaNhanh(nhanh, rules, classic, bypass);
}

const WEB_WORKFLOW = '.github/workflows/cloudflare-web.yml';

export function assessWorker(name, deployments, secrets) {
  const expected = name === 'ihomecrm' ? ['CRON_SECRET', 'GOONG_API_KEY', 'HERMES_UPSTREAM_ORIGIN'] :
    name === 'ihomecrm-docs' ? ['DEMO_RESET_SECRET', 'DOCS_PASSWORD'] : null;
  if (!expected || !Array.isArray(deployments) || !Array.isArray(secrets)) return { status: UNVERIFIED };
  const versions = deployments[0]?.versions;
  const names = secrets.map(s => s.name).sort();
  const ok = versions?.length === 1 && versions[0].percentage === 100 && Boolean(versions[0].version_id)
    && expected.every(key => names.includes(key));
  return { status: ok ? 'checked' : 'failed', worker: name, secretNames: names,
    note: ok ? 'Một phiên bản phục vụ 100% lưu lượng, đủ tên biến cần thiết.' : 'Worker thiếu triển khai toàn phần hoặc thiếu biến.' };
}

// The latest upload may never have served traffic. Inspect metadata for
// the version selected by the current deployment. Keep only binding names.
export function assessDeployedWorker(name, deployments, versions) {
  if (!Array.isArray(deployments)) return { status: UNVERIFIED };
  const active = deployments[0]?.versions;
  const id = active?.[0]?.version_id;
  if (!id || active.length !== 1 || active[0].percentage !== 100) {
    return assessWorker(name, deployments, []);
  }
  const matches = Array.isArray(versions) ? versions.filter(v => v?.id === id) : [];
  const env = matches[0]?.env;
  if (matches.length !== 1 || !env || Array.isArray(env) || typeof env !== 'object') {
    return { status: UNVERIFIED, note: 'Không đọc được cấu hình phiên bản đang chạy của ' + name };
  }
  const secrets = Object.entries(env)
    .filter(([, binding]) => binding?.type === 'secret_text')
    .map(([key]) => ({ name: key }));
  return assessWorker(name, deployments, secrets);
}

function cloudflareWorker(name) {
  if (!process.env.CLOUDFLARE_API_TOKEN && !process.env.IHOME_CF_PROFILE) {
    return { status: UNVERIFIED, note: 'Thiếu phiên cf hoặc token đọc Workers.' };
  }
  let resource = 'deployments';
  const read = () => JSON.parse(execFileSync(process.execPath,
    [join(repoRoot, 'node_modules/cf/bin/cf'), 'workers', resource, 'list', '--worker', name,
      ...(process.env.IHOME_CF_PROFILE ? ['--profile', process.env.IHOME_CF_PROFILE] : [])],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }));
  try {
    const latest = read();
    resource = 'versions';
    return assessDeployedWorker(name, latest.deployments, read());
  } catch (err) {
    // Never include CLI output in the report. It may contain binding values.
    const code = /\[code: (\d{3,6})\]/.exec(String(err.stderr) + String(err.stdout))?.[1];
    const reason = code ? 'Cloudflare ' + code : err instanceof SyntaxError ? 'JSON' :
      err.code === 'ETIMEDOUT' ? 'timeout' : 'cf exit ' + (err.status ?? '?');
    return { status: UNVERIFIED, note: 'Chưa đọc được ' + resource + ' cho ' + name + ' (' + reason + ')' };
  }
}

async function cloudflareRelease() {
  const file = join(repoRoot, WEB_WORKFLOW);
  if (!existsSync(file)) return { status: UNVERIFIED, note: 'Thiếu workflow phát hành.' };
  const sha = execFileSync('git', ['hash-object', WEB_WORKFLOW], { cwd: repoRoot, encoding: 'utf8' }).trim();
  const result = await ghApi('repos/' + REPO + '/contents/' + WEB_WORKFLOW + '?ref=production');
  if (!result.ok) return { status: UNVERIFIED, note: 'Chưa có workflow Cloudflare trên nhánh production.' };
  const same = result.data.sha === sha;
  const workflow = readFileSync(file, 'utf8');
  const gated = workflow.includes('node scripts/check-production-promotion.mjs') &&
    workflow.includes('node scripts/promote-to-production.mjs --sha') &&
    workflow.includes("if: github.ref == 'refs/heads/production'") &&
    workflow.includes('node scripts/release-verify.mjs --sha');
  return { status: same && gated ? 'checked' : 'failed', branch: NHANH_PHAT_HANH, workflow: WEB_WORKFLOW,
    note: same && gated ? 'Bản workflow phát hành trên GitHub khớp bản đã kiểm.' : 'Workflow phát hành khác hoặc thiếu bước kiểm.' };
}

/**
 * Ba trạng thái của nhánh phát hành, từ kết quả hỏi remote.
 *
 * Tách ra thành hàm thuần để test được ĐÚNG chỗ đã hỏng: `null` (hỏi không được)
 * phải ra `unverified`, KHÔNG được gộp vào `absent`. Gộp là biến một trục trặc
 * mạng thoáng qua thành lời khẳng định rằng kiểm soát an toàn phát hành không tồn
 * tại — và người đọc thấy một dòng sai như thế thì thôi tin cả bảng.
 */
export function trangThaiNhanhPhatHanh(coNhanh) {
  if (coNhanh === null || coNhanh === undefined) {
    return {
      status: UNVERIFIED,
      note: 'KHÔNG hỏi được remote (`git ls-remote` lỗi — mạng hoặc quyền). Chưa kiểm được KHÁC với không tồn tại; đừng đọc dòng này thành "nhánh đã bị xoá".',
    };
  }
  return coNhanh
    ? { status: 'present', note: 'Nhánh origin/production tồn tại.' }
    : {
        status: 'absent',
        note: 'CHƯA có nhánh origin/production — không thể phát hành qua promote.',
      };
}

function localRepoState() {
  const read = (cmd, args) => {
    try {
      return execFileSync(cmd, args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return null;
    }
  };
  return {
    head: read('git', ['rev-parse', 'HEAD']),
    branch: read('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
    // HỎI REMOTE, không đọc ref local. `rev-parse --verify origin/production`
    // chỉ xem clone này có ref đó không — một ref cũ chưa `fetch --prune` vẫn
    // cho ✅ "nhánh tồn tại" dù remote đã xoá nhánh. Đúng cái lỗi "ảnh chụp
    // chứng minh lúc đó đã bật, không chứng minh bây giờ vẫn bật" mà chính
    // header script này chê.
    //
    // BA TRẠNG THÁI, KHÔNG PHẢI HAI. `read()` trả `null` khi lệnh HỎNG — mất
    // mạng, remote từ chối, git không chạy được. Bản đầu viết
    // `(read(...) || '').trim() !== ''`, tức gộp "hỏi không được" vào cùng ô với
    // "hỏi rồi, không có nhánh nào" và báo `absent`.
    //
    // Đã xảy ra thật 12/08/2026: lượt chạy đầu báo `absent`, lượt ngay sau báo
    // `present`, nhánh vẫn nằm nguyên trên remote. Một trục trặc mạng thoáng qua
    // trở thành lời khẳng định chắc nịch rằng kiểm soát an toàn phát hành không
    // tồn tại — đúng cái chống-chỉ-định mà đầu file này cảnh báo, và tệ hơn cả
    // im lặng: nó làm người đọc mất tin vào mọi dòng còn lại.
    //
    // `null` = chưa kiểm được. Phần báo cáo xếp nó thành `unverified`.
    hasProductionBranch: (() => {
      const ra = read('git', ['ls-remote', '--heads', 'origin', NHANH_PHAT_HANH]);
      if (ra === null) return null;
      return ra.trim() !== '';
    })(),
  };
}

/** So sánh nhánh phát hành, tên Worker, tên biến bí mật và trạng thái kiểm soát.
 * Thời điểm, checkout cục bộ và ghi chú có thể khác giữa hai lần đo.
 */
export function locPhanOnDinh(report) {
  const c = JSON.parse(JSON.stringify(report ?? {}));
  delete c.checkedAt;
  if (c.controls) for (const k of Object.keys(c.controls)) delete c.controls[k].note;
  // `bypassActors` chỉ hiện với token có quyền admin; GITHUB_TOKEN của lượt định
  // kỳ không thấy. Giữ lại thì cùng một cấu hình cho hai bản khác nhau tuỳ ai đo.
  // Hệ quả của nó (actor đi vòng ⇒ `hollow`) đã nằm ở `status`, vốn được so.
  if (c.controls) for (const k of Object.keys(c.controls)) delete c.controls[k].bypassActors;
  // `localHead` là NGỮ CẢNH phép đo (commit mà runner đang checkout), không phải
  // control ngoài repo — nó đổi theo TỪNG commit trên main, giữ lại thì
  // --so-ban-commit đỏ lại ngay ở push kế tiếp dù không ai bấm gì (đã dính:
  // snapshot ghim head 7a9f6e50 cũ, góp mặt trong 56 dòng lệch 01/09). Sự tồn
  // tại của nhánh production đã có control `productionBranchExists` riêng lo.
  delete c.localHead;
  return c;
}

/** So bản vừa đo với bản đã commit. Trả danh sách khoá lệch (rỗng = không đổi). */
export function lechSoVoiCommit(vuaDo, daCommit) {
  const a = JSON.stringify(locPhanOnDinh(vuaDo), null, 1);
  const b = JSON.stringify(locPhanOnDinh(daCommit), null, 1);
  if (a === b) return [];
  const da = a.split('\n');
  const db = b.split('\n');
  const out = [];
  for (let i = 0; i < Math.max(da.length, db.length); i++) {
    if (da[i] !== db[i]) out.push(`dòng ${i + 1}: đã commit ${JSON.stringify(db[i] ?? '')} → vừa đo ${JSON.stringify(da[i] ?? '')}`);
  }
  return out;
}

async function main(argv) {
  const args = new Set(argv.slice(2));
  const outputIndex = argv.indexOf('--output');
  const output = outputIndex === -1 ? OUT : argv[outputIndex + 1];
  if (!output || output.startsWith('--') || (outputIndex !== -1 && !args.has('--write'))) {
    console.error('❌ --output cần đường dẫn và --write.');
    return 3;
  }

  const repoSecurity = await readRepoSecurity();
  const nhanh = {};
  for (const ten of NHANH_CAN_BAO_VE) nhanh[TEN_CONTROL_NHANH[ten]] = await readBranchControl(ten);
  const local = localRepoState();

  const report = {
    $comment:
      'SINH BỞI scripts/check-external-controls.mjs. "unverified" KHÔNG phải pass — control có thể bị tắt về sau, nên bằng chứng phải chạy lại được, không phải ảnh chụp một lần.',
    checkedAt: new Date().toISOString(),
    repo: REPO,
    controls: {
      githubRepoVisibility: repoSecurity.visibility,
      githubSecretScanning: repoSecurity.secretScanning,
      ...nhanh,
      cloudflareRelease: await cloudflareRelease(),
      cloudflareApp: cloudflareWorker('ihomecrm'),
      cloudflareDocs: cloudflareWorker('ihomecrm-docs'),
      productionBranchExists: trangThaiNhanhPhatHanh(local.hasProductionBranch),
    },
    localHead: local,
  };

  console.log(`Kiểm soát ngoài repo — ${REPO}`);
  for (const [name, c] of Object.entries(report.controls)) {
    const mark = c.status === 'present' || c.status === 'checked' ? '✅' : c.status === UNVERIFIED ? '❓' : c.status === 'failed' || c.status === 'hollow' ? '❌' : '⚠';
    console.log(`  ${mark} ${name}: ${c.status}`);
    if (c.note) console.log(`       ${c.note}`);
    if (c.projects) {
      for (const p of c.projects) console.log(`       ${p.name} → production branch: ${p.productionBranch ?? '(mặc định: main)'}`);
    }
    if (c.rules) console.log(`       rules: ${c.rules.join(', ') || '(không có)'}`);
    if (c.requiredChecks) console.log(`       required checks: ${c.requiredChecks.join(', ') || '(không có)'}`);
  }

  const unverified = Object.entries(report.controls).filter(([, c]) => c.status === UNVERIFIED);
  const absent = Object.entries(report.controls).filter(([, c]) => c.status === 'absent');
  // 'failed'/'hollow' = control GỌI ĐƯỢC và câu trả lời cho thấy nó ĐANG TẮT.
  // Bản đầu chỉ đếm 'unverified' và 'absent', nên đây là diện nguy hiểm nhất mà
  // không diện nào đếm: thế giới có control bị tắt cho ra báo cáo TOÀN ✅ và
  // dòng cảnh báo biến mất — sạch hơn cả thế giới hiện tại.
  const tat = Object.entries(report.controls).filter(
    ([, c]) => c.status === 'failed' || c.status === 'hollow',
  );

  // So với bản đã commit. Chỉ có nghĩa ở lượt chạy ĐỊNH KỲ: không commit nào làm
  // một cài đặt trên dashboard đổi, nên bản đã commit là mốc duy nhất để biết ai
  // đó vừa bấm gì. So TRƯỚC khi --write thay bản gốc; vẫn lưu bằng chứng khi đỏ.
  let comparisonExit = 0;
  if (args.has('--so-ban-commit')) {
    let daCommit;
    try {
      daCommit = JSON.parse(readFileSync(OUT, 'utf8'));
    } catch (error) {
      console.error(`\n❌ KHÔNG SO ĐƯỢC: không đọc được bản đã commit (${error.message}).`);
      comparisonExit = 3;
    }
    if (comparisonExit === 0) {
      const lech = lechSoVoiCommit(report, daCommit);
      if (lech.length > 0) {
        console.error(`\n❌ Kiểm soát ngoài repo đã ĐỔI so với bản đã commit (${lech.length} chỗ):\n`);
        for (const l of lech.slice(0, 20)) console.error(`  - ${l}`);
        if (lech.length > 20) console.error(`  … còn ${lech.length - 20}`);
        console.error('\n  Không commit nào làm những cài đặt này đổi — nghĩa là có người bấm vào dashboard.');
        console.error('  Xem kỹ từng dòng, rồi chạy `--write` và commit nếu đó là thay đổi có chủ đích.');
        comparisonExit = 1;
      } else {
        console.log('\n✅ Cấu hình kiểm soát không đổi so với bản đã commit.');
      }
    }
  }

  if (args.has('--write')) {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(`\n✅ Đã ghi ${output.replace(repoRoot, '.')}`);
  }
  if (comparisonExit !== 0) return comparisonExit;

  // Control ĐANG TẮT thì exit 1, khác hẳn "chưa xác minh được".
  //
  // Ghi chú ở dưới giải thích vì sao thiếu token KHÔNG nên làm đỏ — đúng, vì
  // biến nó thành gate đỏ khi thiếu token sẽ khiến người ta tắt script đi. Nhưng
  // lý lẽ đó chỉ áp cho 'unverified'. Khi API TRẢ LỜI và câu trả lời nói control
  // đã tắt thì im lặng là tệ nhất trong ba lựa chọn.
  if (tat.length > 0) {
    console.error(`\n❌ ${tat.length} kiểm soát ĐANG TẮT (gọi được API, câu trả lời cho thấy đã tắt):`);
    for (const [ten, c] of tat) console.error(`  - ${ten}: ${c.status} — ${c.note ?? ''}`);
    console.error('  Bật lại trước khi phát hành. Đây không phải "chưa xác minh" — đây là đã xác minh và KHÔNG ĐẠT.');
    return 1;
  }

  if (unverified.length > 0 || absent.length > 0) {
    console.log(
      `\n⚠ ${unverified.length} chưa xác minh, ${absent.length} chưa bật. ` +
      'Không được coi phần release governance là hoàn tất khi còn dòng nào không phải "present".',
    );
    // Cố ý KHÔNG exit 1: script này báo cáo trạng thái thế giới bên ngoài, không
    // phải gate chặn merge. Biến nó thành gate đỏ khi thiếu token sẽ khiến người
    // ta tắt nó đi, và khi ấy mất luôn khả năng nhìn thấy.
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv)
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(`❌ ${error.message}`);
      process.exit(1);
    });
}
