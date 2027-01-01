import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { ProjectStore } from '../../src/store/ProjectStore';
import { ProfileRepo, photoType, safeFileName } from '../../src/store/ProfileRepo';
import {
  EntitySchema,
  JobSchema,
  LinkSchema,
  ProjectSchema,
  SubscriptionSchema,
  formatDay,
  formatMonth,
  isDay,
  parseAbout,
  serializeAbout,
} from '../../src/schema/profile';
import { tmp } from './helpers';

const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex');
const JPG = Buffer.from('ffd8ffe000104a46', 'hex');

function repo() {
  const data = tmp();
  const store = new ProjectStore(tmp(), data);
  const trashed: string[] = [];
  const profile = new ProfileRepo(store, async (f) => {
    trashed.push(path.basename(f));
    fs.rmSync(f);
  });
  const at = (name: string) => path.join(data, 'profile', name);
  const put = (name: string, content: unknown) => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
  };
  const json = (name: string) => JSON.parse(fs.readFileSync(at(name), 'utf8'));
  return { data, profile, trashed, at, put, json };
}
/** A file outside the data folder, as the native picker would return it. */
const source = (name: string, content: string | Buffer = 'x') => {
  const f = path.join(tmp(), name);
  fs.writeFileSync(f, content);
  return f;
};
const entity = { name: 'Acme', type: 'LLC', country: 'Georgia', creationDate: '2024-03-05', description: '' };
const job = { role: 'Dev', company: 'Acme', startDate: '2022-01-10', endDate: '', description: '' };
const project = { name: 'AIWA', status: 'Building', type: 'OpenSource', code: 'Manual + AI', company: '', description: '', folder: '' };
const sub = {
  provider: 'A',
  product: 'B',
  price: 12,
  currency: 'USD',
  amount: 1,
  period: 'Monthly',
  startDate: '2024-03-05',
  description: '',
};

describe('about.md', () => {
  it('has the documented form', () => {
    expect(serializeAbout({ name: 'Nino', role: 'Engineer', about: 'Hi.\n\nMore.' })).toBe('# Nino\n\n**Engineer**\n\nHi.\n\nMore.\n');
    expect(serializeAbout({ name: '', role: '', about: '' })).toBe('');
    expect(serializeAbout({ name: '', role: '', about: 'Just text' })).toBe('Just text\n');
  });
  it('reads back exactly what was written, whatever is empty or looks like Markdown', () => {
    const abouts = ['', 'text', '# Heading\ntext', '#', '**bold**', '**bold**\n\n# H', '****', '## Two\n\n- a', '**a** and **b**', '#tag'];
    for (const name of ['', 'Nino', '# x', '**b**', 'ნინო'])
      for (const role of ['', 'Dev', 'a ** b', '# r', '*x*'])
        for (const about of abouts) expect(parseAbout(serializeAbout({ name, role, about }))).toEqual({ name, role, about });
  });
  it('accepts files written by hand', () => {
    expect(parseAbout('\uFEFF# Nino\r\n**Dev**\r\nHello')).toEqual({ name: 'Nino', role: 'Dev', about: 'Hello' });
    expect(parseAbout('No heading here')).toEqual({ name: '', role: '', about: 'No heading here' });
  });
});

