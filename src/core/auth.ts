import { createHash } from 'node:crypto';
import type { Account } from './types';

/** Java의 UUID.nameUUIDFromBytes("OfflinePlayer:" + name) 와 동일한 오프라인 UUID */
export function offlineUuid(name: string): string {
  const h = createHash('md5').update('OfflinePlayer:' + name, 'utf8').digest();
  h[6] = (h[6] & 0x0f) | 0x30;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

export function validateUsername(name: string): boolean {
  return /^[A-Za-z0-9_]{3,16}$/.test(name);
}

export function offlineAccount(name: string): Account {
  if (!validateUsername(name)) {
    throw new Error('닉네임은 영문/숫자/밑줄 3~16자여야 합니다.');
  }
  return { name, uuid: offlineUuid(name), accessToken: '0', userType: 'legacy', offline: true };
}
