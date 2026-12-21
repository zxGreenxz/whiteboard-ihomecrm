import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const project = 'hzulujxgonszuleqticb';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const idFields = {
  'rent-support': ['templateId'],
  'demo-actors': [],
  'browser-finance': ['roomId','voucherId','ownerId'],
  'accounting-browser': ['roomId','customerId','ownerId','cashbookId'],
  'contract-finance-org': ['buildingId','cashbookId','ownerId','makerId'],
  'personal-finance': [],
  'draft-delete': ['overrideId'],
  'business-performance': ['managerOverrideId','accountantOverrideId'],
  'draft-sign': ['draftId','roomId','customerId','templateId','ownerId','buildingId'],
  'deferred-return': ['contractId','roomId'],
  'profit-ledger': ['workflowId','buildingId','virtualBuildingId','monthId','allocationId','shareholderId','otherShareholderId','advanceAccountId','payoutAccountId'],
  'meter-capture': ['fixtureId'],
  'voucher-read': ['membershipId','bindingId','feeScopeId'],
  'reservation-settlement': ['ownerId'],
  'customer-vehicle': ['ownerId','markerId'],
};
const syntheticEmails = {
  'rent-support': /^task8-([0-9a-f-]{36})-(?:owner|manager|contracts_only)@example\.invalid$/,
  'demo-actors': /^ci-fleet-([0-9a-f-]{36})-(?:chunha|ketoan|quanly|quanly2|profit_owner|deposit_maker)@example\.invalid$/,
  'personal-finance': /^personal-browser-(?:writer|viewer)-[a-f0-9]{16}@example\.invalid$/,
  'voucher-read': /^voucher-read-[a-f0-9]{12}@example\.invalid$/,
};

function requireUuid(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new Error('Invalid TEST fixture identifier');
  return value;
}

/** Only disposable resource IDs and synthetic account identifiers may leave the runner. */
export async function saveIncompleteBrowserFixture(record, directory) {
  if (record.project !== project || typeof record.kind!=='string' || !Object.hasOwn(idFields,record.kind)) throw new Error('Unknown TEST fixture');
  const clean = {schemaVersion:1, project, kind:record.kind, organizationId:requireUuid(record.organizationId)};
  for (const key of idFields[record.kind]) clean[key] = requireUuid(record[key]);
  if (record.kind==='reservation-settlement') {
    if (clean.organizationId!=='dddd0000-0000-4000-8000-000000000001' || !Array.isArray(record.rooms)) {
      throw new Error('Invalid reservation recovery scope');
    }
    clean.rooms = record.rooms.map(room=>({roomId:requireUuid(room.roomId),markerId:requireUuid(room.markerId)}));
  }
  if (record.kind==='customer-vehicle') {
    if (clean.organizationId!=='dddd0000-0000-4000-8000-000000000001') throw new Error('Invalid customer fixture organization');
    for (const key of ['customerIds','vehicleCustomers']) {
      if (!Array.isArray(record[key]) || new Set(record[key]).size !== record[key].length) throw new Error('Invalid customer fixture IDs');
      clean[key]=record[key].map(requireUuid);
    }
    if (!clean.vehicleCustomers.every(id=>clean.customerIds.includes(id))) throw new Error('Unjournaled vehicle customer');
  }
  if (record.kind==='voucher-read') {
    for (const [key,length] of Object.entries({voucherIds:10,accountIds:2,feeBuildingIds:2,feeOverrideIds:2})) {
      const ids=record[key];
      if (!Array.isArray(ids) || ids.length!==length || new Set(ids).size!==length) throw new Error('Invalid TEST fixture ID list');
      clean[key]=ids.map(requireUuid);
    }
  }
  if (Object.hasOwn(syntheticEmails,record.kind)) {
    clean.users = [];
    for (const [email,userId] of record.users) {
      const pattern = record.kind === 'demo-actors' && clean.organizationId === 'dddd0000-0000-4000-8000-000000000001'
          && typeof email === 'string' && email.startsWith('demo.')
        ? /^demo\.ci-fleet-([0-9a-f-]{36})-(?:chunha|ketoan|quanly|quanly2)@example\.invalid$/
        : syntheticEmails[record.kind];
      const match = typeof email === 'string' && pattern.exec(email);
      if (!match || (match[1] && !uuid.test(match[1])) ||
          (record.kind === 'rent-support' && match[1] !== clean.organizationId)) {
        throw new Error('Unexpected synthetic fixture identity');
      }
      clean.users.push({email, userId:userId === null ? null : requireUuid(userId)});
    }
  }
  if (record.kind === 'rent-support') {
    clean.marker = 'task8-'+clean.organizationId;
    clean.templatePath = null;
    if (record.templatePath != null) {
      const owner = clean.users.find(user=>user.email===clean.marker+'-owner@example.invalid');
      const expected = owner?.userId && owner.userId+'/'+clean.marker+'/'+clean.templateId+'.docx';
      if (!expected || record.templatePath!==expected) throw new Error('Invalid TEST fixture storage path');
      clean.templatePath = expected;
    }
  }
  await mkdir(directory,{recursive:true});
  await writeFile(join(directory,clean.kind+'-'+randomUUID()+'.json'),JSON.stringify(clean,null,2)+'\n',{flag:'wx',mode:0o600});
}