describe('profile records', () => {
  it('knows which days exist', () => {
    for (const d of ['2024-02-29', '2000-02-29', '1999-12-31']) expect(isDay(d), d).toBe(true);
    for (const d of ['2023-02-29', '1900-02-29', '2024-04-31', '2024-13-01', '2024-1-1', '', '2024-01-00']) expect(isDay(d), d).toBe(false);
  });
  it('shows a date as it was stored', () => {
    expect(formatDay('2024-03-05')).toBe('5 Mar 2024');
    expect(formatMonth('2022-01-31')).toBe('Jan 2022');
  });
  it('requires what the form requires', () => {
    expect(EntitySchema.safeParse(entity).success).toBe(true);
    for (const bad of [{ name: ' ' }, { name: 'x'.repeat(121) }, { type: 'GmbH' }, { country: 'x'.repeat(81) }, { creationDate: '' }])
      expect(EntitySchema.safeParse({ ...entity, ...bad }).success, JSON.stringify(bad)).toBe(false);
    expect(JobSchema.safeParse({ ...job, endDate: '2022-01-10' }).success).toBe(true);
    expect(JobSchema.safeParse({ ...job, endDate: '2022-01-09' }).success).toBe(false);
    expect(JobSchema.parse({ ...job, endDate: null }).endDate).toBe('');
  });
  it('project: company belongs to type Job only; old values are converted', () => {
    expect(ProjectSchema.safeParse({ ...project, type: 'Job' }).success).toBe(false);
    expect(ProjectSchema.parse({ ...project, type: 'Job', company: 'Acme' }).company).toBe('Acme');
    expect(ProjectSchema.parse({ ...project, company: 'Acme' }).company).toBe('');
    expect(ProjectSchema.parse({ ...project, status: 'Online', type: 'opensource', code: 'manual + ai' })).toEqual({
      ...project,
      status: 'Deployed',
    });
    expect(ProjectSchema.safeParse({ ...project, code: 'vibes' }).success).toBe(false);
  });
  it('subscription: rounds the price and checks the amount', () => {
    expect(SubscriptionSchema.parse({ ...sub, price: 12.345 }).price).toBeCloseTo(12.35, 1);
    expect(SubscriptionSchema.parse({ ...sub, price: 0 }).price).toBe(0);
    expect(SubscriptionSchema.parse({ ...sub, amount: undefined }).amount).toBe(1);
    for (const bad of [{ price: -1 }, { price: NaN }, { amount: 0 }, { amount: 1.5 }, { currency: 'GBP' }])
      expect(SubscriptionSchema.safeParse({ ...sub, ...bad }).success, JSON.stringify(bad)).toBe(false);
  });
  it('links must be web addresses', () => {
    expect(LinkSchema.safeParse({ network: 'GitHub', url: 'https://github.com/x' }).success).toBe(true);
    for (const url of ['github.com/x', 'javascript:alert(1)', 'ftp://x', 'https://', `https://x.y/${'a'.repeat(500)}`])
      expect(LinkSchema.safeParse({ network: 'GitHub', url }).success, url.slice(0, 30)).toBe(false);
  });

  it('adds, edits, sorts and deletes', async () => {
    const { profile, json } = repo();
    expect(await profile.records('entities')).toEqual({ records: [], invalid: 0 });
    const old = await profile.saveRecord('entities', null, { ...entity, name: 'Old', creationDate: '2001-01-01' });
    const a = await profile.saveRecord('entities', null, entity);
    expect((await profile.records('entities')).records.map((r) => (r as any).name)).toEqual(['Acme', 'Old']);
    const before = json('entities.json').find((r: any) => r.id === old.id);
    await profile.saveRecord('entities', old.id, { ...entity, name: 'Newer', creationDate: '2025-01-01' });
    expect((await profile.records('entities')).records.map((r) => (r as any).name)).toEqual(['Newer', 'Acme']);
    expect(json('entities.json').find((r: any) => r.id === old.id).createdAt).toBe(before.createdAt);
    expect(new Date(before.createdAt).toISOString()).toBe(before.createdAt);
    await profile.deleteRecord('entities', a.id);
    expect(json('entities.json')).toHaveLength(1);
    await expect(profile.saveRecord('entities', a.id, entity)).rejects.toThrow(/no longer exists/);
    await expect(profile.saveRecord('entities', null, { ...entity, name: '' })).rejects.toThrow();
  });
  it('projects and subscriptions: newest added first, whatever their dates say', async () => {
    const { profile } = repo();
    await profile.saveRecord('subscriptions', null, { ...sub, product: 'first', startDate: '2030-01-01' });
    await profile.saveRecord('subscriptions', null, { ...sub, product: 'second', startDate: '2001-01-01' });
    expect((await profile.records('subscriptions')).records.map((r) => (r as any).product)).toEqual(['second', 'first']);
  });
  it('many saves at once lose nothing', async () => {
    const { profile, json } = repo();
    await Promise.all(Array.from({ length: 20 }, (_, i) => profile.saveRecord('jobs', null, { ...job, role: `r${i}` })));
    expect(new Set(json('jobs.json').map((r: any) => r.role)).size).toBe(20);
  });
  it('never overwrites a file it cannot read', async () => {
    const { profile, put, at } = repo();
    for (const broken of ['[{"id": ', '{"a": 1}']) {
      put('jobs.json', broken);
      await expect(profile.records('jobs')).rejects.toThrow(/jobs\.json/);
      await expect(profile.saveRecord('jobs', null, job)).rejects.toThrow(/left as it is/);
      await expect(profile.deleteRecord('jobs', 'x')).rejects.toThrow();
      expect(fs.readFileSync(at('jobs.json'), 'utf8')).toBe(broken);
      put('networks.json', broken);
      expect((await profile.get()).linksError).toMatch(/networks\.json/);
      await expect(profile.save({ links: [] })).rejects.toThrow();
      await profile.save({ name: 'Still works' });
      expect(fs.readFileSync(at('networks.json'), 'utf8')).toBe(broken);
    }
  });
  it('keeps items it does not understand and fields it does not know', async () => {
    const { profile, put, json } = repo();
    const good = { id: 'p1', createdAt: '2020-01-01T00:00:00Z', ...project, status: 'Online', stars: 5 };
    put('projects.json', [good, { id: 'bad' }, 'text', { ...good, name: 'same id' }]);
    const r = await profile.records('projects');
    expect(r).toMatchObject({ invalid: 3, records: [{ id: 'p1', status: 'Deployed' }] });
    expect(json('projects.json')[0].status).toBe('Online'); // reading converts, only saving writes
    await profile.saveRecord('projects', 'p1', { ...project, name: 'Renamed' });
    expect(json('projects.json')).toEqual([
      { ...good, name: 'Renamed', status: 'Building' },
      { id: 'bad' },
      'text',
      { ...good, name: 'same id' },
    ]);
  });
});

