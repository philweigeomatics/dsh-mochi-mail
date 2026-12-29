import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { collectReplyFiles, outboxPath, MAX_REPLY_BYTES } from '../lib/outbox.js';
import { sendMail, isNonDeliveryReport } from '../lib/graph.js';

function workspace() {
  const folder = mkdtempSync(join(tmpdir(), 'mochi-reply-'));
  return { folder, id: 'task-x', instructions:'Return the final report.', promptSentAt: new Date().toISOString() };
}
const names = result => result.files.map(file => file.name).sort();

test('outbox files are sent, including copies that kept an old timestamp', () => {
  const task = workspace();
  try {
    mkdirSync(outboxPath(task), { recursive: true });
    const copy = join(outboxPath(task), 'book.xlsx');
    writeFileSync(copy, 'PK\x03\x04[Content_Types].xml xl/workbook.xml');
    utimesSync(copy, new Date(2020, 0, 1), new Date(2020, 0, 1));
    writeFileSync(join(task.folder, 'other.pdf'), 'not chosen');
    const result = collectReplyFiles(task);
    assert.deepEqual(names(result), ['book.xlsx']);
    assert.equal(result.files[0].sha256.length, 64);
  } finally { rmSync(task.folder, { recursive: true, force: true }); }
});

test('new top-level documents are never sent, even for a private document task', () => {
  const task = workspace();
  try {
    const old = join(task.folder, 'old.pdf');
    writeFileSync(old, 'x');
    utimesSync(old, new Date(2020, 0, 1), new Date(2020, 0, 1));
    for (const name of ['report.pdf', 'email.md', 'build.py', '~$report.xlsx']) writeFileSync(join(task.folder, name), '%PDF-1.7');
    mkdirSync(join(task.folder, 'attachments'));
    writeFileSync(join(task.folder, 'attachments', 'incoming.pdf'), 'x');
    assert.deepEqual(names(collectReplyFiles(task)), []);
    mkdirSync(outboxPath(task),{recursive:true});
    assert.deepEqual(names(collectReplyFiles(task)), []);
  } finally { rmSync(task.folder, { recursive: true, force: true }); }
});

test('key files and oversized files are left out and reported', () => {
  const task = workspace();
  try {
    mkdirSync(outboxPath(task), { recursive: true });
    const put = (name, data) => writeFileSync(join(outboxPath(task), name), data);
    put('mochi-keys.json', '{}');
    put('beanie-keys.json', '{}'); // the name version 1.0 used
    put('notes.txt', '-----BEGIN PRIVATE KEY-----');
    put('huge.pdf', Buffer.alloc(MAX_REPLY_BYTES + 1));
    put('ok.csv', 'a,b');
    const result = collectReplyFiles(task);
    assert.deepEqual(names(result), ['ok.csv']);
    assert.equal(result.skipped.length, 4);
  } finally { rmSync(task.folder, { recursive: true, force: true }); }
});

test('document outbox: allow review formats, reject source, archives, mismatches, temp and nested files', t=>{
  const task = workspace();
  t.after(()=>rmSync(task.folder,{recursive:true,force:true}));
  mkdirSync(join(outboxPath(task),'drafts'),{recursive:true});
  const put = (name,data)=>writeFileSync(join(outboxPath(task),name),data);
  const zip='PK\x03\x04[Content_Types].xml ';
  put('brief.pdf','%PDF-1.7');
  put('model.xlsx',zip+'xl/workbook.xml');
  put('memo.docx',zip+'word/document.xml');
  put('slides.pptx',zip+'ppt/presentation.xml');
  put('figure.png',Buffer.from('89504e470d0a1a0a','hex'));
  put('input.csv','date,revenue\n2025,4');
  put('macros.xlsx',zip+'xl/workbook.xml xl/vbaProject.bin');
  put('script.pdf','const data = 1;');
  put('code.zip.pdf','%PDF-1.7');
  put('package.docx',zip+'index.js');
  put('badge.png','MZ');
  put('logs.csv','#!/bin/sh');
  put('README.pdf','%PDF-1.7');
  put('~$Client.docx',zip+'word/document.xml');
  put('credentials.csv','client,secret');
  put('drafts/unused.pdf','%PDF-1.7');
  for (const name of ['README.md','project.zip','source.js','run.cmd','bundle.tar','install.exe','index.html','raw.json','script.ps1','app.msi','report.xlsm']) put(name,'x');
  assert.deepEqual(names(collectReplyFiles(task)),['brief.pdf','figure.png','input.csv','memo.docx','model.xlsx','slides.pptx']);
  for (let n=0;n<30;n++) put(n+'.pdf','%PDF-1.7');
  assert.equal(collectReplyFiles(task).files.length,20);
  task.instructions='Build the LinkedIn connector and report the setup steps.';
  assert.deepEqual(collectReplyFiles(task).files,[]);
});

