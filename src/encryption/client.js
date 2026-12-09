import {backendFetch} from '../native/runtime';
import {cleanMessageBody,birdWords} from '../../shared/bird-words.js';
import {sealNotificationPreviews,previewProof} from '../../shared/notification-previews.js';
import {validateReactions,reactionProof} from '../../shared/reactions.js';
import {documentProof} from '../../shared/documents';
import { assignmentProof } from '../../shared/assignments';
import { api,post } from '../api';
import * as enc from '../../shared/encryption.js';
import { saveKey,loadKey,removeKey,confirmRecovery,trustIdentity,verifyContact,contactIdentity } from './store';
import { setEncryptionDevice } from '../api';
let current=null;
const localName=id=>`account:${id}`;
const pendingName=id=>`transfer:${id}`;
export const getCurrent=()=>{if(!current)throw new Error('Unlock encrypted messaging first.');return current;};
export const formatCode=code=>code.toUpperCase().match(/.{1,8}/g).join('-');
const compact=code=>code.replace(/[\s-]/g,'').toLowerCase();
export function browserName(){return /Android/.test(navigator.userAgent) ? 'Android browser' : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone / iPad browser' : 'Computer browser';}
export async function activate(userId,local,account){
  if(local.privateKey.getFingerprint()!==account.identity.fingerprint)throw new Error('This account’s encryption identity changed. Do not share messages until the identity is verified.');
  if(!account.devices.some(d=>d.id===local.deviceId))await registerDevice(userId,local);
  current={...local,userId,publicKey:account.identity.public_key,fingerprint:account.identity.fingerprint,custody:account.identity.custody || 'self',previousPrivateKeys:await Promise.all((local.previousKeys || []).map(enc.readPrivate))};setEncryptionDevice(local.deviceId);
}
export async function inspect(userId){
  const [account,local,pending]=await Promise.all([api('/e2ee/account'),loadKey(localName(userId)),loadKey(pendingName(userId))]);
  if(!account.identity || account.identity.custody==='managed'){
    if(local && account.identity?.fingerprint===local.privateKey.getFingerprint()){await activate(userId,local,account);return {account,local:{...local,recoveryConfirmed:true},pending};}
    const deviceId=crypto.randomUUID(),deviceName=browserName();
    const restored=await post('/e2ee/managed-device',{deviceId,deviceName});
    const privateKey=await enc.readPrivate(restored.privateKey);
    if(privateKey.getFingerprint()!==restored.identity.fingerprint)throw new Error('The managed identity does not match.');
    const previousKeys=await historicalKeys(userId,privateKey,restored);
    const next={privateKey,deviceId,deviceName,recoveryConfirmed:true,previousKeys};
    await saveKey(localName(userId),privateKey,{deviceId:next.deviceId,deviceName:next.deviceName,recoveryConfirmed:true,previousKeys});
    await activate(userId,next,restored);return {account:restored,local:next,pending};
  }
  if(account.identity && local && local.privateKey.getFingerprint()===account.identity.fingerprint){await activate(userId,local,account);return {account,local,pending};}
  return {account,local:null,pending};
}
async function registerDevice(userId,local){
  const payload={userId,deviceId:local.deviceId,deviceName:local.deviceName};
  await post('/e2ee/devices',{...payload,signature:await enc.sign(local.privateKey,'device',payload)});
}
export async function setup(userId,deviceName){
  const account=await api('/e2ee/account');let local=await loadKey(localName(userId));
  if(!local){if(account.identity)throw new Error('Use your recovery key or another approved device.');const generated=await enc.generateIdentity(userId);local={privateKey:generated.privateKey,deviceId:crypto.randomUUID(),deviceName,recoveryConfirmed:false};}
  const secret=enc.randomSecret(),backup=await enc.protectPrivate(local.privateKey,secret),publicKey=local.privateKey.toPublic().armor();
  await saveKey(localName(userId),local.privateKey,{deviceId:local.deviceId,deviceName:local.deviceName,recoveryConfirmed:false});
  if(!account.identity){
    const payload=enc.enrollmentPayload({userId,publicKey,backupHash:await enc.digest(backup),deviceId:local.deviceId,deviceName:local.deviceName});
    await post('/e2ee/identity',{publicKey,backup,deviceId:local.deviceId,deviceName:local.deviceName,signature:await enc.sign(local.privateKey,'enroll',payload)});
  }else{
    await activate(userId,local,account);
    const payload={userId,backupHash:await enc.digest(backup)};
    await api('/e2ee/backup',{method:'PUT',body:{backup,signature:await enc.sign(local.privateKey,'backup',payload)}});
  }
  await activate(userId,local,await api('/e2ee/account'));
  return `CHURP1-${formatCode(secret)}`;
}
export async function finishSetup(userId){await confirmRecovery(localName(userId));current.recoveryConfirmed=true;}
function recoverySecret(code){const value=compact(code.trim().replace(/^CHURP1-/i,''));if(!/^[0-9a-f]{64}$/.test(value))throw new Error('Enter the full CHURP1 recovery key.');return value;}
export async function recover(userId,code,deviceName){
  const account=await api('/e2ee/account');if(!account.identity)throw new Error('No encryption identity exists yet.');
  let privateKey;try{privateKey=await enc.recoverPrivate(account.identity.backup,recoverySecret(code));}catch{throw new Error('That recovery key could not unlock this account. Check the account and key.');}
  const previousKeys=await historicalKeys(userId,privateKey,account);
  const local={privateKey,deviceId:crypto.randomUUID(),deviceName,recoveryConfirmed:true,previousKeys};
  if(privateKey.getFingerprint()!==account.identity.fingerprint)throw new Error('The recovered identity does not match this account.');
  await saveKey(localName(userId),privateKey,{deviceId:local.deviceId,deviceName,recoveryConfirmed:true,previousKeys});await activate(userId,local,account);
}
async function historicalKeys(userId,privateKey,account){
  if(!account.identity.history_backup)return [];
  const history=await enc.open(privateKey,account.identity.public_key,account.identity.history_backup);
  if(history.kind!=='key-history' || history.userId!==userId || !Array.isArray(history.keys) || history.keys.length>20)throw new Error('Earlier encryption keys could not be verified.');
  for(const key of history.keys){const k=await enc.readPrivate(key);if(k.getUserIDs().length!==1 || k.getUserIDs()[0]!==`Churp account ${userId}`)throw new Error('Earlier encryption keys belong to another account.');}
  return history.keys;
}
export async function prepareSelfManaged(){
  const self=getCurrent();if(self.custody!=='managed')throw new Error('Self-managed encryption is already enabled.');
  if((self.previousKeys || []).length>=20)throw new Error('Your account has reached the encryption key history limit. Keep your current key settings to retain earlier messages.');
  const generated=await enc.generateIdentity(self.userId),secret=enc.randomSecret(),backup=await enc.protectPrivate(generated.privateKey,secret);
  const previousKeys=[self.privateKey.armor(),...(self.previousKeys || [])];
  const historyBackup=await enc.seal(generated.privateKey,[generated.publicKey],{kind:'key-history',userId:self.userId,keys:previousKeys});
  const payload={userId:self.userId,fromFingerprint:self.fingerprint,toFingerprint:generated.fingerprint,publicKey:generated.publicKey,backupHash:await enc.digest(backup),historyHash:await enc.digest(historyBackup)};
  return {privateKey:generated.privateKey,previousKeys,code:`CHURP1-${formatCode(secret)}`,body:{publicKey:generated.publicKey,backup,historyBackup,signature:await enc.sign(self.privateKey,'self-managed-transition',payload),newSignature:await enc.sign(generated.privateKey,'accept-self-managed',payload)}};
}
export async function enableSelfManaged(candidate){
  const self=getCurrent(),account=await post('/e2ee/self-managed',candidate.body);
  const next={privateKey:candidate.privateKey,previousKeys:candidate.previousKeys,deviceId:self.deviceId,deviceName:self.deviceName,recoveryConfirmed:true};
  await saveKey(localName(self.userId),next.privateKey,{deviceId:next.deviceId,deviceName:next.deviceName,recoveryConfirmed:true,previousKeys:next.previousKeys});
  await activate(self.userId,next,account);
}
export async function enableChurpManaged(){
  const self=getCurrent(),account=await api('/e2ee/account');
  if(self.custody!=='self' || account.identity.fingerprint!==self.fingerprint)throw new Error('Key settings changed. Reload before continuing.');
  const privateKey=self.privateKey.armor(),payload={userId:self.userId,fingerprint:self.fingerprint,privateKeyHash:await enc.digest(privateKey),historyHash:await enc.digest(account.identity.history_backup || '')};
  const next=await post('/e2ee/churp-managed',{privateKey,signature:await enc.sign(self.privateKey,'enable-managed-keys',payload)});
  await saveKey(localName(self.userId),self.privateKey,{deviceId:self.deviceId,deviceName:self.deviceName,recoveryConfirmed:true,previousKeys:self.previousKeys || []});
  await activate(self.userId,self,next);
}
export async function forget(userId){await removeKey(localName(userId));await removeKey(pendingName(userId));clearMemory();}
async function pairingCode(userId,request,rootFingerprint){const key=await enc.readPublic(request.public_key);return (await enc.digest(enc.canonical([userId,key.getFingerprint(),rootFingerprint,request.nonce]))).slice(0,24);}
export async function startTransfer(userId,deviceName){
  const generated=await enc.generateIdentity(userId),deviceId=crypto.randomUUID(),nonce=enc.randomSecret();
  const result=await post('/e2ee/transfers',{deviceId,deviceName,nonce,publicKey:generated.publicKey});
  const pending={deviceId,deviceName,nonce,transferId:result.id,privateKey:generated.privateKey};
  await saveKey(pendingName(userId),generated.privateKey,{deviceId,deviceName,nonce,transferId:result.id});return pending;
}
export async function transferCode(userId,pending,account){return formatCode(await pairingCode(userId,{public_key:pending.privateKey.toPublic().armor(),nonce:pending.nonce},account.identity.fingerprint));}
export async function approveTransfer(code){
  const self=getCurrent(),result=await api('/e2ee/transfers');let request;
  for(const t of result.transfers)if(await pairingCode(self.userId,t,self.fingerprint)===compact(code)){request=t;break;}
  if(!request)throw new Error('No pending device matches that code. Compare the code on the new device and try again.');
  const finishSecret=enc.randomSecret(16);
  const payload={version:enc.VERSION,kind:'device-transfer',userId:self.userId,transferId:request.id,nonce:request.nonce,
    identityFingerprint:self.fingerprint,privateKey:self.privateKey.armor(),previousKeys:self.previousKeys || [],finishSecret};
  const ciphertext=await enc.seal(self.privateKey,[request.public_key],payload);
  await post(`/e2ee/transfers/${request.id}/approve`,{ciphertext,signature:await enc.sign(self.privateKey,'approve-transfer',{userId:self.userId,transferId:request.id,cipherHash:await enc.digest(ciphertext)})});
  return {code:formatCode(finishSecret),name:request.device_name};
}
export async function pollTransfer(pending){return api(`/e2ee/transfers/${pending.transferId}`);}
export async function finishTransfer(userId,pending,ciphertext,finishCode){
  const account=await api('/e2ee/account');let payload;
  try{payload=await enc.open(pending.privateKey,account.identity.public_key,ciphertext);}catch{throw new Error('The device approval could not be verified. Start again.');}
  if(payload.version!==enc.VERSION || payload.kind!=='device-transfer' || payload.userId!==userId || payload.transferId!==pending.transferId || payload.nonce!==pending.nonce || payload.identityFingerprint!==account.identity.fingerprint || payload.finishSecret!==compact(finishCode))throw new Error('The finish code or device approval does not match.');
  const privateKey=await enc.readPrivate(payload.privateKey);
  const previousKeys=await historicalKeys(userId,privateKey,account);
  const local={privateKey,deviceId:pending.deviceId,deviceName:pending.deviceName,recoveryConfirmed:true,previousKeys};
  if(privateKey.getFingerprint()!==account.identity.fingerprint)throw new Error('The approved identity does not match.');
  await saveKey(localName(userId),privateKey,{deviceId:local.deviceId,deviceName:local.deviceName,recoveryConfirmed:true,previousKeys});
  await activate(userId,local,account);await api(`/e2ee/transfers/${pending.transferId}`,{method:'DELETE'});await removeKey(pendingName(userId));
}
export async function trustedReader(reader){
  const self=getCurrent(),key=await enc.readPublic(reader.public_key);
  if(key.getUserIDs().length!==1 || key.getUserIDs()[0]!==`Churp account ${reader.id}` || key.getFingerprint()!==reader.fingerprint)throw new Error('An encryption identity does not match its account.');
  if(reader.id===self.userId){if(![self.privateKey,...self.previousPrivateKeys].some(k=>k.getFingerprint()===key.getFingerprint()))throw new Error('Your key settings changed on another device. Reload Churp and unlock with your recovery key or an approved device.');return {...reader,verified:true};}
  let pinned;
  try{pinned=await trustIdentity(self.userId,reader.id,key.getFingerprint());}
  catch(original){
    const known=await contactIdentity(self.userId,reader.id);if(!known)throw original;
    const info=await api(`/e2ee/identities/${reader.id}`);
    const findPath=(from,to,seen=new Set())=>{
      if(from===to)return [];
      if(seen.has(from))return null;seen.add(from);
      for(const edge of info.history.filter(h=>h.fingerprint===from)){const rest=findPath(edge.next_fingerprint,to,new Set(seen));if(rest)return [edge,...rest];}
      return null;
    };
    const forward=findPath(known.fingerprint,reader.fingerprint),backward=forward ? null : findPath(reader.fingerprint,known.fingerprint);
    const anchor=findPath(known.fingerprint,info.fingerprint);
    if((!forward && !backward) || !anchor || (await enc.readPublic(info.public_key)).getFingerprint()!==info.fingerprint)throw original;
    for(const h of [...(forward || backward),...anchor]){
      const oldKey=await enc.readPublic(h.public_key),newKey=await enc.readPublic(h.payload.publicKey);
      if(h.payload.userId!==reader.id || h.payload.fromFingerprint!==h.fingerprint || h.payload.toFingerprint!==h.next_fingerprint || oldKey.getFingerprint()!==h.fingerprint || newKey.getFingerprint()!==h.next_fingerprint || oldKey.getUserIDs()[0]!==`Churp account ${reader.id}` || newKey.getUserIDs()[0]!==`Churp account ${reader.id}`)throw original;
      await enc.verify(h.public_key,'self-managed-transition',h.payload,h.transition_signature);
    }
    try{pinned=await trustIdentity(self.userId,reader.id,key.getFingerprint(),{fromFingerprint:known.fingerprint,historical:!!backward});}
    catch(e){const latest=await contactIdentity(self.userId,reader.id);if(latest && latest.fingerprint!==known.fingerprint)return trustedReader(reader);throw e;}
  }
  return {...reader,verified:pinned.fingerprint===reader.fingerprint && pinned.verified};
}
export async function getRoster(groupId){const rs=await api(`/groups/${groupId}/e2ee/roster`);if(rs.missing.length)throw new Error(`Waiting for ${rs.missing.map(m=>m.name).join(', ')} to set up encrypted messaging.`);return {...rs,readers:await Promise.all(rs.readers.map(trustedReader))};}
export async function confirmContact(reader){await verifyContact(getCurrent().userId,reader.id,reader.fingerprint);}
function validateContents(value){
  if(typeof value.body!=='string' || value.body.length>10000 || !Array.isArray(value.attachments) || value.attachments.length>5 || (!value.body.trim() && !value.attachments.length))throw new Error('Invalid message contents.');
  for(const f of value.attachments)if(typeof f.id!=='string' || typeof f.name!=='string' || f.name.length>200 || !Number.isSafeInteger(f.size) || f.size<0 || f.size>enc.FILE_LIMIT || !/^[0-9a-f]{64}$/.test(f.key) || !/^[0-9a-f]{64}$/.test(f.sha256) || typeof f.mime!=='string' || f.mime.length>100)throw new Error('Invalid encrypted attachment.');
}
export async function sealMessage(groupId,body,attachments,replyTo,legacy=null,contentType='chat',recipientRoster=null){
  const self=getCurrent(),rs=legacy ? {...legacy.roster,readers:await Promise.all(legacy.roster.readers.map(trustedReader))} : recipientRoster ? {...recipientRoster,readers:await Promise.all(recipientRoster.readers.map(trustedReader))} : await getRoster(groupId);
  if(rs.missing?.length)throw new Error(`Waiting for ${rs.missing.map(u=>u.name).join(', ')} to set up encrypted messaging.`);
  const clientId=legacy ? `legacy-${legacy.id}` : crypto.randomUUID();
  const payload={version:enc.VERSION,kind:'nest-message',groupId,clientId,senderId:legacy?.user_id ?? self.userId,signerId:self.userId,
    rosterHash:rs.roster_hash,replyTo:replyTo ?? null,migrated:!!legacy,selfEncrypted:!legacy && !!rs.self_encrypted,contentType,body,attachments};
  validateContents(payload);
  const ciphertext=await enc.seal(self.privateKey,rs.readers.map(u=>u.public_key),payload),files=attachments.map(f=>f.id);
  const notificationPreviews=legacy?undefined:await sealNotificationPreviews(self.privateKey,rs.readers,{senderId:self.userId,clientId,channel:'nest',body,attachments,kind:contentType});
  const signed=enc.sendPayload({groupId,clientId,rosterHash:rs.roster_hash,cipherHash:await enc.digest(ciphertext),files,replyTo,...await previewProof(notificationPreviews)});
  return {...(notificationPreviews===undefined?{}:{notificationPreviews}),ciphertext,clientId,rosterHash:rs.roster_hash,files,reply_to:replyTo ?? null,signature:await enc.sign(self.privateKey,legacy ? 'migrate' : 'send',legacy ? {...signed,legacyId:legacy.id} : signed)};
}
const decryptedCache=new Map();
export async function sealEdit(message,body){
  const self=getCurrent(),rs=await api(`/messages/${message.id}/e2ee/edit-roster`),expectedVersion=message.edit_version || 0;
  if(rs.edit_version!==expectedVersion)throw Object.assign(new Error('This message changed on another device. Close this editor and reopen it to see the latest text.'),{status:409});
  if(rs.missing.length)throw new Error('The message audience is not ready for encrypted edits. Try again shortly.');
  const readers=await Promise.all(rs.readers.map(trustedReader)),clientId=crypto.randomUUID();
  // Retain the original client ID for browsers already open on an older bundle.
  // The separately signed edit nonce and version bind this correction to its row.
  const payload={version:enc.VERSION,kind:'nest-message',groupId:message.group_id,clientId:message.client_id,senderId:message.user_id,signerId:self.userId,
    rosterHash:rs.roster_hash,replyTo:message.reply_to ?? null,migrated:message.client_id.startsWith('legacy-'),selfEncrypted:!!rs.self_encrypted,contentType:message.message_kind || 'chat',body,attachments:message.files,
    editVersion:expectedVersion+1,editMessageId:message.id,editClientId:clientId};
  validateContents(payload);
  const ciphertext=await enc.seal(self.privateKey,readers.map(u=>u.public_key),payload),files=message.files.map(f=>f.id);
  const signed=enc.editPayload({messageId:message.id,expectedVersion,groupId:message.group_id,clientId,rosterHash:rs.roster_hash,cipherHash:await enc.digest(ciphertext),files,replyTo:message.reply_to});
  return {ciphertext,clientId,rosterHash:rs.roster_hash,files,reply_to:message.reply_to ?? null,expectedVersion,signature:await enc.sign(self.privateKey,'edit',signed)};
}
export async function decryptMessages(groupId,messages){
  const self=getCurrent();return Promise.all(messages.map(async m=>{
    if(m.deleted)return {...m,body:'',files:[]};
    try{
      if(m.e2ee_version!==enc.VERSION || !m.ciphertext || m.body)throw new Error('Encrypted contents are required.');
      const signer=await trustedReader({id:m.encrypted_by,public_key:m.signer_key,fingerprint:m.signer_fingerprint});
      const cacheKey=`${self.userId}:${groupId}:${m.id}:${m.ciphertext}:${signer.fingerprint}`;
      let value=decryptedCache.get(cacheKey);
      if(!value){for(const privateKey of [self.privateKey,...self.previousPrivateKeys]){try{value=await enc.open(privateKey,signer.public_key,m.ciphertext);break;}catch{}}if(!value)throw new Error('This device cannot decrypt the message.');decryptedCache.set(cacheKey,value);if(decryptedCache.size>500)decryptedCache.delete(decryptedCache.keys().next().value);}
      const editVersion=m.edit_version || 0;
      if(value.version!==enc.VERSION || value.kind!=='nest-message' || value.groupId!==groupId || value.clientId!==(m.content_client_id||m.client_id) || value.senderId!==m.user_id || value.signerId!==m.encrypted_by || value.rosterHash!==m.recipient_hash || value.replyTo!==(m.reply_to ?? null) || !!value.migrated!==m.client_id.startsWith('legacy-') || (value.editVersion || 0)!==editVersion || (editVersion>0 && (value.editMessageId!==m.id || value.editClientId!==m.edit_client_id)))throw new Error('The message context does not match.');
      validateContents(value);
      if((value.contentType || 'chat')!==(m.message_kind || 'chat'))throw new Error('The message type was changed.');
      if(value.selfEncrypted!==undefined && value.selfEncrypted!==!!m.self_encrypted)throw new Error('The message protection status was changed.');
      if(enc.canonical(value.attachments.map(f=>f.id).sort())!==enc.canonical(m.files.map(f=>f.id).sort()))throw new Error('The attachment list was changed.');
      return {...m,body:cleanMessageBody(value.body,value.contentType||'chat'),files:value.attachments,identityVerified:signer.verified,migrated:!!value.migrated && !editVersion};
    }catch{return {...m,body:'This message could not be decrypted or verified.',files:[],decryptionError:true};}
  }));
}
function safeImageMime(data){if(data[0]===137 && data[1]===80 && data[2]===78 && data[3]===71)return 'image/png';if(data[0]===255 && data[1]===216 && data[2]===255)return 'image/jpeg';const t=new TextDecoder().decode(data.subarray(0,12));if(t.startsWith('GIF87a')||t.startsWith('GIF89a'))return 'image/gif';if(t.startsWith('RIFF')&&t.slice(8)==='WEBP')return 'image/webp';return 'application/octet-stream';}
export async function uploadEncrypted(file){
  const original=new Uint8Array(await file.arrayBuffer()),result=await enc.encryptFile(original),form=new FormData();
  form.append('file',new Blob([result.encrypted],{type:'application/octet-stream'}),'attachment.pgp');
  const {id}=(await post('/e2ee/uploads',form)).file;
  return {id,name:file.name.slice(0,200),size:original.length,mime:safeImageMime(original),key:result.key,sha256:result.sha256};
}
export async function attachmentUrl(file){
  const response=await backendFetch(`/api/files/${file.id}`,{credentials:'same-origin',cache:'no-store'});if(!response.ok)throw new Error('The attachment is no longer available.');
  const data=await enc.decryptFile(new Uint8Array(await response.arrayBuffer()),file),mime=safeImageMime(data);
  return URL.createObjectURL(new Blob([data],{type:mime}));
}
async function legacyProof(kind,id){const self=getCurrent(),payload={kind,id,deviceId:self.deviceId,time:Date.now(),nonce:enc.randomSecret(16)};return {'x-churp-encryption-proof':JSON.stringify({time:payload.time,nonce:payload.nonce,signature:await enc.sign(self.privateKey,'legacy-read',payload)})};}
const migrations=new Map();
export function convertHistory(groupId){
  const userId=getCurrent().userId,key=`${userId}:${groupId}`;if(migrations.has(key))return migrations.get(key);
  const work=(async()=>{
    let converted=0;
    for(let batch=0;batch<100;batch++){
      if(getCurrent().userId!==userId)throw new Error('Account changed while converting history.');
      const data=await api(`/groups/${groupId}/e2ee/legacy`,{headers:await legacyProof('group',groupId)});
      if(!data.messages.length)return {converted,pending:data.cleanup_pending ? 1 : 0};
      let pending=0;
      for(const m of data.messages){
        if(m.roster.missing.length){pending+=m.roster.missing.length;continue;}
        const files=[];
        for(const f of m.files){
          const response=await backendFetch(`/api/e2ee/legacy-files/${f.id}`,{credentials:'same-origin',cache:'no-store',headers:{'x-churp-device':getCurrent().deviceId,...await legacyProof('file',f.id)}});
          if(!response.ok)throw new Error('An earlier attachment could not be converted.');
          files.push(await uploadEncrypted(new File([await response.arrayBuffer()],f.name,{type:f.mime})));
        }
        const body=await sealMessage(groupId,m.body,files,m.reply_to,m,m.message_kind || 'chat');
        try{await api(`/e2ee/legacy/${m.id}`,{method:'PUT',body});converted++;}catch(e){if(e.status!==409)throw e;return {converted,pending:1};}
      }
      if(pending)return {converted,pending};
    }
    return {converted,pending:1};
  })().finally(()=>migrations.delete(key));migrations.set(key,work);return work;
}
const historySyncs = new Map();
export function shareNestHistory(active) {
  const self = getCurrent();
  if (historySyncs.has(self.userId)) return historySyncs.get(self.userId);
  const work = (async () => {
    let cursor = '';
    while (active() && getCurrent() === self) {
      const {tasks} = await api(`/nest-history${cursor}`);
      if (!tasks.length) return;
      for (const task of tasks) {
        if (!active() || getCurrent() !== self) return;
        try {
          const recipient = await trustedReader({...task,id:task.recipient_id});
          const ciphertext = await enc.rewrap([self.privateKey,...self.previousPrivateKeys], recipient.public_key, task.ciphertext);
          const payload = {messageId:task.id,recipientId:task.recipient_id,joinToken:task.join_token,
            editVersion:task.edit_version,fingerprint:task.fingerprint,cipherHash:await enc.digest(ciphertext)};
          const signature = await enc.sign(self.privateKey,'nest-history',payload);
          if (!active() || getCurrent() !== self) return;
          await post(`/nest-history/${task.id}`, {...payload,ciphertext,signature});
        } catch {
          // Another device may still have the key for this message.
        }
      }
      const last = tasks.at(-1);
      cursor = `?after=${last.id}&recipient=${encodeURIComponent(last.recipient_id)}`;
    }
  })().finally(() => historySyncs.delete(self.userId));
  historySyncs.set(self.userId, work);
  return work;
}
export function clearMemory(){current=null;decryptedCache.clear();setEncryptionDevice(null);}
export async function stageRecovery(){const self=getCurrent(),secret=enc.randomSecret(),backup=await enc.protectPrivate(self.privateKey,secret);return {code:`CHURP1-${formatCode(secret)}`,backup,signature:await enc.sign(self.privateKey,'backup',{userId:self.userId,backupHash:await enc.digest(backup)})};}
export async function replaceRecovery(candidate){await api('/e2ee/backup',{method:'PUT',body:{backup:candidate.backup,signature:candidate.signature}});}

export async function signAssignmentRequest(request,listId,metadata,operation){
  const self=getCurrent();
  return {...request,assignmentSignature:await enc.sign(self.privateKey,operation,assignmentProof({listId,clientId:request.clientId,cipherHash:await enc.digest(request.ciphertext),metadata}))};
}

// Private conversations use a separate signed context, never a synthetic Nest.
export async function sealPrivate(conversationId,body,attachments=[],clientId=crypto.randomUUID(),sourceNest=null){
 if(typeof body!=='string'||body.length>10000||(!body.trim()&&!attachments.length))throw new Error('Write a message or attach a file.');
 const self=getCurrent(),rs=await api(`/private/conversations/${conversationId}/roster`),readers=await Promise.all(rs.readers.map(trustedReader));
 const contents={version:1,intro:!!rs.approval_required,kind:'private-message',conversationId,clientId,senderId:self.userId,rosterHash:rs.roster_hash,selfEncrypted:rs.self_encrypted,body,attachments};
 const ciphertext=await enc.seal(self.privateKey,readers.map(r=>r.public_key),contents),files=attachments.map(f=>f.id),notificationPreviews=await sealNotificationPreviews(self.privateKey,readers,{senderId:self.userId,clientId,channel:'private',body,attachments}),payload={conversationId,clientId,rosterHash:rs.roster_hash,cipherHash:await enc.digest(ciphertext),files,sourceNest,...await previewProof(notificationPreviews)};
 return {notificationPreviews,ciphertext,clientId,rosterHash:rs.roster_hash,files,sourceNest,signature:await enc.sign(self.privateKey,'private-send',payload)};
}
export async function decryptPrivate(conversationId,messages){
 const self=getCurrent();return Promise.all(messages.map(async m=>{if(m.deleted&&!m.retained_for_parent)return {...m,body:'This message was deleted.',files:[]};if(m.removed)return {...m,body:'Message removed by a linked parent.',files:[],removed:true};try{
  const signer=await trustedReader({id:m.user_id,public_key:m.signer_key,fingerprint:m.signer_fingerprint});let value;
  for(const key of [self.privateKey,...self.previousPrivateKeys]){try{value=await enc.open(key,signer.public_key,m.ciphertext);break;}catch{}}
  if(!value||value.version!==1||value.kind!=='private-message'||value.conversationId!==conversationId||value.clientId!==(m.content_client_id||m.client_id)||value.senderId!==m.user_id||value.rosterHash!==m.recipient_hash||value.selfEncrypted!==!!m.self_encrypted||typeof value.body!=='string'||value.body.length>10000||!Array.isArray(value.attachments)||enc.canonical(value.attachments.map(f=>f.id).sort())!==enc.canonical(m.files.map(f=>f.id).sort()))throw new Error('Private context changed.');
  if((value.editVersion||0)!==(m.edit_version||0)||(m.edit_version>0&&(value.editMessageId!==m.id||value.editClientId!==m.edit_client_id)))throw new Error('Private edit context changed.');
  return {...m,body:cleanMessageBody(value.body,value.contentType||'chat'),files:value.attachments};
 }catch{return {...m,body:'This private message could not be decrypted or verified.',files:[],decryptionError:true};}}));
}

export async function sealPrivateEdit(message,body){
 const self=getCurrent(),rs=await api(`/private/messages/${message.id}/edit-roster`),expectedVersion=message.edit_version||0;
 if(rs.edit_version!==expectedVersion)throw Object.assign(new Error('This message changed. Reopen the editor.'),{status:409});
 const readers=await Promise.all(rs.readers.map(trustedReader)),clientId=crypto.randomUUID(),files=message.files.map(f=>f.id),conversationId=message.conversation_id;
 const contents={version:1,kind:'private-message',conversationId,clientId:message.client_id,senderId:message.user_id,rosterHash:rs.roster_hash,selfEncrypted:rs.self_encrypted,body,attachments:message.files,editVersion:expectedVersion+1,editMessageId:message.id,editClientId:clientId};
 validateContents(contents);const ciphertext=await enc.seal(self.privateKey,readers.map(r=>r.public_key),contents),payload={messageId:message.id,conversationId,expectedVersion,clientId,rosterHash:rs.roster_hash,cipherHash:await enc.digest(ciphertext),files};
 return {expectedVersion,clientId,ciphertext,rosterHash:rs.roster_hash,files,signature:await enc.sign(self.privateKey,'private-edit',payload)};
}

export async function shareGuardianHistory(onProgress=()=>{}) {
  const self=getCurrent();
  while(true){
    const batch=await api('/family/history');onProgress(batch.remaining);
    if(!batch.messages.length){if(batch.remaining)throw new Error('Family links changed. Reload setup and try again.');return;}
    for(const message of batch.messages){
      const [verified]=await decryptPrivate(message.conversation_id,[message]);
      if(verified.decryptionError)throw new Error('An earlier direct message could not be unlocked. Restore the original key on this device before continuing.');
      for(const parentId of message.missing){
        const parent=batch.parents.find(p=>p.id===parentId);if(!parent)throw new Error('Parent link changed. Try again.');
        await trustedReader(parent);
        const ciphertext=await enc.rewrap([self.privateKey,...self.previousPrivateKeys],parent.public_key,message.ciphertext);
        const proof={messageId:message.id,parentId,linkId:parent.link_id,originalHash:await enc.digest(message.ciphertext),copyHash:await enc.digest(ciphertext)};
        await post(`/family/history/${message.id}`,{parent_id:parentId,link_id:parent.link_id,ciphertext,signature:await enc.sign(self.privateKey,'guardian-history',proof)});
      }
    }
  }
}

// Reactions are signed, encrypted snapshots separate from chat/unread messages.
export async function sealReactions(channel,messageId,emojis,expectedVersion,roster,addedAt){
 const self=getCurrent(),readers=await Promise.all(roster.readers.map(trustedReader)),clientId=crypto.randomUUID();
 const values=validateReactions(emojis),reactionCount=values.length,rosterHash=roster.roster_hash;
 const value={protocol:1,kind:'message-reactions',channel,messageId,userId:self.userId,revision:expectedVersion+1,clientId,rosterHash,emojis:values,addedAt};
 const ciphertext=await enc.seal(self.privateKey,readers.map(r=>r.public_key),value);
 return {expectedVersion,clientId,rosterHash,reactionCount,ciphertext,signature:await enc.sign(self.privateKey,'message-reactions',reactionProof({channel,messageId,userId:self.userId,expectedVersion,clientId,rosterHash,reactionCount,cipherHash:await enc.digest(ciphertext)}))};
}
const reactionCache=new Map();
export async function decryptReactions(states,encrypted=true){
 const self=encrypted?getCurrent():null;
 return Promise.all(states.map(async row=>{try{
  let emojis,addedAt;
  if(!encrypted)emojis=validateReactions(JSON.parse(row.body));
  else {
   const signer=await trustedReader({id:row.user_id,public_key:row.signer_key,fingerprint:row.signer_fingerprint});
   const key=`${self.userId}:${row.id}:${row.version}:${row.ciphertext}:${signer.fingerprint}`;
   let value=reactionCache.get(key);
   if(!value){for(const privateKey of [self.privateKey,...self.previousPrivateKeys]){try{value=await enc.open(privateKey,signer.public_key,row.ciphertext);break;}catch{}}if(!value)throw new Error('Reaction could not be unlocked.');reactionCache.set(key,value);if(reactionCache.size>1000)reactionCache.delete(reactionCache.keys().next().value);}
   if(value.protocol!==1||value.kind!=='message-reactions'||value.channel!==row.channel||value.messageId!==row.message_id||value.userId!==row.user_id||value.revision!==row.version||value.clientId!==row.client_id||value.rosterHash!==row.recipient_hash)throw new Error('Reaction context changed.');
   emojis=validateReactions(value.emojis);
   if(Array.isArray(value.addedAt)&&value.addedAt.length===emojis.length){
    addedAt=value.addedAt.map(time=>Number.isSafeInteger(time)&&time>=0?time:0);
   }
  }
  if(emojis.length!==row.reaction_count)throw new Error('Reaction count changed.');
  return {...row,emojis,addedAt};
 }catch{return {...row,emojis:[],invalid:true};}}));
}

// Parents authorize the reviewed encrypted introduction without obtaining the
// child's account key. Only its session key is wrapped for each participant.
export async function approvePrivateRequest(childId,peerId){
 const self=getCurrent(),request=await api(`/family/requests/${childId}/${peerId}`),delivery_copies=[];
 const messages=await decryptPrivate(request.conversation.id,request.messages);
 if(messages.some(m=>m.decryptionError))throw new Error('Unlock and review the first message before approving.');
 for(const message of request.messages)for(const recipient of request.recipients){
  await trustedReader(recipient);const ciphertext=await enc.rewrap([self.privateKey,...self.previousPrivateKeys],recipient.public_key,message.ciphertext);
  const proof={messageId:message.id,recipientId:recipient.id,originalHash:await enc.digest(message.ciphertext),copyHash:await enc.digest(ciphertext)};
  delivery_copies.push({message_id:message.id,user_id:recipient.id,ciphertext,signature:await enc.sign(self.privateKey,'private-intro-share',proof)});
 }
 return post('/family/approvals',{child_id:childId,adult_id:peerId,decision:'approved',delivery_copies});
}

// Share only this message's signed packet, never the account identity or history.
export async function shareReportedMessage(message,publicKey){const self=getCurrent();if(!message.ciphertext||message.decryptionError)throw new Error('Unlock this message before reporting it.');return enc.rewrap([self.privateKey,...self.previousPrivateKeys],publicKey,message.ciphertext);}

export async function signDocumentUpdate(request,id,expectedVersion){return {...request,expectedVersion,documentSignature:await enc.sign(getCurrent().privateKey,'document-update',documentProof({id,expectedVersion,clientId:request.clientId,cipherHash:await enc.digest(request.ciphertext)}))};}
