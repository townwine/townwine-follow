import type { ActionFunctionArgs } from 'react-router';
import { authenticate } from '../shopify.server';
import { createHmac, randomBytes, createCipheriv, createDecipheriv, timingSafeEqual } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

export async function action({request}: ActionFunctionArgs) {
  const reply = (data: object, status = 200) => Response.json(data, {status, headers:{'Cache-Control':'private, no-store'}});
  const deny = () => reply({},403);
  if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0] !== 'application/json') return deny();
  const q = new URL(request.url).searchParams;
  if ([...q.keys()].some(k=>q.getAll(k).length!==1 || !['shop','logged_in_customer_id','timestamp','path_prefix','signature'].includes(k))) return deny();
  const id = q.get('logged_in_customer_id') || '';
  const time = Number(q.get('timestamp'));
  if (!/^\d+$/.test(id) || !time || Math.abs(Date.now()/1000-time)>120) return deny();
  const ctx = await authenticate.public.appProxy(request).catch(()=>null);
  const shop = ctx?.session?.shop;
  if (!ctx?.admin || !shop || shop!==q.get('shop')) return deny();
  const secret = process.env.SHOPIFY_API_SECRET;
  const db = process.env.DATABASE_URL || '';
  if (!secret || !db.startsWith('file:/')) return reply({},503);
  try {
    const {op,code,token,expires,consent} = await request.json();
    const mac = (purpose:string)=>createHmac('sha256',secret).update(JSON.stringify(['customs-v1',shop,id,purpose])).digest();
    const dir = join(dirname(db.slice(5).split('?')[0]),'customs');
    const file = join(dir,mac('file').toString('hex'));
    let record = existsSync(file) ? readFileSync(file,'utf8') : '';
    const sign = (end:number)=>mac('state:'+end+':'+record).toString('hex');
    if (op!=='state' && (!Number.isSafeInteger(expires) || expires<Date.now() || typeof token!=='string' || !/^[a-f0-9]{64}$/.test(token) || !timingSafeEqual(Buffer.from(token),Buffer.from(sign(expires))))) return deny();
    const key = mac('encryption');
    if (op==='save') {
      if (consent!==true || typeof code!=='string' || !/^P\d{12}$/.test(code)) return reply({},400);
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm',key,iv);
      const encrypted = Buffer.concat([c.update(code,'utf8'),c.final()]);
      record = Buffer.concat([iv,c.getAuthTag(),encrypted]).toString('base64');
      mkdirSync(dir,{recursive:true,mode:0o700});
      const tmp = file+'.'+randomBytes(12).toString('hex');
      writeFileSync(tmp,record,{mode:0o600,flag:'wx'});
      renameSync(tmp,file);
    } else if (op==='delete' && record) {
      unlinkSync(file);
      record = '';
    } else if (op!=='state' && op!=='view') return deny();
    let value = '';
    if (record) {
      const b = Buffer.from(record,'base64');
      const d = createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
      d.setAuthTag(b.subarray(12,28));
      value = Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8');
    }
    if (op==='view') return value ? reply({value}) : deny();
    const end = Date.now()+900000;
    return reply({masked:value ? 'P••••••••'+value.slice(-4) : '',expires:end,token:sign(end)});
  } catch { return reply({},500); }
}