test('Graph bounce check uses the server message class, not a subject or text',async t=>{
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  let value='IPM.Note';
  globalThis.fetch=async url=>{
    assert.match(new URL(url).searchParams.get('$expand'),/singleValueExtendedProperties.*String 0x001A/);
    assert.equal(new URL(url).pathname,'/v1.0/me/messages/msg%2Fid');
    return Response.json({id:'msg/id',subject:'Undeliverable',singleValueExtendedProperties:[{id:'String 0x001A',value}]});
  };
  const check=()=>isNonDeliveryReport({id:'msg/id',token:'dummy'});
  assert.equal(await check(),false);
  value='REPORT.IPM.Note.NDR';
  assert.equal(await check(),true);
});

test('small files go in one request; large files use a draft and an upload', async () => {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    const body = url.endsWith('/me/messages') ? { id: 'draft1' }
      : url.endsWith('createUploadSession') ? { uploadUrl: 'https://outlook.office.com/upload' } : undefined;
    if (options.method === 'PUT') {
      return options.headers['content-range'].startsWith('bytes 0-')
        ? Response.json({ nextExpectedRanges: ['3276800'] })
        : new Response(null, { status: 201 });
    }
    return new Response(body ? JSON.stringify(body) : null, { status: body ? 201 : 204 });
  };
  try {
    await sendMail({ to: 'a@example.com', subject: 's', body: 'b', token: 't', files: [{ name: 'a.txt', bytes: Buffer.from('hi') }] });
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /sendMail$/);
    assert.equal(JSON.parse(calls[0].options.body).message.attachments[0].contentBytes, Buffer.from('hi').toString('base64'));

    calls.length = 0;
    await sendMail({ to: 'a@example.com', subject: 's', body: 'b', token: 't', files: [{ name: 'big.pdf', bytes: Buffer.alloc(5 * 1024 * 1024) }] });
    const uploads = calls.filter(call => call.url === 'https://outlook.office.com/upload');
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].options.headers.authorization, undefined);
    assert.equal(uploads[1].options.headers['content-range'], 'bytes 3276800-5242879/5242880');
    assert.match(calls.at(-1).url, /messages\/draft1\/send$/);
  } finally { globalThis.fetch = original; }
});

test('Mochi never submits a draft when the last upload still reports pending bytes', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([options.method, new URL(url).pathname]);
    if (url.endsWith('/me/messages')) return Response.json({ id: 'only-this-draft' });
    if (url.endsWith('createUploadSession')) return Response.json({ uploadUrl: 'https://outlook.office.com/upload' });
    if (options.method === 'PUT') return Response.json({ nextExpectedRanges: ['0'] });
    return new Response(null, { status: 204 });
  });
  await assert.rejects(sendMail({ to: 'test@example.org', token: 'mock', files: [
    { name: 'report.pdf', bytes: Buffer.alloc(3 * 1024 * 1024) },
  ] }), /not confirmed/);
  assert.deepEqual(requests.at(-1), ['DELETE', '/v1.0/me/messages/only-this-draft']);
  assert.ok(!requests.some(([, path]) => path.endsWith('/send')));
});