describe('user view', () => {
  it('works before the folder exists, and reading creates nothing', async () => {
    const { data, profile } = repo();
    expect(await profile.get()).toEqual({ name: '', role: '', about: '', links: [], linksError: undefined, files: [], photo: null });
    expect(await profile.photo()).toBeNull();
    expect(fs.readdirSync(data)).toEqual([]);
  });
  it('saves only the given fields', async () => {
    const { profile, at, put } = repo();
    await profile.save({ name: 'Nino', role: 'Dev' });
    put('about.md', '# Nino\n\n**Dev**\n\nWritten by an agent\n');
    await Promise.all([profile.save({ role: ' Lead \n dev ' }), profile.save({ links: [{ network: 'X', url: 'https://x.com/a' }] })]);
    expect(fs.readFileSync(at('about.md'), 'utf8')).toBe('# Nino\n\n**Lead dev**\n\nWritten by an agent\n');
    expect(await profile.get()).toMatchObject({ name: 'Nino', links: [{ network: 'X', url: 'https://x.com/a' }] });
    await expect(profile.save({ name: 'x'.repeat(121) })).rejects.toThrow();
    await expect(profile.save({ links: Array.from({ length: 31 }, () => ({ network: 'X', url: 'https://x.com' })) })).rejects.toThrow();
  });
  it('keeps links it could not show', async () => {
    const { profile, put, json } = repo();
    put('networks.json', [
      { network: 'Mail', url: 'mailto:a@b.c' },
      { network: 'X', url: 'https://x.com/a', note: 1 },
    ]);
    const { links } = await profile.get();
    expect(links).toHaveLength(1);
    await profile.save({ links: [...links, { network: 'Y', url: 'https://y.com' }] });
    expect(json('networks.json')).toEqual([
      { network: 'X', url: 'https://x.com/a', note: 1 },
      { network: 'Y', url: 'https://y.com' },
      { network: 'Mail', url: 'mailto:a@b.c' },
    ]);
  });
  it('photo: stored by its real type, replaced and removed', async () => {
    const { data, profile, trashed } = repo();
    await profile.setPhoto(source('me.jpeg', PNG)); // a PNG with the wrong extension
    expect(fs.readdirSync(path.join(data, 'profile'))).toEqual(['avatar.png']);
    expect(await profile.photo()).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    const first = (await profile.get()).photo;
    await profile.setPhoto(source('me.jpg', JPG));
    expect(fs.readdirSync(path.join(data, 'profile'))).toEqual(['avatar.jpg']);
    expect(trashed).toEqual(['avatar.png']);
    const now = await profile.get();
    expect(now.photo).not.toBe(first);
    expect(now.files).toEqual([]);
    await profile.removePhoto();
    expect((await profile.get()).photo).toBeNull();
  });
  it('photo: refuses other files and large ones, and keeps the current one', async () => {
    const { data, profile } = repo();
    await profile.setPhoto(source('a.png', PNG));
    await expect(profile.setPhoto(source('a.svg', '<svg/>'))).rejects.toThrow(/JPG, PNG/);
    await expect(profile.setPhoto(source('fake.png', '<html>'))).rejects.toThrow(/not a JPG/);
    await expect(profile.setPhoto(source('big.png', Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)])))).rejects.toThrow(/5 MB/);
    expect(fs.readdirSync(path.join(data, 'profile'))).toEqual(['avatar.png']);
    expect(photoType(Buffer.from('RIFF0000WEBPVP8 '))).toBe('webp');
    expect(photoType(Buffer.from('GIF89a'))).toBe('gif');
    expect(photoType(Buffer.alloc(0))).toBeUndefined();
  });
  it('files: numbers clashes, never takes a reserved name, keeps any language', async () => {
    const { profile, put, at } = repo();
    put('cv.pdf', 'mine');
    const r = await profile.addFiles([
      source('CV.pdf'),
      source('cv.pdf'),
      source('about.md'),
      source('Jobs.json'),
      source('avatar.png'),
      source('რეზიუმე.pdf'),
    ]);
    expect(r).toEqual({
      added: ['CV (2).pdf', 'cv (3).pdf', 'about (2).md', 'Jobs (2).json', 'avatar (2).png', 'რეზიუმე.pdf'],
      skipped: [],
    });
    expect(fs.readFileSync(at('cv.pdf'), 'utf8')).toBe('mine');
    expect(fs.existsSync(at('about.md'))).toBe(false);
    expect((await profile.get()).files).toHaveLength(7);
    expect((await profile.get()).files.find((f) => f.name === 'cv.pdf')).toEqual({ name: 'cv.pdf', size: 4 });
  });
  it('files: reports what was skipped and copies the rest', async () => {
    const { profile } = repo();
    const big = source('big.bin', '');
    fs.truncateSync(big, 25 * 1024 * 1024 + 1);
    const r = await profile.addFiles([big, tmp(), path.join(tmp(), 'gone.txt'), source('ok.txt')]);
    expect(r.added).toEqual(['ok.txt']);
    expect(r.skipped.map((s) => s.reason)).toEqual([expect.stringMatching(/25 MB/), 'not a file', expect.stringMatching(/ENOENT/)]);
  });
  it('files: only uploads can be deleted', async () => {
    const { data, profile, put, trashed } = repo();
    put('cv.pdf', 'x');
    put('about.md', '# N');
    fs.writeFileSync(path.join(data, 'secret.txt'), 'x');
    for (const n of ['../secret.txt', '..\\secret.txt', 'about.md', 'none.txt', '.', path.join(data, 'secret.txt')])
      await expect(profile.deleteFile(n), n).rejects.toThrow(/not in your profile/);
    await profile.deleteFile('cv.pdf');
    expect(trashed).toEqual(['cv.pdf']);
  });
  it('makes file names safe', () => {
    expect(safeFileName('a<b>:c?.txt')).toBe('a_b__c_.txt');
    expect(safeFileName('../../x')).toBe('.._.._x');
    expect(safeFileName('CON.txt')).toBe('_CON.txt');
    expect(safeFileName('name. .')).toBe('name_');
    expect(Buffer.byteLength(safeFileName('ა'.repeat(200) + '.pdf'))).toBeLessThanOrEqual(230);
    expect(safeFileName('ა'.repeat(200) + '.pdf')).toMatch(/\.pdf$/);
  });
});
